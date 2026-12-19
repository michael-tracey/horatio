"""Closing private conversations (#1466), against a fake Discord and a folder standing in
for the bucket: the idle rule from the channels list and the threads, the week's
warning and a message cancelling it, saving the channel and every thread (active,
archived public, archived private) page by page with pictures, pins and reactions,
deleting only once everything is written and checked, reopening with a link to the
history, and the Cloud Storage backend against a fake Google."""

import base64
import gzip
import hashlib
import io
import json
import uuid
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import unquote

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import (
    conversation_closing,
    conversation_history,
    conversation_storage,
    conversations,
    discord_channels,
)
from horatio.config import get_settings
from horatio.connectors import discord
from horatio.models import Conversation, ConversationClosing, ConversationPrompt
from tests.test_conversations import FakeTalk, Talk
from tests.test_discord_channels import OTHER, PLAYER
from tests.test_discord_connector import BOT, Posted, read_body

CDN = "https://cdn.discordapp.com/attachments"
PUBLIC_THREAD, PRIVATE_THREAD = 11, 12


def png(width: int, height: int) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (width, height), (120, 30, 30)).save(out, "PNG")
    return out.getvalue()


class FakeHistory(FakeTalk):
    """The fake Discord with messages in channels and threads, read 100 at a time; a
    server's active threads; a channel's archived threads, public and private (which
    need Manage Threads), a page at a time; attachments on its CDN; and deleting a
    channel."""

    def __init__(self) -> None:
        super().__init__()
        # Messages by channel or thread id.
        self.history: dict[str, list[dict[str, Any]]] = {}
        self.threads: list[dict[str, Any]] = []
        self.files: dict[str, bytes] = {}
        self.deleted: list[str] = []
        self.pages: list[tuple[str, str]] = []
        self.thread_page = 2
        self.refuse_reading: list[tuple[int, dict[str, Any]]] = []
        # When the bot's messages are posted, for their ids.
        self.clock = conversations.now()

    def handle(self, request: httpx.Request) -> httpx.Response:
        if request.url.host == "cdn.discordapp.com":
            data = self.files.get(str(request.url))
            return httpx.Response(200, content=data) if data else httpx.Response(404)
        path = request.url.path.removeprefix("/api/v10")
        bits = path.split("/")
        if path.endswith("/threads/active") and request.method == "GET":
            return httpx.Response(
                200,
                json={"threads": [t for t in self.threads if not t["archived"]], "members": []},
            )
        if len(bits) == 4 and bits[1] == "channels" and bits[3] == "messages":
            if request.method == "POST" and not self.next:
                # The bot's own message, with an id of its time, read back with the rest.
                body, files = read_body(request)
                assert body["allowed_mentions"] == {"parse": []}
                self.posted.append((bits[2], body.get("content", "")))
                said = self.say(bits[2], self.clock, body.get("content", ""), author=BOT)
                self.messages[said["id"]] = Posted(bits[2], body, files)
                return httpx.Response(200, json={"id": said["id"]})
            if request.method == "GET":
                if self.refuse_reading:
                    code, body = self.refuse_reading.pop(0)
                    return httpx.Response(code, json=body)
                after = int(request.url.params.get("after", "0"))
                limit = int(request.url.params.get("limit", "50"))
                self.pages.append((bits[2], str(after)))
                found = [m for m in self.history.get(bits[2], []) if int(m["id"]) > after]
                found = sorted(found, key=lambda m: int(m["id"]))[:limit]
                # Discord gives them newest first.
                return httpx.Response(200, json=list(reversed(found)))
        if len(bits) == 6 and bits[3] == "threads" and bits[4] == "archived":
            private = bits[5] == "private"
            if private and not self.bot_role & discord.MANAGE_THREADS:
                return httpx.Response(403, json={"message": "Missing Permissions", "code": 50013})
            kind = PRIVATE_THREAD if private else PUBLIC_THREAD
            found = sorted(
                (
                    t
                    for t in self.threads
                    if t["archived"] and t["parent_id"] == bits[2] and t["type"] == kind
                ),
                key=lambda t: t["thread_metadata"]["archive_timestamp"],
                reverse=True,
            )
            before = request.url.params.get("before")
            if before:
                found = [t for t in found if t["thread_metadata"]["archive_timestamp"] < before]
            page = found[: self.thread_page]
            return httpx.Response(
                200,
                json={
                    "threads": page,
                    "members": [],
                    "has_more": len(found) > self.thread_page,
                },
            )
        if len(bits) == 3 and bits[1] == "channels" and request.method == "DELETE":
            for found in [self.channels, *self.others.values()]:
                channel = next((c for c in found if c["id"] == bits[2]), None)
                if channel is not None:
                    found.remove(channel)
                    self.deleted.append(bits[2])
                    return httpx.Response(200, json=channel)
            return httpx.Response(404, json={"message": "Unknown Channel", "code": 10003})
        return super().handle(request)

    def say(
        self,
        where: str,
        at: datetime,
        text: str,
        author: str = PLAYER,
        **more: Any,
    ) -> dict[str, Any]:
        """A message written at `at` in a channel or thread."""
        found = self.history.setdefault(where, [])
        message_id = str(discord.snowflake_at(at) + len(found) + 1)
        names = {PLAYER: "nightowl", OTHER: "bramble", BOT: "Horatio"}
        message = {
            "id": message_id,
            "type": 0,
            "content": text,
            "author": {
                "id": author,
                "username": names.get(author, "someone"),
                "bot": author == BOT,
            },
            "edited_timestamp": None,
            "pinned": False,
            "attachments": [],
            "reactions": [],
            **more,
        }
        found.append(message)
        for channel in [*self.channels, *(c for o in self.others.values() for c in o)]:
            if channel["id"] == where:
                channel["last_message_id"] = message_id
        for thread in self.threads:
            if thread["id"] == where:
                thread["last_message_id"] = message_id
        return message

    def thread(
        self,
        parent: str,
        thread_id: str,
        name: str,
        *,
        private: bool = False,
        archived_at: datetime | None = None,
    ) -> dict[str, Any]:
        made = {
            "id": thread_id,
            "parent_id": parent,
            "name": name,
            "type": PRIVATE_THREAD if private else PUBLIC_THREAD,
            "archived": archived_at is not None,
            "thread_metadata": {
                "archived": archived_at is not None,
                "archive_timestamp": (archived_at or datetime(2026, 1, 1)).isoformat(),
            },
            "last_message_id": thread_id,
        }
        self.threads.append(made)
        return made


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeHistory]:
    server = FakeHistory()
    settings = get_settings()
    monkeypatch.setattr(settings, "discord_client_id", "app-id")
    monkeypatch.setattr(settings, "discord_client_secret", "app-secret")
    monkeypatch.setattr(settings, "discord_bot_token", "test-token")
    monkeypatch.setattr(discord, "transport", httpx.MockTransport(server.handle))
    monkeypatch.setattr(discord, "sleep", server.waits.append)
    yield server


@pytest.fixture
def kept(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """The folder standing in for the bucket."""
    root = tmp_path / "kept"
    monkeypatch.setattr(get_settings(), "conversations_dir", str(root))
    monkeypatch.setattr(get_settings(), "conversations_bucket", None)
    return root


@pytest.fixture
def talk(client_for: Callable[[], TestClient], session: Session, fake: FakeHistory) -> Talk:
    return Talk(client_for, session, fake)


def made(talk: Talk) -> Conversation:
    """Agnès and Marcus's conversation, made on Discord."""
    asked = talk.asked()["conversation"]
    talk.work()
    return talk.conversation(asked["id"])


def daily_check(talk: Talk, at: datetime) -> None:
    row = discord_channels.locked(talk.session, uuid.UUID(talk.troupe.id))
    assert row is not None
    discord_channels.check(talk.session, row, at)
    talk.session.flush()


def parts_of(root: Path, closing: ConversationClosing) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    for n in range(1, closing.parts + 1):
        with gzip.open(root / closing.path / conversation_history.part_name(n), "rt") as f:
            found += json.load(f)["messages"]
    return found


def closings(talk: Talk, conversation: Conversation) -> list[ConversationClosing]:
    return list(
        talk.session.scalars(
            select(ConversationClosing)
            .where(ConversationClosing.conversation_id == conversation.id)
            .order_by(ConversationClosing.closed_at)
        )
    )


# --- the idle rule -------------------------------------------------------------------------


def test_an_idle_conversation_is_warned_and_closed_with_every_thread_kept(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    conversation = made(talk)
    channel = str(conversation.channel_id)
    start = conversations.now() + timedelta(hours=1)
    first = fake.say(channel, start, "Meet me at the docks.", pinned=True)
    first["reactions"] = [
        {"emoji": {"name": "🦇", "id": None}, "count": 2},
        {"emoji": {"name": "fang", "id": "77"}, "count": 1},
    ]
    picture_url = f"{CDN}/{channel}/555/docks.png"
    fake.files[picture_url] = png(2400, 1200)
    fake.say(
        channel,
        start + timedelta(minutes=5),
        "The map:",
        author=OTHER,
        attachments=[
            {
                "id": "555",
                "filename": "docks.png",
                "size": 5000,
                "content_type": "image/png",
                "url": picture_url,
            },
            {
                "id": "556",
                "filename": "plan.pdf",
                "size": 100,
                "content_type": "application/pdf",
                "url": f"{CDN}/{channel}/556/plan.pdf",
            },
        ],
    )
    # A thread started from the first message, still active; one archived, public; and
    # one private, archived, started on its own after both messages.
    active = fake.thread(channel, first["id"], "the docks")
    fake.say(active["id"], start + timedelta(minutes=10), "Bring a boat.", author=OTHER)
    public = fake.thread(
        channel,
        str(discord.snowflake_at(start + timedelta(minutes=6))),
        "old business",
        archived_at=start + timedelta(days=1),
    )
    fake.say(public["id"], start + timedelta(minutes=7), "Settled.")
    private = fake.thread(
        channel,
        str(discord.snowflake_at(start + timedelta(minutes=20))),
        "secrets",
        private=True,
        archived_at=start + timedelta(days=2),
    )
    fake.say(private["id"], start + timedelta(minutes=21), "Only us.")
    fake.thread_page = 1
    for n in range(2):
        old = fake.thread(
            channel,
            str(discord.snowflake_at(start + timedelta(minutes=30 + n))),
            f"older {n}",
            archived_at=start + timedelta(hours=1 + n),
        )
        fake.say(old["id"], start + timedelta(minutes=31 + n), f"Older {n}.")

    # 40 days on, with nothing written since, the daily check finds it idle.
    at = conversations.now() + timedelta(days=40)
    daily_check(talk, at)

    found = talk.conversation(str(conversation.id))
    assert found.closing_reason == "idle"
    assert found.closing_at == at + timedelta(days=7)
    assert found.last_active_at is not None
    assert found.last_active_at < start + timedelta(days=1)
    for person in (talk.troupe.player, talk.bram):
        assert any(
            "Nobody has written in the private conversation #agnes-wren-marcus-vale for 30 days"
            in n
            for n in talk.bell_of(person)
        ), talk.bell_of(person)
    fake.clock = at
    talk.work(timedelta(days=40))
    warning = next(m for m in fake.messages.values() if "Nobody has written here" in str(m.payload))
    assert warning.channel == channel
    assert "for 30 days, so this conversation closes <t:" in warning.payload["content"]

    # Not due yet: nothing happens.
    assert conversation_closing.close_due(talk.session, at + timedelta(days=6)) == 0

    assert conversation_closing.close_due(talk.session, at + timedelta(days=8)) == 1

    found = talk.conversation(str(conversation.id))
    assert found.state == "closed"
    assert fake.deleted == [channel]
    [closing] = closings(talk, found)
    # Two in the channel, one in each of five threads; and Horatio's End the
    # conversation message (#1507) and its warning.
    assert (closing.messages, closing.threads, closing.pictures) == (9, 5, 1)
    assert closing.path == f"conversations/{talk.troupe.id}/{found.id}/{closing.id}/"
    manifest = json.loads((kept / closing.path / "manifest.json").read_text())
    assert manifest["channel"]["name"] == "agnes-wren-marcus-vale"
    assert [c["name"] for c in manifest["characters"]] == ["Agnès Wren", "Marcus Vale"]
    assert {t["name"]: t["private"] for t in manifest["threads"]} == {
        "the docks": False,
        "old business": False,
        "secrets": True,
        "older 0": False,
        "older 1": False,
    }
    # Horatio's End the conversation message first, then the rest.
    first, *messages = parts_of(kept, closing)
    assert first["author"]["bot"] is True
    # Each thread straight after the message it hangs under.
    assert [(m["text"], m["thread"]) for m in messages][:5] == [
        ("Meet me at the docks.", None),
        ("Bring a boat.", active["id"]),
        ("The map:", None),
        ("Settled.", public["id"]),
        ("Only us.", private["id"]),
    ]
    docks = messages[0]
    assert docks["pinned"] is True
    assert docks["author"]["character"] == "Agnès Wren"
    assert docks["reactions"] == [{"emoji": "🦇", "count": 2}, {"emoji": ":fang:", "count": 1}]
    the_map = messages[2]
    assert the_map["author"]["character"] == "Marcus Vale"
    assert the_map["files"][1] == {"name": "plan.pdf"}
    picture = the_map["files"][0]
    assert picture["picture"] == "555.webp"
    assert (picture["width"], picture["height"]) == (1200, 600)
    with Image.open(kept / closing.path / "pictures" / "555.webp") as image:
        assert (image.format, image.width) == ("WEBP", 1200)
    assert messages[-1]["author"]["character"] == "Horatio"
    assert any(
        "The private Discord conversation #agnes-wren-marcus-vale closed." in m for m in talk.log()
    )


def test_a_busy_thread_keeps_its_channel_open(talk: Talk, fake: FakeHistory) -> None:
    conversation = made(talk)
    channel = str(conversation.channel_id)
    fake.say(channel, conversations.now() + timedelta(hours=1), "Long ago.")
    thread = fake.thread(channel, str(discord.snowflake_at(conversations.now())), "busy")
    at = conversations.now() + timedelta(days=40)
    fake.say(thread["id"], at - timedelta(days=2), "Still talking here.")

    daily_check(talk, at)

    found = talk.conversation(str(conversation.id))
    assert found.closing_at is None
    assert found.last_active_at is not None
    assert at - found.last_active_at < timedelta(days=3)


def test_a_thread_archived_lately_keeps_its_channel_open(talk: Talk, fake: FakeHistory) -> None:
    conversation = made(talk)
    channel = str(conversation.channel_id)
    at = conversations.now() + timedelta(days=40)
    thread = fake.thread(
        channel,
        str(discord.snowflake_at(conversations.now())),
        "quiet now",
        archived_at=at - timedelta(days=1),
    )
    fake.say(thread["id"], at - timedelta(days=3), "Written this week.")

    daily_check(talk, at)

    assert talk.conversation(str(conversation.id)).closing_at is None


def test_any_message_after_the_warning_keeps_it_open(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    conversation = made(talk)
    channel = str(conversation.channel_id)
    at = conversations.now() + timedelta(days=31)
    daily_check(talk, at)
    fake.clock = at
    talk.work(timedelta(days=31))
    assert talk.conversation(str(conversation.id)).closing_reason == "idle"

    # Someone writes the next day: the next daily check lifts it.
    fake.say(channel, at + timedelta(days=1), "Still here!")
    daily_check(talk, at + timedelta(days=2))

    found = talk.conversation(str(conversation.id))
    assert (found.closing_at, found.closing_reason) == (None, None)
    assert any("stays open: someone wrote in it" in m for m in talk.log())

    # Warned again a month later, someone writes after the last daily check: Horatio
    # finds it as it comes to close it, and it stays open.
    later = at + timedelta(days=40)
    daily_check(talk, later)
    fake.clock = later
    talk.work(timedelta(days=72))
    assert talk.conversation(str(conversation.id)).closing_reason == "idle"
    fake.say(channel, later + timedelta(days=6), "Wait!")

    assert conversation_closing.close_due(talk.session, later + timedelta(days=8)) == 1

    found = talk.conversation(str(conversation.id))
    assert (found.state, found.closing_at) == ("made", None)
    assert fake.deleted == []
    assert not list(kept.rglob("*.json*"))


def test_the_idle_days_are_the_troupes_to_set(talk: Talk, fake: FakeHistory) -> None:
    assert talk.settings_put(idle_days=3).status_code == 422
    assert talk.settings_put(idle_days=14).status_code == 204
    assert talk.staff()["settings"]["idle_days"] == 14
    conversation = made(talk)

    daily_check(talk, conversations.now() + timedelta(days=15))

    assert talk.conversation(str(conversation.id)).closing_reason == "idle"
    assert any("closing one nobody writes in for 14 days" in m for m in talk.log())


# --- saving, and failing safely -----------------------------------------------------------


def test_a_large_channel_is_read_and_kept_in_parts(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    conversation = made(talk)
    channel = str(conversation.channel_id)
    start = conversations.now()
    for n in range(2345):
        fake.say(channel, start + timedelta(seconds=n), f"Message {n}.")
    conversations.mark_closing(talk.session, conversation, "archived", start)

    assert conversation_closing.close_due(talk.session, start + timedelta(minutes=1)) == 1

    [closing] = closings(talk, talk.conversation(str(conversation.id)))
    # And Horatio's End the conversation message (#1507), first.
    assert (closing.messages, closing.parts) == (2346, 3)
    read = [p for p in fake.pages if p[0] == channel]
    assert len(read) == 24
    assert read[0] == (channel, "0")
    messages = parts_of(kept, closing)[1:]
    assert [m["text"] for m in messages[998:1001]] == [
        "Message 998.",
        "Message 999.",
        "Message 1000.",
    ]
    manifest = json.loads((kept / closing.path / "manifest.json").read_text())
    assert [p["messages"] for p in manifest["parts"]] == [1000, 1000, 346]


def test_a_failed_write_deletes_nothing_and_is_tried_again(
    talk: Talk, fake: FakeHistory, kept: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    conversation = made(talk)
    channel = str(conversation.channel_id)
    fake.say(channel, conversations.now(), "Keep this.")
    conversations.mark_closing(talk.session, conversation, "archived", conversations.now())
    real = conversation_storage.Folder.put

    def failing(self: conversation_storage.Folder, key: str, path: Path, kind: str) -> None:
        if key.endswith("manifest.json"):
            raise conversation_storage.StorageError("The disk is full.")
        real(self, key, path, kind)

    monkeypatch.setattr(conversation_storage.Folder, "put", failing)
    at = conversations.now() + timedelta(minutes=1)

    assert conversation_closing.close_due(talk.session, at) == 1

    found = talk.conversation(str(conversation.id))
    assert found.state == "made"
    assert fake.deleted == []
    assert found.note is not None and "The disk is full." in found.note
    assert found.closing_try_at == at + timedelta(hours=1)
    assert closings(talk, found) == []
    # What it had written is gone again.
    assert not [p for p in kept.rglob("*") if p.is_file()]
    shown = talk.troupe.player.client.get(f"/conversations/{found.id}").json()
    assert "Horatio couldn't keep its history yet" in shown["note"]
    # Not tried again until the hour is up.
    assert conversation_closing.close_due(talk.session, at + timedelta(minutes=30)) == 0

    monkeypatch.setattr(conversation_storage.Folder, "put", real)
    assert conversation_closing.close_due(talk.session, at + timedelta(hours=2)) == 1
    found = talk.conversation(str(conversation.id))
    assert (found.state, found.note) == ("closed", None)
    assert fake.deleted == [channel]


def test_a_page_discord_wont_give_deletes_nothing(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    conversation = made(talk)
    fake.say(str(conversation.channel_id), conversations.now(), "Keep this.")
    conversations.mark_closing(talk.session, conversation, "archived", conversations.now())
    fake.refuse_reading.append((403, {"message": "Missing Access", "code": 50001}))

    assert conversation_closing.close_due(talk.session, conversations.now()) == 1

    found = talk.conversation(str(conversation.id))
    assert found.state == "made"
    assert fake.deleted == []
    assert found.note is not None
    assert found.note.startswith("Horatio couldn't read its history from Discord yet")


def test_with_nowhere_to_keep_histories_nothing_closes(
    talk: Talk, fake: FakeHistory, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "conversations_dir", None)
    monkeypatch.setattr(get_settings(), "conversations_bucket", None)
    conversation = made(talk)
    conversations.mark_closing(talk.session, conversation, "archived", conversations.now())

    conversation_closing.close_due(talk.session, conversations.now())

    found = talk.conversation(str(conversation.id))
    assert found.state == "made"
    assert fake.deleted == []
    assert found.note == conversation_storage.NOT_SET_UP
    assert talk.staff()["closing_waits"] == conversation_storage.NOT_SET_UP


def test_without_manage_threads_closing_waits_but_channels_are_made(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    fake.bot_role = discord.FOR_CHANNELS | discord.CREATE_INSTANT_INVITE
    conversation = made(talk)
    assert conversation.state == "made"
    conversations.mark_closing(talk.session, conversation, "archived", conversations.now())

    conversation_closing.close_due(talk.session, conversations.now())

    found = talk.conversation(str(conversation.id))
    assert found.state == "made"
    assert found.note == (
        "The Horatio bot needs Manage Threads on Court of Ash to keep its history and close it."
    )
    assert "Manage Threads" in discord.missing(discord.FOR_CHANNELS, discord.FOR_MANAGED)


def test_a_channel_deleted_on_discord_closes_without_a_history(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    conversation = made(talk)
    channel = talk.made("agnes-wren-marcus-vale")
    fake.channels.remove(channel)
    fake.refuse_reading.append((404, {"message": "Unknown Channel", "code": 10003}))
    conversations.mark_closing(talk.session, conversation, "archived", conversations.now())

    assert conversation_closing.close_due(talk.session, conversations.now()) == 1

    found = talk.conversation(str(conversation.id))
    assert found.state == "closed"
    assert closings(talk, found) == []


# --- reopening, by hand, and the troupe's folder ---------------------------------------------


def test_reopened_its_new_channel_links_to_its_history(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    conversation = made(talk)
    fake.say(str(conversation.channel_id), conversations.now(), "First time round.")
    conversations.mark_closing(talk.session, conversation, "archived", conversations.now())
    conversation_closing.close_due(talk.session, conversations.now())
    assert talk.conversation(str(conversation.id)).state == "closed"

    again = talk.asked()["conversation"]
    talk.work()

    assert again["id"] == str(conversation.id)
    found = talk.conversation(str(conversation.id))
    assert found.state == "made"
    said = [m.payload["content"] for m in fake.messages.values() if m.channel == found.channel_id]
    assert said[0] == (
        "This conversation was closed before, and Horatio kept its history:"
        f" {get_settings().public_url}/conversations/{conversation.id}"
    )
    # Then the End the conversation message (#1507).
    assert said[1].startswith("When this conversation is done")
    assert len(said) == 2

    # Closed again, it has a second history.
    conversations.mark_closing(talk.session, found, "archived", conversations.now())
    conversation_closing.close_due(talk.session, conversations.now())
    assert len(closings(talk, found)) == 2


def test_staff_close_keep_and_reopen_by_hand(talk: Talk, fake: FakeHistory, kept: Path) -> None:
    conversation = made(talk)
    session = talk.session
    with pytest.raises(Exception, match="staff"):
        conversation_closing.close_by_hand(session, talk.user(talk.bram), conversation)
    storyteller = talk.user(talk.troupe.storyteller)

    conversation_closing.close_by_hand(session, storyteller, conversation)
    assert conversation.closing_reason == "by_hand"
    conversation_closing.keep_by_hand(session, storyteller, conversation)
    assert conversation.closing_at is None

    conversation_closing.close_by_hand(session, storyteller, conversation)
    conversation_closing.close_due(session, conversations.now())
    found = talk.conversation(str(conversation.id))
    assert found.state == "closed"

    conversation_closing.reopen_by_hand(session, storyteller, found)
    assert found.state == "queued"


def test_deleting_a_troupe_deletes_its_conversations_folder(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    conversation = made(talk)
    fake.say(str(conversation.channel_id), conversations.now(), "Gone with the troupe.")
    conversations.mark_closing(talk.session, conversation, "archived", conversations.now())
    conversation_closing.close_due(talk.session, conversations.now())
    assert list(kept.rglob("manifest.json"))

    gone = conversation_history.forget_troupe(
        conversation_storage.storage(), uuid.UUID(talk.troupe.id)
    )

    assert gone == 2
    assert not list(kept.rglob("*.*"))


def test_unposted_prompts_go_with_the_channel(talk: Talk, fake: FakeHistory, kept: Path) -> None:
    conversation = made(talk)
    conversations.mark_closing(talk.session, conversation, "idle", conversations.now())
    talk.session.add(
        ConversationPrompt(
            conversation_id=conversation.id, kind="idle", character_name="", channel_id="1"
        )
    )
    talk.session.flush()

    conversation_closing.close_due(talk.session, conversations.now())

    # Only the End the conversation message (#1507), posted when it was made, is left.
    assert [
        p.kind
        for p in talk.session.scalars(
            select(ConversationPrompt).where(ConversationPrompt.conversation_id == conversation.id)
        )
    ] == ["end"]


# --- the Cloud Storage bucket -----------------------------------------------------------------


class FakeGoogle:
    """The metadata server's token, and enough of Cloud Storage's JSON API."""

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.tokens = 0

    def handle(self, request: httpx.Request) -> httpx.Response:
        url = request.url
        if url.host == "metadata.google.internal":
            assert request.headers["Metadata-Flavor"] == "Google"
            self.tokens += 1
            return httpx.Response(200, json={"access_token": "tok", "expires_in": 3599})
        assert request.headers["Authorization"] == "Bearer tok"
        assert url.host == "storage.googleapis.com"
        if url.path == "/upload/storage/v1/b/talk/o":
            self.objects[url.params["name"]] = request.read()
            return httpx.Response(200, json={"name": url.params["name"]})
        if url.path == "/storage/v1/b/talk/o":
            prefix = url.params.get("prefix", "")
            return httpx.Response(
                200,
                json={"items": [{"name": k} for k in sorted(self.objects) if k.startswith(prefix)]},
            )
        key = unquote(url.raw_path.decode().split("/o/", 1)[1].split("?")[0])
        if key not in self.objects:
            return httpx.Response(404, json={"error": {"code": 404}})
        if request.method == "DELETE":
            del self.objects[key]
            return httpx.Response(204)
        data = self.objects[key]
        if url.params.get("alt") == "media":
            return httpx.Response(200, content=data)
        md5 = base64.b64encode(hashlib.md5(data).digest()).decode()
        return httpx.Response(200, json={"name": key, "size": str(len(data)), "md5Hash": md5})


def test_the_bucket_is_written_checked_read_and_cleared(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    google = FakeGoogle()
    monkeypatch.setattr(conversation_storage, "transport", httpx.MockTransport(google.handle))
    monkeypatch.setattr(get_settings(), "conversations_bucket", "talk")
    store = conversation_storage.storage()
    assert isinstance(store, conversation_storage.Bucket)
    file = tmp_path / "part.json.gz"
    file.write_bytes(b"x" * 200_000)

    stored = conversation_storage.put_checked(
        store, "conversations/t/c/k/part-0001.json.gz", file, "application/gzip"
    )

    assert stored.size == 200_000
    assert (
        conversation_storage.read(store, "conversations/t/c/k/part-0001.json.gz")
        == file.read_bytes()
    )
    assert store.keys("conversations/t/") == ["conversations/t/c/k/part-0001.json.gz"]
    # One token, used again until it nearly runs out.
    assert google.tokens == 1
    with pytest.raises(FileNotFoundError):
        list(store.stream("conversations/t/nothing"))

    assert conversation_storage.delete_prefix(store, "conversations/t/") == 1
    assert google.objects == {}
