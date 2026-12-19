"""Reading a closed conversation's history (#1466, horatio.conversation_history): a
part of 1,000 messages at a time, its pictures, a search within it, and its Markdown,
for its members (those who left it too) and the troupe's staff. A conversation held in
Horatio (#1510) has its history in the same form, read the same way; a message its
staff hid there is kept, and shown only to staff. Horatio reads the
files from where histories are kept (horatio.conversation_storage) and hands them on
only after checking who is asking; the bucket itself stays private.

Markdown is written a part at a time as it is read, never the whole history at once;
its pictures are links, not embedded: to Horatio's own address for one conversation's
download, and to the files beside it in the troupe's .zip.
"""

import gzip
import json
import re
import uuid
from collections.abc import Callable, Iterator, Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import conversation_history, conversations
from horatio.conversation_storage import Storage, read
from horatio.models import (
    Character,
    Conversation,
    ConversationClosing,
    NpcAssignment,
    Troupe,
    User,
)

# A picture's file in a history: its attachment's Discord id.
PICTURE = re.compile(r"^\d{1,25}\.webp$")
# The most a search returns, and the shortest it looks for.
SEARCH_LIMIT = 50
SEARCH_LEAST = 2


def may_read(db: Session, user: User, conversation: Conversation) -> bool:
    """Its history's readers: the people of every character ever in it (the players
    of its player characters, and those its NPCs are assigned to), those who left it
    too, its asker, and the troupe's running staff."""
    if conversation.asked_by_id == user.id:
        return True
    ids = [
        m.character_id for m in conversations.members(db, conversation, left=True) if m.character_id
    ]
    if ids:
        if db.scalar(
            select(Character.id).where(
                Character.id.in_(ids), Character.kind == "pc", Character.player_id == user.id
            )
        ):
            return True
        if db.scalar(
            select(NpcAssignment.id).where(
                NpcAssignment.character_id.in_(ids), NpcAssignment.user_id == user.id
            )
        ):
            return True
    troupe = db.get_one(Troupe, conversation.troupe_id)
    return conversations.running(db, user, troupe)


def closings_of(db: Session, conversation_id: uuid.UUID) -> list[ConversationClosing]:
    """A conversation's histories, in the order it closed."""
    return list(
        db.scalars(
            select(ConversationClosing)
            .where(ConversationClosing.conversation_id == conversation_id)
            .order_by(ConversationClosing.closed_at, ConversationClosing.id)
        )
    )


def manifest(storage: Storage, closing: ConversationClosing) -> dict[str, Any]:
    return json.loads(read(storage, f"{closing.path}{conversation_history.MANIFEST}"))


def part(storage: Storage, closing: ConversationClosing, n: int) -> list[dict[str, Any]]:
    """One part's messages, in reading order. Raises FileNotFoundError, StorageError."""
    data = read(storage, f"{closing.path}{conversation_history.part_name(n)}")
    return list(json.loads(gzip.decompress(data))["messages"])


def picture_key(closing: ConversationClosing, name: str) -> str | None:
    """Where one of its pictures is, or None for a name no picture of it has."""
    return f"{closing.path}pictures/{name}" if PICTURE.match(name) else None


def shown(message: dict[str, Any], staff: bool) -> dict[str, Any]:
    """A message as the reader sees it: one the troupe's staff hid (#1510) has no words
    or files, but to staff."""
    if staff or not message.get("hidden"):
        return message
    return {**message, "text": "", "files": []}


def thread_names(found: dict[str, Any]) -> dict[str, str]:
    return {str(t["id"]): str(t.get("name") or "thread") for t in found.get("threads") or []}


def search(
    storage: Storage, closings: Sequence[ConversationClosing], words: str, staff: bool = False
) -> list[tuple[ConversationClosing, int, dict[str, Any]]]:
    """The messages whose words (or author, or file names) hold every word of
    `words`, oldest first, a part at a time, at most `SEARCH_LIMIT`. Hidden ones only
    for staff."""
    wanted = [w for w in words.casefold().split() if w]
    found: list[tuple[ConversationClosing, int, dict[str, Any]]] = []
    if not wanted:
        return found
    for closing in closings:
        for n in range(1, closing.parts + 1):
            for message in part(storage, closing, n):
                message = shown(message, staff)
                author = message.get("author") or {}
                haystack = " ".join(
                    [
                        str(message.get("text") or ""),
                        str(author.get("character") or ""),
                        str(author.get("name") or ""),
                        *(str(f.get("name") or "") for f in message.get("files") or []),
                    ]
                ).casefold()
                if all(w in haystack for w in wanted):
                    found.append((closing, n, message))
                    if len(found) >= SEARCH_LIMIT:
                        return found
    return found


# --- Markdown ------------------------------------------------------------------------------


def when(at: str | None) -> str:
    if not at:
        return ""
    return datetime.fromisoformat(at).strftime("%-d %b %Y, %H:%M UTC")


def day(at: datetime | None) -> str:
    return at.strftime("%-d %b %Y") if at else ""


def who(message: dict[str, Any]) -> str:
    author = message.get("author") or {}
    name = str(author.get("name") or "Someone")
    character = author.get("character")
    return f"{character} ({name})" if character and character != name else name


def quoted(text: str, depth: int) -> str:
    mark = "> " * depth
    return "\n".join(f"{mark}{line}".rstrip() for line in text.splitlines()) or mark.rstrip()


def message_markdown(
    message: dict[str, Any], picture_link: Callable[[str], str], depth: int
) -> str:
    """One message: who, when, its words as a quotation, its files and reactions."""
    bits = [f"**{who(message)}** · {when(message.get('at'))}"]
    if message.get("pinned"):
        bits.append("pinned")
    if message.get("edited"):
        bits.append(f"edited {when(message.get('edited'))}")
    if message.get("hidden"):
        bits.append("hidden by the troupe's staff")
    lines = [quoted(" · ".join(bits), depth - 1) if depth > 1 else " · ".join(bits)]
    text = str(message.get("text") or "")
    if text:
        lines.append(quoted(text, depth))
    files = []
    for f in message.get("files") or []:
        name = str(f.get("name") or "file")
        files.append(f"[{name}]({picture_link(f['picture'])})" if f.get("picture") else name)
    if files:
        lines.append(quoted(f"Files: {', '.join(files)}", depth))
    reactions = [f"{r.get('emoji')} {r.get('count')}" for r in message.get("reactions") or []]
    if reactions:
        lines.append(quoted(f"Reactions: {', '.join(reactions)}", depth))
    return "\n".join(lines)


def markdown(
    storage: Storage,
    troupe_name: str,
    closings: Sequence[ConversationClosing],
    picture_link: Callable[[ConversationClosing, str], str],
    staff: bool = False,
) -> Iterator[str]:
    """Every history of a conversation as Markdown, a part at a time: one held in
    Horatio (#1510) as one on Discord. Hidden messages' words only for staff."""
    for n, closing in enumerate(closings):
        found = manifest(storage, closing)
        here = found.get("place") == conversations.HORATIO
        names = conversations.listed([str(c.get("name")) for c in found.get("characters") or []])
        threads = thread_names(found)
        dates = (
            f", from {day(closing.first_at)} to {day(closing.last_at)}" if closing.first_at else ""
        )
        count = f"{closing.messages} {'message' if closing.messages == 1 else 'messages'}"
        where = "in Horatio" if here else f"on {troupe_name}'s Discord"
        title = closing.channel_name if here else f"#{closing.channel_name}"
        # Ended by a member (#1507): who, and their summary.
        ended = (
            f"\n{found.get('ended_by') or 'A member'} ended it:\n\n{quoted(closing.summary, 1)}\n"
            if closing.summary
            else ""
        )
        # Its history so far, kept as it went on hold (#1508).
        kept = (
            f"Put on hold on {day(closing.closed_at)}, when Horatio kept its {count} so far."
            if closing.reason == "held"
            else f"Closed on {day(closing.closed_at)}, when Horatio kept its {count}."
        )
        yield (
            f"{'' if n == 0 else chr(10)}# {title}\n\n"
            f"A private conversation between {names} {where}{dates}. {kept}\n{ended}"
        )
        thread: str | None = None

        def link(name: str, closing: ConversationClosing = closing) -> str:
            return picture_link(closing, name)

        for p in range(1, closing.parts + 1):
            out: list[str] = []
            for message in part(storage, closing, p):
                message = shown(message, staff)
                inside = message.get("thread")
                if inside and inside != thread:
                    out.append(f"> **Thread: {threads.get(str(inside), 'thread')}**")
                thread = inside
                out.append(message_markdown(message, link, 2 if inside else 1))
            yield "\n" + "\n\n".join(out) + "\n"
