"""Closing private conversations (#1466, horatio.conversations): idle ones, and those
marked to close for any other reason, keeping their history in Horatio
(horatio.conversation_history). One held in Horatio (#1510) is idle and closes the
same way, with no Discord to read: horatio.conversation_messages. Discord's limits
(50 channels in a category, 500 in a server) mean idle conversations have to be
cleared out.

**Idle.** The daily check (horatio.discord_channels.check) has each server's channels,
whose `last_message_id` is a Discord id and so carries its time; one more call per
server lists its active threads, whose last messages count too, so a channel whose
own messages are old but whose thread is busy is not idle. A channel that looks idle
has its archived threads' first page looked at as well, in case one was written in
since. With no message anywhere in it for the troupe's idle days (30 by default), the
conversation is marked to close in 7 days (`IDLE`), Horatio says so in the channel and
tells its members through the bell. Any message since cancels it, at the next daily
check or when Horatio comes to close it.

**Closing.** The worker's slow round (horatio.delivery.slow_due_now) takes the
conversations whose time to close has come, one at a time: it saves the channel's
history and every thread's, writes it where histories are kept and checks every file,
and only then deletes the channel, records the closing, and calls
horatio.conversations.closed (audit `conversation.closed`). If any list, page or file
fails, nothing is deleted, and it is tried again an hour later. With nowhere set up to
keep histories, nothing closes: those due wait, and the troupe's Discord settings say
so. Reading archived private threads needs Manage Threads; without it, closing waits,
saying so.

**By hand.** The troupe's running staff can close a conversation (`BY_HAND`), lift a
mark to close, or reopen a closed one; reopened, its new channel starts with a link to
its earlier history.

**Ended** (#1507, horatio.conversation_ending). One a member ended closes the same way,
at once, and its history keeps their summary. Staff can't keep it open or close it by
hand: it is closing already.
"""

import uuid
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from horatio import (
    audit,
    conversation_ending,
    conversation_history,
    conversations,
    discord_servers,
)
from horatio.connectors import SendError, discord
from horatio.conversation_storage import NOT_SET_UP, StorageError, storage
from horatio.models import (
    Conversation,
    ConversationClosing,
    ConversationPrompt,
    Troupe,
    TroupeConnector,
    User,
)
from horatio.notifications import notify

IDLE, BY_HAND = "idle", "by_hand"
# The days without a message after which a conversation is idle, by default, and the
# fewest and most a troupe can set; and the notice before an idle one closes.
IDLE_DAYS, IDLE_DAYS_LEAST, IDLE_DAYS_MOST = 30, 7, 365
NOTICE = timedelta(days=7)
# How long one worker keeps the closing of a conversation to itself while it saves,
# and how long after a failure it tries again.
SAVING = timedelta(hours=2)
TRY_AGAIN = timedelta(hours=1)
# How many conversations the slow round closes at most.
PER_ROUND = 3
# What reading and deleting a conversation's channel needs.
FOR_CLOSING = (
    discord.VIEW_CHANNEL
    | discord.READ_MESSAGE_HISTORY
    | discord.MANAGE_CHANNELS
    | discord.MANAGE_THREADS
)


def idle_days(troupe: Troupe) -> int:
    return int(conversations.rules_of(troupe).get("idle_days") or IDLE_DAYS)


# --- the idle rule, at the daily check -----------------------------------------------------


def newest_archived(channel_id: str, since: datetime) -> int:
    """The newest message id in a channel's threads archived since `since`, from the
    first page of each list (newest archived first); 0 with none. A list the bot may
    not read (private threads, without Manage Threads) is passed over. Raises
    SendError when Discord asks Horatio to wait."""
    newest = 0
    for private in (False, True):
        try:
            page, _ = discord.archived_threads(channel_id, private)
        except SendError as error:
            if error.retry:
                raise
            continue
        for thread in page:
            archived = (thread.get("thread_metadata") or {}).get("archive_timestamp")
            if archived and datetime.fromisoformat(archived) >= since:
                newest = max(newest, int(thread.get("last_message_id") or thread["id"]))
    return newest


def warned_at(db: Session, conversation: Conversation) -> int:
    """The id Horatio's idle warning has, or would have had when it was asked for, to
    tell later messages by."""
    prompt = db.scalar(
        select(ConversationPrompt)
        .where(
            ConversationPrompt.conversation_id == conversation.id,
            ConversationPrompt.kind == IDLE,
        )
        .order_by(ConversationPrompt.created_at.desc(), ConversationPrompt.id.desc())
        .limit(1)
    )
    if prompt is None:
        return 0
    if prompt.message_id:
        return int(prompt.message_id)
    return discord.snowflake_at(prompt.created_at)


def check_idle(
    db: Session,
    row: TroupeConnector,
    looked: Mapping[str, tuple[discord.BotAccess, list[dict[str, Any]]]],
    at: datetime,
) -> None:
    """At the daily check: when each made conversation was last written in, from the
    servers' channel lists (`looked`) and their active threads; warn of those idle
    for the troupe's idle days, and lift the warning from those written in since.
    Commits nothing; raises SendError when Discord asks Horatio to wait."""
    days = idle_days(db.get_one(Troupe, row.troupe_id))
    idle = timedelta(days=days)
    made = list(
        db.scalars(
            select(Conversation).where(
                Conversation.troupe_id == row.troupe_id,
                Conversation.state == conversations.MADE,
                Conversation.place == conversations.DISCORD,
            )
        )
    )
    by_guild: dict[str, list[Conversation]] = {}
    for conversation in made:
        if str(conversation.guild_id) in looked:
            by_guild.setdefault(str(conversation.guild_id), []).append(conversation)
    for guild, found in by_guild.items():
        channels = {str(c.get("id")): c for c in looked[guild][1]}
        try:
            threads = discord.active_threads(guild)
        except SendError as error:
            if error.retry:
                raise
            continue
        newest_in: dict[str, int] = {}
        for thread in threads:
            parent = str(thread.get("parent_id"))
            last = int(thread.get("last_message_id") or thread["id"])
            newest_in[parent] = max(newest_in.get(parent, 0), last)
        for conversation in found:
            channel = channels.get(str(conversation.channel_id))
            if channel is None:
                continue
            newest = max(
                int(channel.get("last_message_id") or 0),
                newest_in.get(str(conversation.channel_id), 0),
            )
            if (
                conversation.closing_at is None
                and at - active_since(conversation, newest, at) >= idle
            ):
                newest = max(newest, newest_archived(str(conversation.channel_id), at - idle))
            active = active_since(conversation, newest, at)
            conversation.last_active_at = active
            if conversation.closing_reason == IDLE:
                if newest > warned_at(db, conversation):
                    stays_open(db, conversation)
            elif conversation.closing_at is None and at - active >= idle:
                warn(db, conversation, days, at)


def active_since(conversation: Conversation, newest: int, at: datetime) -> datetime:
    """When a conversation was last written in: its newest message's time, or when it
    was made if that's later (as for one made again, or never written in)."""
    made = conversation.made_at or at
    return max(discord.time_of(newest), made) if newest else made


def warn(db: Session, conversation: Conversation, days: int, at: datetime) -> None:
    """Mark an idle conversation to close in a week, say so in its channel, and tell
    the people in it through the bell."""
    from horatio import conversation_departures

    conversations.mark_closing(db, conversation, IDLE, at + NOTICE)
    conversation_departures.say(db, conversation, IDLE, "", None)
    notify(
        db,
        conversations.players_of(db, conversation),
        "conversation.idle",
        f"Nobody has written in the private conversation {conversations.title_of(db, conversation)}"
        f" for {days} days: it closes in a week unless someone writes in it. Horatio keeps"
        " its history.",
        conversations.link_of(conversation) or conversations.page_of(conversation),
        troupe_id=conversation.troupe_id,
    )


def stays_open(db: Session, conversation: Conversation, actor: User | None = None) -> None:
    """Someone wrote in an idle conversation warned of: it stays open."""
    if conversations.keep_open(db, conversation, IDLE):
        conversation.closing_try_at = None
        conversation.note = None
        # A warning not posted yet is no longer true.
        db.execute(
            delete(ConversationPrompt).where(
                ConversationPrompt.conversation_id == conversation.id,
                ConversationPrompt.kind == IDLE,
                ConversationPrompt.message_id.is_(None),
            )
        )
        audit.record(
            db,
            actor,
            "conversation.stays_open_idle",
            troupe_id=conversation.troupe_id,
            conversation=conversations.title_of(db, conversation),
        )


# --- closing, by the worker -----------------------------------------------------------------


def due(
    db: Session, at: datetime, places: tuple[str, ...] = conversations.PLACES
) -> list[uuid.UUID]:
    return list(
        db.scalars(
            select(Conversation.id)
            .where(
                Conversation.place.in_(places),
                Conversation.state == conversations.MADE,
                Conversation.closing_at.is_not(None),
                Conversation.closing_at <= at,
                (Conversation.closing_try_at.is_(None)) | (Conversation.closing_try_at <= at),
            )
            .order_by(Conversation.closing_at, Conversation.id)
        )
    )


def close_due(
    db: Session,
    at: datetime | None = None,
    limit: int = PER_ROUND,
    places: tuple[str, ...] = conversations.PLACES,
) -> int:
    """Close the conversations whose time has come, each in transactions of its own,
    at most `limit`. Returns how many were tried."""
    at = at or conversations.now()
    tried = 0
    for conversation_id in due(db, at, places)[:limit]:
        tried += 1
        close_one(db, conversation_id, at)
    return tried


def close_due_now() -> int:
    """`close_due` in a session of its own, for the worker's slow round. Without
    Discord set up here, only those held in Horatio (#1510)."""
    from horatio.db import get_sessionmaker

    places = conversations.PLACES if discord.configured() else (conversations.HORATIO,)
    with get_sessionmaker()() as db:
        return close_due(db, places=places)


def claimed(db: Session, conversation_id: uuid.UUID, at: datetime) -> Conversation | None:
    """The conversation, locked, if it is still due and no other worker has it."""
    conversation = db.scalar(
        select(Conversation)
        .where(Conversation.id == conversation_id)
        .with_for_update(skip_locked=True)
    )
    if (
        conversation is None
        or conversation.state != conversations.MADE
        or conversation.closing_at is None
        or conversation.closing_at > at
        or (conversation.closing_try_at is not None and conversation.closing_try_at > at)
    ):
        return None
    return conversation


def held_up(db: Session, conversation_id: uuid.UUID, note: str, at: datetime) -> None:
    """Closing it failed or must wait: say why on its page, and try again later."""
    db.rollback()
    conversation = db.get(Conversation, conversation_id, with_for_update=True)
    if conversation is not None:
        conversation.note = note
        conversation.closing_try_at = at + TRY_AGAIN
    db.commit()


def close_one(db: Session, conversation_id: uuid.UUID, at: datetime) -> bool:
    """Save a due conversation's history, delete its channel and close it. Returns
    whether it closed."""
    conversation = claimed(db, conversation_id, at)
    if conversation is None:
        db.commit()
        return False
    if conversations.in_horatio(conversation):
        # Held in Horatio (#1510): its messages are here, not on Discord.
        from horatio import conversation_messages

        return conversation_messages.close(db, conversation, at)
    store = storage()
    if store is None:
        held_up(db, conversation_id, NOT_SET_UP, at)
        return False
    row = conversations.connector(db, conversation.troupe_id)
    settings = row.settings if row is not None else {}
    guild, channel = str(conversation.guild_id), str(conversation.channel_id)
    server = conversations.server_of(settings, guild)
    try:
        access = discord.bot_access(guild)
    except SendError as error:
        held_up(db, conversation_id, f"Horatio couldn't reach its server: {error.reason}", at)
        return False
    lacks = discord.missing(access.server_permissions(), FOR_CLOSING)
    if lacks:
        where = server.name if server is not None else "its server"
        held_up(
            db,
            conversation_id,
            f"The Horatio bot needs {discord.listed(lacks)} on {where} to keep its history"
            " and close it.",
            at,
        )
        return False
    troupe_id = conversation.troupe_id
    reason = conversation.closing_reason
    title = conversations.title_of(db, conversation).removeprefix("#")
    characters = [
        (m.character_id, m.character_name)
        for m in conversations.members(db, conversation, left=True)
    ]
    authors = conversation_history.authors_of(db, conversation, settings)
    # Ended by a member (#1507): their summary, and who they are, go with the history.
    summary = conversation.summary if reason == conversations.ENDED else None
    ended_by = conversation_ending.ended_by(db, conversation)
    warning = warned_at(db, conversation) if reason == IDLE else 0
    closing_id = uuid.uuid4()
    path = conversation_history.closing_folder(troupe_id, conversation_id, closing_id)
    # Kept to this worker while it saves, which may take minutes: no lock is held.
    conversation.closing_try_at = at + SAVING
    db.commit()

    folder = conversation_history.work_folder()
    try:
        gathered = conversation_history.gather(folder, guild, channel, authors, access.bot_id)
        if reason == IDLE and gathered.latest_by_others > warning:
            # Someone wrote after the warning: it stays open.
            conversation = db.get_one(
                Conversation, conversation_id, with_for_update=True, populate_existing=True
            )
            stays_open(db, conversation)
            db.commit()
            return False
        saved = conversation_history.write(
            store,
            gathered,
            troupe_id=troupe_id,
            conversation_id=conversation_id,
            guild_id=guild,
            channel_id=channel,
            closing_id=closing_id,
            title=title,
            characters=characters,
            reason=reason,
            closed_at=conversations.now(),
            summary=summary,
            ended_by=ended_by,
        )
    except SendError as error:
        conversation_history.remove_quietly(store, path)
        if error.status == 404 and error.code == 10003:
            return gone(db, conversation_id, at)
        held_up(
            db,
            conversation_id,
            f"Horatio couldn't read its history from Discord yet: {error.reason} It tries"
            " again in an hour.",
            at,
        )
        return False
    except (StorageError, OSError) as error:
        conversation_history.remove_quietly(store, path)
        held_up(
            db,
            conversation_id,
            f"Horatio couldn't keep its history yet: {error} It tries again in an hour.",
            at,
        )
        return False
    except (KeyError, TypeError, ValueError):
        conversation_history.remove_quietly(store, path)
        held_up(
            db,
            conversation_id,
            "Discord's answer about its messages was not as expected. Horatio tries again in"
            " an hour.",
            at,
        )
        return False
    finally:
        conversation_history.cleanup(folder)

    conversation = db.get_one(
        Conversation, conversation_id, with_for_update=True, populate_existing=True
    )
    if (
        conversation.state != conversations.MADE
        or conversation.closing_at is None
        or conversation.closing_at > at
        or str(conversation.channel_id) != channel
    ):
        # Kept open, or changed, while it was saving: what was saved goes.
        conversation.closing_try_at = None
        db.commit()
        conversation_history.remove_quietly(store, saved.path)
        return False
    closing = ConversationClosing(
        id=saved.closing_id,
        conversation_id=conversation.id,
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
    conversation_ending.kept_with(conversation, closing)
    db.add(closing)
    try:
        discord.delete_channel(channel)
    except SendError as error:
        conversation_history.remove_quietly(store, saved.path)
        held_up(
            db,
            conversation_id,
            f"Horatio kept its history but couldn't delete its channel: {error.reason} It"
            " tries again in an hour.",
            at,
        )
        return False
    finish(db, conversation)
    db.commit()
    return True


def finish(db: Session, conversation: Conversation) -> None:
    """Its channel is gone: what Horatio was still to say there goes too, and it is
    closed."""
    db.execute(
        delete(ConversationPrompt).where(
            ConversationPrompt.conversation_id == conversation.id,
            ConversationPrompt.message_id.is_(None),
        )
    )
    conversation.note = None
    conversation.closing_try_at = None
    conversation.problems = {}
    conversations.closed(db, conversation)


def gone(db: Session, conversation_id: uuid.UUID, at: datetime) -> bool:
    """Its channel was deleted on Discord before Horatio could save it: there is
    nothing left to keep, so it closes without a history."""
    db.rollback()
    conversation = db.get(Conversation, conversation_id, with_for_update=True)
    if conversation is None or conversation.state != conversations.MADE:
        db.commit()
        return False
    finish(db, conversation)
    db.commit()
    return True


# --- by hand --------------------------------------------------------------------------------


def close_by_hand(db: Session, actor: User, conversation: Conversation) -> None:
    """The troupe's running staff close a conversation now: one made is saved and its
    channel deleted by the worker shortly; one not yet made closes at once."""
    troupe = db.get_one(Troupe, conversation.troupe_id)
    if not conversations.running(db, actor, troupe):
        raise conversations.forbidden("Only the troupe's staff close conversations by hand.")
    if conversation.state == conversations.CLOSED:
        raise conversations.conflict("It's closed already.")
    if conversations.ended(conversation):
        raise conversations.conflict("A member ended it: it closes as soon as its history is kept.")
    conversations.mark_closing(db, conversation, BY_HAND, conversations.now(), by=actor)
    conversation.closing_try_at = None


def keep_by_hand(db: Session, actor: User, conversation: Conversation) -> None:
    """The troupe's running staff lift a mark to close, whatever it was for."""
    troupe = db.get_one(Troupe, conversation.troupe_id)
    if not conversations.running(db, actor, troupe):
        raise conversations.forbidden("Only the troupe's staff keep conversations open.")
    if conversation.state != conversations.MADE or conversation.closing_at is None:
        raise conversations.conflict("It isn't marked to close.")
    if conversations.ended(conversation):
        raise conversations.conflict("A member ended it, so it closes.")
    if conversation.members_key is None:
        raise conversations.conflict(
            "It has one character left, or its characters have another conversation, so it closes."
        )
    conversations.keep_open(db, conversation)
    conversation.closing_try_at = None
    conversation.note = None
    audit.record(
        db,
        actor,
        "conversation.kept_open",
        troupe_id=troupe.id,
        conversation=conversations.title_of(db, conversation),
    )


def reopen_by_hand(db: Session, actor: User, conversation: Conversation) -> None:
    """The troupe's running staff reopen a closed conversation: the worker makes it a
    new channel, which starts with a link to its history."""
    troupe = db.get_one(Troupe, conversation.troupe_id)
    if not conversations.running(db, actor, troupe):
        raise conversations.forbidden("Only the troupe's staff reopen conversations by hand.")
    if conversation.state != conversations.CLOSED:
        raise conversations.conflict("It isn't closed.")
    if conversation.members_key is None or len(conversations.members(db, conversation)) < 2:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "It had one character left, or its characters have another conversation: ask"
            " for a new one instead.",
        )
    if troupe.archived_at is not None:
        raise conversations.conflict(f"{troupe.name} is archived.")
    conversations.reopen(db, actor, conversation, None, wait=False)


def history_said(db: Session, conversation: Conversation, channel_id: str) -> None:
    """A reopened conversation's new channel starts with a link to its earlier history."""
    kept = db.scalar(
        select(ConversationClosing.id)
        .where(ConversationClosing.conversation_id == conversation.id)
        .limit(1)
    )
    if kept is not None:
        db.add(
            ConversationPrompt(
                conversation_id=conversation.id,
                kind="history",
                character_name="",
                channel_id=channel_id,
            )
        )


def fullness(
    row: TroupeConnector, looked: Mapping[str, tuple[discord.BotAccess, list[dict[str, Any]]]]
) -> None:
    """At the daily check: how full each server is, for the staff's list."""
    parts = conversations.settings_of(row.settings)
    parts["fullness"] = {
        guild: {
            "channels": len(found),
            "limit": discord_servers.SERVER_LIMIT,
            "at": conversations.now().isoformat(),
        }
        for guild, (_, found) in looked.items()
    }
    conversations.save(row, parts)
