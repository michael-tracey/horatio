"""A scene's encounter sheet and NPCs' stat blocks (#1692; horatio.stat_blocks): for the
troupe's storytellers and assistant storytellers, and the custodian. Never narrators or
players, and never the person an NPC is assigned to.

Of a player's character in the scene, only what its line in the turn order needs is
sent: its initiative, attacks and Dodge, without what makes them up.
"""

import uuid
from typing import Annotated, Self

from fastapi import HTTPException, Query, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session

from horatio import audit, embrace, equipment, npcs, play, reference, sheets, stat_blocks
from horatio.api.downtimes import staff_troupe
from horatio.api.npcs import NpcNumbersOut, StockNpcOut, numbers_out, stock_out
from horatio.api.play import stock_items
from horatio.api.printing import PrintedSheet, print_sheet
from horatio.api.routing import APIRouter
from horatio.api.scenes import members, pinned, runnable, sheet_celerity, troupe_scene, used
from horatio.api.troupe_equipment import EquipmentItemOut, EquipmentModifierOut, Reader
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Character, StatBlockLine, Troupe, User
from horatio.permissions import TroupeAction, require_troupe_action
from horatio.pool_modifiers import ModifierOut, modifiers_out
from horatio.rules.npc_kinds import kind_name

router = APIRouter(prefix="/troupes/{troupe_id}", tags=["stat blocks"])

# The pools the turn order shows.
TURN_POOLS = ("initiative", "dodge")
# The focuses in each attribute, which win a tied initiative from a Stock NPC.
FOCUSES = {"Physical": "focus_physicals", "Social": "focus_socials", "Mental": "focus_mentals"}


class TurnItemOut(BaseModel):
    """An item equipped now, and nothing of it but what it does to the pools."""

    id: uuid.UUID
    modifiers: list[EquipmentModifierOut]


class TurnOut(BaseModel):
    """What someone's line in the turn order is worked out from."""

    character_id: uuid.UUID
    name: str
    kind: str  # pc | npc
    # A Stock NPC, whose pools are its stat block's; the rest is then empty.
    stock: bool = False
    # Initiative, Dodge and each attack, with its first part alone, which modifiers go by.
    pools: list[reference.TestPool] = []
    modifiers: list[ModifierOut] = []
    equipped: list[TurnItemOut] = []
    # The attributes, which break a tied initiative, and those it has a focus in.
    attributes: dict[str, int] = {}
    focused: list[str] = []
    celerity_rounds: int = 0


class BlockPowerOut(BaseModel):
    key: str
    # The discipline, path or numina it is a dot of; "" for one named on its own.
    of: str
    name: str
    # Horatio's own short summary, and its page.
    note: str
    page: str | None


class ChangedLineOut(BaseModel):
    """A line of a stat block in staff's own words."""

    line: str
    label: str
    text: str
    explained: bool
    # Horatio's line when it was changed.
    replaced: str
    # For good, or for this scene only.
    for_good: bool


class StatBlockSourceOut(BaseModel):
    """What an NPC's stat block is built from: a Stock NPC's stats or a sheet, its
    powers' summaries, and the lines staff changed."""

    character_id: uuid.UUID
    name: str
    npc_kind_name: str | None
    quick: bool
    stock: StockNpcOut | None = None
    # What a Stock NPC carries; a sheeted one's is in its sheet.
    items: list[EquipmentItemOut] = []
    sheet: PrintedSheet | None = None
    # Its health levels, Willpower, resource and extra tracks, as its staff set them or as
    # Horatio works them out (#1691); a group's are each member's.
    numbers: NpcNumbersOut
    celerity_rounds: int = 0
    # The generation its Generation background gives; None without a dot, or for a Stock NPC.
    generation: int | None = None
    powers: list[BlockPowerOut]
    changes: list[ChangedLineOut]


class EncounterSheetOut(BaseModel):
    scene_id: uuid.UUID
    scene_name: str
    tactics: str
    # Everyone in the scene, in the order they were added: the page puts them in turn order.
    turns: list[TurnOut]
    # The troupe's NPCs in it.
    blocks: list[StatBlockSourceOut]


class TacticsIn(BaseModel):
    tactics: str = Field(max_length=4000)


Line = Annotated[str, Field(min_length=1, max_length=300)]


class LineIn(BaseModel):
    line: Line
    label: str = Field(default="", max_length=200)
    text: str = Field(default="", max_length=2000)
    explained: bool = False
    replaced: str = Field(default="", max_length=8000)
    # The scene whose sheet it was changed on, if any.
    scene_id: uuid.UUID | None = None
    # Kept with the NPC, for every scene; else for that scene only.
    for_good: bool = True

    @model_validator(mode="after")
    def somewhere(self) -> Self:
        if not self.for_good and self.scene_id is None:
            raise ValueError("Say which scene the change is for.")
        return self


def troupe_npc(db: Session, troupe: Troupe, character_id: uuid.UUID) -> Character:
    npc = db.get(Character, character_id)
    if npc is None or npc.kind != "npc" or npc.owner_troupe_id != troupe.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such NPC in this troupe.")
    return npc


def running(db: Session, user: User, troupe_id: uuid.UUID) -> Troupe:
    """The troupe, for the staff who run its scenes and keep its NPCs."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_NPCS)
    return troupe


def turn_out(db: Session, character: Character, celerity: int) -> TurnOut:
    if character.npc_form == "stock":
        return TurnOut(
            character_id=character.id, name=character.name, kind=character.kind, stock=True
        )
    limits = play.limits(db, character)
    rows = sheets.sheet_rows(db, character)
    found = reference.reference(
        rows, sheets.rules_for(db, character).rule_set, limits.blood_per_turn
    ).pools
    reader = Reader(db, None)
    held = {str(i.id): i for i in equipment.items_of(db, character)}
    return TurnOut(
        character_id=character.id,
        name=character.name,
        kind=character.kind,
        pools=[
            reference.TestPool(
                key=p.key,
                name=p.name,
                group=p.group,
                parts=p.parts[:1],
                total=p.total,
                switched=[s for s in p.switched if s.switch == "Celerity"],
            )
            for p in found
            if p.switch is None and (p.key in TURN_POOLS or p.key.startswith("attack:"))
        ],
        modifiers=modifiers_out(db, character, only_on=True),
        equipped=[
            TurnItemOut(id=held[key].id, modifiers=reader.item(held[key], character).modifiers)
            for key, _ in limits.equipped
            if key in held
        ],
        attributes={
            r.definition.name: r.trait.rating or 0 for r in rows if r.category.key == "attributes"
        },
        focused=[
            attribute
            for attribute, category in FOCUSES.items()
            if any(r.category.key == category for r in rows)
        ],
        celerity_rounds=celerity,
    )


def block_out(
    db: Session, troupe: Troupe, npc: Character, changes: list[StatBlockLine], celerity: int
) -> StatBlockSourceOut:
    stock = sheet = generation = None
    items: list[EquipmentItemOut] = []
    if npc.npc_form == "stock":
        stock = stock_out(db, npc)
        items = stock_items(db, npc)
        powers = stat_blocks.stock_powers(db, npc, npcs.stat_block(db, npc)[1])
    else:
        sheet = print_sheet(db, npc, troupe.id)
        rows = sheets.sheet_rows(db, npc)
        found = reference.reference(rows, sheets.rules_for(db, npc).rule_set, sheet.blood.per_turn)
        if play.limits(db, npc).generation:
            generation = embrace.generation_of(rows)
        powers = stat_blocks.sheet_powers(db, npc, found.disciplines, found.other_powers)
    return StatBlockSourceOut(
        character_id=npc.id,
        name=npc.name,
        npc_kind_name=kind_name(npc.npc_kind, npc.npc_custom_kind),
        quick=npc.quick_npc,
        stock=stock,
        items=items,
        sheet=sheet,
        numbers=numbers_out(play.numbers(db, npc)),
        celerity_rounds=celerity,
        generation=generation,
        powers=[
            BlockPowerOut(key=p.key, of=p.of, name=p.name, note=p.note, page=p.page) for p in powers
        ],
        changes=[
            ChangedLineOut(
                line=c.line,
                label=c.label,
                text=c.text,
                explained=c.explained,
                replaced=c.replaced,
                for_good=c.scene_id is None,
            )
            for c in changes
        ],
    )


def blocks_out(
    db: Session, troupe: Troupe, found: list[Character], scene_id: uuid.UUID | None
) -> list[StatBlockSourceOut]:
    ids = [c.id for c in found]
    changes = stat_blocks.changed_lines(db, ids, scene_id)
    celerity = sheet_celerity(db, ids)
    return [block_out(db, troupe, c, changes.get(c.id, []), celerity[c.id]) for c in found]


@router.get("/scenes/{scene_id}/encounter-sheet")
def encounter_sheet(
    troupe_id: uuid.UUID, scene_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> EncounterSheetOut:
    """The scene's tactics, what its turn order is worked out from, and its NPCs' stat
    blocks. Anyone gone from the troupe since they were pinned is left out."""
    troupe = running(db, user, troupe_id)
    scene = troupe_scene(db, troupe, scene_id)
    order = pinned(db, scene.id)
    here = {c.id: c for c in members(db, troupe.id, order)}
    shown = runnable(db, troupe.id, order)
    found = [here[c] for c in order if c in shown]
    celerity = sheet_celerity(db, [c.id for c in found])
    kept = [c for c in found if c.kind == "npc" and c.owner_troupe_id == troupe.id]
    return EncounterSheetOut(
        scene_id=scene.id,
        scene_name=scene.name,
        tactics=scene.tactics,
        turns=[turn_out(db, c, celerity[c.id]) for c in found],
        blocks=blocks_out(db, troupe, kept, scene.id),
    )


@router.put("/scenes/{scene_id}/tactics", status_code=status.HTTP_204_NO_CONTENT)
def write_tactics(
    troupe_id: uuid.UUID, scene_id: uuid.UUID, body: TacticsIn, db: DbSession, user: CurrentUser
) -> None:
    """Staff's note on how the scene's NPCs fight. Any of the staff running it writes it,
    as any of them pins in it."""
    troupe = running(db, user, troupe_id)
    scene = troupe_scene(db, troupe, scene_id)
    scene.tactics = body.tactics.strip()
    used(scene)
    db.commit()


@router.get("/stat-blocks")
def read_stat_blocks(
    troupe_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    characters: Annotated[list[uuid.UUID], Query(min_length=1, max_length=200)],
) -> list[StatBlockSourceOut]:
    """The stat blocks of the troupe's NPCs named, in that order, with the changes kept
    for good."""
    troupe = running(db, user, troupe_id)
    found = [troupe_npc(db, troupe, c) for c in dict.fromkeys(characters)]
    return blocks_out(db, troupe, found, None)


def line_scene(db: Session, troupe: Troupe, scene_id: uuid.UUID | None) -> uuid.UUID | None:
    """The scene a change is for, if it is one of the troupe's."""
    return troupe_scene(db, troupe, scene_id).id if scene_id is not None else None


def recorded(db: Session, user: User, npc: Character, action: str) -> None:
    """Say in the log that an NPC's block changed for good. A scene's own changes are
    about one night, so go unsaid, as its pins do."""
    audit.record(db, user, action, troupe_id=npc.owner_troupe_id, character_id=npc.id)


@router.put("/stat-blocks/{character_id}/lines")
def change_line(
    troupe_id: uuid.UUID, character_id: uuid.UUID, body: LineIn, db: DbSession, user: CurrentUser
) -> StatBlockSourceOut:
    """Write a line of an NPC's stat block in staff's own words, or say what is shown of
    a power: for good, or for one scene."""
    troupe = running(db, user, troupe_id)
    npc = troupe_npc(db, troupe, character_id)
    scene_id = line_scene(db, troupe, body.scene_id)
    if body.explained and not body.line.startswith(stat_blocks.POWER):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Only a power is explained.")
    stat_blocks.change(
        db,
        user,
        npc,
        body.line,
        label=body.label.strip(),
        text=body.text.strip(),
        explained=body.explained,
        replaced=body.replaced,
        scene_id=scene_id,
        for_good=body.for_good,
    )
    if body.for_good:
        recorded(db, user, npc, "npc.stat_block_changed")
    db.commit()
    return blocks_out(db, troupe, [npc], scene_id)[0]


@router.delete("/stat-blocks/{character_id}/lines")
def put_line_back(
    troupe_id: uuid.UUID,
    character_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    line: Annotated[str, Query(max_length=300)] = "",
    scene_id: uuid.UUID | None = None,
) -> StatBlockSourceOut:
    """Put a changed line back: the change that shows is taken off, so one made for a
    scene gives way to one for good, and that to Horatio's own line."""
    troupe = running(db, user, troupe_id)
    npc = troupe_npc(db, troupe, character_id)
    scene = line_scene(db, troupe, scene_id)
    if stat_blocks.put_back(db, npc, line, scene):
        recorded(db, user, npc, "npc.stat_block_put_back")
    db.commit()
    return blocks_out(db, troupe, [npc], scene)[0]
