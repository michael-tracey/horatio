"""A character's timeline (#1358): its log back to its creation, a page at a time,
grouped by the games it went to and narrowed to kinds of change.

The log itself, and who sees which of it, is horatio.api.character_log's; this is
what the timeline adds: the kinds of change, which game each change came after, and
a trait's or XP's value before and after, read from what its event already holds."""

import uuid
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import ColumnElement, false, func, not_, or_, select
from sqlalchemy.orm import Session

from horatio.checkin import ATTENDED
from horatio.models import AuditEvent, GameAttendance, Location, ScheduledGame, Troupe


class ChangeKind(StrEnum):
    """A kind of change the timeline can be narrowed to."""

    XP = "xp"
    SHEET = "sheet"
    APPROVALS = "approvals"
    EQUIPMENT = "equipment"
    STATUS = "status"
    INFLUENCE = "influence"
    BOONS = "boons"
    BONDS = "bonds"
    BACKSTORY = "backstory"
    TROUPES = "troupes"
    DOWNTIMES = "downtimes"
    GAMES = "games"
    OTHER = "other"


# Each kind's label and the actions it takes in, by how they start, in the order the
# filter lists them. A change can be of two kinds (a purchase spends XP and changes
# the sheet). Other is what no kind takes in.
KINDS: dict[ChangeKind, tuple[str, tuple[str, ...]]] = {
    ChangeKind.XP: (
        "XP",
        (
            "xp.",
            "sheet.purchase",
            "sheet.change",
            "sheet.give",
            "sheet.free_change",
            "embrace.step",
            "npc.yorick_xp",
        ),
    ),
    ChangeKind.SHEET: (
        "Traits and sheet",
        (
            "sheet.",
            "creation.",
            "embrace.",
            "retainer.",
            "background.",
            "condition.",
            "character.domitor",
            "character.sire",
            "character.free_changes_ended",
            "npc.yorick_change",
        ),
    ),
    ChangeKind.APPROVALS: ("Requests and approvals", ("approval.", "standing.")),
    ChangeKind.EQUIPMENT: ("Equipment", ("equipment.",)),
    ChangeKind.STATUS: ("Status and titles", ("status.", "title.", "play.status_chosen")),
    ChangeKind.INFLUENCE: ("Influence", ("influence.", "shared_background.")),
    ChangeKind.BOONS: ("Boons", ("boon.",)),
    ChangeKind.BONDS: ("Blood bonds", ("bond.",)),
    ChangeKind.BACKSTORY: ("Backstory", ("backstory.",)),
    ChangeKind.TROUPES: (
        "Troupes",
        ("troupe.", "troupe_request.", "home_troupe.", "character.moved", "character.leaving"),
    ),
    ChangeKind.DOWNTIMES: (
        "Downtimes",
        ("downtime.", "project.", "quest.", "response.", "delivery."),
    ),
    ChangeKind.GAMES: ("At games", ("play.", "scene.")),
    ChangeKind.OTHER: ("Other", ()),
}


def _starts(prefixes: Collection[str]) -> list[ColumnElement[bool]]:
    return [AuditEvent.action.startswith(p, autoescape=True) for p in prefixes]


def of_kinds(kinds: Collection[ChangeKind]) -> ColumnElement[bool]:
    """The events of any of `kinds`."""
    conditions = [c for kind in kinds for c in _starts(KINDS[kind][1])]
    if ChangeKind.OTHER in kinds:
        every = [c for _, prefixes in KINDS.values() for c in _starts(prefixes)]
        conditions.append(not_(or_(*every)))
    return or_(*conditions) if conditions else false()


@dataclass(frozen=True)
class Game:
    """A game the character went to: from when it started, or when the character
    checked in if that was first, its changes count as after it."""

    id: uuid.UUID
    troupe_id: uuid.UUID
    troupe_name: str
    starts_at: datetime
    ends_at: datetime
    venue: str | None
    since: datetime


def games_of(
    db: Session, character_id: uuid.UUID, troupe_ids: Collection[uuid.UUID] | None
) -> list[Game]:
    """The games the character went to (absentee games not among them), newest
    first: in `troupe_ids` alone, unless that is None."""
    query = (
        select(
            ScheduledGame,
            Troupe.name,
            Location.name,
            func.least(ScheduledGame.starts_at, GameAttendance.created_at),
        )
        .join(GameAttendance, GameAttendance.game_id == ScheduledGame.id)
        .join(Troupe, ScheduledGame.troupe_id == Troupe.id)
        .outerjoin(Location, ScheduledGame.location_id == Location.id)
        .where(GameAttendance.character_id == character_id, ATTENDED)
    )
    if troupe_ids is not None:
        query = query.where(ScheduledGame.troupe_id.in_(troupe_ids))
    games = [
        Game(
            id=game.id,
            troupe_id=game.troupe_id,
            troupe_name=troupe,
            starts_at=game.starts_at,
            ends_at=game.ends_at,
            venue=location or game.venue_name or None,
            since=since,
        )
        for game, troupe, location, since in db.execute(query)
    ]
    return sorted(games, key=lambda g: (g.since, g.id), reverse=True)


def game_before(at: datetime, games: Sequence[Game]) -> Game | None:
    """The game a change at `at` came after: the latest the character went to by
    then, or None for a change before its first. `games` newest first."""
    return next((g for g in games if g.since <= at), None)


def until_game(game_id: uuid.UUID, games: Sequence[Game]) -> datetime | None:
    """Where a jump to a game starts the timeline: just before the next game the
    character went to, so the game's own changes come first. None for its latest
    game, which starts at the newest change."""
    for newer, game in zip([None, *games], games, strict=False):
        if game.id == game_id:
            return newer.since if newer else None
    return None


@dataclass(frozen=True)
class Change:
    """A value before and after: a trait's rating or name, or an XP figure. `xp` is
    what it cost, less than nothing for XP back; None when it says nothing of XP."""

    name: str
    before: str
    after: str
    xp: int | None


def _rating(value: Any) -> str:
    return str(value or 0)


def change_of(action: str, data: dict[str, Any]) -> Change | None:
    """The before and after an event holds, for those that hold both: a purchase, a
    free change, a trait changed for another or given by exception, an XP
    correction."""
    try:
        if action == "sheet.purchase":
            name = data["name"] + (f": {data['detail']}" if data.get("detail") else "")
            cost = 0 if data.get("free") else data["cost"]
            return Change(name, _rating(data["from_rating"]), _rating(data["to_rating"]), cost)
        if action == "sheet.free_change":
            refund = data["refund"]
            return Change(
                data["name"], _rating(data["from_rating"]), _rating(data["to_rating"]), -refund
            )
        if action == "sheet.change":
            return Change(data["category"], data["from_name"], data["name"], data["cost"])
        if action == "sheet.give":
            cost = 0 if data.get("free") else data["cost"]
            return Change(data["name"], _rating(data["from_rating"]), _rating(data["rating"]), cost)
        if action == "xp.corrected":
            return Change("XP", str(data["was"]), str(data["now"]), None)
    except (KeyError, TypeError):
        return None
    return None
