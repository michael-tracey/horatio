"""A made-up history for a conversation, closing it, for development and the e2e suite
(#1466), where there is no Discord to read one from:

    uv run python -m horatio.conversation_samples <conversation id> [messages]

It writes through the same storage and in the same form as a real closing
(horatio.conversation_history): `messages` messages (1,205 unless given, so two parts)
from its characters in turn, one pinned with reactions, one with a picture, and a
thread under the first message. One a member ended (#1507) keeps their summary. Only to
a folder on disk (`HORATIO_CONVERSATIONS_DIR`): it refuses to write to a bucket, which
holds real histories.

    uv run python -m horatio.conversation_samples made <conversation id>

has a queued conversation made, as though on Discord, so its members can end it.
"""

import io
import json
import sys
import uuid
from datetime import timedelta

from PIL import Image
from sqlalchemy.orm import Session

from horatio import conversation_ending, conversation_history, conversations, pictures
from horatio.buckets import Folder
from horatio.connectors import discord
from horatio.conversation_storage import storage
from horatio.models import Conversation, ConversationClosing

MESSAGES = 1205
SAYINGS = (
    "The harbour lights are out again.",
    "Meet me where the river bends.",
    "Did anyone see who left the Elysium early?",
    "I have the letter. It is not what we thought.",
    "Keep this between us for now.",
)


def sample(db: Session, conversation: Conversation, count: int = MESSAGES) -> ConversationClosing:
    """Write a made-up history for the conversation and close it. Commits nothing."""
    store = storage()
    if not isinstance(store, Folder):
        raise SystemExit("Only with HORATIO_CONVERSATIONS_DIR set: never to a bucket.")
    members = conversations.members(db, conversation, left=True)
    names = [m.character_name for m in members] or ["Someone"]
    start = (conversation.made_at or conversations.now()) - timedelta(days=60)
    folder = conversation_history.work_folder()
    try:
        gathered = conversation_history.Gathered(folder)
        (folder / "pictures").mkdir()
        (folder / "threads").mkdir()

        def message(n: int, thread: str | None, text: str, **more: object) -> dict[str, object]:
            at = start + timedelta(minutes=n)
            message_id = discord.snowflake_at(at) + n
            gathered.seen(message_id, False)
            name = names[n % len(names)]
            return {
                "id": str(message_id),
                "at": discord.time_of(message_id).isoformat(),
                "edited": None,
                "author": {
                    "id": str(1000 + n % len(names)),
                    "name": name.split()[0].lower(),
                    "character": name,
                    "bot": False,
                },
                "text": text,
                "type": 0,
                "pinned": False,
                "reactions": [],
                "files": [],
                "reply_to": None,
                "thread": thread,
                **more,
            }

        out = io.BytesIO()
        Image.new("RGB", (1600, 900), (90, 20, 30)).save(out, "PNG")
        width, height = pictures.write_shrunk(out.getvalue(), folder / "pictures" / "900.webp")
        gathered.pictures = 1
        first = message(
            0,
            None,
            "The lighthouse keeper owes us a favour.",
            pinned=True,
            reactions=[{"emoji": "🦇", "count": 2}],
        )
        thread_id = str(first["id"])
        with (folder / "channel.jsonl").open("w", encoding="utf-8") as f:
            f.write(json.dumps(first, ensure_ascii=False) + "\n")
            for n in range(1, count):
                more: dict[str, object] = {}
                if n == 2:
                    more["files"] = [
                        {
                            "name": "harbour.png",
                            "picture": "900.webp",
                            "width": width,
                            "height": height,
                        }
                    ]
                f.write(
                    json.dumps(
                        message(n, None, f"{SAYINGS[n % len(SAYINGS)]} ({n})", **more),
                        ensure_ascii=False,
                    )
                    + "\n"
                )
        gathered.channel_messages = count
        thread_file = folder / "threads" / f"{thread_id}.jsonl"
        with thread_file.open("w", encoding="utf-8") as f:
            # Just after the first message, and before the channel's second.
            reply = {
                **message(0, thread_id, "Which favour? He owes everyone."),
                "id": str(int(thread_id) + 1),
            }
            f.write(json.dumps(reply, ensure_ascii=False) + "\n")
        gathered.threads.append(
            conversation_history.Thread(
                id=thread_id,
                name="the lighthouse",
                private=False,
                archived=True,
                file=thread_file,
                messages=1,
            )
        )
        closing_id = uuid.uuid4()
        title = conversations.title_of(db, conversation).removeprefix("#")
        ended = conversations.ended(conversation)
        reason = conversations.ENDED if ended else conversations.IDLE
        saved = conversation_history.write(
            store,
            gathered,
            troupe_id=conversation.troupe_id,
            conversation_id=conversation.id,
            guild_id=str(conversation.guild_id or ""),
            channel_id=str(conversation.channel_id or ""),
            closing_id=closing_id,
            title=title,
            characters=[(m.character_id, m.character_name) for m in members],
            reason=reason,
            closed_at=conversations.now(),
            summary=conversation.summary if ended else None,
            ended_by=conversation_ending.ended_by(db, conversation),
        )
    finally:
        conversation_history.cleanup(folder)
    closing = ConversationClosing(
        id=saved.closing_id,
        conversation_id=conversation.id,
        troupe_id=conversation.troupe_id,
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
    conversation.closing_reason = reason
    conversation_ending.kept_with(conversation, closing)
    db.add(closing)
    conversations.closed(db, conversation)
    return closing


def made(db: Session, conversation: Conversation) -> None:
    """Have a queued conversation made, as though on Discord: a made-up channel. Commits
    nothing."""
    if conversation.state != conversations.QUEUED:
        raise SystemExit("Only a queued conversation.")
    store = storage()
    if not isinstance(store, Folder):
        raise SystemExit("Only with HORATIO_CONVERSATIONS_DIR set: never with a bucket.")
    conversation.state = conversations.MADE
    conversation.guild_id = "1"
    conversation.channel_id = str(discord.snowflake_at(conversations.now()))
    conversation.channel_name = conversations.title_of(db, conversation).removeprefix("#")
    conversation.made_at = conversations.now()
    conversation.due_at = None


def main(argv: list[str]) -> None:
    from horatio.db import get_sessionmaker

    if not argv or len(argv) > 2:
        raise SystemExit(__doc__)
    if argv[0] == "made":
        with get_sessionmaker()() as db:
            conversation = db.get(Conversation, uuid.UUID(argv[1]))
            if conversation is None:
                raise SystemExit("No such conversation.")
            made(db, conversation)
            db.commit()
        return
    with get_sessionmaker()() as db:
        conversation = db.get(Conversation, uuid.UUID(argv[0]))
        if conversation is None:
            raise SystemExit("No such conversation.")
        closing = sample(db, conversation, int(argv[1]) if len(argv) > 1 else MESSAGES)
        db.commit()
        print(f"Wrote {closing.messages} messages to {closing.path}")


if __name__ == "__main__":
    main(sys.argv[1:])
