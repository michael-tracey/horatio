"""Asking the storytellers at a game (#1371): a troupe switches it on, a checked-in
player asks, staff claim, hand on and answer, and a Contacts or Allies ask spends a use
that a withdrawal gives back."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.models import GameRequest, ScheduledGame
from tests.api_helpers import Person, Troupe
from tests.test_api_checkin import check_in, game, open_checkin, view
from tests.test_api_downtimes import member_character


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def switch(troupe: Troupe, on: bool, person: Person | None = None) -> Any:
    return (person or troupe.storyteller).client.patch(
        f"/troupes/{troupe.id}", json={"at_game_requests": on}
    )


def buy(player: Person, character_id: str, name: str, rating: int) -> None:
    bought = player.client.put(
        f"/characters/{character_id}/traits",
        json={"category": "backgrounds", "name": name, "rating": rating},
    )
    assert bought.status_code == 200, bought.text


@pytest.fixture
def agnes(troupe: Troupe) -> str:
    """Agnes, with Contacts 2 and Allies 1, checked in to tonight's game, in a troupe that
    takes requests."""
    character = member_character(troupe, troupe.player, "Agnes")
    buy(troupe.player, character, "Contacts", 2)
    buy(troupe.player, character, "Allies", 1)
    assert switch(troupe, True).status_code == 200
    tonight = game(troupe)
    open_checkin(troupe, tonight)
    checked = check_in(troupe.player, troupe, tonight, character)
    assert checked.status_code == 200, checked.text
    return character


def asks(person: Person, character_id: str) -> Any:
    return person.client.get(f"/characters/{character_id}/requests")


def ask(person: Person, character_id: str, **body: Any) -> Any:
    return person.client.post(f"/characters/{character_id}/requests", json=body)


def board(person: Person, troupe: Troupe) -> Any:
    return person.client.get(f"/troupes/{troupe.id}/requests")


def option(state: dict[str, Any], kind: str) -> dict[str, Any]:
    return next(o for o in state["options"] if o["kind"] == kind)


def uses_left(person: Person, character_id: str, label: str) -> int:
    return next(e["left"] for e in view(person, character_id)["expendables"] if e["name"] == label)


def test_the_setting_is_off_until_storytellers_switch_it_on(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    assert troupe.lead.client.get(f"/troupes/{troupe.id}").json()["at_game_requests"] is False
    assert asks(troupe.player, agnes).json() == {
        "on": False,
        "game": None,
        "options": [],
        "requests": [],
    }
    assert ask(troupe.player, agnes, kind="scene", text="A scene").status_code == 404
    assert board(troupe.storyteller, troupe).status_code == 404

    assert switch(troupe, True, troupe.assistant).status_code == 403
    assert switch(troupe, True, troupe.narrator).status_code == 403
    switched = switch(troupe, True)
    assert switched.status_code == 200, switched.text
    assert switched.json()["at_game_requests"] is True
    # On, but not checked in to a game: nothing to ask at yet.
    state = asks(troupe.player, agnes).json()
    assert (state["on"], state["game"]) == (True, None)
    refused = ask(troupe.player, agnes, kind="scene", text="A scene")
    assert refused.status_code == 409
    assert "Check in" in refused.json()["detail"]
    log = troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()
    assert any("Players can ask the storytellers at game on" in e["message"] for e in log)


def test_a_player_asks_and_staff_claim_and_answer(troupe: Troupe, agnes: str) -> None:
    asked = ask(troupe.player, agnes, kind="scene", text="Elysium with the Prince")
    assert asked.status_code == 201, asked.text
    mine = asked.json()["requests"]
    assert [(r["kind"], r["text"], r["status"]) for r in mine] == [
        ("scene", "Elysium with the Prince", "waiting")
    ]
    request_id = mine[0]["id"]
    ask(troupe.player, agnes, kind="rules", text="Does Fleetness stack?")

    # Every member of staff sees them, oldest first; players and strangers don't.
    seen = board(troupe.narrator, troupe).json()
    assert [r["text"] for r in seen["games"][0]["requests"]] == [
        "Elysium with the Prince",
        "Does Fleetness stack?",
    ]
    assert seen["can_hand_on"] is False
    assert board(troupe.player, troupe).status_code == 403
    assert board(troupe.stranger, troupe).status_code == 403
    assert troupe.player.client.post(f"/requests/{request_id}/claim").status_code == 403

    claimed = troupe.narrator.client.post(f"/requests/{request_id}/claim")
    assert claimed.status_code == 200, claimed.text
    first = claimed.json()["games"][0]["requests"][0]
    assert (first["status"], first["claimed_by"]["handle"]) == ("claimed", troupe.narrator.handle)
    # Someone else can't take it from them, or close it, but running staff can close it.
    assert troupe.storyteller.client.post(f"/requests/{request_id}/claim").status_code == 409
    other = asks(troupe.player, agnes).json()["requests"][1]["id"]
    troupe.storyteller.client.post(f"/requests/{other}/claim")
    assert troupe.narrator.client.post(f"/requests/{other}/close", json={}).status_code == 403

    answered = troupe.narrator.client.post(
        f"/requests/{request_id}/close", json={"answer": "Meet him at midnight."}
    )
    assert answered.status_code == 200, answered.text
    first = asks(troupe.player, agnes).json()["requests"][0]
    assert (first["status"], first["answer"]) == ("answered", "Meet him at midnight.")
    # The answer is in the character's log, for the next downtime.
    log = troupe.player.client.get(f"/characters/{agnes}/log").json()
    assert any("Meet him at midnight." in e["message"] for e in log)
    # Closed is closed.
    assert troupe.lead.client.post(f"/requests/{request_id}/claim").status_code == 409

    closed = troupe.lead.client.post(f"/requests/{other}/close", json={"answer": ""})
    assert closed.status_code == 200
    assert asks(troupe.player, agnes).json()["requests"][1]["status"] == "closed"


def test_only_the_lead_hands_a_request_on_to_staff(troupe: Troupe, agnes: str) -> None:
    request_id = ask(troupe.player, agnes, kind="other", text="My ghoul").json()["requests"][0][
        "id"
    ]
    seen = board(troupe.lead, troupe).json()
    assert seen["can_hand_on"] is True
    assert [s["person"]["handle"] for s in seen["staff"]][0] == troupe.lead.handle
    narrator = next(s for s in seen["staff"] if s["role"] == "narrator")["person"]["id"]

    body = {"to": narrator}
    assert (
        troupe.storyteller.client.post(f"/requests/{request_id}/hand", json=body).status_code == 403
    )
    stranger = troupe.lead.client.post(
        f"/requests/{request_id}/hand", json={"to": troupe.player.id}
    )
    assert stranger.status_code == 422
    handed = troupe.lead.client.post(f"/requests/{request_id}/hand", json=body)
    assert handed.status_code == 200, handed.text
    request = handed.json()["games"][0]["requests"][0]
    assert request["claimed_by"]["id"] == narrator
    assert request["handed_by"]["handle"] == troupe.lead.handle


def test_a_contacts_ask_spends_a_use_and_withdrawing_it_unclaimed_gives_it_back(
    troupe: Troupe, agnes: str
) -> None:
    state = asks(troupe.player, agnes).json()
    contacts = option(state, "contacts")
    assert (contacts["label"], contacts["left"]) == ("Contacts", 2)
    assert option(state, "allies")["left"] == 1

    asked = ask(
        troupe.player,
        agnes,
        kind="contacts",
        trait_key=contacts["key"],
        text="Who bought the docks?",
    )
    assert asked.status_code == 201, asked.text
    assert option(asked.json(), "contacts")["left"] == 1
    assert uses_left(troupe.player, agnes, "Contacts") == 1
    request = asked.json()["requests"][0]
    assert request["trait_label"] == "Contacts"

    # Withdrawn before anyone claims it: the use comes back.
    withdrawn = troupe.player.client.post(f"/requests/{request['id']}/withdraw")
    assert withdrawn.status_code == 200, withdrawn.text
    assert withdrawn.json()["requests"][0]["status"] == "withdrawn"
    assert withdrawn.json()["requests"][0]["use_returned"] is True
    assert uses_left(troupe.player, agnes, "Contacts") == 2

    # Withdrawn once claimed: the use stays spent.
    allies = option(asks(troupe.player, agnes).json(), "allies")
    second = ask(troupe.player, agnes, kind="allies", trait_key=allies["key"], text="Muscle")
    claimed_id = second.json()["requests"][1]["id"]
    troupe.assistant.client.post(f"/requests/{claimed_id}/claim")
    troupe.player.client.post(f"/requests/{claimed_id}/withdraw")
    assert uses_left(troupe.player, agnes, "Allies") == 0
    # None left: it can't be asked again.
    refused = ask(troupe.player, agnes, kind="allies", trait_key=allies["key"], text="More")
    assert refused.status_code == 409
    assert "no uses left" in refused.json()["detail"]
    # Another character's Contacts, or none named, can't be asked through.
    assert ask(troupe.player, agnes, kind="contacts", trait_key="nope").status_code == 409
    assert ask(troupe.player, agnes, kind="contacts").status_code == 422


def test_only_checked_in_characters_ask_and_players_see_only_their_own(
    troupe: Troupe, agnes: str
) -> None:
    mara = member_character(troupe, troupe.player, "Mara")
    assert ask(troupe.player, mara, kind="scene", text="Me too").status_code == 409
    # Someone else's character is not theirs to ask for, or read.
    assert asks(troupe.stranger, agnes).status_code == 404
    assert asks(troupe.storyteller, agnes).status_code == 404
    assert ask(troupe.stranger, agnes, kind="scene", text="Hi").status_code == 404
    ask(troupe.player, agnes, kind="scene", text="Mine")
    request_id = asks(troupe.player, agnes).json()["requests"][0]["id"]
    assert troupe.stranger.client.post(f"/requests/{request_id}/withdraw").status_code == 404
    assert asks(troupe.player, mara).json()["requests"] == []


def test_requests_left_open_when_the_game_ends_go_unanswered(
    troupe: Troupe, agnes: str, session: Session
) -> None:
    ask(troupe.player, agnes, kind="scene", text="Later")
    request = session.query(GameRequest).one()
    played = session.get_one(ScheduledGame, request.game_id)
    played.starts_at = datetime.now(UTC) - timedelta(hours=6)
    played.ends_at = datetime.now(UTC) - timedelta(hours=1)
    session.flush()

    seen = board(troupe.storyteller, troupe).json()["games"][0]
    assert seen["over"] is True
    assert seen["requests"][0]["status"] == "unanswered"
    refused = troupe.storyteller.client.post(f"/requests/{request.id}/claim")
    assert refused.status_code == 409
    # The game is over, so there is nothing to ask at now.
    assert asks(troupe.player, agnes).json()["game"] is None
    assert uuid.UUID(seen["requests"][0]["id"]) == request.id


def test_switching_it_off_hides_it_all_and_keeps_what_was_asked(troupe: Troupe, agnes: str) -> None:
    ask(troupe.player, agnes, kind="scene", text="Kept")
    switch(troupe, False)
    assert asks(troupe.player, agnes).json()["on"] is False
    assert board(troupe.lead, troupe).status_code == 404
    request_id = str(troupe.session.query(GameRequest).one().id)
    assert troupe.lead.client.post(f"/requests/{request_id}/claim").status_code == 404
    switch(troupe, True)
    assert [r["text"] for r in asks(troupe.player, agnes).json()["requests"]] == ["Kept"]
