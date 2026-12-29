"""NPCs' stat blocks, and a scene's encounter sheet made of them (#1692): the short form
of an NPC staff copy into their notes or print for a game.

The page builds each block from what this gathers, line by line, each line with a key
of its own ("combat", "member:2", "power:Potence/Might"). What is kept here is only
what staff changed: a line in their own words, or a power they want explained or
noted, for good or for one scene. A change for the scene wins over one for good, and
each keeps Horatio's line as it was, so the page can say when Horatio's has changed.
"""

import uuid
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass

from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from horatio import npcs, sheets
from horatio.models import Character, StatBlockLine, User
from horatio.reference import DisciplinePowers, OtherPower, power_page
from horatio.reference import catalogue as power_catalogue
from horatio.rules import stock

# The start of a power's key: "power:Potence/Might", or "power:<name>" outside a discipline.
POWER = "power:"
# The sheet's powers named one by one rather than rated in dots.
NAMED = ("techniques", "elder_disciplines", "luminary_disciplines", "rituals")


@dataclass(frozen=True)
class Power:
    """A power on a stat block: its name, and Horatio's own short summary with its page."""

    key: str
    # The discipline, path or numina it is a dot of; "" for one named on its own.
    of: str
    name: str
    note: str
    page: str | None


def sheet_powers(
    db: Session,
    npc: Character,
    disciplines: Iterable[DisciplinePowers],
    others: Iterable[OtherPower],
) -> list[Power]:
    """A sheeted NPC's powers, from its sheet's reference: each dot of its disciplines,
    then its techniques, elder and luminary powers and rituals."""
    rows = sheets.sheet_rows(db, npc)
    notes = {o.name: o for o in others}
    found = [
        Power(f"{POWER}{d.name}/{p.name}", d.name, p.name, p.note, p.page)
        for d in disciplines
        for p in d.powers
    ]
    for category in NAMED:
        for row in rows:
            if row.category.key != category:
                continue
            name = row.definition.name
            other = notes.get(name)
            note = (other.note if other else None) or row.definition.description or ""
            page = (other.page if other else None) or row.definition.page_reference
            found.append(Power(f"{POWER}{name}", "", name, note, page))
    return list({p.key: p for p in found}.values())


def stock_powers(db: Session, npc: Character, stats: stock.StatBlock) -> list[Power]:
    """A Stock NPC's powers: each dot of its disciplines, paths and numina, then the
    single powers its kind and specialisations give it."""
    kind = npcs.troupe_kind(db, npc)
    numina = {n.name: n for n in kind.numina}
    rules = sheets.rules_for(db, npc).rule_set
    book = power_catalogue()
    found: list[Power] = []
    for name, dots in stats.powers:
        if name in numina:
            page = f"p. {numina[name].page}"
            page = f"{kind.book}, {page}" if kind.book else page
            found += [
                Power(f"{POWER}{name}/{at}", name, f"{name} {at}", text, page)
                for at, text in enumerate(numina[name].levels[:dots], 1)
            ]
            continue
        found += [
            Power(f"{POWER}{name}/{p['name']}", name, p["name"], p["note"], power_page(p))
            for p in book.powers.get(name, [])
            if p["level"] <= dots
        ]
    for single in stats.built_in:
        trait = rules.traits.get((single.category or "elder_disciplines", single.name))
        found.append(
            Power(
                f"{POWER}{single.name}",
                "",
                single.name,
                (trait.description if trait else None) or single.note,
                trait.page_reference if trait else None,
            )
        )
    return list({p.key: p for p in found}.values())


def changed_lines(
    db: Session, characters: Collection[uuid.UUID], scene_id: uuid.UUID | None
) -> dict[uuid.UUID, list[StatBlockLine]]:
    """What staff changed on these NPCs' blocks, one a line: for good, and with a scene
    for it too, whose changes win."""
    rows = db.scalars(
        select(StatBlockLine)
        .where(
            StatBlockLine.character_id.in_(characters),
            or_(StatBlockLine.scene_id.is_(None), StatBlockLine.scene_id == scene_id),
        )
        # Those for good first, so the scene's take their place below.
        .order_by(StatBlockLine.scene_id.is_not(None), StatBlockLine.line)
    )
    found: dict[uuid.UUID, dict[str, StatBlockLine]] = {}
    for row in rows:
        found.setdefault(row.character_id, {})[row.line] = row
    return {character_id: list(lines.values()) for character_id, lines in found.items()}


def _drop(
    db: Session, npc: Character, line: str, scenes: Sequence[uuid.UUID | None]
) -> StatBlockLine | None:
    """Take off the first of these changes to the line there is, and say which."""
    for scene_id in scenes:
        row = db.scalar(
            delete(StatBlockLine)
            .where(
                StatBlockLine.character_id == npc.id,
                StatBlockLine.line == line,
                StatBlockLine.scene_id.is_(None)
                if scene_id is None
                else StatBlockLine.scene_id == scene_id,
            )
            .returning(StatBlockLine)
        )
        if row is not None:
            return row
    return None


def change(
    db: Session,
    user: User,
    npc: Character,
    line: str,
    *,
    label: str,
    text: str,
    explained: bool,
    replaced: str,
    scene_id: uuid.UUID | None,
    for_good: bool,
) -> None:
    """Keep staff's words for a line: for this scene only, or for good. One made for good
    from a scene takes the place of that scene's own, or it would not show there."""
    # Two saves of a line at once go one after the other.
    db.execute(select(Character.id).where(Character.id == npc.id).with_for_update())
    where = None if for_good else scene_id
    _drop(db, npc, line, [where])
    if for_good and scene_id is not None:
        _drop(db, npc, line, [scene_id])
    db.add(
        StatBlockLine(
            character_id=npc.id,
            scene_id=where,
            line=line,
            label=label,
            text=text,
            explained=explained,
            replaced=replaced,
            changed_by_id=user.id,
        )
    )
    db.flush()


def put_back(db: Session, npc: Character, line: str, scene_id: uuid.UUID | None) -> bool | None:
    """Take off the change that shows: the scene's if it has one, else the one for good.
    True if that was for good, None if there was none."""
    row = _drop(db, npc, line, [scene_id, None] if scene_id is not None else [None])
    return None if row is None else row.scene_id is None
