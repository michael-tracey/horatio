"""What a player names with the clan for its weakness (issue #1218): the Malkavian's
derangement (MET: VTM p. 57), the Ravnos's Compulsion (p. 76) and the Ventrue's prey
(p. 68), each the clan's `weakness_asks` (horatio.clan_weaknesses). It is kept as the
clan's detail and is the character's for good.

The creation wizard asks for it, and creation is not finished without it (the clan's
checks). The clan is fixed once creation is finished, so a character finished before
it was asked has its player name it here, once, while it is empty; the change is
logged. Staff get a list of the troupe's characters whose Derangement flaw may really
be the clan's derangement, which gave them flaw XP it shouldn't have (`to_check`).
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, clan_weaknesses
from horatio.clan_weaknesses import Carried
from horatio.models import Character, CharacterTrait, TraitCategory, TraitDefinition, Troupe, User
from horatio.rules.model import RuleSetData, SheetTrait
from horatio.rules.store import read_troupe_rules
from horatio.sheets import (
    conflict,
    ensure_unlocked,
    rules_for,
    sheet_rows,
    unprocessable,
)

DERANGEMENT = ("flaws", "Derangement")


def asking(rule_set: RuleSetData, sheet: Sequence[SheetTrait]) -> list[Carried]:
    """The weaknesses the character carries that have something named with the clan."""
    return [w for w in clan_weaknesses.carried(rule_set, sheet) if w.asked is not None]


def kept(rule_set: RuleSetData, sheet: Sequence[SheetTrait]) -> Carried | None:
    """The weakness whose detail the clan keeps, for its player to name: their clan's
    own, not one a flaw adds, and not one the book names."""
    return next((w for w in asking(rule_set, sheet) if w.asked and w.asked.kept), None)


def open_to_name(character: Character, found: Carried | None) -> bool:
    """Whether the player can name it now: while the character is built, or once,
    while it is empty. Staff build an NPC as they like."""
    if found is None or found.asked is None:
        return False
    finished = character.kind == "pc" and character.creation_completed_at is not None
    return not finished or not found.asked.answer


def name(db: Session, user: User, character: Character, answer: str) -> None:
    """Name the detail of the character's clan weakness (see above)."""
    ensure_unlocked(db, character)
    rows = sheet_rows(db, character)
    sheet = [r.as_rules_trait() for r in rows]
    found = kept(rules_for(db, character).rule_set, sheet)
    clan = next((r for r in rows if r.category.key == "clan"), None)
    if found is None or found.asked is None or clan is None:
        raise unprocessable("This character's clan weakness has nothing to name.")
    words = answer.strip()
    if not words:
        raise unprocessable(f"Name your {found.asked.label.lower()}.")
    if not open_to_name(character, found):
        raise conflict(
            f"Your {found.asked.label.lower()} is named already ({found.asked.answer}),"
            " and it is yours for good."
        )
    before = clan.trait.detail
    if words == before:
        return
    clan.trait.detail = words
    db.flush()
    audit.record(
        db,
        user,
        "sheet.weakness_detail",
        character_id=character.id,
        what=found.asked.label.lower(),
        weakness=found.name,
        detail=words,
        before=before or "none",
    )


@dataclass(frozen=True)
class ToCheck:
    """A character of the troupe with a Derangement flaw that may be their clan's
    derangement: one not yet named, or named as the flaw is."""

    character_id: uuid.UUID
    character_name: str
    clan: str
    # "Malkavian weakness".
    weakness: str
    # The derangement as named with the clan; "" until it is.
    named: str
    # Each Derangement flaw on the sheet, by its detail.
    flaws: tuple[str, ...]


def same(a: str, b: str) -> bool:
    return a.strip().casefold() == b.strip().casefold()


def to_check(db: Session, troupe: Troupe) -> list[ToCheck]:
    """The troupe's home characters who carry a weakness with a derangement to name
    and hold the Derangement flaw, where the flaw may be the weakness's: the
    derangement isn't named yet, or a flaw is named the same. Its flaw XP would then
    be XP the weakness doesn't give (p. 57, p. 76)."""
    holders = db.scalars(
        select(Character)
        .join(CharacterTrait, CharacterTrait.character_id == Character.id)
        .join(TraitDefinition, CharacterTrait.trait_definition_id == TraitDefinition.id)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(
            Character.home_troupe_id == troupe.id,
            Character.kind == "pc",
            Character.status != "retired",
            TraitCategory.key == DERANGEMENT[0],
            TraitDefinition.name == DERANGEMENT[1],
        )
        .order_by(Character.name)
        .distinct()
    )
    rule_set = read_troupe_rules(db, "vampire", troupe.id).rule_set
    found: list[ToCheck] = []
    for character in holders:
        if character.splat != "vampire":
            continue
        rows = sheet_rows(db, character)
        sheet = [r.as_rules_trait() for r in rows]
        flaws = tuple(
            t.detail or t.name
            for t in sheet
            if (t.category, t.name) == DERANGEMENT and t.rating != 0
        )
        clan = next((t.name for t in sheet if t.category == "clan"), "")
        for w in asking(rule_set, sheet):
            if w.asked is None or w.asked.kind != "derangement" or not w.asked.kept:
                continue
            named = w.asked.answer
            if flaws and (not named or any(same(f, named) for f in flaws)):
                found.append(ToCheck(character.id, character.name, clan, w.name, named, flaws))
    return found
