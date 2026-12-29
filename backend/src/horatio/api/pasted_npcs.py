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


class PastedNpcIn(BaseModel):
    """A Stock NPC read from a stat block, as staff left it."""

    name: str = Field(min_length=1, max_length=200)
    npc_kind: str = Field(max_length=100)
    custom_kind: CustomKind | None = None
    rating: int = Field(ge=1, le=20)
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


class PastedReviewOut(BaseModel):
    """What making one would do."""

    # Why it can't be made as it is; None if it can.
    error: str | None
    # What its stat block is then built from. Its id means nothing until it's made.
    source: StatBlockSourceOut | None
    same_name: list[SameNameOut]


class PastedNpcsReviewOut(BaseModel):
    # One for each NPC sent, in order.
    npcs: list[PastedReviewOut]


class PastedMadeOut(BaseModel):
    character_id: uuid.UUID
    name: str
    result: Literal["made", "updated"]


class PastedNpcsOut(BaseModel):
    npcs: list[PastedMadeOut]


def pasted_stock(body: PastedNpcIn) -> pasted_npcs.PastedStock:
    n = body.numbers
    return pasted_npcs.PastedStock(
        name=body.name,
        npc_kind=body.npc_kind,
        custom=custom_dict(body.custom_kind),
        rating=body.rating,
        count=body.count,
        size=body.size,
        specializations=[stock.Specialization(s.type, s.name) for s in body.specializations],
        notes=body.notes,
        own=numbers_rules.Own(
            health=n.health,
            willpower=n.willpower,
            resource_size=n.resource_size,
            resource_per_turn=n.resource_per_turn,
            tracks=tuple(numbers_rules.Track("", t.name, t.boxes) for t in n.tracks),
            heals=n.heals,
            resists=n.resists,
            members=n.members,
        ),
        lines=[
            pasted_npcs.PastedLine(x.line, x.label, x.text, x.explained, x.replaced)
            for x in body.lines
        ],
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


def save(db: Session, user: User, troupe: Troupe, body: PastedNpcIn) -> Character:
    update = None
    if body.update is not None:
        update = players_character(db, user, troupe_npc(db, troupe, body.update).id)
    return pasted_npcs.save(db, user, troupe, pasted_stock(body), update)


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
        try:
            npc = save(db, user, troupe, one)
            source = blocks_out(db, troupe, [npc], None)[0]
        except HTTPException as refused:
            error = str(refused.detail)
        finally:
            savepoint.rollback()
        out.append(PastedReviewOut(error=error, source=source, same_name=same[one.name]))
    return PastedNpcsReviewOut(npcs=out)


@router.post("", status_code=status.HTTP_201_CREATED)
def make_pasted(
    troupe_id: uuid.UUID, body: PastedNpcsIn, db: DbSession, user: CurrentUser
) -> PastedNpcsOut:
    """Make the NPCs, or update those staff chose to, all of them or none. For a scene
    they are Quick NPCs, pinned at its end in this order; one updated is pinned too, and
    stays what it was."""
    troupe, scene = pasting(db, user, troupe_id, body.scene_id)
    here = pasted_npcs.named(db, troupe, {n.name for n in body.npcs})
    pasted_npcs.check_names(
        [n.name for n in body.npcs], here, [n.update or n.another for n in body.npcs]
    )
    out: list[PastedMadeOut] = []
    with db.begin_nested():
        for one in body.npcs:
            try:
                npc = save(db, user, troupe, one)
            except HTTPException as refused:
                raise HTTPException(
                    refused.status_code, f"{one.name}: {refused.detail} None were made."
                ) from refused
            if scene is not None:
                if one.update is None:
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
                )
            )
        if scene is not None:
            used(scene)
    db.commit()
    return PastedNpcsOut(npcs=out)
