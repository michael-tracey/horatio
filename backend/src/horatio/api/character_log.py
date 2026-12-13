"""A character's own log: what was done to it, when and by whom; and its timeline,
the same log back to its creation, grouped by the games it went to (#1358)."""

import json
import uuid
from datetime import datetime
from typing import Annotated

from fastapi import Query
from pydantic import BaseModel
from sqlalchemy import Select, or_, select

from horatio import bonds, boons, in_character, lasting_conditions, npc_copies, timeline
from horatio.api.audit import cursor, older_than
from horatio.api.roster import LogEntry, log_entries
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import AuditEvent, Character, GameAttendance, ScheduledGame, Troupe, User
from horatio.permissions import (
    TroupeAction,
    acting_as_custodian,
    allows,
    troupe_role,
    visible_character,
)

router = APIRouter(prefix="/characters/{character_id}", tags=["log"])

# Recorded once in each of the character's troupes, so that every troupe's log
# has it; here, where the copies would repeat, they read once.
IN_EVERY_TROUPE = {"character.renamed", "character.retired", "character.leaving", "character.moved"}

TIMELINE_PAGE = 100


def seen_troupes(
    db: DbSession,
    user: User,
    character: Character,
    troupe_ids: Select[uuid.UUID | None] | Select[uuid.UUID],
) -> set[uuid.UUID] | None:
    """Of the troupes `troupe_ids` selects, those whose part of the character's history `user` sees:
    None for all of them, as its player and the custodian do; else those troupes
    whose characters they see as staff."""
    players_own = character.kind == "pc" and character.player_id == user.id
    if players_own or acting_as_custodian(user, character=character):
        return None
    return {
        t.id
        for t in db.scalars(select(Troupe).where(Troupe.id.in_(troupe_ids)))
        if allows(troupe_role(db, user, t), TroupeAction.VIEW_MEMBER_CHARACTERS)
    }


def visible_events(db: DbSession, user: User, character: Character) -> Select[AuditEvent, str]:
    """Everything that happened to the character that `user` sees, newest first. Its
    player sees it all but its copy as an NPC (horatio.npc_copies); a troupe's staff
    see the sheet's own history and what happened in their troupe, not in the
    character's other troupes."""
    query = (
        select(AuditEvent, User.display_name)
        .outerjoin(User, AuditEvent.actor_id == User.id)
        .where(
            AuditEvent.character_id == character.id,
            AuditEvent.level != "debug",
            ~bonds.hidden_events(),
            ~boons.hidden_events(),
        )
        .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc())
    )
    players_own = character.kind == "pc" and character.player_id == user.id
    if players_own and not acting_as_custodian(user, character=character):
        # Staff copying it as an NPC is theirs to tell (horatio.npc_copies), who
        # spoke as it while it was an NPC is never told (horatio.in_character), and a
        # hidden condition is running staff's alone (horatio.lasting_conditions).
        query = query.where(
            AuditEvent.action.not_in(
                (
                    npc_copies.COPIED_AS_NPC,
                    *in_character.ACTIONS,
                    *lasting_conditions.HIDDEN_ACTIONS,
                )
            )
        )
    in_log = select(AuditEvent.troupe_id).where(AuditEvent.character_id == character.id)
    mine = seen_troupes(db, user, character, in_log)
    if mine is not None:
        query = query.where(or_(AuditEvent.troupe_id.is_(None), AuditEvent.troupe_id.in_(mine)))
    return query


def once(log: list[LogEntry]) -> list[LogEntry]:
    """The entries, an event recorded in each of the character's troupes once."""
    seen: set[tuple[str, datetime, uuid.UUID | None, str]] = set()
    entries: list[LogEntry] = []
    for entry in log:
        key = (entry.action, entry.at, entry.actor_id, json.dumps(entry.data, sort_keys=True))
        if entry.action in IN_EVERY_TROUPE and key in seen:
            continue
        seen.add(key)
        entries.append(entry)
    return entries


@router.get("/log")
def character_log(
    character_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    before: datetime | None = None,
    limit: int = 200,
) -> list[LogEntry]:
    """Everything that happened to the character, newest first: as `visible_events`
    says who sees which of it."""
    character = visible_character(db, user, character_id)
    query = visible_events(db, user, character).limit(min(max(limit, 1), 500))
    if before is not None:
        query = query.where(AuditEvent.created_at < before)
    return once(log_entries(db, query))


class TimelineGame(BaseModel):
    id: uuid.UUID
    troupe_id: uuid.UUID
    troupe_name: str
    starts_at: datetime
    ends_at: datetime
    # Where it was held: a location of the troupe's, or a place staff named.
    venue: str | None


class TimelineChange(BaseModel):
    """A trait's rating or name, or an XP figure, before and after."""

    name: str
    before: str
    after: str
    # What it cost; less than nothing for XP back. None when it says nothing of XP.
    xp: int | None


class TimelineEntry(LogEntry):
    # The game it came after, or None for before the character's first.
    game_id: uuid.UUID | None
    change: TimelineChange | None


class TimelineKind(BaseModel):
    key: timeline.ChangeKind
    label: str


class Timeline(BaseModel):
    entries: list[TimelineEntry]
    # The kinds of change it can be narrowed to, in order.
    kinds: list[TimelineKind]
    # Every game the character went to that the viewer sees, newest first: the
    # headings, and the games to jump to.
    games: list[TimelineGame]
    # When the character was made: where the months to jump to begin.
    created_at: datetime
    # Pass as `before` for the next, older page; None when this is the last.
    next: str | None


@router.get("/timeline")
def character_timeline(
    character_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    kind: Annotated[list[timeline.ChangeKind] | None, Query()] = None,
    game: uuid.UUID | None = None,
    until: datetime | None = None,
    before: str | None = None,
    limit: int = TIMELINE_PAGE,
) -> Timeline:
    """The character's log, as `visible_events` shows it, back to its creation a page
    at a time, each change with the game it came after. `kind` narrows it to kinds
    of change (horatio.timeline.KINDS), any of them. `game` starts it at a game the
    character went to, and `until` at a time: where a jump goes. `before` is the
    `next` of the page before."""
    character = visible_character(db, user, character_id)
    limit = min(max(limit, 1), 500)
    game_troupes = (
        select(ScheduledGame.troupe_id)
        .join(GameAttendance, GameAttendance.game_id == ScheduledGame.id)
        .where(GameAttendance.character_id == character.id)
    )
    games = timeline.games_of(db, character.id, seen_troupes(db, user, character, game_troupes))
    query = visible_events(db, user, character)
    if kind:
        query = query.where(timeline.of_kinds(kind))
    if game is not None:
        until = timeline.until_game(game, games)
    if until is not None:
        query = query.where(AuditEvent.created_at < until)
    if before:
        query = older_than(query, before)
    # One more than the page, to know whether there is another.
    page = log_entries(db, query.limit(limit + 1))
    more = len(page) > limit
    page = page[:limit]
    entries: list[TimelineEntry] = []
    for entry in once(page):
        after = timeline.game_before(entry.at, games)
        change = timeline.change_of(entry.action, entry.data)
        entries.append(
            TimelineEntry(
                **entry.model_dump(),
                game_id=after.id if after else None,
                change=TimelineChange(**vars(change)) if change else None,
            )
        )
    return Timeline(
        entries=entries,
        kinds=[TimelineKind(key=k, label=label) for k, (label, _) in timeline.KINDS.items()],
        games=[
            TimelineGame(
                id=g.id,
                troupe_id=g.troupe_id,
                troupe_name=g.troupe_name,
                starts_at=g.starts_at,
                ends_at=g.ends_at,
                venue=g.venue,
            )
            for g in games
        ],
        created_at=character.created_at,
        next=cursor(page[-1]) if more else None,
    )
