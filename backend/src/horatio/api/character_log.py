"""A character's own log: what was done to it, when and by whom."""

import json
import uuid
from datetime import datetime

from fastapi import APIRouter
from sqlalchemy import or_, select

from horatio import bonds, in_character, lasting_conditions, npc_copies
from horatio.api.roster import LogEntry, log_entries
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import AuditEvent, Troupe, User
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


@router.get("/log")
def character_log(
    character_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    before: datetime | None = None,
    limit: int = 200,
) -> list[LogEntry]:
    """Everything that happened to the character, newest first. Its player sees it
    all but its copy as an NPC (horatio.npc_copies); a troupe's staff see the sheet's
    own history and what happened in their troupe, not in the character's other
    troupes."""
    character = visible_character(db, user, character_id)
    query = (
        select(AuditEvent, User.display_name)
        .outerjoin(User, AuditEvent.actor_id == User.id)
        .where(
            AuditEvent.character_id == character.id,
            AuditEvent.level != "debug",
            ~bonds.hidden_events(),
        )
        .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc())
        .limit(min(max(limit, 1), 500))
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
    if not (players_own or acting_as_custodian(user, character=character)):
        troupe_ids = set(
            db.scalars(select(AuditEvent.troupe_id).where(AuditEvent.character_id == character.id))
        ) - {None}
        mine = [
            t.id
            for t in db.scalars(select(Troupe).where(Troupe.id.in_(troupe_ids)))
            if allows(troupe_role(db, user, t), TroupeAction.VIEW_MEMBER_CHARACTERS)
        ]
        query = query.where(or_(AuditEvent.troupe_id.is_(None), AuditEvent.troupe_id.in_(mine)))
    if before is not None:
        query = query.where(AuditEvent.created_at < before)
    seen: set[tuple[str, datetime, uuid.UUID | None, str]] = set()
    entries: list[LogEntry] = []
    for entry in log_entries(db, query):
        key = (entry.action, entry.at, entry.actor_id, json.dumps(entry.data, sort_keys=True))
        if entry.action in IN_EVERY_TROUPE and key in seen:
            continue
        seen.add(key)
        entries.append(entry)
    return entries
