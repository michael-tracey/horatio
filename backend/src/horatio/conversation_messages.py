"""Conversations held in Horatio (#1510, horatio.conversations), for troupes that don't
use Discord: the same conversations, with the same rules, whose messages are kept in
Horatio while they are open. Nothing here calls Discord, or needs a Discord account.

**Writing.** Each message is short Markdown (`TEXT_LIMIT`), written as one of the
member characters by its player (or by whoever an NPC is assigned to): a player with
two characters in it picks which one speaks. Pictures can be attached, shrunk as a
history's are and kept where histories are (horatio.conversation_storage), under the
conversation's `open/` folder. There are no threads. A message not sent yet is its
writer's draft (one each in a conversation), which only they see and can still change
or throw away; once sent it is final: never changed or deleted. The troupe's running
staff can hide any message, which then shows as hidden to its members, and show it
again. Staff acting as staff never write.

**Who can write.** The people let in (horatio.conversations.people), while it is open,
not closing and not on hold (#1508, horatio.conversation_holding): `why_not_write`. A
conversation marked to close for being idle can still be written in, which keeps it
open, as on Discord.

**Being told.** A member is told of a new message through the bell, and by push or
email if they chose to be (horatio.notification_choices: `conversation.message`). Once,
until they have read it (`ConversationReader`): not once per message. The page asks
again every few seconds while it is open; there is no live connection.

**Horatio's own messages.** What Horatio says in a Discord channel (a character
leaving, the idle warning) it says here as a message of its own (`say`).

**Idle.** At the worker's slow round, one nobody has written in for the troupe's idle
days is warned and marked to close in a week, as on Discord (`check_idle`).

**Closing.** When it closes (horatio.conversation_closing), its sent messages and their
pictures are written into a history in the same form as a Discord channel's
(horatio.conversation_history), so one reader serves both; then its messages, drafts
and pictures are deleted from Horatio (`close`). Each message's id in the history is
made as a Discord message's is, from when it was sent (`number`).
"""

import contextlib
import json
import secrets
import tempfile
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from horatio import audit, conversation_ending, conversation_history, conversations, pictures
from horatio.buckets import Storage, StorageError, delete_prefix, put_checked, read
from horatio.connectors import discord
from horatio.conversation_storage import NOT_SET_UP, storage
from horatio.db import waiting
from horatio.models import (
    Character,
    Conversation,
    ConversationClosing,
    ConversationMessage,
    ConversationReader,
    Troupe,
    User,
)
from horatio.notifications import notify

# The most characters a message holds, and pictures it has.
TEXT_LIMIT = 2000
MOST_PICTURES = 4
# How Horatio's own messages are signed.
HORATIO_NAME = "Horatio"
# The most messages the page shows at once, before asking for earlier ones.
SHOWN = 200
SHOWN_LIMIT = 5000
NO_PICTURES = "Horatio has nowhere to keep pictures here (HORATIO_CONVERSATIONS_BUCKET isn't set)."


def number_at(at: datetime) -> int:
    """A message's id in the history: made as a Discord message's is, from its time,
    with random low bits so two sent in the same moment differ."""
    return discord.snowflake_at(at) | secrets.randbits(22)


def open_folder(conversation: Conversation) -> str:
    """Where an open conversation's pictures are kept, until it closes."""
    return f"{conversation_history.ROOT}/{conversation.troupe_id}/{conversation.id}/open/"


def picture_key(conversation: Conversation, name: str) -> str:
    return f"{open_folder(conversation)}pictures/{name}"


# --- who may do what -------------------------------------------------------------------------


def writers(db: Session, user: User, conversation: Conversation) -> list[Character]:
    """The characters `user` can write as in it: theirs among its characters now."""
    found = conversations.people(db, conversation).get(user.id, [])
    return sorted(found, key=lambda c: (c.name.casefold(), str(c.id)))


def may_read(db: Session, user: User, conversation: Conversation) -> bool:
    """Its messages while open: the people let in, and the troupe's running staff.
    Those who left it read its history once it closes."""
    if user.id in conversations.players_of(db, conversation):
        return True
    troupe = db.get_one(Troupe, conversation.troupe_id)
    return conversations.running(db, user, troupe)


def hiding(db: Session, user: User, conversation: Conversation) -> bool:
    troupe = db.get_one(Troupe, conversation.troupe_id)
    return conversations.running(db, user, troupe)


def why_not_write(conversation: Conversation, at: datetime | None = None) -> str | None:
    """Why nobody can write in it now, or None when its members can."""
    at = at or conversations.now()
    if not conversations.in_horatio(conversation):
        return "It is held on Discord."
    if conversation.state == conversations.WAITING:
        return "It is waiting for the storytellers to approve it."
    if conversation.state == conversations.ASKING:
        return "It is waiting for its busy characters to join it."
    if conversation.state == conversations.CLOSED:
        return "It is closed: its history is below."
    if conversation.closing_at is not None and conversation.closing_at <= at:
        return "It is closing: Horatio is keeping its history."
    if conversation.held_at is not None:
        # On hold (#1508): its members read it, and write once it is taken off hold.
        return "It is on hold: nobody writes in it until whoever put it on hold takes it off."
    return None


# --- drafts and sending ----------------------------------------------------------------------


def draft_of(db: Session, user: User, conversation: Conversation) -> ConversationMessage | None:
    return db.scalar(
        select(ConversationMessage).where(
            ConversationMessage.conversation_id == conversation.id,
            ConversationMessage.author_id == user.id,
            ConversationMessage.sent_at.is_(None),
        )
    )


def writer_of(
    db: Session, user: User, conversation: Conversation, character_id: uuid.UUID | None
) -> Character:
    """The character `user` writes as: the one asked for, or with none their first.
    Refused when they can't write in it, or not as that character."""
    reason = why_not_write(conversation)
    if reason is not None:
        raise conversations.conflict(reason)
    mine = writers(db, user, conversation)
    if not mine:
        raise conversations.forbidden(
            "Only the players of its characters write in a conversation, as one of them."
        )
    if character_id is None:
        return mine[0]
    found = next((c for c in mine if c.id == character_id), None)
    if found is None:
        raise conversations.forbidden("Write as one of your own characters in it.")
    return found


def save_draft(
    db: Session,
    user: User,
    conversation: Conversation,
    text: str,
    character_id: uuid.UUID | None,
) -> ConversationMessage:
    """Write or change `user`'s draft in it, as one of their characters. Commits
    nothing; raises HTTPException."""
    if len(text) > TEXT_LIMIT:
        raise conversations.unprocessable(
            f"A message is at most {TEXT_LIMIT:,} characters: write more in the next one."
        )
    character = writer_of(db, user, conversation, character_id)
    draft = draft_of(db, user, conversation)
    if draft is None:
        draft = ConversationMessage(
            conversation_id=conversation.id,
            author_id=user.id,
            character_id=character.id,
            character_name=character.name,
            text=text,
            files=[],
        )
        db.add(draft)
    else:
        draft.character_id = character.id
        draft.character_name = character.name
        draft.text = text
    db.flush()
    return draft


def throw_away(db: Session, user: User, conversation: Conversation) -> list[str]:
    """Throw `user`'s draft away. Commits nothing; returns the names of its pictures, to
    forget (`forget_pictures`) once this is committed."""
    draft = draft_of(db, user, conversation)
    if draft is None:
        return []
    names = [str(f["picture"]) for f in draft.files or [] if f.get("picture")]
    db.delete(draft)
    db.flush()
    return names


def forget_pictures(db: Session, conversation: Conversation, names: list[str]) -> None:
    """Delete pictures no message has any more. Commits first, and holds no connection
    while the bucket is asked (horatio.db.waiting)."""
    store = storage()
    if store is None or not names:
        return
    keys = [picture_key(conversation, name) for name in names]
    with waiting(db):
        for key in keys:
            with contextlib.suppress(StorageError, FileNotFoundError):
                store.delete(key)


def add_picture(
    db: Session,
    user: User,
    find: Callable[[], Conversation],
    data: bytes,
    filename: str,
    character_id: uuid.UUID | None = None,
) -> tuple[Conversation, ConversationMessage]:
    """Attach a picture to `user`'s draft (starting one if they have none), shrunk as a
    history's are and kept where histories are. `find` gives the conversation, locked, and
    raises if they may not write in it: it is asked again once the picture is kept, as no
    connection or lock is held meanwhile (horatio.db.waiting). Doesn't commit the draft;
    raises HTTPException."""

    def ready() -> tuple[Conversation, ConversationMessage | None]:
        conversation = find()
        draft = draft_of(db, user, conversation)
        writer_of(db, user, conversation, draft.character_id if draft else character_id)
        if draft is not None and len(draft.files or []) >= MOST_PICTURES:
            raise conversations.unprocessable(
                f"A message has at most {MOST_PICTURES} pictures: send the rest in the next one."
            )
        return conversation, draft

    conversation, _ = ready()
    store = storage()
    if store is None:
        raise conversations.conflict(NO_PICTURES)
    name = f"{secrets.randbits(62)}.webp"
    key = picture_key(conversation, name)
    with waiting(db), tempfile.TemporaryDirectory(prefix="horatio-picture-") as folder:
        path = Path(folder) / name
        try:
            width, height = pictures.write_shrunk(data, path, conversation_history.PICTURE_WIDTH)
        except pictures.PictureError as error:
            raise conversations.unprocessable(str(error)) from None
        try:
            put_checked(store, key, path, "image/webp")
        except StorageError as error:
            raise HTTPException(
                status.HTTP_502_BAD_GATEWAY, f"Horatio couldn't keep the picture: {error}"
            ) from None
    shown = (filename or "picture").strip()[:200] or "picture"
    try:
        conversation, draft = ready()
        if draft is None:
            draft = save_draft(db, user, conversation, "", character_id)
        draft.files = [
            *(draft.files or []),
            {"name": shown, "picture": name, "width": width, "height": height},
        ]
        db.flush()
    except BaseException:
        db.rollback()
        with waiting(db), contextlib.suppress(StorageError, FileNotFoundError):
            store.delete(key)
        raise
    return conversation, draft


def remove_picture(
    db: Session, user: User, conversation: Conversation, name: str
) -> ConversationMessage:
    """Take a picture off `user`'s draft. Commits nothing: forget it (`forget_pictures`)
    once this is committed."""
    draft = draft_of(db, user, conversation)
    if draft is None or not any(f.get("picture") == name for f in draft.files or []):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such picture.")
    draft.files = [f for f in draft.files or [] if f.get("picture") != name]
    db.flush()
    return draft


def send(
    db: Session,
    user: User,
    conversation: Conversation,
    text: str,
    character_id: uuid.UUID | None,
) -> ConversationMessage:
    """Send `user`'s draft, as it now reads: from now on it is final. Its other
    members are told, once until they've read it. Commits nothing; raises
    HTTPException."""
    draft = save_draft(db, user, conversation, text, character_id)
    if not draft.text.strip() and not draft.files:
        raise conversations.unprocessable("Write something first, or attach a picture.")
    at = conversations.now()
    draft.sent_at = at
    draft.number = number_at(at)
    conversation.last_active_at = at
    if conversation.closing_reason == conversations.IDLE:
        from horatio import conversation_closing

        conversation_closing.stays_open(db, conversation, user)
    db.flush()
    read_now(db, user, conversation, at)
    tell(db, conversation, user, draft, at)
    return draft


def reader_of(db: Session, conversation: Conversation, user_id: uuid.UUID) -> ConversationReader:
    found = db.scalar(
        select(ConversationReader).where(
            ConversationReader.conversation_id == conversation.id,
            ConversationReader.user_id == user_id,
        )
    )
    if found is None:
        found = ConversationReader(conversation_id=conversation.id, user_id=user_id)
        db.add(found)
    return found


def tell(
    db: Session,
    conversation: Conversation,
    writer: User,
    message: ConversationMessage,
    at: datetime,
) -> None:
    """Tell its other members of a new message: those not told since they last read
    it."""
    people = conversations.people(db, conversation)
    title = conversations.title_of(db, conversation)
    for user_id, characters in people.items():
        if user_id == writer.id:
            continue
        reader = reader_of(db, conversation, user_id)
        if reader.told_at is not None and (
            reader.read_at is None or reader.read_at < reader.told_at
        ):
            continue
        reader.told_at = at
        notify(
            db,
            [user_id],
            "conversation.message",
            f"{message.character_name} wrote in the private conversation {title}.",
            conversations.page_of(conversation),
            troupe_id=conversation.troupe_id,
            character_id=characters[0].id,
        )
    db.flush()


def read_now(
    db: Session, user: User, conversation: Conversation, at: datetime | None = None
) -> bool:
    """`user` has read it, if they are let in. Returns whether anything changed."""
    if user.id not in conversations.players_of(db, conversation):
        return False
    at = at or conversations.now()
    reader = reader_of(db, conversation, user.id)
    if reader.read_at is not None and not unread(db, user, conversation, reader.read_at):
        return False
    reader.read_at = at
    db.flush()
    return True


def unread(
    db: Session, user: User, conversation: Conversation, since: datetime | None = None
) -> bool:
    """Whether anyone else has written in it since `user` last read it."""
    if since is None:
        reader = db.scalar(
            select(ConversationReader).where(
                ConversationReader.conversation_id == conversation.id,
                ConversationReader.user_id == user.id,
            )
        )
        since = reader.read_at if reader is not None else None
    query = select(func.count()).where(
        ConversationMessage.conversation_id == conversation.id,
        ConversationMessage.sent_at.is_not(None),
        (ConversationMessage.author_id.is_(None)) | (ConversationMessage.author_id != user.id),
    )
    if since is not None:
        query = query.where(ConversationMessage.sent_at > since)
    return bool(db.scalar(query))


# --- reading ---------------------------------------------------------------------------------


def sent(
    db: Session, conversation: Conversation, shown: int = SHOWN
) -> tuple[list[ConversationMessage], bool]:
    """Its latest `shown` sent messages, oldest first, and whether there are earlier
    ones."""
    found = list(
        db.scalars(
            select(ConversationMessage)
            .where(
                ConversationMessage.conversation_id == conversation.id,
                ConversationMessage.sent_at.is_not(None),
            )
            .order_by(ConversationMessage.sent_at.desc(), ConversationMessage.number.desc())
            .limit(shown + 1)
        )
    )
    return list(reversed(found[:shown])), len(found) > shown


def picture_shown(db: Session, user: User, conversation: Conversation, name: str) -> bool:
    """Whether `name` is a picture of a sent message in it (one not hidden, but to
    staff), or of `user`'s draft."""
    query = select(ConversationMessage.id).where(
        ConversationMessage.conversation_id == conversation.id,
        ConversationMessage.files.contains([{"picture": name}]),
        (ConversationMessage.sent_at.is_not(None)) | (ConversationMessage.author_id == user.id),
    )
    if not hiding(db, user, conversation):
        query = query.where(ConversationMessage.hidden_at.is_(None))
    return bool(db.scalar(query.limit(1)))


# --- hiding ----------------------------------------------------------------------------------


def hide(
    db: Session, actor: User, conversation: Conversation, message: ConversationMessage, hidden: bool
) -> None:
    """The troupe's running staff hide a sent message from its members, or show it
    again. Commits nothing."""
    if not hiding(db, actor, conversation):
        raise conversations.forbidden("Only the troupe's staff hide messages.")
    if message.sent_at is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such message.")
    if (message.hidden_at is not None) == hidden:
        return
    message.hidden_at = conversations.now() if hidden else None
    message.hidden_by_id = actor.id if hidden else None
    audit.record(
        db,
        actor,
        "conversation.message_hidden" if hidden else "conversation.message_shown",
        troupe_id=conversation.troupe_id,
        character_id=message.character_id,
        conversation=conversations.title_of(db, conversation),
        writer=message.character_name,
    )


# --- Horatio's own messages ------------------------------------------------------------------


def notice(db: Session, conversation: Conversation, text: str) -> ConversationMessage:
    """Horatio says something in it, sent at once."""
    at = conversations.now()
    message = ConversationMessage(
        conversation_id=conversation.id,
        author_id=None,
        character_id=None,
        character_name=HORATIO_NAME,
        text=text,
        files=[],
        sent_at=at,
        number=number_at(at),
    )
    db.add(message)
    db.flush()
    return message


def day(at: datetime | None) -> str:
    return f"on {at.strftime('%-d %b %Y')}" if at is not None else "soon"


def say(db: Session, conversation: Conversation, kind: str, name: str, why: str | None) -> None:
    """What horatio.conversation_departures (and the idle warning) has Horatio say in a
    Discord channel, said here as a message of Horatio's own."""
    from horatio import conversation_closing, conversation_departures, conversation_holding

    gone = conversation_departures.gone_words(why)
    if kind in (conversation_departures.HELD, conversation_departures.UNHELD):
        text = conversation_holding.words(kind, name)
    elif kind == conversation_departures.CLOSING:
        text = (
            f"{name} has {gone}, so this conversation closes {day(conversation.closing_at)}."
            f" Horatio keeps its history first. If {name} comes back before then, it stays open."
        )
    elif kind == conversation_departures.BACK:
        text = f"{name} is back: this conversation stays open."
    elif kind == conversation_departures.IDLE:
        days = conversation_closing.idle_days(db.get_one(Troupe, conversation.troupe_id))
        text = (
            f"Nobody has written here for {days} days, so this conversation closes"
            f" {day(conversation.closing_at)} unless someone does: any message keeps it open."
            " Horatio keeps its history first."
        )
    elif kind == conversation_departures.MERGED:
        other = (
            db.get(Conversation, conversation.merged_into_id)
            if conversation.merged_into_id
            else None
        )
        where = conversations.title_of(db, other) if other is not None else "another one"
        text = (
            f"{name} has {gone} and has left this conversation. The characters still here"
            f" have another conversation, {where}, so this one closes. Horatio keeps its"
            " history first."
        )
    elif kind == conversation_departures.ASK:
        text = (
            f"{name} has {gone} and has left this conversation. Keep it going, or archive it?"
            " Archived, it closes in 24 hours, and Horatio keeps its history first."
        )
    else:
        return
    notice(db, conversation, text)


# --- idle ------------------------------------------------------------------------------------


def check_idle(db: Session, at: datetime | None = None) -> int:
    """Warn of the conversations held in Horatio nobody has written in for their
    troupe's idle days, and mark them to close in a week. Returns how many; commits."""
    from horatio import conversation_closing

    at = at or conversations.now()
    least = at - timedelta(days=conversation_closing.IDLE_DAYS_LEAST)
    found = list(
        db.scalars(
            select(Conversation)
            .where(
                Conversation.place == conversations.HORATIO,
                Conversation.state == conversations.MADE,
                Conversation.closing_at.is_(None),
                func.coalesce(Conversation.last_active_at, Conversation.made_at) <= least,
            )
            .with_for_update(skip_locked=True)
        )
    )
    warned = 0
    for conversation in found:
        days = conversation_closing.idle_days(db.get_one(Troupe, conversation.troupe_id))
        since = conversation.last_active_at or conversation.made_at or at
        if at - since >= timedelta(days=days):
            conversation_closing.warn(db, conversation, days, at)
            warned += 1
    db.commit()
    return warned


def check_idle_now() -> int:
    """`check_idle` in a session of its own, for the worker's slow round."""
    from horatio.db import get_sessionmaker

    with get_sessionmaker()() as db:
        return check_idle(db)


# --- closing ---------------------------------------------------------------------------------


def record_of(message: ConversationMessage, files: list[dict[str, Any]]) -> dict[str, Any]:
    """A message as its history keeps it: as horatio.conversation_history keeps a
    Discord message, with its words as Markdown and whether staff hid it."""
    by_horatio = message.author_id is None
    assert message.sent_at is not None and message.number is not None
    return {
        "id": str(message.number),
        "at": message.sent_at.isoformat(),
        "edited": None,
        "author": {
            "id": str(message.author_id) if message.author_id else "",
            "name": message.character_name,
            "character": message.character_name,
            "bot": by_horatio,
        },
        "text": message.text,
        "type": 0,
        "pinned": False,
        "reactions": [],
        "files": files,
        "reply_to": None,
        "thread": None,
        "markdown": True,
        "hidden": message.hidden_at is not None,
    }


def gather(
    db: Session, store: Storage, conversation: Conversation, folder: Path
) -> conversation_history.Gathered:
    """Its sent messages and their pictures, gathered on disk as a Discord channel's
    are, for horatio.conversation_history.write: every one, hidden ones too (marked
    so), and every picture. Raises StorageError, with a picture missing too, so
    nothing is removed from Horatio unless all of it is kept."""
    gathered = conversation_history.Gathered(folder)
    (folder / "pictures").mkdir(parents=True, exist_ok=True)
    found = db.scalars(
        select(ConversationMessage)
        .where(
            ConversationMessage.conversation_id == conversation.id,
            ConversationMessage.sent_at.is_not(None),
        )
        .order_by(ConversationMessage.sent_at, ConversationMessage.number)
    )
    with (folder / "channel.jsonl").open("w", encoding="utf-8") as out:
        for message in found:
            files: list[dict[str, Any]] = []
            for file in message.files or []:
                kept: dict[str, Any] = {"name": str(file.get("name") or "picture")}
                name = file.get("picture")
                if name:
                    try:
                        data = read(store, picture_key(conversation, str(name)))
                    except FileNotFoundError:
                        # Every picture is kept, or nothing closes: it waits, saying so.
                        raise StorageError(
                            f"the picture {kept['name']} in {message.character_name}'s message"
                            " is missing from where pictures are kept."
                        ) from None
                    (folder / "pictures" / str(name)).write_bytes(data)
                    gathered.pictures += 1
                    kept |= {
                        "picture": str(name),
                        "width": file.get("width"),
                        "height": file.get("height"),
                    }
                files.append(kept)
            assert message.number is not None
            gathered.seen(message.number, message.author_id is None)
            out.write(json.dumps(record_of(message, files), ensure_ascii=False) + "\n")
            gathered.channel_messages += 1
    return gathered


def close(db: Session, conversation: Conversation, at: datetime) -> bool:
    """Close a conversation held in Horatio whose time has come, claimed and locked by
    horatio.conversation_closing: write its whole history (every message, hidden ones
    too, and every picture), each file checked once written, and only then delete its
    messages and pictures from Horatio. If anything fails, nothing is deleted, the page
    says why, and it is tried again an hour later. Returns whether it closed; commits."""
    from horatio import conversation_closing

    store = storage()
    if store is None:
        conversation_closing.held_up(db, conversation.id, NOT_SET_UP, at)
        return False
    conversation_id, troupe_id = conversation.id, conversation.troupe_id
    reason = conversation.closing_reason
    title = conversations.title_of(db, conversation)
    # Ended by a member (#1507): their summary, and who they are, go with the whole
    # history, never instead of it.
    summary = conversation.summary if reason == conversations.ENDED else None
    ended_by = conversation_ending.ended_by(db, conversation)
    characters = [
        (m.character_id, m.character_name)
        for m in conversations.members(db, conversation, left=True)
    ]
    closing_id = uuid.uuid4()
    path = conversation_history.closing_folder(troupe_id, conversation_id, closing_id)
    folder = conversation_history.work_folder()
    try:
        gathered = gather(db, store, conversation, folder)
        saved = conversation_history.write(
            store,
            gathered,
            troupe_id=troupe_id,
            conversation_id=conversation_id,
            guild_id="",
            channel_id="",
            closing_id=closing_id,
            title=title,
            characters=characters,
            reason=reason,
            closed_at=conversations.now(),
            place=conversations.HORATIO,
            summary=summary,
            ended_by=ended_by,
        )
    except (StorageError, OSError) as error:
        conversation_history.remove_quietly(store, path)
        conversation_closing.held_up(
            db,
            conversation_id,
            f"Horatio couldn't keep its history yet: {error} It tries again in an hour.",
            at,
        )
        return False
    finally:
        conversation_history.cleanup(folder)
    closing = ConversationClosing(
        id=saved.closing_id,
        conversation_id=conversation_id,
        troupe_id=troupe_id,
        channel_name=title,
        reason=reason,
        path=saved.path,
        first_at=saved.first_at,
        last_at=saved.last_at,
        closed_at=conversations.now(),
        messages=saved.messages,
        threads=saved.threads,
        pictures=saved.pictures,
        parts=saved.parts,
        size=saved.size,
    )
    db.add(closing)
    conversation_ending.kept_with(conversation, closing)
    forget(db, conversation)
    conversation_closing.finish(db, conversation)
    db.commit()
    with contextlib.suppress(StorageError):
        delete_prefix(store, open_folder(conversation))
    return True


def forget(db: Session, conversation: Conversation) -> None:
    """Its messages, drafts and who read it go from the database, once its history is
    kept."""
    db.execute(
        delete(ConversationMessage).where(ConversationMessage.conversation_id == conversation.id)
    )
    db.execute(
        delete(ConversationReader).where(ConversationReader.conversation_id == conversation.id)
    )
