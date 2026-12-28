"""What changes while a request waits on another service, holding no lock or connection
(horatio.db.waiting): who may do it is asked again after, and nothing is left half done."""

import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from horatio import conversation_messages, discord_webhooks
from horatio import google_drive as google
from horatio.alone import alone
from horatio.connectors import discord
from horatio.models import (
    Conversation,
    ConversationMessage,
    CycleDriveDoc,
    InCharacterMessage,
    TroupeConnector,
    TroupeDrive,
    TroupeStaff,
)
from tests import (
    test_api_google_drive,
    test_api_in_character,
    test_conversations,
    test_conversations_in_horatio,
    test_discord_connector,
)
from tests.api_helpers import Person
from tests.test_api_google_drive import FakeGoogle, connect, connected, export
from tests.test_api_in_character import FakeWebhooks, post, ready
from tests.test_api_npc_gifts import built
from tests.test_api_responses import Scene
from tests.test_conversations_in_horatio import Here, png
from tests.test_discord_connector import OPEN_CHANNEL, FakeDiscord, connect_server, set_up

fake_discord = test_discord_connector.fake_discord
webhooks = test_api_in_character.webhooks
google_fake = test_api_google_drive.fake
scene = test_api_google_drive.scene
fake = test_conversations.fake
kept = test_conversations_in_horatio.kept
here = test_conversations_in_horatio.here
no_discord = test_conversations_in_horatio.no_discord


def meanwhile(
    monkeypatch: pytest.MonkeyPatch, service: Any, asked: str, change: Callable[[], object]
) -> None:
    """Have `change` happen while the service answers."""
    real = getattr(service, asked)

    def slow(*args: Any, **named: Any) -> Any:
        answer = real(*args, **named)
        change()
        return answer

    monkeypatch.setattr(service, asked, slow)


def stood_down(session: Session, person: Person) -> Callable[[], object]:
    return lambda: session.execute(
        delete(TroupeStaff).where(TroupeStaff.user_id == uuid.UUID(person.id))
    )


# --- Discord ------------------------------------------------------------------------------


def test_a_storyteller_who_stands_down_changes_no_discord_settings(
    scene: Scene, fake_discord: FakeDiscord, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert connect_server(scene).status_code == 303
    meanwhile(monkeypatch, discord, "guild_channels", stood_down(session, scene.troupe.storyteller))
    assert set_up(scene, channels={}, test_channel=OPEN_CHANNEL).status_code == 403
    row = session.scalars(select(TroupeConnector)).one()
    session.refresh(row)
    assert row.settings.get("test_channel") != OPEN_CHANNEL


def test_channels_of_a_server_no_longer_connected_are_refused(
    scene: Scene, fake_discord: FakeDiscord, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert connect_server(scene).status_code == 303

    def another() -> None:
        row = session.scalars(select(TroupeConnector)).one()
        row.settings = {**row.settings, "guild_id": "999"}
        session.flush()

    meanwhile(monkeypatch, discord, "guild_channels", another)
    refused = set_up(scene, channels={}, test_channel=OPEN_CHANNEL)
    assert refused.status_code == 409, refused.text


def test_a_storyteller_who_stands_down_connects_no_server(
    scene: Scene, fake_discord: FakeDiscord, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    meanwhile(monkeypatch, discord, "exchange_code", stood_down(session, scene.troupe.storyteller))
    assert connect_server(scene).status_code == 403
    row = session.scalars(select(TroupeConnector)).one()
    session.refresh(row)
    assert "guild_id" not in row.settings
    # Its link is used up all the same.
    assert "pending_state" not in row.settings


def test_nothing_is_posted_as_an_npc_by_someone_who_stood_down_as_its_webhook_was_made(
    scene: Scene, fake_discord: FakeDiscord, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    troupe = scene.troupe
    ready(troupe)
    npc = built(troupe, "Vera")
    meanwhile(monkeypatch, discord_webhooks, "make", stood_down(session, troupe.storyteller))
    assert post(troupe.storyteller, npc).status_code in (403, 404)
    assert fake_discord.messages == {}
    assert session.scalar(select(func.count()).select_from(InCharacterMessage)) == 0


def test_one_change_of_a_message_at_a_time(
    scene: Scene, fake_discord: FakeDiscord, webhooks: FakeWebhooks
) -> None:
    troupe = scene.troupe
    ready(troupe)
    sent = post(troupe.storyteller, built(troupe, "Vera")).json()
    path = f"/in-character-messages/{sent['id']}"
    client = troupe.storyteller.client
    with alone("in-character", uuid.UUID(sent["id"])):
        assert client.put(path, json={"text": "No."}).status_code == 409
        assert client.delete(path).status_code == 409
    assert webhooks.edits == [] and webhooks.deletions == []
    assert client.delete(path).status_code in (200, 204)


# --- Google Drive -------------------------------------------------------------------------


def test_a_storyteller_who_stands_down_connects_no_google_account(
    scene: Scene, google_fake: FakeGoogle, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    meanwhile(monkeypatch, google, "make_folder", stood_down(session, scene.troupe.storyteller))
    assert connect(scene.troupe.storyteller, scene.troupe.id).status_code == 403
    drive = session.scalars(select(TroupeDrive)).one()
    session.refresh(drive)
    assert drive.refresh_token is None
    # Horatio gives back the access it was just given.
    assert google_fake.revoked == ["refresh-1"]


def test_a_doc_isnt_kept_for_a_drive_disconnected_as_it_was_saved(
    scene: Scene, google_fake: FakeGoogle, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    connected(scene)
    meanwhile(
        monkeypatch,
        google,
        "make_doc",
        lambda: session.execute(update(TroupeDrive).values(refresh_token=None)),
    )
    refused = export(scene.troupe.storyteller, scene)
    assert refused.status_code == 409, refused.text
    assert session.scalar(select(func.count()).select_from(CycleDriveDoc)) == 0


def test_one_export_to_a_troupes_drive_at_a_time(scene: Scene, google_fake: FakeGoogle) -> None:
    connected(scene)
    with alone("google drive", uuid.UUID(scene.troupe.id)):
        assert export(scene.troupe.storyteller, scene).status_code == 409
    assert google_fake.docs() == []
    assert export(scene.troupe.storyteller, scene).status_code == 200


# --- pictures in a conversation -----------------------------------------------------------


def test_a_picture_kept_as_its_conversation_closed_is_thrown_away(
    here: Here, kept: Path, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    cid = here.asked()["id"]
    meanwhile(
        monkeypatch,
        conversation_messages,
        "put_checked",
        lambda: session.execute(update(Conversation).values(state="closed")),
    )
    attached = here.troupe.player.client.post(
        f"/conversations/{cid}/draft/pictures", files={"file": ("river.png", png(), "image/png")}
    )
    assert attached.status_code == 409, attached.text
    assert [f for f in kept.rglob("*") if f.is_file()] == []
    # Nor is a draft left behind.
    drafts = select(func.count()).select_from(ConversationMessage)
    assert session.scalar(drafts.where(ConversationMessage.sent_at.is_(None))) == 0
