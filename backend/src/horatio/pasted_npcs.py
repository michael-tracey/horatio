"""NPCs made from pasted stat blocks (#1693). The page reads the text, by plain rules,
and shows staff what it understood; this makes what they then ask for, by the same
rules as an NPC they build by hand: a Stock NPC (horatio.npcs), its own numbers where
they aren't Horatio's (horatio.npc_numbers), and lines of its stat block in the
paste's words (horatio.stat_blocks).

A name one of the troupe's NPCs has already is never passed over: staff say whether to
make another, or to update that one if it is a Stock NPC. A sheeted NPC's traits are
set as a quick build sets them, and its staff notes are a line of its stat block.
Updating gives a Stock NPC what the page shows and keeps the rest: its picture, items,
titles and notes, with the paste's notes after them.
"""

import uuid
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, npc_numbers, npcs, play, sheets, stat_blocks
from horatio.models import Character, Troupe, User
from horatio.rules import stock
from horatio.rules.npc_numbers import Numbers, Own
from horatio.sheets import conflict, unprocessable

# Horatio's own limit on a Stock NPC's notes, as the API has it (api.npcs.StockFields).
NOTES_MAX = 10000


@dataclass(frozen=True)
class PastedLine:
    """A line of its stat block in the paste's words, as staff changing it would save it."""

    line: str
    label: str
    text: str
    explained: bool
    replaced: str


@dataclass(frozen=True)
class PastedStock:
    """A Stock NPC as staff left it on the page."""

    name: str
    npc_kind: str
    custom: Mapping[str, Any] | None
    rating: int
    count: int
    size: str | None
    specializations: Sequence[stock.Specialization]
    notes: str
    own: Own
    lines: Sequence[PastedLine]
    # Lines to have as Horatio has them, on one that is updated.
    put_back: Sequence[str]


@dataclass(frozen=True)
class PastedTrait:
    category: str
    name: str
    detail: str
    rating: int | None


@dataclass(frozen=True)
class PastedSheet:
    """A sheeted NPC as staff left it on the page."""

    name: str
    npc_kind: str
    custom: Mapping[str, Any] | None
    traits: Sequence[PastedTrait]
    own: Own
    lines: Sequence[PastedLine]


@dataclass(frozen=True)
class Refused:
    """A trait the rules don't let the NPC have, by its place among those pasted."""

    index: int
    message: str


def tidy(name: str) -> str:
    return " ".join(name.split())


def named(db: Session, troupe: Troupe, names: Collection[str]) -> dict[str, list[Character]]:
    """The troupe's NPCs with each of these names, whatever the case: archived and
    retired ones too, but for Quick NPCs retired with their scene."""
    wanted = {tidy(n).casefold(): n for n in names}
    found: dict[str, list[Character]] = {n: [] for n in names}
    for npc in db.scalars(
        select(Character)
        .where(Character.kind == "npc", Character.owner_troupe_id == troupe.id)
        .order_by(Character.quick_npc, Character.status, Character.created_at, Character.id)
    ):
        key = tidy(npc.name).casefold()
        if key in wanted and not (npc.quick_npc and npc.status == "retired"):
            for name in names:
                if tidy(name).casefold() == key:
                    found[name].append(npc)
    return found


def less_book(own: Own, book: Numbers) -> Own:
    """`own` without the numbers that are Horatio's anyway, so they follow the NPC's
    rating as it changes."""

    def differs(n: int | None, horatio: int) -> int | None:
        return None if n == horatio else n

    levels = {level.name: level.book for level in book.health}
    return replace(
        own,
        health={k: n for k, n in own.health.items() if levels.get(k) != n},
        willpower=differs(own.willpower, book.willpower_book),
        resource_size=differs(own.resource_size, book.resource_size_book),
        resource_per_turn=differs(own.resource_per_turn, book.resource_per_turn_book),
    )


def notes_with(before: str, pasted: str) -> str:
    """Staff's notes with the paste's after them, unless they are there already."""
    pasted = pasted.strip()
    if not before.strip() or not pasted:
        return pasted or before
    if pasted in before:
        return before
    found = f"{before.rstrip()}\n\n{pasted}"
    if len(found) > NOTES_MAX:
        raise unprocessable(f"With what it has already, its notes pass {NOTES_MAX} letters.")
    return found


def save(
    db: Session, staff: User, troupe: Troupe, pasted: PastedStock, update: Character | None
) -> Character:
    """Make the Stock NPC, or change the one staff chose to update."""
    if update is None:
        npc = npcs.create_npc(
            db,
            staff,
            troupe,
            npcs.splat_for(pasted.npc_kind),
            tidy(pasted.name),
            False,
            pasted.npc_kind,
            "stock",
            pasted.custom,
        )
        notes = pasted.notes.strip()
    else:
        npc = update
        if npc.npc_form != "stock":
            raise conflict(f"{npc.name} has a full sheet: only a Stock NPC is updated.")
        notes = notes_with(npcs.stock_of(db, npc).notes, pasted.notes)
    npcs.set_stock(
        db,
        staff,
        npc,
        pasted.npc_kind,
        pasted.custom,
        pasted.rating,
        pasted.specializations,
        notes,
        pasted.count,
        pasted.size,
    )
    changed = [stat_blocks.put_back(db, npc, line, None) for line in pasted.put_back]
    keep_block(
        db, staff, troupe, npc, pasted.own, pasted.lines, any(c is not None for c in changed)
    )
    return npc


def save_sheet(
    db: Session, staff: User, troupe: Troupe, pasted: PastedSheet
) -> tuple[Character, list[Refused]]:
    """Make the sheeted NPC as a quick build does (horatio.npcs.set_rating): each trait set
    straight, its creation picks fitted, and rules it breaks warned of, not refused. The
    traits it can't have at all are left off, and given back."""
    npc = npcs.create_npc(
        db,
        staff,
        troupe,
        npcs.splat_for(pasted.npc_kind),
        tidy(pasted.name),
        False,
        pasted.npc_kind,
        "sheeted",
        pasted.custom,
    )
    refused: list[Refused] = []
    with sheets.checked(db, npc, staff):
        for index, t in enumerate(pasted.traits):
            savepoint = db.begin_nested()
            try:
                npcs.set_rating(db, staff, npc, t.category, t.name, t.detail, t.rating)
            except HTTPException as problem:
                savepoint.rollback()
                refused.append(Refused(index, str(problem.detail)))
            else:
                savepoint.commit()
    keep_block(db, staff, troupe, npc, pasted.own, pasted.lines, False)
    return npc, refused


def broken(db: Session, npc: Character) -> list[str]:
    """What a sheeted NPC's staff are warned of (#1411)."""
    return [b.message for b in npcs.broken_rules(db, npc, npcs.tally(db, npc)[1])]


def keep_block(
    db: Session,
    staff: User,
    troupe: Troupe,
    npc: Character,
    own: Own,
    lines: Sequence[PastedLine],
    put_back: bool,
) -> None:
    """Its own numbers and lines on its stat block. `put_back` says some went back to
    Horatio's, which the log has with the rest."""
    tracks = npc_numbers.with_ids(npc, [(t.name, t.boxes) for t in own.tracks])
    kept = less_book(replace(own, tracks=tracks), play.numbers(db, npc))
    npc_numbers.set_numbers(db, staff, npc, kept)
    for line in lines:
        stat_blocks.change(
            db,
            staff,
            npc,
            line.line,
            label=line.label.strip(),
            text=line.text.strip(),
            explained=line.explained,
            replaced=line.replaced,
            scene_id=None,
            for_good=True,
        )
    if lines or put_back:
        audit.record(
            db,
            staff,
            "npc.stat_block_pasted",
            troupe_id=troupe.id,
            character_id=npc.id,
        )


def check_names(
    names: Sequence[str],
    here: Mapping[str, Sequence[Character]],
    decided: Sequence[uuid.UUID | bool],
) -> None:
    """Refuse an NPC whose name is taken with nothing decided about it, and two that
    would update one NPC. `decided` has, for each name, the NPC it updates, or whether
    staff said to make another."""
    updating = [d for d in decided if isinstance(d, uuid.UUID)]
    if len(updating) != len(set(updating)):
        raise conflict("Two of these stat blocks would update the same NPC.")
    for name, choice in zip(names, decided, strict=True):
        if here.get(name) and choice is False:
            raise conflict(
                f"The troupe has an NPC called {name} already: skip it, make another or update it."
            )
