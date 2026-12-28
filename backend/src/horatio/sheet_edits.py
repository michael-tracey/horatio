"""Telling a player that someone else changed their character's sheet (#1677): staff of
the troupe it is being built for, or the custodian (horatio.permissions.can_change_sheet).

Whoever helps with a sheet makes many changes in a sitting, so a run of them makes one
notice, not one each: while the player's notice about that character and editor is
unread, a further change brings it up again as new, and once it is read, changes within
`GATHER` of it are taken as told. Only in the bell, or by push or Discord for those who
chose that; never by email. What changed, and who changed it, is in the character's log.
"""

from datetime import timedelta

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from horatio import clan_names
from horatio.models import AuditEvent, Character, Notification, Troupe, User
from horatio.notification_choices import chosen, topic_for
from horatio.notifications import notify
from horatio.sheets import rules_troupe

# How long after a notice the same person's further changes are part of it, once read.
GATHER = timedelta(minutes=30)


def tell_player(db: Session, editor: User, character: Character) -> None:
    """Tell the character's player that `editor` changed its sheet, unless they are that
    player or have just been told. Nothing for an NPC."""
    if character.kind != "pc" or character.player_id == editor.id:
        return
    db.flush()
    troupe_id = rules_troupe(character)
    troupe = db.get(Troupe, troupe_id) if troupe_id else None
    said = f"{editor.display_name} (@{editor.handle}) changed {character.name}'s sheet."
    # As `notify` words it.
    shown = clan_names.shown(said, clan_names.troupe_name(troupe))
    told = db.scalar(
        select(Notification)
        .where(
            Notification.user_id == character.player_id,
            Notification.kind == "sheet.changed",
            Notification.character_id == character.id,
            Notification.summary == shown,
            or_(Notification.read_at.is_(None), Notification.created_at > func.now() - GATHER),
        )
        .order_by(Notification.created_at.desc(), Notification.id.desc())
        .limit(1)
    )
    if told is not None:
        if told.read_at is None:
            told.created_at = func.now()
            db.flush()
        return
    player = db.get_one(User, character.player_id)
    if not chosen(player, topic_for("sheet.changed"), "bell") and changed_lately(
        db, editor, character
    ):
        return
    notify(
        db,
        [player.id],
        "sheet.changed",
        said,
        f"/characters/{character.id}",
        troupe_id=troupe_id,
        character_id=character.id,
        email=False,
    )


def changed_lately(db: Session, editor: User, character: Character) -> bool:
    """Whether `editor` had already changed the character within `GATHER`, by its log: for
    a player with no notice to look for, as they turned the bell off for these."""
    return (
        db.scalar(
            select(AuditEvent.id)
            .where(
                AuditEvent.character_id == character.id,
                AuditEvent.actor_id == editor.id,
                AuditEvent.created_at > func.now() - GATHER,
                # Before this change, which is in the log already.
                AuditEvent.created_at < func.now(),
            )
            .limit(1)
        )
        is not None
    )
