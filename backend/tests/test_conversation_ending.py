"""Ending a conversation (#1507), against a fake Discord and a folder standing in for
the bucket: any member ends one with a summary and nobody else can, the summary is
required, its history is saved with the summary and the slot freed, nothing changes it
once ended, the troupe's wait after one ends, and the End the conversation button and
its form on Discord."""

import json
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi.testclient import TestClient
from sqlalchemy import select

from horatio import conversation_closing, conversations
from horatio.models import Conversation, ConversationClosing, ConversationPrompt
from tests.test_conversation_closing import CDN, FakeHistory, closings, made, parts_of, png
from tests.test_conversation_closing import fake as history_fake
from tests.test_conversation_closing import kept as kept_folder
from tests.test_conversation_closing import talk as history_talk
from tests.test_conversation_departures import discord_side as discord_client
from tests.test_conversation_departures import key as app_key
from tests.test_conversation_departures import signed
from tests.test_conversations import THIRD_PLAYER, Talk
from tests.test_discord_channels import OTHER

fake, kept, talk = history_fake, kept_folder, history_talk
key, discord_side = app_key, discord_client

SUMMARY = "Agnès agreed to carry the letter to the Prince. Marcus owes her a favour."


def end(talk: Talk, conversation: Conversation, person: Any = None, summary: str = SUMMARY) -> Any:
    return (person or talk.bram).client.post(
        f"/conversations/{conversation.id}/end", json={"summary": summary}
    )


def ended(talk: Talk, conversation: Conversation) -> Conversation:
    """Ended by Marcus's player, and closed by the worker."""
    response = end(talk, conversation)
    assert response.status_code == 200, response.text
    conversation_closing.close_due(talk.session, conversations.now())
    return talk.conversation(str(conversation.id))


# --- ending ---------------------------------------------------------------------------------


def test_any_member_ends_it_with_a_summary_and_its_history_keeps_it(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    conversation = made(talk)
    fake.say(str(conversation.channel_id), conversations.now(), "I'll take it to the Prince.")
    page = talk.bram.client.get(f"/conversations/{conversation.id}").json()
    assert page["can_end"] is True
    # Staff acting as staff aren't members; nobody outside it sees it.
    staff = talk.troupe.storyteller.client.get(f"/conversations/{conversation.id}").json()
    assert staff["can_end"] is False
    assert end(talk, conversation, talk.troupe.storyteller).status_code == 403
    assert end(talk, conversation, talk.cass).status_code == 404
    # The summary is required.
    empty = end(talk, conversation, summary="   ")
    assert empty.status_code == 422
    assert "summary" in empty.json()["detail"]
    assert end(talk, conversation, summary="x" * 1001).status_code == 422

    response = end(talk, conversation)

    assert response.status_code == 200, response.text
    shown = response.json()
    assert (shown["closing_reason"], shown["can_end"], shown["ended_by"]) == (
        "ended",
        False,
        "bram",
    )
    found = talk.conversation(str(conversation.id))
    assert found.closing_at is not None and found.ended_at is not None
    assert found.summary == SUMMARY
    # Its other members are told who ended it; the troupe's log has the summary.
    assert any(
        "bram ended the private conversation #agnes-wren-marcus-vale, as Marcus Vale" in n
        for n in talk.bell_of(talk.troupe.player)
    )
    assert not any("ended the private conversation" in n for n in talk.bell_of(talk.bram))
    assert any(
        f"bram ended the private conversation #agnes-wren-marcus-vale, as Marcus Vale: “{SUMMARY}”"
        in m
        for m in talk.log()
    )
    # Ending it again is refused.
    assert end(talk, conversation, talk.troupe.player).status_code == 409

    # The worker saves its history, with the summary, then deletes the channel.
    assert conversation_closing.close_due(talk.session, conversations.now()) == 1

    found = talk.conversation(str(conversation.id))
    assert found.state == "closed"
    assert found.summary is None
    assert str(conversation.channel_id) in fake.deleted
    [closing] = closings(talk, found)
    assert (closing.reason, closing.summary, closing.ended_by_id) == (
        "ended",
        SUMMARY,
        uuid.UUID(talk.bram.id),
    )
    manifest = json.loads((kept / closing.path / "manifest.json").read_text())
    assert (manifest["summary"], manifest["ended_by"]) == (SUMMARY, "bram")
    # The slot is free for each of its characters.
    assert conversations.open_count(talk.session, [talk.character(talk.agnes).id]) == {}
    # Its members and the troupe's staff read the summary with its history.
    for person in (talk.troupe.player, talk.troupe.storyteller):
        history = person.client.get(f"/conversations/{conversation.id}/history").json()
        [kept_one] = history["histories"]
        assert (kept_one["summary"], kept_one["ended_by"], kept_one["reason"]) == (
            SUMMARY,
            "bram",
            "ended",
        )
    markdown = talk.troupe.player.client.get(f"/conversations/{conversation.id}/history/markdown")
    assert f"bram ended it:\n\n> {SUMMARY}" in markdown.text

    # Asked for again, it reopens in a new channel, its history still there.
    again = talk.asked()["conversation"]
    assert again["id"] == str(conversation.id)
    assert again["state"] == "queued"
    assert (
        len(
            talk.troupe.player.client.get(f"/conversations/{again['id']}/history").json()[
                "histories"
            ]
        )
        == 1
    )


def test_ending_saves_the_whole_conversation_with_the_summary_on_top(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    conversation = made(talk)
    channel = str(conversation.channel_id)
    start = conversations.now() + timedelta(minutes=1)
    first = fake.say(channel, start, "Meet me at the docks.")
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
            }
        ],
    )
    thread = fake.thread(channel, first["id"], "the docks")
    fake.say(thread["id"], start + timedelta(minutes=10), "Bring a boat.", author=OTHER)

    assert end(talk, conversation).status_code == 200
    assert conversation_closing.close_due(talk.session, conversations.now()) == 1

    [closing] = closings(talk, talk.conversation(str(conversation.id)))
    # Every message, the thread's and the picture, not only the summary.
    assert (closing.threads, closing.pictures) == (1, 1)
    said = [(m["text"], m["thread"]) for m in parts_of(kept, closing) if not m["author"]["bot"]]
    assert said == [
        ("Meet me at the docks.", None),
        ("Bring a boat.", thread["id"]),
        ("The map:", None),
    ]
    the_map = next(m for m in parts_of(kept, closing) if m["text"] == "The map:")
    [picture] = the_map["files"]
    assert (kept / closing.path / "pictures" / picture["picture"]).exists()
    # The summary sits alongside it.
    assert closing.summary == SUMMARY
    manifest = json.loads((kept / closing.path / "manifest.json").read_text())
    assert manifest["summary"] == SUMMARY
    assert [t["name"] for t in manifest["threads"]] == ["the docks"]
    # Its members read it all, the summary above the messages.
    history = talk.troupe.player.client.get(f"/conversations/{conversation.id}/history").json()
    [shown] = history["histories"]
    assert (shown["summary"], shown["threads"], shown["pictures"]) == (SUMMARY, 1, 1)
    part = talk.troupe.player.client.get(
        f"/conversations/{conversation.id}/history/{shown['id']}/parts/1"
    ).json()
    assert "Bring a boat." in [m["text"] for m in part["messages"]]


def test_whoever_an_npc_is_assigned_to_is_a_member(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    npc = talk.troupe.storyteller.client.post(
        f"/troupes/{talk.troupe.id}/npcs", json={"name": "Prince Vasquez", "wizard": False}
    ).json()["id"]
    assigned = talk.troupe.storyteller.client.post(
        f"/troupes/{talk.troupe.id}/npc-assignments",
        json={"character_id": npc, "user_id": talk.cass.id},
    )
    assert assigned.status_code in (200, 201), assigned.text
    asked = talk.asked(talk.troupe.storyteller, npc, [talk.agnes])["conversation"]
    talk.work()
    conversation = talk.conversation(asked["id"])

    response = end(talk, conversation, talk.cass, "The Prince has spoken.")

    assert response.status_code == 200, response.text
    assert response.json()["closing_reason"] == "ended"


def test_once_ended_nothing_changes_it(talk: Talk, fake: FakeHistory, kept: Path) -> None:
    conversation = made(talk)
    assert end(talk, conversation).status_code == 200
    storyteller = talk.user(talk.troupe.storyteller)

    with pytest.raises(Exception, match="ended it"):
        conversation_closing.close_by_hand(talk.session, storyteller, conversation)
    with pytest.raises(Exception, match="ended it"):
        conversation_closing.keep_by_hand(talk.session, storyteller, conversation)
    history = talk.troupe.storyteller.client.get(f"/conversations/{conversation.id}/history")
    assert (history.json()["can_close"], history.json()["can_keep_open"]) == (False, False)
    added = talk.troupe.player.client.post(
        f"/conversations/{conversation.id}/characters", json={"character_id": talk.cora}
    )
    assert added.status_code == 403
    # A character dying meanwhile doesn't put its closing off a week.
    conversations.mark_closing(
        talk.session, conversation, conversations.DEPARTED, conversations.now() + timedelta(days=7)
    )
    assert conversation.closing_reason == "ended"

    conversation_closing.close_due(talk.session, conversations.now())
    assert closings(talk, talk.conversation(str(conversation.id)))[0].summary == SUMMARY


def test_one_not_made_yet_is_not_ended(talk: Talk, fake: FakeHistory, kept: Path) -> None:
    asked = talk.asked()["conversation"]
    conversation = talk.conversation(asked["id"])

    response = end(talk, conversation)

    assert response.status_code == 409
    assert "hasn't started yet" in response.json()["detail"]


# --- the wait after one ends -----------------------------------------------------------------


def test_with_no_wait_its_characters_ask_again_at_once(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    assert talk.between()["conversations"]["cooldown_hours"] == 0
    ended(talk, made(talk))

    assert talk.ask(others=[talk.cora]).status_code == 200
    assert talk.ask().status_code == 200


def test_after_one_ends_its_characters_wait_and_are_busy(
    talk: Talk, fake: FakeHistory, kept: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert talk.settings_put(cooldown_hours=24 * 31).status_code == 422
    assert talk.settings_put(cooldown_hours=24).status_code == 204
    assert talk.between()["conversations"]["cooldown_hours"] == 24
    assert any(", and a wait of 24 hours after one ends." in m for m in talk.log())
    conversation = made(talk)
    # Marcus's player ends it: Agnès waits too, not only Marcus.
    ended(talk, conversation)

    mine = talk.troupe.player.client.get(f"/characters/{talk.agnes}/conversations").json()
    assert mine["troupes"][0]["why_not"].startswith(
        "Agnès Wren is busy: in a cooldown after a conversation ended, until"
    )
    refused = talk.ask(others=[talk.cora])
    assert refused.status_code == 409
    assert (
        "Agnès Wren is busy: in a cooldown after a conversation ended, until"
        in (refused.json()["detail"])
    )
    # Busy to anyone asking for one of them: a player's request waits for Marcus
    # (#1508); staff asking on their behalf are refused.
    by_cora = talk.ask(talk.cass, talk.cora, [talk.marcus])
    assert by_cora.status_code == 200, by_cora.text
    assert by_cora.json()["conversation"]["state"] == "asking"
    on_behalf = talk.ask(talk.troupe.storyteller, talk.cora, [talk.agnes, talk.marcus], "Three")
    assert on_behalf.status_code == 409
    assert "Agnès Wren (until" in on_behalf.json()["detail"]
    assert "are busy" in on_behalf.json()["detail"]
    # Cora, not in it, has others freely; adding a busy one is refused.
    npc = talk.troupe.storyteller.client.post(
        f"/troupes/{talk.troupe.id}/npcs", json={"name": "Prince Vasquez", "wizard": False}
    ).json()["id"]
    cora_alone = talk.asked(talk.troupe.storyteller, talk.cora, [npc])["conversation"]
    talk.work()
    added = talk.cass.client.post(
        f"/conversations/{cora_alone['id']}/characters", json={"character_id": talk.agnes}
    )
    assert added.status_code == 409
    assert "Agnès Wren is busy" in added.json()["detail"]

    # A day on, the wait is over.
    later = conversations.now() + timedelta(hours=24, minutes=1)
    monkeypatch.setattr(conversations, "now", lambda: later)
    assert talk.ask(others=[talk.cora]).status_code == 200


# --- on Discord -------------------------------------------------------------------------------


def end_message(fake: FakeHistory) -> dict[str, Any]:
    [found] = [
        m.payload
        for m in fake.messages.values()
        if m.payload.get("content", "").startswith("When this conversation is done")
        or "ended this conversation" in m.payload.get("content", "")
    ]
    return found


def test_the_button_on_discord_asks_for_the_summary_and_ends_it(
    talk: Talk,
    fake: FakeHistory,
    kept: Path,
    key: Ed25519PrivateKey,
    discord_side: TestClient,
) -> None:
    conversation = made(talk)
    message = end_message(fake)
    assert message["content"].startswith(
        "When this conversation is done, any of its members can end it here"
    )
    [[button]] = [row["components"] for row in message["components"]]
    assert (button["label"], button["style"]) == ("End the conversation", 4)
    pressed = button["custom_id"]
    assert pressed.startswith(f"conversation:{conversation.id}:") and pressed.endswith(":end")
    url = "/discord/interactions"

    def press(who: str) -> dict[str, Any]:
        body = {"type": 3, "data": {"custom_id": pressed}, "member": {"user": {"id": who}}}
        return discord_side.post(url, **signed(key, body)).json()

    def send(who: str, summary: str) -> dict[str, Any]:
        body = {
            "type": 5,
            "data": {
                "custom_id": pressed,
                "components": [
                    {
                        "type": 1,
                        "components": [{"type": 4, "custom_id": "summary", "value": summary}],
                    }
                ],
            },
            "member": {"user": {"id": who}},
        }
        return discord_side.post(url, **signed(key, body)).json()

    # Someone Horatio doesn't know, and Cora's player, not in it, are told so.
    assert "Link it in Horatio" in press("123456")["data"]["content"]
    answer = press(THIRD_PLAYER)
    assert (answer["type"], answer["data"]["flags"]) == (4, 64)
    assert "Only the players of its characters" in answer["data"]["content"]

    # Marcus's player is asked for the summary in a form.
    form = press(OTHER)
    assert form["type"] == 9
    assert form["data"]["custom_id"] == pressed
    assert form["data"]["title"] == "End the conversation"
    [[box]] = [row["components"] for row in form["data"]["components"]]
    assert (box["custom_id"], box["required"], box["max_length"]) == ("summary", True, 1000)
    assert talk.conversation(str(conversation.id)).closing_at is None

    # Sent empty, it is refused; with a summary, it ends it.
    assert "summary" in send(OTHER, "  ")["data"]["content"]
    answer = send(OTHER, SUMMARY)
    assert answer["type"] == 7
    assert answer["data"]["content"].startswith("bram ended this conversation.")
    assert answer["data"]["components"] == []
    found = talk.conversation(str(conversation.id))
    assert (found.closing_reason, found.summary) == ("ended", SUMMARY)
    # Pressed again, it says so.
    assert "bram has ended this conversation already" in press(OTHER)["data"]["content"]

    conversation_closing.close_due(talk.session, conversations.now())
    closing = talk.session.scalar(
        select(ConversationClosing).where(ConversationClosing.conversation_id == conversation.id)
    )
    assert closing is not None and closing.summary == SUMMARY


def test_ended_in_horatio_the_message_on_discord_follows(
    talk: Talk, fake: FakeHistory, kept: Path, key: Ed25519PrivateKey
) -> None:
    conversation = made(talk)
    assert end(talk, conversation).status_code == 200

    talk.work()

    prompt = talk.session.scalar(
        select(ConversationPrompt).where(
            ConversationPrompt.conversation_id == conversation.id, ConversationPrompt.kind == "end"
        )
    )
    assert prompt is not None and prompt.message_id in fake.edits
    assert end_message(fake)["content"].startswith("bram ended this conversation.")


def test_without_the_public_key_the_message_points_to_horatio(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    conversation = made(talk)

    message = end_message(fake)

    assert message["components"] == []
    assert f"http://localhost:5173/conversations/{conversation.id}" in message["content"]
