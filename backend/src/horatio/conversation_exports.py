"""Every closed conversation of a troupe, as a .zip for its staff (#1466): each history
as Markdown, with its pictures beside it. Conversations are not in character exports
(#567): a conversation is shared, and one player's file shouldn't carry the others'
words.

The .zip is built in a temporary file on disk, a part at a time, never in memory, and
refused with a clear message when the disk hasn't room for it. A small one is made
while its asker waits; a large one by the worker's slow round, which keeps it where
the histories are and tells its asker through the bell when it's ready. Kept a week.
Asking for one is in the troupe's log.
"""

import shutil
import tempfile
import zipfile
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, conversation_history, conversation_reading, conversations
from horatio.buckets import Storage, StorageError, put_checked
from horatio.conversation_storage import NOT_SET_UP, storage
from horatio.db import waiting
from horatio.models import Conversation, ConversationClosing, ConversationExport, Troupe, User
from horatio.notifications import notify

# Histories larger than this together are made by the worker, not while staff wait.
LARGE = 25 * 1024 * 1024
# What the server's disk keeps free besides the .zip being made.
RESERVE = 200 * 1024 * 1024
KEEP = timedelta(days=7)
QUEUED, READY, FAILED = "queued", "ready", "failed"


def histories(db: Session, troupe_id: object) -> list[ConversationClosing]:
    """Every history of the troupe's conversations, by channel, oldest first."""
    return list(
        db.scalars(
            select(ConversationClosing)
            .where(ConversationClosing.troupe_id == troupe_id)
            .order_by(
                ConversationClosing.channel_name,
                ConversationClosing.closed_at,
                ConversationClosing.id,
            )
        )
    )


def size_of(found: list[ConversationClosing]) -> int:
    return sum(c.size for c in found)


def room_for(size: int) -> bool:
    """Whether the disk has room to make a .zip of histories this size: Markdown is
    larger than the parts it comes from, and the .zip compresses it again."""
    free = shutil.disk_usage(tempfile.gettempdir()).free
    return free >= 2 * size + RESERVE


def no_room() -> HTTPException:
    return HTTPException(
        status.HTTP_507_INSUFFICIENT_STORAGE,
        "Horatio's server hasn't room on its disk to make this .zip now. Try again later,"
        " or ask the site's custodian.",
    )


def folder_in_zip(closing: ConversationClosing) -> str:
    # A name chosen in Horatio (#1510) may have a slash in it.
    name = closing.channel_name.replace("/", "-")
    return f"{name}/{closing.closed_at:%Y-%m-%d}-{closing.id.hex[:8]}/"


def write_zip(store: Storage, troupe: Troupe, found: list[ConversationClosing], out: Path) -> None:
    """Write the .zip to `out`, a history and a picture at a time. Raises
    StorageError, OSError."""
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as made:
        for closing in found:
            folder = folder_in_zip(closing)
            with made.open(f"{folder}history.md", "w", force_zip64=True) as f:
                # For the troupe's staff, who read what they hid (#1510).
                for chunk in conversation_reading.markdown(
                    store, troupe.name, [closing], lambda _, name: f"pictures/{name}", staff=True
                ):
                    f.write(chunk.encode())
            for key in store.keys(f"{closing.path}pictures/"):
                name = key.rsplit("/", 1)[1]
                stamp = closing.closed_at.timetuple()[:6]
                info = zipfile.ZipInfo(f"{folder}pictures/{name}", stamp)
                info.compress_type = zipfile.ZIP_STORED
                with made.open(info, "w", force_zip64=True) as f:
                    for chunk in store.stream(key):
                        f.write(chunk)


def zip_name(troupe: Troupe, at: datetime) -> str:
    slug = "".join(c if c.isalnum() else "-" for c in troupe.name).strip("-") or "troupe"
    return f"{slug}-conversations-{at:%Y-%m-%d}.zip"


def make_now(db: Session, actor: User, find: Callable[[], Troupe]) -> Path:
    """A small .zip made while staff wait, in a temporary file the caller removes.
    `find` gives the troupe, and raises if `actor` isn't its staff: it is asked again once
    the .zip is made, as no connection is held meanwhile (horatio.db.waiting). Raises
    HTTPException when it is large (the worker makes those), when there's no room, or
    nowhere histories are kept."""
    troupe = find()
    store = storage()
    if store is None:
        raise conversations.conflict(NOT_SET_UP)
    found = histories(db, troupe.id)
    if not found:
        raise conversations.conflict(f"{troupe.name} has no closed conversations with a history.")
    size = size_of(found)
    if size > LARGE:
        raise conversations.conflict(
            "That's a large .zip: ask Horatio to make it, and it tells you when it's ready."
        )
    if not room_for(size):
        raise no_room()
    out = Path(tempfile.mkstemp(prefix="horatio-conversations-", suffix=".zip")[1])
    held = len({c.conversation_id for c in found})
    try:
        with waiting(db):
            write_zip(store, troupe, found, out)
        logged(db, actor, find(), held, "at once")
    except (StorageError, OSError) as error:
        out.unlink(missing_ok=True)
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, f"Horatio couldn't read the histories: {error}"
        ) from None
    except BaseException:
        out.unlink(missing_ok=True)
        raise
    return out


def logged(db: Session, actor: User, troupe: Troupe, count: int, how: str) -> None:
    """The .zip in the troupe's log, with how many conversations it holds."""
    audit.record(
        db,
        actor,
        "conversation.histories_exported",
        troupe_id=troupe.id,
        count=count,
        how=how,
    )


def ask(db: Session, actor: User, troupe: Troupe) -> ConversationExport:
    """Ask the worker to make the .zip. One already queued for this person is it."""
    if storage() is None:
        raise conversations.conflict(NOT_SET_UP)
    found = histories(db, troupe.id)
    if not found:
        raise conversations.conflict(f"{troupe.name} has no closed conversations with a history.")
    if not room_for(size_of(found)):
        raise no_room()
    waiting = db.scalar(
        select(ConversationExport).where(
            ConversationExport.troupe_id == troupe.id,
            ConversationExport.asked_by_id == actor.id,
            ConversationExport.state == QUEUED,
        )
    )
    if waiting is not None:
        return waiting
    made = ConversationExport(troupe_id=troupe.id, asked_by_id=actor.id, state=QUEUED)
    db.add(made)
    db.flush()
    held = len({c.conversation_id for c in found})
    logged(db, actor, troupe, held, "made by Horatio, to download when it's ready")
    return made


def export_key(troupe_id: object, export_id: object) -> str:
    return f"{conversation_history.ROOT}/{troupe_id}/exports/{export_id}.zip"


def of_troupe(db: Session, troupe_id: object, user: User) -> list[ConversationExport]:
    """The .zip files a person asked for in the troupe, newest first."""
    return list(
        db.scalars(
            select(ConversationExport)
            .where(
                ConversationExport.troupe_id == troupe_id,
                ConversationExport.asked_by_id == user.id,
            )
            .order_by(ConversationExport.created_at.desc(), ConversationExport.id.desc())
        )
    )


def build_due(db: Session, at: datetime | None = None) -> int:
    """Make the .zip files asked for, one at a time, and delete those kept a week.
    Returns how many were made."""
    at = at or conversations.now()
    store = storage()
    made = 0
    for old in db.scalars(
        select(ConversationExport).where(
            ConversationExport.state.in_((READY, FAILED)), ConversationExport.created_at < at - KEEP
        )
    ):
        if old.path and store is not None:
            try:
                store.delete(old.path)
            except StorageError:
                continue
        db.delete(old)
    db.commit()
    if store is None:
        return 0
    for export_id in list(
        db.scalars(
            select(ConversationExport.id)
            .where(ConversationExport.state == QUEUED)
            .order_by(ConversationExport.created_at, ConversationExport.id)
        )
    ):
        export = db.scalar(
            select(ConversationExport)
            .where(ConversationExport.id == export_id, ConversationExport.state == QUEUED)
            .with_for_update(skip_locked=True)
        )
        if export is None:
            db.commit()
            continue
        build_one(db, store, export, at)
        db.commit()
        made += 1
    return made


def build_one(db: Session, store: Storage, export: ConversationExport, at: datetime) -> None:
    troupe = db.get_one(Troupe, export.troupe_id)
    found = histories(db, troupe.id)
    if not room_for(size_of(found)):
        export.state = FAILED
        export.note = "Horatio's server hadn't room on its disk to make it."
        bell(
            db,
            export,
            troupe,
            f"Horatio couldn't make the .zip of {troupe.name}'s conversations: its server"
            " hadn't room on its disk. Try again later.",
        )
        return
    out = Path(tempfile.mkstemp(prefix="horatio-conversations-", suffix=".zip")[1])
    try:
        write_zip(store, troupe, found, out)
        key = export_key(troupe.id, export.id)
        stored = put_checked(store, key, out, "application/zip")
    except (StorageError, OSError) as error:
        export.state = FAILED
        export.note = f"Horatio couldn't make it: {error}"
        bell(
            db,
            export,
            troupe,
            f"Horatio couldn't make the .zip of {troupe.name}'s conversations. Try again later.",
        )
        return
    finally:
        out.unlink(missing_ok=True)
    export.state = READY
    export.path = key
    export.size = stored.size
    export.ready_at = at
    bell(
        db,
        export,
        troupe,
        f"The .zip of {troupe.name}'s closed conversations you asked for is ready to download,"
        " for a week.",
    )


def bell(db: Session, export: ConversationExport, troupe: Troupe, text: str) -> None:
    notify(
        db,
        [export.asked_by_id],
        "conversation.export_ready",
        text,
        f"/troupes/{troupe.id}/conversations",
        troupe_id=troupe.id,
    )


def build_due_now() -> int:
    """`build_due` in a session of its own, for the worker's slow round."""
    from horatio.db import get_sessionmaker

    with get_sessionmaker()() as db:
        return build_due(db)


def closed_in(db: Session, troupe_id: object) -> list[Conversation]:
    """The troupe's closed conversations, the latest closed first."""
    return list(
        db.scalars(
            select(Conversation)
            .where(Conversation.troupe_id == troupe_id, Conversation.state == conversations.CLOSED)
            .order_by(Conversation.closed_at.desc().nulls_last(), Conversation.id)
        )
    )
