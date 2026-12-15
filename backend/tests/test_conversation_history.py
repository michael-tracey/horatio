"""Reading closed conversations' histories (#1466): a part at a time, pictures, search,
Markdown, who may read them (members, those who left, staff), closing, keeping open
and reopening by hand, the staff's list by last activity with each server's fullness,
and the troupe's .zip, made at once or by the worker."""

import io
import uuid
import zipfile
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import (
    conversation_closing,
    conversation_exports,
    conversation_samples,
    conversations,
    discord_channels,
)
from horatio.config import get_settings
from horatio.models import Conversation, ConversationClosing
from tests.test_conversation_closing import FakeHistory
from tests.test_conversation_closing import fake as history_fake
from tests.test_conversation_closing import kept as history_kept
from tests.test_conversations import Talk

fake = history_fake
kept = history_kept


@pytest.fixture
def talk(client_for: Callable[[], TestClient], session: Session, fake: FakeHistory) -> Talk:
    return Talk(client_for, session, fake)


def closed(talk: Talk, count: int = 1205) -> tuple[Conversation, ConversationClosing]:
    """Agnès and Marcus's conversation, made and closed with a made-up history."""
    asked = talk.asked()["conversation"]
    talk.work()
    conversation = talk.conversation(asked["id"])
    closing = conversation_samples.sample(talk.session, conversation, count)
    talk.session.flush()
    return conversation, closing


def test_members_and_staff_read_a_history_a_part_at_a_time(talk: Talk, kept: Path) -> None:
    conversation, closing = closed(talk)
    base = f"/conversations/{conversation.id}/history"

    found = talk.troupe.player.client.get(base).json()
    [history] = found["histories"]
    assert (history["messages"], history["parts"], history["threads"]) == (1206, 2, 1)
    assert (found["can_close"], found["can_reopen"]) == (False, False)

    first = talk.troupe.player.client.get(f"{base}/{closing.id}/parts/1").json()
    assert (first["part"], first["parts"], len(first["messages"])) == (1, 2, 1000)
    opening, reply = first["messages"][:2]
    assert opening["text"] == "The lighthouse keeper owes us a favour."
    assert opening["pinned"] is True
    assert opening["reactions"] == [{"emoji": "🦇", "count": 2}]
    # The thread's message straight after the one it started from, with its name.
    assert (reply["thread"], reply["thread_name"]) == (opening["id"], "the lighthouse")
    picture = first["messages"][3]["files"][0]
    assert picture["name"] == "harbour.png"
    assert picture["picture"].endswith(f"/history/{closing.id}/pictures/900.webp")
    second = talk.troupe.player.client.get(f"{base}/{closing.id}/parts/2").json()
    assert len(second["messages"]) == 206
    assert talk.troupe.player.client.get(f"{base}/{closing.id}/parts/3").status_code == 404

    shown = talk.troupe.player.client.get(picture["picture"].removeprefix("/api"))
    assert shown.status_code == 200
    assert shown.headers["content-type"] == "image/webp"
    assert shown.headers["cache-control"].startswith("private")
    bad = talk.troupe.player.client.get(f"{base}/{closing.id}/pictures/..%2Fmanifest.json")
    assert bad.status_code == 404

    # Staff read it, and may reopen it; someone not in it may not even see it's there.
    staff = talk.troupe.storyteller.client.get(base).json()
    assert (staff["can_reopen"], staff["can_close"]) == (True, False)
    assert talk.cass.client.get(base).status_code == 404
    assert talk.cass.client.get(f"{base}/{closing.id}/parts/1").status_code == 404
    assert talk.cass.client.get(picture["picture"].removeprefix("/api")).status_code == 404


def test_a_character_who_left_still_reads_it(talk: Talk, kept: Path) -> None:
    asked = talk.asked(others=[talk.marcus, talk.cora], name="The Boathouse")["conversation"]
    talk.work()
    taken = talk.troupe.storyteller.client.delete(
        f"/conversations/{asked['id']}/characters/{talk.cora}"
    )
    assert taken.status_code == 200, taken.text
    conversation = talk.conversation(asked["id"])
    conversation_samples.sample(talk.session, conversation, 10)
    talk.session.flush()

    assert talk.cass.client.get(f"/conversations/{asked['id']}/history").status_code == 200
    # Its page too, though Cora is no longer in it; she changes nothing there.
    page = talk.cass.client.get(f"/conversations/{asked['id']}").json()
    assert (page["can_add"], page["can_rename"]) == (False, False)


def test_searching_within_a_conversation(talk: Talk, kept: Path) -> None:
    conversation, closing = closed(talk)
    base = f"/conversations/{conversation.id}/history/search"

    hits = talk.troupe.player.client.get(base, params={"q": "LIGHTHOUSE favour"}).json()
    assert [(h["part"], h["message"]["text"]) for h in hits] == [
        (1, "The lighthouse keeper owes us a favour.")
    ]
    later = talk.troupe.player.client.get(base, params={"q": "(1100)"}).json()
    assert [(h["history_id"], h["part"]) for h in later] == [(str(closing.id), 2)]
    many = talk.troupe.player.client.get(base, params={"q": "harbour"}).json()
    assert len(many) == 50
    assert talk.troupe.player.client.get(base, params={"q": "a"}).status_code == 422
    assert talk.cass.client.get(base, params={"q": "lighthouse"}).status_code == 404


def test_one_conversation_downloads_as_markdown(talk: Talk, kept: Path) -> None:
    conversation, closing = closed(talk, 5)

    got = talk.troupe.player.client.get(f"/conversations/{conversation.id}/history/markdown")

    assert got.status_code == 200
    assert got.headers["content-disposition"] == (
        'attachment; filename="agnes-wren-marcus-vale.md"'
    )
    text = got.text
    assert text.startswith(
        "# #agnes-wren-marcus-vale\n\nA private conversation between Agnès Wren and Marcus Vale on "
    )
    assert "**Agnès Wren (agnès)** · " in text
    assert "pinned" in text
    assert "> The lighthouse keeper owes us a favour." in text
    assert "> **Thread: the lighthouse**" in text
    assert "> > Which favour? He owes everyone." in text
    assert (
        f"[harbour.png]({get_settings().public_url}/api/conversations/{conversation.id}/history/"
        f"{closing.id}/pictures/900.webp)" in text
    )
    assert "Reactions: 🦇 2" in text


def test_staff_close_keep_open_and_reopen_by_hand(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    asked = talk.asked()["conversation"]
    talk.work()
    base = f"/conversations/{asked['id']}"
    assert talk.troupe.player.client.post(f"{base}/close").status_code == 404

    closing = talk.troupe.storyteller.client.post(f"{base}/close")
    assert closing.status_code == 200, closing.text
    assert closing.json()["closing_reason"] == "by_hand"
    assert talk.troupe.storyteller.client.get(f"{base}/history").json()["can_keep_open"]
    kept_open = talk.troupe.storyteller.client.post(f"{base}/keep-open")
    assert kept_open.json()["closing_at"] is None

    talk.troupe.storyteller.client.post(f"{base}/close")
    conversation_closing.close_due(talk.session, conversations.now())
    assert talk.conversation(asked["id"]).state == "closed"
    reopened = talk.troupe.storyteller.client.post(f"{base}/reopen")
    assert reopened.json()["state"] == "queued"
    log = talk.log()
    assert any("closed it" in m or "is to close: the troupe's staff closed it" in m for m in log)
    assert any(
        "kept the private Discord conversation #agnes-wren-marcus-vale open" in m for m in log
    )


def test_the_staffs_list_by_last_activity_with_each_servers_fullness(
    talk: Talk,
    fake: FakeHistory,
    kept: Path,
) -> None:
    first = talk.asked()["conversation"]
    second = talk.asked(talk.bram, talk.marcus, [talk.cora])["conversation"]
    talk.work()
    now = conversations.now()
    fake.say(talk.conversation(first["id"]).channel_id or "", now + timedelta(days=5), "Busy.")
    fake.say(talk.conversation(second["id"]).channel_id or "", now + timedelta(days=1), "Quiet.")
    row = discord_channels.locked(talk.session, uuid.UUID(talk.troupe.id))
    assert row is not None
    discord_channels.check(talk.session, row, now + timedelta(days=6))
    talk.session.flush()

    shown = talk.troupe.storyteller.client.get(
        f"/troupes/{talk.troupe.id}/conversations/histories"
    ).json()

    listed = talk.staff()["conversations"]
    assert [c["id"] for c in listed] == [second["id"], first["id"]]
    assert listed[0]["last_active_at"] is not None
    [server] = shown["servers"]
    assert (server["name"], server["limit"]) == ("Court of Ash", 500)
    assert server["channels"] == len(fake.channels)
    assert (
        talk.troupe.player.client.get(
            f"/troupes/{talk.troupe.id}/conversations/histories"
        ).status_code
        == 403
    )


def test_the_troupes_histories_download_as_a_zip(talk: Talk, kept: Path) -> None:
    conversation, closing = closed(talk, 20)

    got = talk.troupe.storyteller.client.get(
        f"/troupes/{talk.troupe.id}/conversations/histories/zip"
    )

    assert got.status_code == 200, got.text
    made = zipfile.ZipFile(io.BytesIO(got.content))
    folder = f"agnes-wren-marcus-vale/{closing.closed_at:%Y-%m-%d}-{closing.id.hex[:8]}/"
    assert sorted(made.namelist()) == [f"{folder}history.md", f"{folder}pictures/900.webp"]
    text = made.read(f"{folder}history.md").decode()
    assert "[harbour.png](pictures/900.webp)" in text
    assert any("downloaded the histories of the troupe's 1 closed" in m for m in talk.log())
    listed = talk.troupe.storyteller.client.get(
        f"/troupes/{talk.troupe.id}/conversations/histories"
    ).json()
    assert [c["id"] for c in listed["closed"]] == [str(conversation.id)]
    assert listed["large"] is False
    assert (
        talk.troupe.player.client.get(
            f"/troupes/{talk.troupe.id}/conversations/histories/zip"
        ).status_code
        == 403
    )


def test_a_large_zip_is_made_by_the_worker_and_told_through_the_bell(
    talk: Talk,
    kept: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closed(talk, 20)
    monkeypatch.setattr(conversation_exports, "LARGE", 10)
    zip_url = f"/troupes/{talk.troupe.id}/conversations/histories/zip"
    assert talk.troupe.storyteller.client.get(zip_url).status_code == 409

    asked = talk.troupe.storyteller.client.post(
        f"/troupes/{talk.troupe.id}/conversations/histories/exports"
    )
    assert asked.status_code == 202, asked.text
    assert asked.json()["state"] == "queued"

    assert conversation_exports.build_due(talk.session) == 1

    shown = talk.troupe.storyteller.client.get(
        f"/troupes/{talk.troupe.id}/conversations/histories"
    ).json()
    [ready] = shown["exports"]
    assert ready["state"] == "ready"
    assert any(
        "closed conversations you asked for is ready to download" in n
        for n in talk.bell_of(talk.troupe.storyteller)
    )
    got = talk.troupe.storyteller.client.get(
        f"/troupes/{talk.troupe.id}/conversations/histories/exports/{ready['id']}"
    )
    assert got.status_code == 200
    assert zipfile.ZipFile(io.BytesIO(got.content)).namelist()
    # Only for the one who asked.
    assert (
        talk.troupe.lead.client.get(
            f"/troupes/{talk.troupe.id}/conversations/histories/exports/{ready['id']}"
        ).status_code
        == 404
    )
    # Gone a week on.
    conversation_exports.build_due(talk.session, conversations.now() + timedelta(days=8))
    assert not list(kept.rglob("*.zip"))


def test_a_zip_is_refused_when_the_disk_has_no_room(
    talk: Talk,
    kept: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closed(talk, 5)
    monkeypatch.setattr(conversation_exports, "room_for", lambda size: False)

    got = talk.troupe.storyteller.client.get(
        f"/troupes/{talk.troupe.id}/conversations/histories/zip"
    )

    assert got.status_code == 507
    assert "hasn't room on its disk" in got.json()["detail"]
