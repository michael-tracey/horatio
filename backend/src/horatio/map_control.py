"""Who controls the locations on a troupe's map (#1655), and the quests under way there: for
the staff who keep the troupe's locations, and nobody else (`maps.sees_control`, which the
caller asks first).

Today's is the location's own record; a day gone by's is its history
(horatio.place_history), which horatio.map_past asks for.

**The clan** a controller's mark is coloured by is the one on their sheet, without the
bloodline, as staff see it on the court and the Who's Who. A ghoul has none of its own, nor
has a mortal, someone named in words, or a character with none chosen yet: they are named
with no clan and no colour. It is known from the day the sheet's clan was last set
(`Clan.since`): Horatio keeps no older one, so for a day before that it isn't said, rather
than today's given as that day's. The colour is the troupe's for the clan now, as a clan's
territory has through time.
"""

import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import place_history, troupe_zones
from horatio.models import (
    Character,
    CharacterTrait,
    Location,
    Quest,
    TraitCategory,
    TraitDefinition,
    Troupe,
)
from horatio.rules.npc_kinds import npc_kinds
from horatio.rules.splats import SPLATS
from horatio.territories import family


@dataclass(frozen=True)
class Clan:
    """A vampire's clan, without the bloodline, and the day it is known from."""

    name: str
    since: date


@dataclass(frozen=True)
class Controller:
    person: place_history.Person
    # None for no clan, or for none known on the day.
    clan: str | None


@dataclass(frozen=True)
class Control:
    """Who controls a location: its controller, then whoever shares it."""

    by: tuple[Controller, ...]
    # The day it began; None where that isn't known.
    since: date | None


def clans(db: Session, troupe: Troupe, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, Clan]:
    """The clans of those of the characters who are vampires and have one."""
    wanted = set(ids)
    if not wanted:
        return {}
    rows = db.execute(
        select(
            Character.id,
            Character.splat,
            Character.npc_kind,
            TraitDefinition.name,
            CharacterTrait.updated_at,
        )
        .join(CharacterTrait, CharacterTrait.character_id == Character.id)
        .join(TraitDefinition, CharacterTrait.trait_definition_id == TraitDefinition.id)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(Character.id.in_(wanted), TraitCategory.key == "clan")
    )
    found: dict[uuid.UUID, Clan] = {}
    for who, splat, npc_kind, name, changed in rows:
        kind = npc_kinds().get(npc_kind) if npc_kind else None
        if SPLATS[splat].has_domitor or (kind is not None and not kind.vampiric):
            continue
        found[who] = Clan(family(name), troupe_zones.rule_day(troupe, changed))
    return found


def control(
    state: place_history.State,
    since: date | None,
    known: Mapping[uuid.UUID, Clan],
    day: date | None = None,
) -> Control:
    """The state of a location's control, with each controller's clan as it was known on
    the `day`; None for today."""

    def clan(person: place_history.Person) -> str | None:
        its = known.get(person.id) if person.id else None
        return its.name if its and (day is None or its.since <= day) else None

    return Control(tuple(Controller(p, clan(p)) for p in state.people), since)


def now(db: Session, troupe: Troupe, locations: Sequence[Location]) -> dict[uuid.UUID, Control]:
    """Who controls each of the locations today, or did as it ended; those nobody controls
    are left out."""
    held = place_history.controlled(db, locations)
    known = clans(db, troupe, (p.id for state, _ in held.values() for p in state.people if p.id))
    return {i: control(state, since, known) for i, (state, since) in held.items()}


def under_way(
    db: Session, troupe: Troupe, locations: Sequence[Location]
) -> dict[uuid.UUID, list[Quest]]:
    """The quests under way at each of the locations, the oldest first: not one still being
    built, and none while the troupe's quests are off."""
    found: dict[uuid.UUID, list[Quest]] = {}
    if not troupe.quests_enabled or not locations:
        return found
    for quest in db.scalars(
        select(Quest)
        .where(
            Quest.troupe_id == troupe.id,
            Quest.status == "active",
            Quest.location_id.in_([loc.id for loc in locations]),
        )
        .order_by(Quest.created_at, Quest.id)
    ):
        if quest.location_id is not None:
            found.setdefault(quest.location_id, []).append(quest)
    return found
