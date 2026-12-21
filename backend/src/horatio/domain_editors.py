"""Domain editors (#1542): characters staff let edit a domain on the map.

A domain is a domain claim held by a sect, a character or someone named (#1543); the
Authority over it assigns its feeding territories by proclamation (Vol. 2 p. 305).
For each domain, the troupe's running staff choose characters, PCs or NPCs, who may
edit it, each at a level:

- **feeding**: the feeding territories inside the domain's border: draw new ones, move
  their shapes, assign them to a clan, a character or the Rack, and revoke them;
- **borders**: all that, and the border itself, whose points they move, add and take
  out. A border that would leave a territory outside is refused (horatio.maps).

No grant is today's way: staff keep the domain. The choice is per character, not per
title, so a Prince and a Baron on the same map each edit their own domain and no other.
A PC's player edits it; an NPC's, those it is assigned to (horatio.npc_assignments).
Staff make every such edit themselves, in every domain.

An editor sees no more of the map than a player does (horatio.maps.seen), but for the
domain they edit, shown to them while it holds though it is secret. Each change they
make is in the troupe's log, and staff are told in the bell, gathered while the editor
works (`tell_staff`).

**When a grant ends.** Staff remove it, which takes the tools away and leaves what the
editor recorded as it is. A character who leaves play loses its grants: retired, at
Final Death or otherwise, or out of the troupe. Those grants are kept, ended, so staff
see on the domain's panel that they ended and why. Access is asked again on every
request as a backstop: a character no longer in play, or a claim that has ended, gives
no tools.
"""

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from horatio import audit
from horatio.models import (
    Character,
    DomainEditor,
    Map,
    MapArea,
    Notification,
    Troupe,
    User,
)
from horatio.sheets import unprocessable

Level = Literal["feeding", "borders"]
LEVELS: tuple[Level, ...] = ("feeding", "borders")
LEVEL_WORDS: dict[str, str] = {
    "feeding": "feeding grounds",
    "borders": "borders and feeding grounds",
}
# The kind of staff's notice of an editor's changes, gathered (`tell_staff`).
EDITED = "map.domain_edited"
# How long after a change the editor's next one still joins staff's unread notice.
GATHER = timedelta(minutes=30)
# The most changes one notice names; past these it says there are more.
NAMED = 6
MORE = "and more"


def rank(level: str | None) -> int:
    """How much a level allows: none, feeding grounds, borders too."""
    return LEVELS.index(level) + 1 if level in LEVELS else 0  # type: ignore[arg-type]


def is_domain(area: MapArea) -> bool:
    """A domain: a domain claim held by someone, not land declared unclaimed."""
    return area.kind == "claim" and area.claimant not in (None, "unclaimed")


def link(troupe: Troupe, the_map: Map) -> str:
    return f"/troupes/{troupe.id}/map?map={the_map.id}"


# --- who edits --------------------------------------------------------------------------


def acting_for(db: Session, user: User, troupe: Troupe) -> set[uuid.UUID]:
    """The characters `user` edits a domain for: their own active PCs, and the troupe's
    NPCs assigned to them that they still hold."""
    from horatio import npc_assignments  # imports horatio.notifications

    own = db.scalars(
        select(Character.id).where(
            Character.kind == "pc", Character.player_id == user.id, Character.status == "active"
        )
    )
    return set(own) | npc_assignments.held_in(db, user, troupe)


def in_play(db: Session, troupe: Troupe, character: Character) -> bool:
    """Not retired, and one of the troupe's NPCs or playing in it now."""
    from horatio import maps  # imports this module

    return character.status == "active" and maps.in_troupe(db, troupe, character.id)


@dataclass(frozen=True)
class Held:
    """A grant someone holds now: the domain, and the character they edit it for."""

    grant: DomainEditor
    domain: MapArea
    character: Character


def held(db: Session, user: User, troupe: Troupe) -> list[Held]:
    """The grants `user` holds now on the troupe's maps, for the characters they act
    for: those not ended, for a character still in play, on a domain that holds today."""
    from horatio import maps, troupe_zones  # maps imports this module

    characters = acting_for(db, user, troupe)
    if not characters:
        return []
    today = troupe_zones.rule_day(troupe)
    found = db.execute(
        select(DomainEditor, MapArea, Character)
        .join(MapArea, MapArea.id == DomainEditor.domain_id)
        .join(Map, Map.id == MapArea.map_id)
        .join(Character, Character.id == DomainEditor.character_id)
        .where(
            Map.troupe_id == troupe.id,
            DomainEditor.character_id.in_(characters),
            DomainEditor.ended_at.is_(None),
        )
        .order_by(Character.name, MapArea.name, DomainEditor.id)
    ).all()
    return [
        Held(g, d, c)
        for g, d, c in found
        if is_domain(d) and maps.current(d, today) and in_play(db, troupe, c)
    ]


def levels(found: Iterable[Held]) -> dict[uuid.UUID, Level]:
    """Each domain's highest level among the grants."""
    best: dict[uuid.UUID, Level] = {}
    for h in found:
        level: Level = "borders" if h.grant.level == "borders" else "feeding"
        if rank(level) > rank(best.get(h.domain.id)):
            best[h.domain.id] = level
    return best


def editors_of(db: Session, domain: MapArea) -> list[tuple[DomainEditor, Character]]:
    """Everyone staff let edit the domain, ended grants among them, by name."""
    return [
        (g, c)
        for g, c in db.execute(
            select(DomainEditor, Character)
            .join(Character, Character.id == DomainEditor.character_id)
            .where(DomainEditor.domain_id == domain.id)
            .order_by(DomainEditor.ended_at.is_not(None), Character.name, DomainEditor.id)
        )
    ]


# --- staff choose them ------------------------------------------------------------------


def domain_words(db: Session, domain: MapArea) -> str:
    """A domain by its name, or by who claims it."""
    from horatio import maps  # imports this module

    return domain.name or maps.claimant_words(db, domain)


def grant(
    db: Session,
    user: User,
    troupe: Troupe,
    the_map: Map,
    domain: MapArea,
    character_id: uuid.UUID,
    level: str,
) -> DomainEditor:
    """Let the character edit the domain at `level`, or change the level it has. One
    whose grant ended has it again."""
    if level not in LEVELS:
        raise unprocessable("A domain editor edits its feeding grounds, or its borders too.")
    if not is_domain(domain):
        raise unprocessable("Only a domain claimed by someone has editors.")
    character = db.get(Character, character_id)
    if character is None or not in_play(db, troupe, character):
        raise unprocessable("The editor is one of the troupe's characters in play.")
    found = db.scalar(
        select(DomainEditor).where(
            DomainEditor.domain_id == domain.id, DomainEditor.character_id == character_id
        )
    )
    if found is not None and found.ended_at is None and found.level == level:
        return found
    action = "map.editor_granted" if found is None or found.ended_at else "map.editor_changed"
    if found is None:
        found = DomainEditor(domain_id=domain.id, character_id=character_id, level=level)
        db.add(found)
    found.level, found.granted_by = level, user.id
    found.ended_at, found.ended_why = None, ""
    db.flush()
    audit.record(
        db,
        user,
        action,
        troupe_id=troupe.id,
        character_id=character.id,
        map=the_map.name,
        domain=domain_words(db, domain),
        character=character.name,
        level=LEVEL_WORDS[level],
    )
    return found


def remove(
    db: Session, user: User, troupe: Troupe, the_map: Map, domain: MapArea, character_id: uuid.UUID
) -> None:
    """Take the tools away. What the editor recorded stays as it is."""
    found = db.scalar(
        select(DomainEditor).where(
            DomainEditor.domain_id == domain.id, DomainEditor.character_id == character_id
        )
    )
    if found is None:
        return
    character = db.get_one(Character, character_id)
    audit.record(
        db,
        user,
        "map.editor_removed",
        troupe_id=troupe.id,
        character_id=character.id,
        map=the_map.name,
        domain=domain_words(db, domain),
        character=character.name,
    )
    db.delete(found)
    db.flush()


# --- leaving play -----------------------------------------------------------------------


def character_left(
    db: Session,
    actor: User | None,
    character: Character,
    why: str,
    troupe: Troupe | None = None,
) -> None:
    """The character left play, retired or out of `troupe`: its grants end there (in
    every troupe, if none is given), kept so staff see that they did. Staff are told."""
    from horatio import notifications  # imports much of Horatio

    query = (
        select(DomainEditor, MapArea, Map)
        .join(MapArea, MapArea.id == DomainEditor.domain_id)
        .join(Map, Map.id == MapArea.map_id)
        .where(DomainEditor.character_id == character.id, DomainEditor.ended_at.is_(None))
    )
    if troupe is not None:
        query = query.where(Map.troupe_id == troupe.id)
    for found, domain, the_map in db.execute(query).all():
        found.ended_at, found.ended_why = datetime.now(UTC), why
        db.flush()
        where = db.get_one(Troupe, the_map.troupe_id)
        words = domain_words(db, domain)
        audit.record(
            db,
            actor,
            "map.editor_ended",
            troupe_id=where.id,
            character_id=character.id,
            map=the_map.name,
            domain=words,
            character=character.name,
            why=why,
        )
        from horatio.permissions import TroupeAction

        staff = notifications.staff_for(db, where, TroupeAction.MANAGE_MAPS)
        notifications.notify(
            db,
            [s for s in staff if actor is None or s != actor.id],
            "map.editor_ended",
            f"{character.name} no longer edits {words} on the map {the_map.name}: {why}.",
            link(where, the_map),
            troupe_id=where.id,
            character_id=character.id,
        )


# --- telling staff ----------------------------------------------------------------------


def opening(character: Character, domain_name: str, the_map: Map) -> str:
    return f"{character.name} changed {domain_name} on the map {the_map.name}: "


def tell_staff(
    db: Session,
    user: User,
    troupe: Troupe,
    the_map: Map,
    domain: MapArea,
    character: Character,
    change: str,
) -> None:
    """Tell the troupe's running staff, but `user`, of a change an editor made: in the
    unread notice about the same domain from the last few minutes if they have one,
    else in a new one. A border dragged point by point makes one notice, not twenty."""
    from horatio import notifications  # imports much of Horatio
    from horatio.permissions import TroupeAction

    staff = [
        s for s in notifications.staff_for(db, troupe, TroupeAction.MANAGE_MAPS) if s != user.id
    ]
    if not staff:
        return
    start = opening(character, domain_words(db, domain), the_map)
    gathering = {
        n.user_id: n
        for n in db.scalars(
            select(Notification)
            .where(
                Notification.user_id.in_(staff),
                Notification.kind == EDITED,
                Notification.troupe_id == troupe.id,
                Notification.read_at.is_(None),
                Notification.created_at > func.now() - GATHER,
                Notification.summary.startswith(start, autoescape=True),
            )
            .order_by(Notification.created_at, Notification.id)
        )
    }
    for notice in gathering.values():
        parts = notice.summary.removeprefix(start).removesuffix(".").split("; ")
        more = parts[-1] == MORE
        found = parts[:-1] if more else parts
        if change not in found:
            if len(found) < NAMED:
                found.append(change)
            else:
                more = True
        notice.summary = start + "; ".join([*found, *([MORE] if more else [])]) + "."
        notice.created_at = func.now()
    fresh = [s for s in staff if s not in gathering]
    if fresh:
        notifications.notify(
            db,
            fresh,
            "map.domain_edited",
            f"{start}{change}.",
            link(troupe, the_map),
            troupe_id=troupe.id,
            character_id=character.id,
            email=False,
        )
    db.flush()


def edited(
    db: Session,
    user: User,
    troupe: Troupe,
    the_map: Map,
    domain: MapArea,
    found: list[Held],
    change: str,
) -> None:
    """An editor's change to the domain: in the troupe's log, and told to staff. It is
    made for the character with the highest grant on the domain."""
    mine = sorted(
        (h for h in found if h.domain.id == domain.id),
        key=lambda h: (-rank(h.grant.level), h.character.name),
    )
    if not mine:
        return
    character = mine[0].character
    audit.record(
        db,
        user,
        "map.domain_edited",
        troupe_id=troupe.id,
        character_id=character.id,
        map=the_map.name,
        domain=domain_words(db, domain),
        character=character.name,
        change=change,
    )
    tell_staff(db, user, troupe, the_map, domain, character, change)
