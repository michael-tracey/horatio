"""Archiving an NPC (#1457): troupe housekeeping, outside the story.

Its troupe's running staff archive an NPC they no longer need to see, and unarchive it
whenever they like. Nothing in play changes: its boons, titles, bonds, locations, sire
and domitor links all stay, and its page and sheet stay readable, and editable. It is
only left out of what offers or lists the troupe's characters: the troupe's list of
NPCs, its Play tab, search, and every picker that names a character, each unless asked
to show archived ones. `shown` is the one condition they all use. Retiring stays the
in-story exit, and can't be undone.

An NPC assigned to a narrator or a player (horatio.npc_assignments) is archived only
once the assignment ends, as archiving would hide it from their list.
"""

from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, true
from sqlalchemy.orm import Session

from horatio import audit
from horatio.models import Character, User


def shown(archived: bool = False, character: Any = Character) -> ColumnElement[bool]:
    """The condition on `character` (Character, or an alias of it) for a list, search or
    picker: an archived NPC only when `archived` asks for them too. A PC is never
    archived."""
    return true() if archived else character.archived_at.is_(None)


def marked(db: Session, user: User, character: Character | None) -> bool:
    """Whether a link to `character` says "(archived)" to `user`: an archived NPC, for
    those who see the NPC itself, its troupe's running staff. Players never learn of
    staff's housekeeping."""
    if character is None or character.archived_at is None:
        return False
    from horatio.permissions import can_view_character

    return can_view_character(db, user, character)


def archive(db: Session, actor: User, npc: Character) -> None:
    """Archive the NPC, in its log and its troupe's. Callers check that `actor` may
    (TroupeAction.MANAGE_NPCS)."""
    if npc.kind != "npc":
        raise HTTPException(status.HTTP_409_CONFLICT, "Only an NPC can be archived.")
    if npc.archived_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{npc.name} is already archived.")
    from horatio import npc_assignments  # imports horatio.notifications

    held = npc_assignments.rows(db, character_id=npc.id)
    if held:
        people = sorted(
            (db.get_one(User, row.user_id) for row in held),
            key=lambda u: (u.display_name.lower(), u.handle),
        )
        names = [f"{u.display_name} (@{u.handle})" for u in people]
        listed = names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"{npc.name} is assigned to {listed}. Take it back first: archiving it would"
            " hide it from their list.",
        )
    npc.archived_at = datetime.now(UTC)
    npc.archived_by = actor.id
    audit.record(db, actor, "npc.archived", troupe_id=npc.owner_troupe_id, character_id=npc.id)
    db.flush()


def unarchive(db: Session, actor: User, npc: Character) -> None:
    """Put the NPC back in its troupe's lists, in its log and its troupe's."""
    if npc.kind != "npc":
        raise HTTPException(status.HTTP_409_CONFLICT, "Only an NPC can be archived.")
    if npc.archived_at is None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{npc.name} isn't archived.")
    npc.archived_at = None
    npc.archived_by = None
    audit.record(db, actor, "npc.unarchived", troupe_id=npc.owner_troupe_id, character_id=npc.id)
    db.flush()
