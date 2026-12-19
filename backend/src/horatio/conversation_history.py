"""A private conversation's history (#1466): saved from Discord before its channel is
deleted, kept where horatio.conversation_storage keeps things, and read back a part at
a time. Closing a conversation, and when, is horatio.conversation_closing.

**Saving.** Every message in the channel, and in every one of its threads (a thread's
messages are not among its channel's, and deleting the channel deletes its threads):
the active threads (one call for the server), and the archived public and private ones
(the private ones need Manage Threads), each list read page by page until Discord
says there are no more. Messages are read 100 at a time, oldest first, waiting when
Discord asks Horatio to (`patiently`). Each keeps its author (as the character where
Horatio knows whose Discord account it is), its time, its words, when it was edited,
whether it was pinned, its reactions as counts, and its attachments. Attachment links
to Discord expire, so a picture (up to 10 MB, as an upload) is copied, shrunk to WebP
at most 1,200 px wide as a post's picture is; any other file keeps its name.

Messages are gathered on disk as they are read, never all in memory (the server has
512 MB), then written out in order: the channel's messages, with each thread's
messages straight after the message it started from (or, for a thread started on its
own, after the last message before it).

**Where.** Under `conversations/<troupe>/<conversation>/<closing>/`: the messages as
gzipped JSON in parts of 1,000 (`part-0001.json.gz`…), a `manifest.json` (its
characters by name and id, its channel's name, why it closed, the summary of a member
who ended it and who they are (#1507), its dates, its counts, its threads and its
parts), and the pictures as `pictures/<id>.webp`. Every file is checked once
written; the manifest is written last.

**On hold** (#1508, horatio.conversation_holding). A channel put on hold has its
history so far saved the same way, as a closing of its own (reason `held`); what is
saved after that, on hold again or when it closes, starts after the newest message
saved (`Conversation.saved_through`), so nothing is kept twice.
"""

import contextlib
import gzip
import json
import shutil
import tempfile
import uuid
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import conversations, discord_channels, pictures
from horatio.connectors import SendError, discord
from horatio.conversation_storage import Storage, StorageError, delete_prefix, put_checked
from horatio.models import Character, Conversation, NpcAssignment, User

ROOT = "conversations"
PART_SIZE = 1000
MANIFEST = "manifest.json"
PICTURE_WIDTH = 1200
# How often to wait when Discord asks Horatio to, and the longest wait sat out here;
# a longer one stops the saving, which is tried again later.
PATIENCE = 8
LONGEST_WAIT = 120.0
# Discord's message types: a thread's copy of the message it started from, which
# says nothing of its own.
THREAD_STARTER = 21
VERSION = 1


def troupe_folder(troupe_id: uuid.UUID) -> str:
    return f"{ROOT}/{troupe_id}/"


def closing_folder(troupe_id: uuid.UUID, conversation_id: uuid.UUID, closing_id: uuid.UUID) -> str:
    return f"{ROOT}/{troupe_id}/{conversation_id}/{closing_id}/"


def part_name(n: int) -> str:
    return f"part-{n:04d}.json.gz"


def patiently[T](call: Callable[[], T]) -> T:
    """Ask Discord, sitting out the waits it asks for, up to `LONGEST_WAIT` seconds
    each, and trouble reaching it. Raises SendError."""
    for _ in range(PATIENCE):
        try:
            return call()
        except SendError as error:
            if not error.retry or (error.retry_after or 0) > LONGEST_WAIT:
                raise
            discord.sleep(max(error.retry_after or 0, 1.0))
    return call()


# --- who wrote what --------------------------------------------------------------------------


def authors_of(
    db: Session, conversation: Conversation, settings: Mapping[str, Any]
) -> dict[str, str]:
    """The characters each Discord account wrote as, as Horatio knows them: the players
    of every character ever in it (and those its NPCs are assigned to), by their
    linked or confirmed Discord id, to their characters' names."""
    managed = discord_channels.managed(settings)
    found = conversations.members(db, conversation, left=True)
    ids = [m.character_id for m in found if m.character_id]
    names = {m.character_id: m.character_name for m in found if m.character_id}
    by_user: dict[uuid.UUID, list[str]] = {}
    if ids:
        for character in db.scalars(select(Character).where(Character.id.in_(ids))):
            if character.kind == "pc" and character.player_id:
                by_user.setdefault(character.player_id, []).append(names[character.id])
        for character_id, user_id in db.execute(
            select(NpcAssignment.character_id, NpcAssignment.user_id).where(
                NpcAssignment.character_id.in_(ids)
            )
        ):
            by_user.setdefault(user_id, []).append(names[character_id])
    authors: dict[str, str] = {}
    for user in db.scalars(select(User).where(User.id.in_(list(by_user)))):
        _, discord_id = discord_channels.discord_of(managed, user)
        if discord_id:
            authors[discord_id] = " / ".join(sorted(set(by_user[user.id]), key=str.casefold))
    return authors


# --- reading Discord into files on disk ------------------------------------------------------


@dataclass
class Thread:
    """One of a channel's threads, as saved: its file of messages on disk."""

    id: str
    name: str
    private: bool
    archived: bool
    file: Path
    messages: int = 0


@dataclass
class Gathered:
    """A channel's history, gathered on disk: its messages, its threads' and its
    pictures, with what the manifest says of them."""

    folder: Path
    channel_messages: int = 0
    threads: list[Thread] = field(default_factory=list)
    pictures: int = 0
    first_id: int | None = None
    last_id: int | None = None
    # The newest message by anyone but the bot, anywhere in it.
    latest_by_others: int = 0

    @property
    def messages(self) -> int:
        return self.channel_messages + sum(t.messages for t in self.threads)

    def seen(self, message_id: int, by_bot: bool) -> None:
        self.first_id = message_id if self.first_id is None else min(self.first_id, message_id)
        self.last_id = message_id if self.last_id is None else max(self.last_id, message_id)
        if not by_bot:
            self.latest_by_others = max(self.latest_by_others, message_id)


def emoji_of(reaction: Mapping[str, Any]) -> str:
    emoji = reaction.get("emoji") or {}
    name = str(emoji.get("name") or "?")
    return f":{name}:" if emoji.get("id") else name


class Reader:
    """Reads a channel and its threads from Discord into files on disk."""

    def __init__(self, folder: Path, authors: Mapping[str, str], bot_id: str) -> None:
        self.gathered = Gathered(folder)
        self.authors = authors
        self.bot_id = bot_id
        (folder / "pictures").mkdir(parents=True, exist_ok=True)
        (folder / "threads").mkdir(exist_ok=True)

    def picture(self, attachment: Mapping[str, Any]) -> dict[str, Any]:
        """An attachment as saved: a picture copied and shrunk, or its file's name."""
        name = str(attachment.get("filename") or "file")
        kept: dict[str, Any] = {"name": name}
        size = int(attachment.get("size") or 0)
        kind = str(attachment.get("content_type") or "")
        url = str(attachment.get("url") or "")
        if not kind.startswith("image/") or size > pictures.MAX_BYTES or not url:
            return kept
        data = patiently(lambda: discord.download(url, pictures.MAX_BYTES))
        if data is None:
            return kept
        file = f"{attachment['id']}.webp"
        try:
            width, height = pictures.write_shrunk(
                data, self.gathered.folder / "pictures" / file, PICTURE_WIDTH
            )
        except pictures.PictureError:
            return kept
        self.gathered.pictures += 1
        return {**kept, "picture": file, "width": width, "height": height}

    def record(self, message: Mapping[str, Any], thread: str | None) -> dict[str, Any]:
        author = message.get("author") or {}
        author_id = str(author.get("id") or "")
        by_bot = author_id == self.bot_id
        message_id = int(message["id"])
        self.gathered.seen(message_id, by_bot)
        reference = message.get("message_reference") or {}
        return {
            "id": str(message["id"]),
            "at": discord.time_of(message_id).isoformat(),
            "edited": message.get("edited_timestamp"),
            "author": {
                "id": author_id,
                "name": str(author.get("global_name") or author.get("username") or "Someone"),
                "character": "Horatio" if by_bot else self.authors.get(author_id),
                "bot": bool(author.get("bot")),
            },
            "text": str(message.get("content") or ""),
            "type": int(message.get("type") or 0),
            "pinned": bool(message.get("pinned")),
            "reactions": [
                {"emoji": emoji_of(r), "count": int(r.get("count") or 0)}
                for r in message.get("reactions") or []
            ],
            "files": [self.picture(a) for a in message.get("attachments") or []],
            "reply_to": str(reference["message_id"]) if reference.get("message_id") else None,
            "thread": thread,
        }

    def read(self, channel_id: str, out: Path, thread: str | None, after: str = "0") -> int:
        """Every message in a channel or thread after `after` (a message id: "0" for
        every one), oldest first, a line each in `out`."""
        count = 0
        with out.open("w", encoding="utf-8") as f:
            while True:
                page = patiently(lambda: discord.messages_after(channel_id, after))  # noqa: B023
                for message in page:
                    if int(message.get("type") or 0) == THREAD_STARTER:
                        continue
                    f.write(json.dumps(self.record(message, thread), ensure_ascii=False) + "\n")
                    count += 1
                if len(page) < 100:
                    return count
                after = str(page[-1]["id"])


def threads_of(guild_id: str, channel_id: str) -> list[dict[str, Any]]:
    """Every thread of a channel: those active (from the server's list), then those
    archived, public and private, each list read page by page. Raises SendError."""
    found: dict[str, dict[str, Any]] = {}
    for thread in patiently(lambda: discord.active_threads(guild_id)):
        if str(thread.get("parent_id")) == channel_id:
            found[str(thread["id"])] = {**thread, "archived": False}
    for private in (False, True):
        before: str | None = None
        while True:
            page, more = patiently(
                lambda: discord.archived_threads(channel_id, private, before)  # noqa: B023
            )
            for thread in page:
                found.setdefault(str(thread["id"]), {**thread, "archived": True})
            if not more or not page:
                break
            last = (page[-1].get("thread_metadata") or {}).get("archive_timestamp")
            if not last or last == before:
                break
            before = str(last)
    return sorted(found.values(), key=lambda t: int(t["id"]))


def gather(
    folder: Path,
    guild_id: str,
    channel_id: str,
    authors: Mapping[str, str],
    bot_id: str,
    after: str = "0",
) -> Gathered:
    """Read a channel and every thread of it into `folder`: every message, or only
    those after `after`, the newest saved when it went on hold (#1508), when a thread
    with none since is left out. Raises SendError: a channel gone from Discord is
    status 404."""
    reader = Reader(folder, authors, bot_id)
    reader.gathered.channel_messages = reader.read(
        channel_id, folder / "channel.jsonl", None, after
    )
    for found in threads_of(guild_id, channel_id):
        thread_id = str(found["id"])
        metadata = found.get("thread_metadata") or {}
        thread = Thread(
            id=thread_id,
            name=str(found.get("name") or "thread"),
            # Discord's private thread type.
            private=int(found.get("type") or 0) == 12,
            archived=bool(found.get("archived") or metadata.get("archived")),
            file=folder / "threads" / f"{thread_id}.jsonl",
        )
        thread.messages = reader.read(thread_id, thread.file, thread_id, after)
        if thread.messages or after == "0":
            reader.gathered.threads.append(thread)
    return reader.gathered


# --- writing it out ------------------------------------------------------------------------------


def lines(path: Path) -> Iterator[dict[str, Any]]:
    with path.open(encoding="utf-8") as f:
        for line in f:
            if line.strip():
                yield json.loads(line)


def in_order(gathered: Gathered) -> Iterator[dict[str, Any]]:
    """Every message in reading order: the channel's, each thread's straight after the
    message it hangs under (the last before it began: the one it started from, when it
    started from one)."""
    threads = sorted(gathered.threads, key=lambda t: int(t.id))
    pending = 0

    def threads_before(limit: int | None) -> Iterator[dict[str, Any]]:
        nonlocal pending
        while pending < len(threads) and (limit is None or int(threads[pending].id) < limit):
            yield from lines(threads[pending].file)
            pending += 1

    for message in lines(gathered.folder / "channel.jsonl"):
        yield from threads_before(int(message["id"]))
        yield message
    yield from threads_before(None)


@dataclass(frozen=True)
class Part:
    name: str
    messages: int
    first_id: str
    last_id: str
    path: Path


def write_parts(gathered: Gathered, out: Path) -> list[Part]:
    """The messages, in order, as gzipped JSON files of `PART_SIZE` each."""
    out.mkdir(parents=True, exist_ok=True)
    found: list[Part] = []
    batch: list[dict[str, Any]] = []

    def flush() -> None:
        if not batch:
            return
        name = part_name(len(found) + 1)
        path = out / name
        with gzip.open(path, "wt", encoding="utf-8") as f:
            json.dump({"messages": batch}, f, ensure_ascii=False)
        found.append(Part(name, len(batch), batch[0]["id"], batch[-1]["id"], path))
        batch.clear()

    for message in in_order(gathered):
        batch.append(message)
        if len(batch) >= PART_SIZE:
            flush()
    flush()
    return found


@dataclass(frozen=True)
class Saved:
    """A history written and checked: where, and what the closing's row records."""

    closing_id: uuid.UUID
    path: str
    first_at: datetime | None
    last_at: datetime | None
    messages: int
    threads: int
    pictures: int
    parts: int
    size: int


def write(
    storage: Storage,
    gathered: Gathered,
    *,
    troupe_id: uuid.UUID,
    conversation_id: uuid.UUID,
    guild_id: str,
    channel_id: str,
    closing_id: uuid.UUID,
    title: str,
    characters: Sequence[tuple[uuid.UUID | None, str]],
    reason: str | None,
    closed_at: datetime,
    place: str = "discord",
    summary: str | None = None,
    ended_by: str | None = None,
) -> Saved:
    """Write a gathered history: its pictures, its parts, then its manifest, each
    checked once written. A conversation held in Horatio (#1510,
    horatio.conversation_messages) is written the same way, with no channel on Discord
    (`place`). One a member ended (#1507) keeps their summary, and who they are, in its
    manifest. Raises StorageError."""
    path = closing_folder(troupe_id, conversation_id, closing_id)
    size = 0
    for picture in sorted((gathered.folder / "pictures").glob("*.webp")):
        size += put_checked(storage, f"{path}pictures/{picture.name}", picture, "image/webp").size
    parts = write_parts(gathered, gathered.folder / "parts")
    for part in parts:
        size += put_checked(storage, f"{path}{part.name}", part.path, "application/gzip").size
    first_at = discord.time_of(gathered.first_id) if gathered.first_id is not None else None
    last_at = discord.time_of(gathered.last_id) if gathered.last_id is not None else None
    manifest = {
        "version": VERSION,
        "troupe_id": str(troupe_id),
        "conversation_id": str(conversation_id),
        "closing_id": str(closing_id),
        "place": place,
        "channel": {"id": channel_id, "name": title, "guild_id": guild_id},
        "characters": [{"id": str(c) if c else None, "name": n} for c, n in characters],
        "reason": reason,
        "summary": summary,
        "ended_by": ended_by,
        "first_at": first_at.isoformat() if first_at else None,
        "last_at": last_at.isoformat() if last_at else None,
        "closed_at": closed_at.isoformat(),
        "messages": gathered.messages,
        "pictures": gathered.pictures,
        "threads": [
            {
                "id": t.id,
                "name": t.name,
                "private": t.private,
                "archived": t.archived,
                "messages": t.messages,
            }
            for t in gathered.threads
        ],
        "parts": [
            {
                "name": p.name,
                "messages": p.messages,
                "first_id": p.first_id,
                "last_id": p.last_id,
            }
            for p in parts
        ],
    }
    manifest_file = gathered.folder / MANIFEST
    manifest_file.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    size += put_checked(storage, f"{path}{MANIFEST}", manifest_file, "application/json").size
    return Saved(
        closing_id=closing_id,
        path=path,
        first_at=first_at,
        last_at=last_at,
        messages=gathered.messages,
        threads=len(gathered.threads),
        pictures=gathered.pictures,
        parts=len(parts),
        size=size,
    )


def work_folder() -> Path:
    """A new folder on disk to gather a history in; the caller removes it."""
    return Path(tempfile.mkdtemp(prefix="horatio-history-"))


def remove_quietly(storage: Storage, path: str) -> None:
    """Take away what a failed saving wrote, if Horatio can: the next try starts again
    in a folder of its own either way."""
    with contextlib.suppress(StorageError):
        delete_prefix(storage, path)


def forget_troupe(storage: Storage | None, troupe_id: uuid.UUID) -> int:
    """Delete every history of a troupe's conversations, as deleting the troupe does.
    Returns how many files went."""
    if storage is None:
        return 0
    return delete_prefix(storage, troupe_folder(troupe_id))


def cleanup(folder: Path) -> None:
    shutil.rmtree(folder, ignore_errors=True)
