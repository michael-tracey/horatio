"""Between characters (#1473): every way a troupe's characters reach each other, set
under Settings › Between characters. Private conversations on Discord
(horatio.conversations) and letters in Horatio (horatio.letters) are each turned on
apart, so a troupe uses either or both.

What they share is one list of players stopped: a player stopped from asking for
conversations is stopped from sending letters too. It is kept on the troupe
(`Troupe.contact_stopped`, by user id: the reason, who stopped them and when), so it
works without Discord. The reason is for staff alone; the player is told only that
the storytellers have turned it off for them. Unlike the settings, the list is never
carried by the troupe-settings export."""

import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from horatio import audit
from horatio.models import Troupe, User


def now() -> datetime:
    """The current time; tests replace this."""
    return datetime.now(UTC)


def stopped_of(troupe: Troupe) -> dict[str, Any]:
    """The players stopped, by user id (as a string)."""
    return dict(troupe.contact_stopped or {})


def is_stopped(troupe: Troupe, user: User | uuid.UUID) -> bool:
    user_id = user if isinstance(user, uuid.UUID) else user.id
    return str(user_id) in stopped_of(troupe)


def stopped_words(troupe: Troupe) -> str:
    """What a stopped player is told."""
    return (
        f"{troupe.name}'s storytellers have turned asking for conversations and sending"
        " letters off for you."
    )


def stop(db: Session, actor: User, troupe: Troupe, player: User, reason: str) -> None:
    """Stop one player from asking for conversations and from sending letters, with a
    reason only staff see. Others can still include their characters; conversations
    they're in, and letters already sent, are untouched."""
    found = stopped_of(troupe)
    found[str(player.id)] = {
        "reason": reason.strip(),
        "by": str(actor.id),
        "at": now().isoformat(),
    }
    troupe.contact_stopped = found
    audit.record(
        db,
        actor,
        "troupe.contact_stopped",
        troupe_id=troupe.id,
        player=player.display_name,
        reason=reason.strip() or "No reason given.",
    )


def allow(db: Session, actor: User, troupe: Troupe, player: User) -> None:
    """Let a stopped player ask and write again."""
    found = stopped_of(troupe)
    if str(player.id) not in found:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That player isn't stopped.")
    del found[str(player.id)]
    troupe.contact_stopped = found
    audit.record(
        db, actor, "troupe.contact_allowed", troupe_id=troupe.id, player=player.display_name
    )
