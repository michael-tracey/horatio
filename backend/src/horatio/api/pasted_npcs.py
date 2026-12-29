"""Making NPCs from pasted stat blocks (#1693; horatio.pasted_npcs): for the troupe's
storytellers and assistant storytellers, on its NPCs or, as Quick NPCs, in a scene. The
review does it all and undoes it, so it says exactly what would be made; making them
checks everything again, and either makes them all or none."""

import uuid
from typing import Literal, Self

from fastapi import HTTPException, status
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy.orm import Session

from horatio import audit, pasted_npcs, quick_npcs, stat_blocks
from horatio.api.downtimes import staff_troupe
from horatio.api.npcs import (
    CustomKind,
    NpcNumbersIn,
    Size,
    Specialization,
    StockNpcOut,
    custom_dict,
    stock_out,
)
from horatio.api.routing import APIRouter
from horatio.api.scenes import pin_at_end, troupe_scene, used
from horatio.api.sheets import players_character
from horatio.api.stat_blocks import Line, StatBlockSourceOut, blocks_out, troupe_npc
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Character, Scene, Troupe, User
from horatio.permissions import TroupeAction, require_troupe_action
from horatio.rules import npc_numbers as numbers_rules
from horatio.rules import stock
from horatio.rules.npc_kinds import kind_name

router = APIRouter(prefix="/troupes/{troupe_id}/npcs/pasted", tags=["npcs"])

# The most made in one go, and the most lines of a stat block each brings.
NPCS_MAX = 40
LINES_MAX = 80
# The most traits of a sheet.
TRAITS_MAX = 200


class PastedLineIn(BaseModel):
    """A line of its stat block in the paste's words, kept for good (#1692)."""

    line: Line
    label: str = Field(default="", max_length=200)
    text: str = Field(default="", max_length=2000)
    explained: bool = False
    # Horatio's own line, which it takes the place of.
    replaced: str = Field(default="", max_length=8000)

    @model_validator(mode="after")
    def only_powers(self) -> Self:
        if self.explained and not self.line.startswith(stat_blocks.POWER):
            raise ValueError("Only a power is explained.")
        return self


class PastedTraitIn(BaseModel):
    """One of a sheeted NPC's traits, by its name in the troupe's rules."""

    category: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=200)
    detail: str = Field(default="", max_length=200)
    # None for one without a rating, such as its clan.
    rating: int | None = Field(default=None, ge=1, le=100)


class PastedNpcIn(BaseModel):
    """An NPC read from a stat block, as staff left it: a Stock NPC, or a sheeted one if
    it has `traits`."""

    name: str = Field(min_length=1, max_length=200)
    npc_kind: str = Field(max_length=100)
    custom_kind: CustomKind | None = None
    # A sheeted NPC's traits, which make it one. The rest down to its notes is a Stock NPC's.
    traits: list[PastedTraitIn] | None = Field(default=None, max_length=TRAITS_MAX)
    rating: int = Field(default=1, ge=1, le=20)
    count: int = Field(default=1, ge=1, le=stock.GROUP_MAX)
    size: Size | None = None
    specializations: list[Specialization] = Field(default=[], max_length=20)
    notes: str = Field(default="", max_length=pasted_npcs.NOTES_MAX)
    # Those that are Horatio's anyway aren't kept as its own.
    numbers: NpcNumbersIn = NpcNumbersIn()
    lines: list[PastedLineIn] = Field(default=[], max_length=LINES_MAX)
    # On one that is updated: changed lines to put back to Horatio's.
    put_back: list[Line] = Field(default=[], max_length=LINES_MAX)
    # The troupe's Stock NPC it updates; left out to make a new one.
    update: uuid.UUID | None = None
    # Make another, though the troupe has an NPC by its name.
    another: bool = False

    @field_validator("name")
    @classmethod
    def trimmed(cls, name: str) -> str:
        name = pasted_npcs.tidy(name)
        if not name:
            raise ValueError("An NPC needs a name.")
        return name

    @model_validator(mode="after")
    def only_stock_updated(self) -> Self:
        if self.traits is not None and self.update is not None:
            raise ValueError("Only a Stock NPC is updated.")
        return self


class PastedNpcsIn(BaseModel):
    npcs: list[PastedNpcIn] = Field(min_length=1, max_length=NPCS_MAX)
    # The scene they are pasted in, which makes them Quick NPCs, pinned there.
    scene_id: uuid.UUID | None = None


class SameNameOut(BaseModel):
    """One of the troupe's NPCs with the name of one pasted."""

    character_id: uuid.UUID
    name: str
    npc_kind_name: str | None
    quick: bool
    archived: bool
    retired: bool
    # A Stock NPC, which can be updated, as it is now; None for one with a full sheet.
    stock: StockNpcOut | None


class RefusedTraitOut(BaseModel):
    """A trait the troupe's rules don't let it have."""

    # Its place in the traits sent.
    index: int
    message: str


class PastedReviewOut(BaseModel):
    """What making one would do."""

    # Why it can't be made as it is; None if it can.
    error: str | None
    # What its stat block is then built from. Its id means nothing until it's made.
    source: StatBlockSourceOut | None
    same_name: list[SameNameOut]
    # Of a sheeted NPC's traits, those it can't have: it isn't made until they are taken off.
    refused: list[RefusedTraitOut] = []
    # Rules its sheet breaks, which its staff are warned of and never stopped by (#1411).
    broken: list[str] = []


class PastedNpcsReviewOut(BaseModel):
    # One for each NPC sent, in order.
    npcs: list[PastedReviewOut]


class PastedMadeOut(BaseModel):
    character_id: uuid.UUID
    name: str
    result: Literal["made", "updated"]
    # Whether it has a full sheet, whose page is its sheet's.
    sheeted: bool


class PastedNpcsOut(BaseModel):
    npcs: list[PastedMadeOut]


def own_numbers(n: NpcNumbersIn) -> numbers_rules.Own:
    return numbers_rules.Own(
        health=n.health,
        willpower=n.willpower,
        resource_size=n.resource_size,
        resource_per_turn=n.resource_per_turn,
        tracks=tuple(numbers_rules.Track("", t.name, t.boxes) for t in n.tracks),
        heals=n.heals,
        resists=n.resists,
        members=n.members,
    )


def lines_in(body: PastedNpcIn) -> list[pasted_npcs.PastedLine]:
    return [
        pasted_npcs.PastedLine(x.line, x.label, x.text, x.explained, x.replaced) for x in body.lines
    ]


def pasted_sheet(body: PastedNpcIn, traits: list[PastedTraitIn]) -> pasted_npcs.PastedSheet:
    return pasted_npcs.PastedSheet(
        name=body.name,
        npc_kind=body.npc_kind,
        custom=custom_dict(body.custom_kind),
        traits=[pasted_npcs.PastedTrait(t.category, t.name, t.detail, t.rating) for t in traits],
        own=own_numbers(body.numbers),
        lines=lines_in(body),
    )


def pasted_stock(body: PastedNpcIn) -> pasted_npcs.PastedStock:
    return pasted_npcs.PastedStock(
        name=body.name,
        npc_kind=body.npc_kind,
        custom=custom_dict(body.custom_kind),
        rating=body.rating,
        count=body.count,
        size=body.size,
        specializations=[stock.Specialization(s.type, s.name) for s in body.specializations],
        notes=body.notes,
        own=own_numbers(body.numbers),
        lines=lines_in(body),
        put_back=body.put_back,
    )


def pasting(
    db: Session, user: User, troupe_id: uuid.UUID, scene_id: uuid.UUID | None
) -> tuple[Troupe, Scene | None]:
    """The troupe, for staff who may make its NPCs, and its scene if they are for one."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_NPCS)
    if scene_id is None:
        return troupe, None
    require_troupe_action(db, user, troupe, TroupeAction.RUN_SCENES)
    return troupe, troupe_scene(db, troupe, scene_id)


def save(
    db: Session, user: User, troupe: Troupe, body: PastedNpcIn
) -> tuple[Character, list[pasted_npcs.Refused]]:
    """The NPC made or updated, and the traits a sheeted one was refused."""
    if body.traits is not None:
        return pasted_npcs.save_sheet(db, user, troupe, pasted_sheet(body, body.traits))
    update = None
    if body.update is not None:
        update = players_character(db, user, troupe_npc(db, troupe, body.update).id)
    return pasted_npcs.save(db, user, troupe, pasted_stock(body), update), []


def same_name_out(db: Session, npc: Character) -> SameNameOut:
    return SameNameOut(
        character_id=npc.id,
        name=npc.name,
        npc_kind_name=kind_name(npc.npc_kind, npc.npc_custom_kind),
        quick=npc.quick_npc,
        archived=npc.archived_at is not None,
        retired=npc.status == "retired",
        stock=stock_out(db, npc) if npc.npc_form == "stock" else None,
    )


@router.post("/review")
def review_pasted(
    troupe_id: uuid.UUID, body: PastedNpcsIn, db: DbSession, user: CurrentUser
) -> PastedNpcsReviewOut:
    """What making these would do: each one's stat block as it would be, or why it can't
    be made, and the troupe's NPCs that have its name. Nothing is saved."""
    troupe, _ = pasting(db, user, troupe_id, body.scene_id)
    here = pasted_npcs.named(db, troupe, {n.name for n in body.npcs})
    same = {name: [same_name_out(db, c) for c in found] for name, found in here.items()}
    out: list[PastedReviewOut] = []
    for one in body.npcs:
        savepoint = db.begin_nested()
        error = source = None
        refused: list[pasted_npcs.Refused] = []
        broken: list[str] = []
        try:
            npc, refused = save(db, user, troupe, one)
            if one.traits is not None:
                broken = pasted_npcs.broken(db, npc)
            source = blocks_out(db, troupe, [npc], None)[0]
        except HTTPException as problem:
            error = str(problem.detail)
        finally:
            savepoint.rollback()
        out.append(
            PastedReviewOut(
                error=error,
                source=source,
                same_name=same[one.name],
                refused=[RefusedTraitOut(index=r.index, message=r.message) for r in refused],
                broken=broken,
            )
        )
    return PastedNpcsReviewOut(npcs=out)


@router.post("", status_code=status.HTTP_201_CREATED)
def make_pasted(
    troupe_id: uuid.UUID, body: PastedNpcsIn, db: DbSession, user: CurrentUser
) -> PastedNpcsOut:
    """Make the NPCs, or update those staff chose to, all of them or none. For a scene
    they are pinned at its end in this order, the Stock NPCs made as Quick NPCs. A sheeted
    one, or one updated, is one of the troupe's NPCs."""
    troupe, scene = pasting(db, user, troupe_id, body.scene_id)
    here = pasted_npcs.named(db, troupe, {n.name for n in body.npcs})
    pasted_npcs.check_names(
        [n.name for n in body.npcs], here, [n.update or n.another for n in body.npcs]
    )
    out: list[PastedMadeOut] = []
    with db.begin_nested():
        for one in body.npcs:
            try:
                npc, refused = save(db, user, troupe, one)
            except HTTPException as problem:
                raise HTTPException(
                    problem.status_code, f"{one.name}: {problem.detail} None were made."
                ) from problem
            if refused:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f"{one.name}: {refused[0].message} None were made.",
                )
            if scene is not None:
                if one.update is None and one.traits is None:
                    quick_npcs.mark(npc, scene)
                    audit.record(
                        db,
                        user,
                        "npc.quick_made",
                        troupe_id=troupe.id,
                        character_id=npc.id,
                        scene_id=scene.id,
                        scene=scene.name,
                    )
                db.flush()
                pin_at_end(db, scene.id, npc.id)
            out.append(
                PastedMadeOut(
                    character_id=npc.id,
                    name=npc.name,
                    result="made" if one.update is None else "updated",
                    sheeted=one.traits is not None,
                )
            )
        if scene is not None:
            used(scene)
    db.commit()
    return PastedNpcsOut(npcs=out)
