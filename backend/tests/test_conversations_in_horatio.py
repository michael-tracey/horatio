"""Conversations held in Horatio, for troupes that don't use Discord (#1510): the
setting and its defaults; a conversation from asking to closing, written as member
characters, final once sent, hidden by staff, told once until read; closing stops
writing and writes the same history a Discord conversation's is, then removes the
messages; changing the setting moves nothing open; the idle rule; and none of it
calls Discord."""

import gzip
import io
import json
import uuid
from collections.abc import Callable, Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from horatio import (
    conversation_closing,
    conversation_messages,
    conversations,
    leaving,
)
from horatio.config import get_settings
from horatio.connectors import discord
from horatio.models import (
    Character,
    Conversation,
    ConversationClosing,
    ConversationMessage,
    ConversationReader,
    User,
)
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_downtimes import member_character
from tests.test_conversations import FakeTalk, Talk
from tests.test_conversations import fake as fake  # noqa: F401  # a fixture, for Talk


class NoDiscord:
    """Discord set up on this site, but any call to it fails the test: nothing about a
    conversation held in Horatio may call it."""

    def __init__(self) -> None:
        self.calls: list[str] = []

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(f"{request.method} {request.url.path}")
        return httpx.Response(500, json={"message": "Horatio called Discord"})


@pytest.fixture
def no_discord(monkeypatch: pytest.MonkeyPatch) -> Iterator[NoDiscord]:
    server = NoDiscord()
    settings = get_settings()
    monkeypatch.setattr(settings, "discord_client_id", "app-id")
    monkeypatch.setattr(settings, "discord_client_secret", "app-secret")
    monkeypatch.setattr(settings, "discord_bot_token", "test-token")
    monkeypatch.setattr(discord, "transport", httpx.MockTransport(server.handle))
    yield server
    assert server.calls == []


@pytest.fixture
def kept(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """The folder standing in for the bucket."""
    root = tmp_path / "kept"
    monkeypatch.setattr(get_settings(), "conversations_dir", str(root))
    monkeypatch.setattr(get_settings(), "conversations_bucket", None)
    return root


class Here:
    """A troupe with no Discord server, and three characters: Agnès Wren (the
    player's), Marcus Vale (Bram's) and Cora Lind (Cass's)."""

    def __init__(self, client_for: Callable[[], TestClient], session: Session) -> None:
        self.troupe = Troupe(client_for, session)
        self.session = session
        self.bram = sign_up(client_for, "bram")
        self.cass = sign_up(client_for, "cass")
        self.agnes = member_character(self.troupe, self.troupe.player, "Agnès Wren")
        self.marcus = member_character(self.troupe, self.bram, "Marcus Vale")
        self.cora = member_character(self.troupe, self.cass, "Cora Lind")

    def asked(
        self,
        person: Person | None = None,
        character: str | None = None,
        others: list[str] | None = None,
    ) -> dict[str, Any]:
        person = person or self.troupe.player
        response = person.client.post(
            f"/characters/{character or self.agnes}/conversations",
            json={"troupe_id": self.troupe.id, "others": others or [self.marcus]},
        )
        assert response.status_code == 200, response.text
        return response.json()["conversation"]

    def conversation(self, conversation_id: str) -> Conversation:
        found = self.session.get_one(Conversation, uuid.UUID(conversation_id))
        self.session.refresh(found)
        return found

    def messages(self, person: Person, conversation_id: str) -> dict[str, Any]:
        response = person.client.get(f"/conversations/{conversation_id}/messages")
        assert response.status_code == 200, response.text
        return response.json()

    def send(
        self, person: Person, conversation_id: str, text: str, as_character: str | None = None
    ) -> Any:
        return person.client.post(
            f"/conversations/{conversation_id}/draft/send",
            json={"text": text, "character_id": as_character},
        )

    def sent(self, person: Person, conversation_id: str, text: str) -> dict[str, Any]:
        response = self.send(person, conversation_id, text)
        assert response.status_code == 200, response.text
        return response.json()

    def settings_put(self, **values: Any) -> Any:
        body = {"mode": "open", "most_characters": 8, "most_open": 20, **values}
        return self.troupe.storyteller.client.put(
            f"/troupes/{self.troupe.id}/conversations/settings", json=body
        )

    def between(self) -> dict[str, Any]:
        response = self.troupe.storyteller.client.get(
            f"/troupes/{self.troupe.id}/between-characters"
        )
        assert response.status_code == 200, response.text
        return response.json()["conversations"]

    def bell_of(self, person: Person) -> list[str]:
        return [n["summary"] for n in person.client.get("/notifications").json()["items"]]

    def told(self, person: Person) -> int:
        return sum("wrote in the private conversation" in n for n in self.bell_of(person))


@pytest.fixture
def here(client_for: Callable[[], TestClient], session: Session, no_discord: NoDiscord) -> Here:
    return Here(client_for, session)


def png(width: int = 1600, height: int = 900) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (width, height), (120, 30, 30)).save(out, "PNG")
    return out.getvalue()


def close_now(here: Here, conversation_id: str) -> None:
    """Staff close it by hand, and the worker's slow round closes it."""
    closed = here.troupe.storyteller.client.post(f"/conversations/{conversation_id}/close")
    assert closed.status_code == 200, closed.text
    assert (
        conversation_closing.close_due(here.session, conversations.now() + timedelta(minutes=1))
        == 1
    )


# --- the setting ---------------------------------------------------------------------------


def test_a_troupe_without_discord_holds_them_in_horatio(here: Here) -> None:
    settings = here.between()
    assert (settings["place"], settings["open_elsewhere"]) == ("horatio", 0)
    # The character's page offers them, held in Horatio.
    found = here.troupe.player.client.get(f"/characters/{here.agnes}/conversations").json()
    [there] = found["troupes"]
    assert (there["unavailable"], there["place"]) == (None, "horatio")


def test_a_troupe_with_discord_keeps_them_there(talk: Talk, fake: FakeTalk) -> None:  # noqa: F811
    settings = talk.between()["conversations"]
    assert settings["place"] == "discord"
    asked = talk.asked()["conversation"]
    assert (asked["place"], asked["state"]) == ("discord", "queued")
    # Disconnecting the server doesn't move them to Horatio: a storyteller chooses.
    gone = talk.troupe.storyteller.client.delete(f"/troupes/{talk.troupe.id}/discord")
    assert gone.status_code == 204
    assert talk.between()["conversations"]["place"] == "discord"


@pytest.fixture
def talk(client_for: Callable[[], TestClient], session: Session, fake: FakeTalk) -> Talk:  # noqa: F811
    return Talk(client_for, session, fake)


def test_changing_the_setting_leaves_open_ones_where_they_are(here: Here) -> None:
    first = here.asked()
    assert (first["place"], first["state"]) == ("horatio", "made")

    assert here.settings_put(place="discord").status_code == 204

    settings = here.between()
    assert (settings["place"], settings["open_elsewhere"]) == ("discord", 1)
    assert settings["needs"] is not None  # It says Discord needs a server connected.
    # The open one stays in Horatio, and can still be written in.
    assert here.conversation(first["id"]).place == "horatio"
    assert here.sent(here.troupe.player, first["id"], "Still here.")["text"] == "Still here."
    # A new one goes to Discord (where, with no server, it waits).
    second = here.asked(others=[here.cora])
    assert (second["place"], second["state"]) == ("discord", "queued")
    # Leaving the place out of the settings leaves it as it is.
    assert here.settings_put(mode="approval").status_code == 204
    assert here.between()["place"] == "discord"
    assert any(
        "had the troupe's private conversations held on Discord from now on; 1 still open" in m
        for m in log_of(here)
    )


def log_of(here: Here) -> list[str]:
    response = here.troupe.lead.client.get(f"/troupes/{here.troupe.id}/log")
    assert response.status_code == 200, response.text
    return [e["message"] for e in response.json()]


# --- a conversation in Horatio ---------------------------------------------------------------


def test_a_conversation_in_horatio_from_asking_to_its_history(here: Here, kept: Path) -> None:
    player, bram, staff = here.troupe.player, here.bram, here.troupe.storyteller
    asked = here.asked()
    cid = asked["id"]
    assert asked["title"] == "Agnès Wren and Marcus Vale"
    assert asked["link"] is None
    assert any("is open in Horatio" in n for n in here.bell_of(bram))

    # Agnès's player writes a draft, changes it, and throws it away: only they see it.
    draft = player.client.put(f"/conversations/{cid}/draft", json={"text": "Hello?"})
    assert draft.status_code == 200, draft.text
    assert here.messages(player, cid)["draft"]["text"] == "Hello?"
    assert here.messages(bram, cid)["draft"] is None
    assert here.messages(bram, cid)["messages"] == []
    changed = player.client.put(f"/conversations/{cid}/draft", json={"text": "Good evening."})
    assert changed.json()["text"] == "Good evening."
    assert player.client.delete(f"/conversations/{cid}/draft").status_code == 204
    assert here.messages(player, cid)["draft"] is None

    # Sent, as Agnès; Bram is told once, not per message, until he has read it.
    first = here.sent(player, cid, "Meet me where the **river** bends.")
    assert (first["character_name"], first["mine"]) == ("Agnès Wren", True)
    assert here.told(bram) == 1
    here.sent(player, cid, "Come alone.")
    assert here.told(bram) == 1
    read = here.messages(bram, cid)
    assert [m["text"] for m in read["messages"]] == [
        "Meet me where the **river** bends.",
        "Come alone.",
    ]
    assert [w["name"] for w in read["write_as"]] == ["Marcus Vale"]
    assert read["why_not"] is None
    here.sent(player, cid, "Midnight.")
    assert here.told(bram) == 2
    # The writer isn't told of their own.
    assert here.told(player) == 0

    # Bram writes back as Marcus, not as a character of someone else's.
    assert here.send(bram, cid, "Not as her.", here.agnes).status_code == 403
    reply = here.sent(bram, cid, "I'll be there.")
    assert reply["character_name"] == "Marcus Vale"

    # A sent message is final: no way to change or delete it.
    message_id = first["id"]
    assert player.client.put(
        f"/conversations/{cid}/messages/{message_id}", json={"text": "x"}
    ).status_code in (404, 405)
    assert player.client.delete(f"/conversations/{cid}/messages/{message_id}").status_code in (
        404,
        405,
    )
    stored = here.session.get_one(ConversationMessage, uuid.UUID(message_id))
    assert stored.text == "Meet me where the **river** bends."

    # Staff read it, but don't write as staff; they hide a message, which members see
    # as hidden.
    staff_read = here.messages(staff, cid)
    assert staff_read["write_as"] == []
    assert staff_read["why_not"] is not None
    assert staff_read["can_hide"] is True
    assert here.send(staff, cid, "As staff.").status_code == 403
    assert (
        player.client.put(
            f"/conversations/{cid}/messages/{reply['id']}/hidden", json={"hidden": True}
        ).status_code
        == 403
    )
    hidden = staff.client.put(
        f"/conversations/{cid}/messages/{reply['id']}/hidden", json={"hidden": True}
    )
    assert hidden.status_code == 200, hidden.text
    seen = next(m for m in here.messages(player, cid)["messages"] if m["id"] == reply["id"])
    assert (seen["hidden"], seen["text"]) == (True, "")
    seen = next(m for m in here.messages(staff, cid)["messages"] if m["id"] == reply["id"])
    assert (seen["hidden"], seen["text"]) == (True, "I'll be there.")
    assert any("hid Marcus Vale's message" in m for m in log_of(here))

    # A picture, attached before sending; its writer sees it at once, the rest once sent.
    attached = player.client.post(
        f"/conversations/{cid}/draft/pictures",
        files={"file": ("river.png", png(), "image/png")},
    )
    assert attached.status_code == 200, attached.text
    [picture] = attached.json()["files"]
    assert (picture["name"], picture["width"]) == ("river.png", 1200)
    assert player.client.get(picture["picture"].removeprefix("/api")).status_code == 200
    assert bram.client.get(picture["picture"].removeprefix("/api")).status_code == 404
    here.sent(player, cid, "The bend, as it looks tonight.")
    assert bram.client.get(picture["picture"].removeprefix("/api")).status_code == 200
    assert here.session.scalar(select(func.count()).select_from(ConversationMessage)) == 5
    before = [
        (m.number, m.character_name, m.text, m.hidden_at is not None, m.files)
        for m in here.session.scalars(
            select(ConversationMessage)
            .where(ConversationMessage.conversation_id == uuid.UUID(cid))
            .order_by(ConversationMessage.sent_at)
        )
    ]

    # Staff don't end it as staff; Bram ends it as Marcus, with a summary (#1507). Nobody
    # can write once it's ended; the worker keeps its whole history, then its messages go.
    summary = "Marcus agreed to meet Agnès at the river."
    assert staff.client.post(f"/conversations/{cid}/end", json={"summary": "x"}).status_code == 403
    ended = bram.client.post(f"/conversations/{cid}/end", json={"summary": summary})
    assert ended.status_code == 200, ended.text
    assert here.send(player, cid, "Wait!").status_code == 409
    assert here.messages(player, cid)["why_not"] is not None
    assert (
        conversation_closing.close_due(here.session, conversations.now() + timedelta(minutes=1))
        == 1
    )
    assert here.conversation(cid).state == "closed"
    assert here.send(player, cid, "Too late.").status_code == 409
    assert (
        here.session.scalar(
            select(func.count())
            .select_from(ConversationMessage)
            .where(ConversationMessage.conversation_id == uuid.UUID(cid))
        )
        == 0
    )
    assert (
        here.session.scalar(
            select(func.count())
            .select_from(ConversationReader)
            .where(ConversationReader.conversation_id == uuid.UUID(cid))
        )
        == 0
    )
    assert not (kept / "conversations" / here.troupe.id / cid / "open").exists()

    # The same history a Discord conversation's is, read by members and staff alike.
    closing = here.session.scalars(
        select(ConversationClosing).where(ConversationClosing.conversation_id == uuid.UUID(cid))
    ).one()
    assert (closing.channel_name, closing.messages, closing.pictures, closing.parts) == (
        "Agnès Wren and Marcus Vale",
        5,
        1,
        1,
    )
    folder = kept / closing.path
    manifest = json.loads((folder / "manifest.json").read_text())
    assert manifest["place"] == "horatio"
    # The summary sits beside the whole history, never instead of it.
    assert (manifest["summary"], manifest["ended_by"]) == (summary, "bram")
    assert (closing.reason, closing.summary) == ("ended", summary)
    assert here.conversation(cid).summary is None
    assert [c["name"] for c in manifest["characters"]] == ["Agnès Wren", "Marcus Vale"]
    stored_part = json.loads(gzip.decompress((folder / "part-0001.json.gz").read_bytes()))
    # The whole of it is kept: every message, the hidden one marked so, and its picture.
    assert [
        (int(m["id"]), m["author"]["character"], m["text"], m["hidden"])
        for m in stored_part["messages"]
    ] == [(n, who, text, hidden) for n, who, text, hidden, _ in before]
    [picture_file] = [f for *_, files in before for f in files]
    assert (folder / "pictures" / picture_file["picture"]).stat().st_size > 0
    assert stored_part["messages"][4]["files"][0]["picture"] == picture_file["picture"]
    assert set(stored_part["messages"][0]) >= {
        "id",
        "at",
        "edited",
        "author",
        "text",
        "type",
        "pinned",
        "reactions",
        "files",
        "reply_to",
        "thread",
    }
    for person in (player, bram, staff):
        history = person.client.get(f"/conversations/{cid}/history").json()
        [kept_one] = history["histories"]
        part = person.client.get(f"/conversations/{cid}/history/{kept_one['id']}/parts/1").json()[
            "messages"
        ]
        assert [m["author"]["character"] for m in part] == [
            "Agnès Wren",
            "Agnès Wren",
            "Agnès Wren",
            "Marcus Vale",
            "Agnès Wren",
        ]
        assert all(m["markdown"] for m in part)
        hidden_one = part[3]
        assert hidden_one["hidden"] is True
        assert hidden_one["text"] == ("I'll be there." if person is staff else "")
        [file] = part[4]["files"]
        assert person.client.get(file["picture"].removeprefix("/api")).status_code == 200
    markdown = bram.client.get(f"/conversations/{cid}/history/markdown").text
    assert "A private conversation between Agnès Wren and Marcus Vale in Horatio" in markdown
    assert "I'll be there." not in markdown


def test_a_conversation_of_three_keeps_its_name_as_written(here: Here) -> None:
    response = here.troupe.player.client.post(
        f"/characters/{here.agnes}/conversations",
        json={
            "troupe_id": here.troupe.id,
            "others": [here.marcus, here.cora],
            "name": "The  Boathouse",
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["conversation"]["title"] == "The Boathouse"


def test_a_player_with_two_characters_in_it_picks_which_speaks(here: Here) -> None:
    odile = member_character(here.troupe, here.troupe.player, "Odile Thorn")
    response = here.troupe.player.client.post(
        f"/characters/{here.agnes}/conversations",
        json={"troupe_id": here.troupe.id, "others": [here.marcus, odile], "name": "Sisters"},
    )
    assert response.status_code == 200, response.text
    cid = response.json()["conversation"]["id"]
    mine = here.messages(here.troupe.player, cid)["write_as"]
    assert [c["name"] for c in mine] == ["Agnès Wren", "Odile Thorn"]
    sent = here.send(here.troupe.player, cid, "It's me.", odile)
    assert sent.status_code == 200, sent.text
    assert sent.json()["character_name"] == "Odile Thorn"
    # Bram is told by the character who spoke.
    assert any(
        "Odile Thorn wrote in the private conversation Sisters" in n
        for n in here.bell_of(here.bram)
    )


def test_approval_comes_first_and_then_it_opens_in_horatio(here: Here) -> None:
    assert here.settings_put(mode="approval").status_code == 204
    asked = here.asked()
    assert (asked["place"], asked["state"]) == ("horatio", "waiting")
    assert here.send(here.troupe.player, asked["id"], "Hello?").status_code == 409
    approved = here.troupe.storyteller.client.post(f"/conversations/{asked['id']}/approve")
    assert approved.status_code == 200, approved.text
    assert approved.json()["state"] == "made"
    assert any("it is open in Horatio" in n for n in here.bell_of(here.troupe.player))
    assert any("is open in Horatio" in n for n in here.bell_of(here.bram))
    assert here.send(here.troupe.player, asked["id"], "Hello?").status_code == 200


def test_closing_stops_writing_until_it_has_closed(here: Here, kept: Path) -> None:
    cid = here.asked()["id"]
    here.sent(here.troupe.player, cid, "One last thing.")
    closed = here.troupe.storyteller.client.post(f"/conversations/{cid}/close")
    assert closed.status_code == 200, closed.text
    # Marked to close now: nobody writes, though its history isn't written yet.
    response = here.send(here.bram, cid, "Wait!")
    assert response.status_code == 409
    assert "closing" in response.json()["detail"]
    assert here.messages(here.bram, cid)["why_not"] is not None


def test_without_storage_it_waits_to_close_and_takes_no_pictures(
    here: Here, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "conversations_dir", None)
    monkeypatch.setattr(get_settings(), "conversations_bucket", None)
    cid = here.asked()["id"]
    assert here.messages(here.troupe.player, cid)["pictures"] is False
    attached = here.troupe.player.client.post(
        f"/conversations/{cid}/draft/pictures",
        files={"file": ("river.png", png(), "image/png")},
    )
    assert attached.status_code == 409
    here.sent(here.troupe.player, cid, "Still talking.")
    assert here.troupe.storyteller.client.post(f"/conversations/{cid}/close").status_code == 200
    assert (
        conversation_closing.close_due(here.session, conversations.now() + timedelta(minutes=1))
        == 1
    )
    conversation = here.conversation(cid)
    assert conversation.state == "made"
    assert conversation.note is not None and "nowhere to keep" in conversation.note
    assert here.between()["closing_waits"] is not None


def test_an_idle_one_is_warned_and_a_message_keeps_it_open(here: Here, kept: Path) -> None:
    cid = here.asked()["id"]
    conversation = here.conversation(cid)
    days = conversations.IDLE_DAYS
    at = conversations.now() + timedelta(days=days + 1)
    assert conversation_messages.check_idle(here.session, at) == 1
    conversation = here.conversation(cid)
    assert (conversation.closing_reason, conversation.closing_at) == (
        "idle",
        at + conversation_closing.NOTICE,
    )
    said = here.messages(here.troupe.player, cid)["messages"]
    assert said[-1]["by_horatio"] is True
    assert f"Nobody has written here for {days} days" in said[-1]["text"]
    assert any(
        "Nobody has written in the private conversation" in n for n in here.bell_of(here.bram)
    )
    # Warned, it can still be written in, and a message keeps it open.
    here.sent(here.bram, cid, "Still here.")
    conversation = here.conversation(cid)
    assert (conversation.closing_reason, conversation.closing_at) == (None, None)
    # Not idle again until the days have passed since.
    soon = conversations.now() + timedelta(days=days - 1)
    assert conversation_messages.check_idle(here.session, soon) == 0


def test_an_idle_one_closes_with_its_history(here: Here, kept: Path) -> None:
    cid = here.asked()["id"]
    here.sent(here.troupe.player, cid, "Anyone?")
    at = conversations.now() + timedelta(days=conversations.IDLE_DAYS + 1)
    assert conversation_messages.check_idle(here.session, at) == 1
    later = at + conversation_closing.NOTICE + timedelta(minutes=1)
    assert conversation_closing.close_due(here.session, later) == 1
    assert here.conversation(cid).state == "closed"
    [closing] = here.session.scalars(
        select(ConversationClosing).where(ConversationClosing.conversation_id == uuid.UUID(cid))
    ).all()
    # Agnès's message, and Horatio's warning.
    assert (closing.reason, closing.messages) == ("idle", 2)


def test_a_character_dying_is_said_in_the_conversation(here: Here) -> None:
    cid = here.asked()["id"]
    marcus = here.session.get_one(Character, uuid.UUID(here.marcus))
    bram = here.session.get_one(User, uuid.UUID(here.bram.id))
    leaving.retire(here.session, bram, marcus, "final_death", "", listed=False)
    said = here.messages(here.troupe.player, cid)["messages"]
    assert said[-1]["by_horatio"] is True
    assert "Marcus Vale has met Final Death, so this conversation closes" in said[-1]["text"]


@pytest.mark.parametrize("trouble", ["write", "picture"])
def test_nothing_is_removed_unless_the_whole_history_is_kept(
    here: Here, kept: Path, monkeypatch: pytest.MonkeyPatch, trouble: str
) -> None:
    from horatio import conversation_history
    from horatio.conversation_storage import StorageError

    cid = here.asked()["id"]
    attached = here.troupe.player.client.post(
        f"/conversations/{cid}/draft/pictures",
        files={"file": ("river.png", png(), "image/png")},
    )
    assert attached.status_code == 200, attached.text
    here.sent(here.troupe.player, cid, "The river.")
    here.sent(here.bram, cid, "I see it.")
    if trouble == "write":
        # A file that won't write, or doesn't read back as written.
        def refuse(*_: Any, **__: Any) -> Any:
            raise StorageError("part-0001.json.gz didn't read back as it was written.")

        monkeypatch.setattr(conversation_history, "put_checked", refuse)
    else:
        # A picture gone from where it was kept.
        [name] = [f["picture"].rsplit("/", 1)[1] for f in attached.json()["files"]]
        (kept / "conversations" / here.troupe.id / cid / "open" / "pictures" / name).unlink()

    close_now(here, cid)

    conversation = here.conversation(cid)
    assert conversation.state == "made"
    assert conversation.note is not None and "couldn't keep its history" in conversation.note
    assert (
        here.session.scalar(
            select(func.count())
            .select_from(ConversationMessage)
            .where(ConversationMessage.conversation_id == uuid.UUID(cid))
        )
        == 2
    )
    assert (
        here.session.scalar(
            select(func.count())
            .select_from(ConversationClosing)
            .where(ConversationClosing.conversation_id == uuid.UUID(cid))
        )
        == 0
    )
    # Nothing half-written is left behind as a history.
    histories = kept / "conversations" / here.troupe.id / cid
    assert not list(histories.glob("*/manifest.json"))
    assert not list(histories.glob("*/part-*.json.gz"))


def test_the_limits_apply_in_horatio_too(here: Here) -> None:
    assert here.settings_put(most_open=1).status_code == 204
    here.asked()
    # Agnès is in as many open conversations as the troupe allows.
    response = here.troupe.player.client.post(
        f"/characters/{here.agnes}/conversations",
        json={"troupe_id": here.troupe.id, "others": [here.cora]},
    )
    assert response.status_code == 409, response.text
    assert "as many open conversations" in response.json()["detail"]


def test_a_characters_own_limit_applies_in_horatio_too(here: Here) -> None:
    assert here.settings_put(most_open=1).status_code == 204
    raised = here.troupe.storyteller.client.put(
        f"/characters/{here.agnes}/conversations/limits",
        json={"troupe_id": here.troupe.id, "most_open": 2},
    )
    assert raised.status_code == 204, raised.text
    here.asked()
    second = here.asked(others=[here.cora])
    assert (second["place"], second["state"]) == ("horatio", "made")
