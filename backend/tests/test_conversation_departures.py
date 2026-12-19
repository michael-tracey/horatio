"""A character in a private conversation dying or retiring (#1465), and Discord's
buttons: a conversation of two closes after a week's notice, one of three or more
carries on and asks, duplicates close, and presses come to the interactions endpoint,
signed by Discord."""

import json
import time
import uuid
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import conversations
from horatio.api import discord_interactions
from horatio.app import app
from horatio.config import get_settings
from horatio.models import Conversation, ConversationPrompt
from tests.api_helpers import Person
from tests.test_conversations import THIRD_PLAYER, FakeTalk, Talk, allowed
from tests.test_conversations import fake as discord_fake
from tests.test_discord_channels import OTHER, PLAYER


@pytest.fixture
def key(monkeypatch: pytest.MonkeyPatch) -> Ed25519PrivateKey:
    """The Horatio app's key on Discord's side, its public half set on Horatio's."""
    private = Ed25519PrivateKey.generate()
    public = private.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()
    monkeypatch.setattr(get_settings(), "discord_public_key", public)
    discord_interactions._sent.clear()  # pyright: ignore[reportPrivateUsage]
    return private


fake = discord_fake


@pytest.fixture
def talk(client_for: Callable[[], TestClient], session: Session, fake: FakeTalk) -> Talk:
    return Talk(client_for, session, fake)


@pytest.fixture
def discord_side() -> TestClient:
    """Discord calling Horatio: no cookie, and no X-Horatio header."""
    return TestClient(app, base_url="http://testserver/api")


def signed(key: Ed25519PrivateKey, payload: dict[str, Any]) -> dict[str, Any]:
    body = json.dumps(payload).encode()
    stamp = str(int(time.time()))
    return {
        "content": body,
        "headers": {
            "X-Signature-Ed25519": key.sign(stamp.encode() + body).hex(),
            "X-Signature-Timestamp": stamp,
            "Content-Type": "application/json",
        },
    }


def retire(person: Person, character: str, reason: str = "final_death") -> None:
    retired = person.client.post(
        f"/characters/{character}/retire", json={"reason": reason, "note": "", "listed": False}
    )
    assert retired.status_code == 200, retired.text


def posted(server: FakeTalk) -> list[dict[str, Any]]:
    """The bot's messages, each as it stands now, but for the End the conversation
    button's that starts every channel (#1507)."""
    return [
        m.payload
        for m in server.messages.values()
        if m.webhook is None
        and not str(m.payload.get("content", "")).startswith("When this conversation is done")
    ]


def button_ids(message: dict[str, Any]) -> list[str]:
    return [b["custom_id"] for row in message.get("components") or [] for b in row["components"]]


def three(talk: Talk) -> Conversation:
    """A conversation of Agnès, Marcus and Cora, made."""
    asked = talk.asked(others=[talk.marcus, talk.cora], name="The Boathouse")
    talk.work()
    return talk.conversation(asked["conversation"]["id"])


# --- a conversation of two ------------------------------------------------------------------


def test_a_conversation_of_two_closes_a_week_after_a_character_dies(
    talk: Talk, fake: FakeTalk, key: Ed25519PrivateKey
) -> None:
    asked = talk.asked()["conversation"]
    talk.work()

    retire(talk.bram, talk.marcus)

    found = talk.conversation(asked["id"])
    assert found.closing_reason == "departed"
    assert found.closing_at is not None
    left = found.closing_at - conversations.now()
    assert timedelta(days=6, hours=23) < left <= timedelta(days=7)
    # Both players stay in until it closes.
    talk.work()
    assert allowed(talk.made("agnes-wren-marcus-vale")) >= {PLAYER, OTHER}
    [said] = posted(fake)
    assert said["content"].startswith(
        "Marcus Vale has met Final Death, so this conversation closes <t:"
    )
    assert said["components"] == []
    shown = talk.troupe.player.client.get(f"/conversations/{asked['id']}").json()
    assert shown["closing_reason"] == "departed"

    # Marcus comes back within the week (no longer dead, but Inactive): it stays open.
    back = talk.bram.client.put(
        f"/characters/{talk.marcus}/leaving",
        json={"reason": "inactive", "note": "", "listed": False},
    )
    assert back.status_code == 200, back.text
    assert talk.conversation(asked["id"]).closing_at is None
    talk.work()
    assert posted(fake)[-1]["content"] == "Marcus Vale is back: this conversation stays open."
    assert any("#agnes-wren-marcus-vale stays open: Marcus Vale" in m for m in talk.log())


def test_an_inactive_character_changes_nothing(talk: Talk, fake: FakeTalk) -> None:
    asked = talk.asked()["conversation"]
    talk.work()

    retire(talk.bram, talk.marcus, "inactive")
    talk.work()

    found = talk.conversation(asked["id"])
    assert (found.closing_at, len(conversations.members(talk.session, found))) == (None, 2)
    assert posted(fake) == []


def test_a_request_not_made_yet_closes_at_once(talk: Talk) -> None:
    assert talk.settings_put(mode="approval").status_code == 204
    asked = talk.asked()["conversation"]

    retire(talk.bram, talk.marcus)

    assert talk.conversation(asked["id"]).state == "closed"


# --- three or more, and the buttons ----------------------------------------------------------


def test_three_or_more_carry_on_and_ask_with_buttons(
    talk: Talk, fake: FakeTalk, key: Ed25519PrivateKey, discord_side: TestClient
) -> None:
    conversation = three(talk)

    retire(talk.cass, talk.cora)

    talk.session.refresh(conversation)
    assert conversation.closing_at is None
    left = next(
        m
        for m in conversations.members(talk.session, conversation, left=True)
        if m.character_name == "Cora Lind"
    )
    assert left.left_why == "final_death"
    talk.work()
    assert THIRD_PLAYER not in allowed(talk.made("the-boathouse"))
    [asking] = posted(fake)
    assert asking["content"].startswith(
        "Cora Lind has met Final Death and has left this conversation."
    )
    archive, keep = button_ids(asking)
    assert archive.endswith(":archive") and keep.endswith(":keep")
    assert archive.startswith(f"conversation:{conversation.id}:")

    url = "/discord/interactions"
    press = {"type": 3, "data": {"custom_id": keep}, "member": {"user": {"id": OTHER}}}
    # Unsigned, or signed by another key, it is refused; a PING is answered.
    assert discord_side.post(url, json=press).status_code == 401
    forged = signed(Ed25519PrivateKey.generate(), press)
    assert discord_side.post(url, **forged).status_code == 401
    assert discord_side.post(url, **signed(key, {"type": 1})).json() == {"type": 1}

    # Someone Horatio doesn't know, and Cora's player, no longer in it, are told so.
    stranger = {**press, "member": {"user": {"id": "123456"}}}
    answer = discord_side.post(url, **signed(key, stranger)).json()
    assert (answer["type"], answer["data"]["flags"]) == (4, 64)
    assert "Link it in Horatio" in answer["data"]["content"]
    gone = {**press, "member": {"user": {"id": THIRD_PLAYER}}}
    answer = discord_side.post(url, **signed(key, gone)).json()
    assert (
        "Only the players of the characters still in this conversation" in answer["data"]["content"]
    )

    # Marcus's player keeps it going: the message says who, and its buttons go.
    answer = discord_side.post(url, **signed(key, press)).json()
    assert answer["type"] == 7
    assert answer["data"]["content"].endswith("bram chose to keep it going.")
    assert answer["data"]["components"] == []
    assert any(
        "chose to keep the private Discord conversation #the-boathouse going" in m
        for m in talk.log()
    )
    # Pressing Archive after does nothing more.
    again = {**press, "data": {"custom_id": archive}}
    assert discord_side.post(url, **signed(key, again)).json()["data"]["components"] == []
    assert talk.conversation(str(conversation.id)).closing_at is None


def test_archiving_closes_it_in_a_day_until_someone_undoes_it(
    talk: Talk, fake: FakeTalk, key: Ed25519PrivateKey, discord_side: TestClient
) -> None:
    conversation = three(talk)
    retire(talk.cass, talk.cora)
    talk.work()
    archive, _ = button_ids(posted(fake)[0])
    url = "/discord/interactions"

    answer = discord_side.post(
        url,
        **signed(
            key, {"type": 3, "data": {"custom_id": archive}, "member": {"user": {"id": OTHER}}}
        ),
    ).json()

    assert "bram chose to archive this channel: it closes <t:" in answer["data"]["content"]
    [undo] = button_ids(answer["data"])
    found = talk.conversation(str(conversation.id))
    assert found.closing_reason == "archived"
    assert found.closing_at is not None
    assert timedelta(hours=23) < found.closing_at - conversations.now() <= timedelta(hours=24)

    # Anyone still in it can undo it until then: the question is back.
    answer = discord_side.post(
        url, **signed(key, {"type": 3, "data": {"custom_id": undo}, "user": {"id": PLAYER}})
    ).json()
    assert len(button_ids(answer["data"])) == 2
    assert talk.conversation(str(conversation.id)).closing_at is None
    log = talk.log()
    assert any(
        "bram chose to archive the private Discord conversation #the-boathouse" in m for m in log
    )
    assert any("undid archiving the private Discord conversation #the-boathouse" in m for m in log)


def test_the_same_choice_on_horatios_page(
    talk: Talk, fake: FakeTalk, key: Ed25519PrivateKey
) -> None:
    conversation = three(talk)
    retire(talk.cass, talk.cora)
    talk.work()
    page = talk.troupe.player.client.get(f"/conversations/{conversation.id}").json()
    [prompt] = page["prompts"]
    assert (prompt["character_name"], prompt["choice"], prompt["can_choose"]) == (
        "Cora Lind",
        None,
        True,
    )
    url = f"/conversations/{conversation.id}/prompts/{prompt['id']}"
    assert talk.cass.client.post(url, json={"choice": "keep"}).status_code == 404

    chosen = talk.troupe.player.client.post(url, json={"choice": "archive"})

    assert chosen.status_code == 200, chosen.text
    assert chosen.json()["prompts"][0]["choice"] == "archive"
    assert chosen.json()["closing_reason"] == "archived"
    # The message on Discord follows.
    talk.work()
    message_id = talk.session.get_one(ConversationPrompt, uuid.UUID(prompt["id"])).message_id
    assert message_id in fake.edits
    assert "player chose to archive this channel" in posted(fake)[0]["content"]


def test_without_the_public_key_the_question_has_no_buttons(talk: Talk, fake: FakeTalk) -> None:
    conversation = three(talk)

    retire(talk.cass, talk.cora)
    talk.work()

    [asking] = posted(fake)
    assert asking["components"] == []
    assert (
        f"Choose on Horatio: http://localhost:5173/conversations/{conversation.id}"
        in asking["content"]
    )


def test_a_set_another_conversation_has_closes_and_points_to_it(talk: Talk, fake: FakeTalk) -> None:
    other = talk.asked()["conversation"]
    conversation = three(talk)

    retire(talk.cass, talk.cora)

    found = talk.conversation(str(conversation.id))
    assert (found.closing_reason, found.members_key) == ("duplicate", None)
    assert str(found.merged_into_id) == other["id"]
    assert any(
        "#the-boathouse closes: Agnès Wren and Marcus Vale have another conversation" in n
        for n in talk.bell_of(talk.bram)
    )
    talk.work()
    made = talk.conversation(other["id"]).channel_id
    assert any(f"have another conversation, <#{made}>" in m["content"] for m in posted(fake))


# --- the endpoint itself ---------------------------------------------------------------------


def test_discord_needs_no_sign_in_nor_the_x_horatio_header(
    discord_side: TestClient, key: Ed25519PrivateKey
) -> None:
    answer = discord_side.post("/discord/interactions", **signed(key, {"type": 1}))
    assert answer.status_code == 200, answer.text
    # Elsewhere a change without the header is still refused.
    assert discord_side.post("/auth/signout").status_code == 403


def test_an_old_request_is_refused(discord_side: TestClient, key: Ed25519PrivateKey) -> None:
    body = json.dumps({"type": 1}).encode()
    stamp = str(int(time.time()) - discord_interactions.FRESH_SECONDS - 60)
    headers = {
        "X-Signature-Ed25519": key.sign(stamp.encode() + body).hex(),
        "X-Signature-Timestamp": stamp,
        "Content-Type": "application/json",
    }
    assert (
        discord_side.post("/discord/interactions", content=body, headers=headers).status_code == 401
    )


def test_without_a_public_key_every_request_is_refused(
    discord_side: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "discord_public_key", None)
    signer = Ed25519PrivateKey.generate()
    assert (
        discord_side.post("/discord/interactions", **signed(signer, {"type": 1})).status_code == 401
    )


def test_a_source_sending_too_many_is_held_back() -> None:
    discord_interactions._sent.clear()  # pyright: ignore[reportPrivateUsage]
    at = 1000.0
    for _ in range(discord_interactions.MOST_IN_WINDOW):
        assert not discord_interactions.held_back("10.0.0.1", at)
    assert discord_interactions.held_back("10.0.0.1", at)
    assert not discord_interactions.held_back("10.0.0.2", at)
    assert not discord_interactions.held_back(
        "10.0.0.1", at + discord_interactions.WINDOW_SECONDS + 1
    )
