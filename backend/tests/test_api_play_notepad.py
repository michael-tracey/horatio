"""A player's notepad on the Play View's Pools tab (#1410): written by its player, read by
the staff who see the sheet, and by no one else."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.auth.deps import FOR_HEADER
from horatio.models import AuditEvent, PlayNotepad
from tests.api_helpers import Troupe, new_character
from tests.test_api_scenes import npc
from tests.test_api_sheets import make_home_troupe_member


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def agnes(troupe: Troupe, session: Session) -> str:
    character_id = new_character(troupe, troupe.player)
    make_home_troupe_member(session, troupe, character_id)
    return character_id


def test_the_player_writes_it_and_it_is_kept_from_game_to_game(troupe: Troupe, agnes: str) -> None:
    base = f"/characters/{agnes}/play/notepad"
    empty = troupe.player.client.get(base).json()
    assert empty == {"text": "", "writes": True, "saved_at": None}

    saved = troupe.player.client.put(base, json={"text": "Owes the Sheriff a favour\n"})
    assert saved.status_code == 200, saved.text
    assert saved.json()["text"] == "Owes the Sheriff a favour\n"
    assert saved.json()["saved_at"]

    # With the Play View, and through a Reset.
    assert troupe.player.client.post(f"/characters/{agnes}/play/reset", json={}).status_code == 200
    play = troupe.player.client.get(f"/characters/{agnes}/play").json()
    assert play["notepad"]["text"] == "Owes the Sheriff a favour\n"
    assert play["notepad"]["writes"] is True


def test_a_page_sends_nothing_as_whoever_signed_in_since(troupe: Troupe, agnes: str) -> None:
    """What a page says is someone else's work changes nothing, by the notepad or a tap
    (#1785): a page left open sends it with the session of whoever signed in after them."""
    client = troupe.player.client
    base = f"/characters/{agnes}/play"
    tap = {
        "id": str(uuid.uuid4()),
        "happened_at": datetime.now(UTC).isoformat(),
        "kind": "change",
        "tracker": "willpower",
        "amount": -1,
    }
    before = client.get(base).json()

    for whose in (troupe.stranger.id, "nobody", ""):
        headers = {FOR_HEADER: whose}
        words = client.put(f"{base}/notepad", json={"text": "Theirs"}, headers=headers)
        taps = client.post(f"{base}/taps", json={"taps": [tap]}, headers=headers)
        assert (words.status_code, taps.status_code) == (401, 401), (words.text, taps.text)
    after = client.get(base).json()
    assert (after["notepad"], after["willpower"]) == (before["notepad"], before["willpower"])

    headers = {FOR_HEADER: troupe.player.id}
    assert client.put(f"{base}/notepad", json={"text": "Mine"}, headers=headers).is_success
    sent = client.post(f"{base}/taps", json={"taps": [tap]}, headers=headers)
    assert sent.is_success, sent.text
    assert sent.json()["willpower"] != before["willpower"]


def test_the_troupe_s_storytellers_read_it_and_no_one_else_sees_it(
    troupe: Troupe, agnes: str
) -> None:
    base = f"/characters/{agnes}/play/notepad"
    assert troupe.player.client.put(base, json={"text": "Feared by ghouls"}).status_code == 200

    for staff in (troupe.lead, troupe.storyteller, troupe.assistant):
        read = staff.client.get(base)
        assert read.json() == {**read.json(), "text": "Feared by ghouls", "writes": False}
        assert staff.client.get(f"/characters/{agnes}/play").json()["notepad"]["writes"] is False
        assert staff.client.put(base, json={"text": "Changed"}).status_code == 403
    for person in (troupe.narrator, troupe.stranger):
        assert person.client.get(base).status_code == 404
        assert person.client.put(base, json={"text": "Changed"}).status_code == 404
    assert troupe.player.client.get(base).json()["text"] == "Feared by ghouls"


def test_an_npc_has_none(troupe: Troupe) -> None:
    villain = npc(troupe, "Notepadless Nell")
    assert troupe.storyteller.client.get(f"/characters/{villain}/play").json()["notepad"] is None
    assert troupe.storyteller.client.get(f"/characters/{villain}/play/notepad").status_code == 404
    assert (
        troupe.storyteller.client.put(
            f"/characters/{villain}/play/notepad", json={"text": "Mine"}
        ).status_code
        == 404
    )


def test_it_holds_text_up_to_a_limit(troupe: Troupe, agnes: str) -> None:
    base = f"/characters/{agnes}/play/notepad"
    assert troupe.player.client.put(base, json={"text": "x" * 10_001}).status_code == 422
    assert troupe.player.client.put(base, json={"text": "x" * 10_000}).status_code == 200


def test_a_spell_of_writing_is_logged_once(troupe: Troupe, agnes: str, session: Session) -> None:
    base = f"/characters/{agnes}/play/notepad"
    for text in ("A", "A note", "A note", "A note at last"):
        assert troupe.player.client.put(base, json={"text": text}).status_code == 200

    def logged() -> list[AuditEvent]:
        return list(
            session.scalars(select(AuditEvent).where(AuditEvent.action == "play.notepad_changed"))
        )

    assert len(logged()) == 1
    log = troupe.storyteller.client.get(f"/characters/{agnes}/log").json()
    assert log[0]["message"] == "player wrote in Agnes's notepad on the Play View."

    # A while later, it is logged again.
    notepad = session.scalars(select(PlayNotepad)).one()
    assert notepad.logged_at is not None
    notepad.logged_at -= timedelta(minutes=16)
    session.flush()
    assert troupe.player.client.put(base, json={"text": "Later"}).status_code == 200
    assert len(logged()) == 2
