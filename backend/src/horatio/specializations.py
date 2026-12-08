"""Specialisations: the areas of an Influence, the people behind Contacts, the
subjects of Lore. Each kind is a category that `specializes` a skill or
background. A specialisation is a trait in it: a catalogue name, or "Custom"
with the text as its detail.

A troupe can set a list of options for a kind; characters playing by that
troupe's rules (home, or the troupe they are built for) choose from it. Its NPCs
do too where the troupe says so (Troupe.npcs_choose_from_lists, #1360); otherwise
staff are offered the list and may also name their own.
"""

import uuid
from dataclasses import dataclass

from fastapi import HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from horatio import audit
from horatio.models import Character, TraitCategory, Troupe, TroupeSpecialization, User
from horatio.rules.checks import dots_limit
from horatio.sheets import rules_for, rules_troupe, sheet_rows

CUSTOM = "Custom"


@dataclass
class Kind:
    category: str
    name: str
    parent_category: str
    parent_name: str
    # Catalogue options, or the troupe's list where it has one.
    options: list[str]
    from_troupe: bool
    # Whether free text ("Custom") is allowed.
    custom: bool
    held: list[tuple[str, str]]  # name, detail
    parent_rating: int
    # How many the character may hold under its rules' checks (a troupe's chart of
    # languages, two a dot with Natural Linguist), and how many held count against
    # that: not those another trait gives. None where no check limits them.
    allowed: int | None = None
    counted: int = 0


def troupe_options(db: Session, troupe_id: uuid.UUID | None) -> dict[str, list[str]]:
    if troupe_id is None:
        return {}
    found: dict[str, list[str]] = {}
    for row in db.scalars(
        select(TroupeSpecialization)
        .where(TroupeSpecialization.troupe_id == troupe_id)
        .order_by(TroupeSpecialization.name)
    ):
        found.setdefault(row.category_key, []).append(row.name)
    return found


def held_to_lists(db: Session, character: Character) -> bool:
    """Whether the troupe's lists bind the character: always a player character's, and
    an NPC's where its troupe says so."""
    if character.kind != "npc":
        return True
    troupe_id = rules_troupe(character)
    troupe = db.get(Troupe, troupe_id) if troupe_id is not None else None
    return troupe is not None and troupe.npcs_choose_from_lists


def kinds(db: Session, character: Character) -> list[Kind]:
    """Every kind of specialisation, with what the character holds and can choose."""
    rules = rules_for(db, character)
    lists = troupe_options(db, rules_troupe(character))
    bound = held_to_lists(db, character)
    rows = sheet_rows(db, character)
    sheet = [r.as_rules_trait() for r in rows]
    # The least any check on a kind allows here. Their conditions are only about
    # what the sheet holds, so they need nothing more (horatio.rules.checks.Context).
    limits: dict[str, int] = {}
    for check in rules.checks():
        limit = dots_limit(check, sheet)
        if limit is not None and limit[0] == check.category:
            limits[check.category] = min(limits.get(check.category, limit[1]), limit[1])
    found: list[Kind] = []
    for category in rules.rule_set.categories.values():
        if not category.specializes:
            continue
        catalogue = sorted(n for (c, n) in rules.rule_set.traits if c == category.key)
        listed = lists.get(category.key)
        parent = next(
            (
                r
                for r in rows
                if r.category.key == category.specializes["category"]
                and r.definition.name == category.specializes["name"]
            ),
            None,
        )
        found.append(
            Kind(
                category=category.key,
                name=category.name,
                parent_category=category.specializes["category"],
                parent_name=category.specializes["name"],
                options=listed if listed is not None else [n for n in catalogue if n != CUSTOM],
                from_troupe=listed is not None,
                custom=(listed is None or not bound) and CUSTOM in catalogue,
                held=[
                    (r.definition.name, r.trait.detail)
                    for r in rows
                    if r.category.key == category.key and r.trait.rating != 0
                ],
                parent_rating=(parent.trait.rating or 0) if parent else 0,
                allowed=limits.get(category.key),
                counted=sum(
                    1
                    for t in sheet
                    if t.category == category.key and t.rating != 0 and not t.granted
                ),
            )
        )
    return found


def check_choice(
    db: Session, character: Character, category: TraitCategory, name: str, detail: str
) -> None:
    """Where the character's troupe lists a kind's options, only those can be taken (by
    an NPC, only where the troupe says so)."""
    if not category.specializes:
        return
    listed = troupe_options(db, rules_troupe(character)).get(category.key)
    if listed is None or not held_to_lists(db, character):
        if name == CUSTOM and not detail.strip():
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, f"Say what the {category.name} is."
            )
        return
    chosen = detail.strip() if name == CUSTOM else name
    if chosen not in listed:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"This troupe's {category.name} are: {', '.join(listed)}.",
        )


def set_npcs_choose(db: Session, user: User, troupe: Troupe, on: bool) -> None:
    """Whether the troupe's NPCs choose from its lists, as its player characters do.
    What they hold already stays."""
    if troupe.npcs_choose_from_lists == on:
        return
    troupe.npcs_choose_from_lists = on
    audit.record(
        db,
        user,
        "house.npc_specializations",
        troupe_id=troupe.id,
        setting="from the troupe's lists" if on else "from the lists or name their own",
    )


def set_troupe_options(
    db: Session, user: User, troupe: Troupe, category_key: str, names: list[str]
) -> list[str]:
    """Replace a troupe's list for one kind; an empty list goes back to the catalogue's."""
    known = {
        c.key
        for c in db.scalars(select(TraitCategory).where(TraitCategory.specializes.is_not(None)))
    }
    if category_key not in known:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such kind of specialisation.")
    cleaned = sorted({n.strip() for n in names if n.strip()})
    db.execute(
        delete(TroupeSpecialization).where(
            TroupeSpecialization.troupe_id == troupe.id,
            TroupeSpecialization.category_key == category_key,
        )
    )
    for name in cleaned:
        db.add(TroupeSpecialization(troupe_id=troupe.id, category_key=category_key, name=name))
    db.flush()
    audit.record(
        db,
        user,
        "troupe.specializations",
        troupe_id=troupe.id,
        kind=category_key.replace("_", " "),
        count=len(cleaned),
    )
    return cleaned
