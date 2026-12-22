"""The round tracker on a scene (issue #1369): staff start a fight, tick who acted or
holds, count attacks, and move it on round by round; players see their part."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from tests.api_helpers import Person, Troupe, new_character
from tests.test_api_play import view
from tests.test_api_scenes import new_scene, npc
from tests.test_api_sheets import make_home_troupe_member


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def rate(troupe: Troupe, character: str, category: str, name: str, rating: int | None) -> None:
    made = troupe.storyteller.client.put(
        f"/characters/{character}/npc/ratings",
        json={"category": category, "name": name, "detail": "", "rating": rating},
    )
    assert made.status_code == 200, made.text


def ok(response: Any) -> dict[str, Any]:
    assert response.status_code in (200, 201), response.text
    return response.json()


def cards(scene: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {c["character_id"]: c for c in scene["fight"]["cards"]}


def test_staff_run_a_fight_round_by_round(troupe: Troupe) -> None:
    lucien, mara = npc(troupe, "Lucien"), npc(troupe, "Mara")
    rate(troupe, mara, "disciplines", "Celerity", 3)
    scene = new_scene(troupe.storyteller, troupe, "Docks", characters=[lucien, mara])
    url = f"/troupes/{troupe.id}/scenes/{scene['id']}"
    st = troupe.storyteller.client
    assert scene["fight"] is None

    started = ok(st.post(f"{url}/fight", json={"started_by": mara}))
    fight = started["fight"]
    assert (fight["turn"], fight["round"], fight["round_name"]) == (1, 0, "Everyman round")
    assert fight["started_by_id"] == mara
    assert fight["last_round"] == 1
    assert {c: (v["acts"], v["celerity_rounds"]) for c, v in cards(started).items()} == {
        lucien: (True, 0),
        mara: (True, 1),
    }
    assert st.post(f"{url}/fight", json={}).status_code == 409

    # Lucien acts and is attacked; Mara holds both actions.
    ok(st.patch(f"{url}/fight/cards/{lucien}", json={"acted": True}))
    for _ in range(3):
        ok(st.patch(f"{url}/fight/cards/{lucien}", json={"attacked": "physical"}))
    ok(st.patch(f"{url}/fight/cards/{lucien}", json={"attacked": "physical", "by": -1}))
    held = ok(st.patch(f"{url}/fight/cards/{mara}", json={"holding": True}))
    assert cards(held)[lucien] | {"acted": True, "physical": 2} == cards(held)[lucien]
    assert cards(held)[mara]["holding"] and not cards(held)[mara]["acted"]
    # Ticking Acted takes back Holds.
    acted = ok(st.patch(f"{url}/fight/cards/{mara}", json={"acted": True}))
    assert not cards(acted)[mara]["holding"]
    ok(st.patch(f"{url}/fight/cards/{mara}", json={"holding": True}))

    # The first Celerity round: only Mara acts, with her +5; the counters cleared.
    celerity = ok(st.post(f"{url}/fight/next", json={"turn": 1, "round": 0}))
    assert (celerity["fight"]["turn"], celerity["fight"]["round"]) == (1, 1)
    now = cards(celerity)
    assert (now[lucien]["acts"], now[lucien]["acted"], now[lucien]["physical"]) == (
        False,
        False,
        0,
    )
    assert now[mara]["acts"] and now[mara]["bonus"] and not now[mara]["holding"]
    # Pressed twice at once, it moves on once.
    stale = st.post(f"{url}/fight/next", json={"turn": 1, "round": 0})
    assert stale.status_code == 409

    # No one acts in a second Celerity round, so the next round is the next turn.
    turn = ok(troupe.assistant.client.post(f"{url}/fight/next", json={"turn": 1, "round": 1}))
    assert (turn["fight"]["turn"], turn["fight"]["round"]) == (2, 0)
    # Mara used her +5 in the Celerity round.
    assert not cards(turn)[mara]["bonus"]

    ended = ok(st.delete(f"{url}/fight"))
    assert ended["fight"] is None
    assert st.post(f"{url}/fight/next", json={"turn": 2, "round": 0}).status_code == 409


def test_staff_set_a_cards_celerity_rounds_or_go_back_to_the_sheet(troupe: Troupe) -> None:
    lucien = npc(troupe, "Lucien")
    rate(troupe, lucien, "disciplines", "Celerity", 5)
    scene = new_scene(troupe.storyteller, troupe, "Roof", characters=[lucien])
    url = f"/troupes/{troupe.id}/scenes/{scene['id']}"
    st = troupe.storyteller.client
    ok(st.post(f"{url}/fight", json={}))

    card = cards(ok(st.patch(f"{url}/fight/cards/{lucien}", json={"celerity_rounds": 0})))[lucien]
    assert (card["celerity_rounds"], card["sheet_celerity_rounds"], card["set_by_staff"]) == (
        0,
        2,
        True,
    )
    back = ok(st.patch(f"{url}/fight/cards/{lucien}", json={"celerity_rounds": None}))
    assert cards(back)[lucien]["celerity_rounds"] == 2
    assert back["fight"]["last_round"] == 2
    assert st.patch(f"{url}/fight/cards/{lucien}", json={"celerity_rounds": 4}).status_code == 422


def test_a_tap_kept_over_a_reload_counts_once_and_only_in_its_own_round(troupe: Troupe) -> None:
    """Issue #1597: the device sends again what it had no answer for before a reload."""
    lucien = npc(troupe, "Lucien")
    scene = new_scene(troupe.storyteller, troupe, "Warehouse", characters=[lucien])
    url = f"/troupes/{troupe.id}/scenes/{scene['id']}"
    card = f"{url}/fight/cards/{lucien}"
    st = troupe.storyteller.client
    fight = ok(st.post(f"{url}/fight", json={}))["fight"]
    made_in = {"fight_id": fight["id"], "turn": 1, "round": 0}

    # Counted the first time, its answer lost: sent again, it isn't counted twice.
    ok(st.patch(card, json={"attacked": "physical"}))
    again = {"attacked": "physical", "kept": {**made_in, "was": 0}}
    assert cards(ok(st.patch(card, json=again)))[lucien]["physical"] == 1
    # It never arrived the first time: now it counts.
    again["kept"]["was"] = 1
    assert cards(ok(st.patch(card, json=again)))[lucien]["physical"] == 2
    # Never sent before the reload: it counts beside another storyteller's.
    ok(troupe.assistant.client.patch(card, json={"attacked": "physical"}))
    fewer = {"attacked": "physical", "by": -1, "kept": made_in}
    assert cards(ok(st.patch(card, json=fewer)))[lucien]["physical"] == 2

    # The fight moved on: a tap from the round before is refused, and says so.
    ok(st.post(f"{url}/fight/next", json={"turn": 1, "round": 0}))
    for change in ({"acted": True}, {"holding": True}, {"attacked": "physical"}):
        late = st.patch(card, json={**change, "kept": made_in})
        assert late.status_code == 409
        assert late.json()["detail"] == "The fight has moved on since that tap."
    now = cards(ok(st.get(url)))[lucien]
    assert (now["acted"], now["holding"], now["physical"]) == (False, False, 0)
    # Its Celerity rounds are for the whole fight, so those are still set.
    celerity = ok(st.patch(card, json={"celerity_rounds": 2, "kept": made_in}))
    assert cards(celerity)[lucien]["celerity_rounds"] == 2
    # But not in another fight.
    ok(st.delete(f"{url}/fight"))
    ok(st.post(f"{url}/fight", json={}))
    other = st.patch(card, json={"celerity_rounds": 1, "kept": made_in})
    assert other.status_code == 409


def test_only_running_staff_run_a_fight(troupe: Troupe) -> None:
    lucien = npc(troupe, "Lucien")
    scene = new_scene(troupe.storyteller, troupe, "Alley", characters=[lucien])
    url = f"/troupes/{troupe.id}/scenes/{scene['id']}"
    for person in (troupe.narrator, troupe.player, troupe.stranger):
        assert person.client.post(f"{url}/fight", json={}).status_code == 403
    ok(troupe.storyteller.client.post(f"{url}/fight", json={}))
    for person in (troupe.narrator, troupe.player):
        patched = person.client.patch(f"{url}/fight/cards/{lucien}", json={"acted": True})
        assert patched.status_code == 403
        assert person.client.delete(f"{url}/fight").status_code == 403
    # Someone who isn't in the scene has no card, nor starts it.
    other = npc(troupe, "Other")
    assert (
        troupe.storyteller.client.patch(
            f"{url}/fight/cards/{other}", json={"acted": True}
        ).status_code
        == 404
    )


def test_a_player_sees_the_round_and_whether_they_have_acted(
    troupe: Troupe, session: Session
) -> None:
    agnes = new_character(troupe, troupe.player)
    make_home_troupe_member(session, troupe, agnes)
    scene = new_scene(troupe.storyteller, troupe, "Secret ambush", characters=[agnes])
    url = f"/troupes/{troupe.id}/scenes/{scene['id']}"
    player: Person = troupe.player
    assert view(player, agnes)["fight"] is None

    ok(troupe.storyteller.client.post(f"{url}/fight", json={}))
    line = view(player, agnes)["fight"]
    assert line == {
        # The fight's id, so a new fight is a new combat on the phone (#1370).
        "id": line["id"],
        "turn": 1,
        "round": 0,
        "round_name": "Everyman round",
        "acts": True,
        "acted": False,
        "holding": False,
        "bonus": False,
    }
    ok(troupe.storyteller.client.patch(f"{url}/fight/cards/{agnes}", json={"acted": True}))
    assert view(player, agnes)["fight"]["acted"]
    # A fight ended and another started is a new combat: a new id.
    ok(troupe.storyteller.client.delete(f"{url}/fight"))
    ok(troupe.storyteller.client.post(f"{url}/fight", json={}))
    assert view(player, agnes)["fight"]["id"] != line["id"]
    # Unpinned, they are out of the fight.
    troupe.storyteller.client.delete(f"{url}/characters/{agnes}")
    assert view(player, agnes)["fight"] is None


def test_removing_a_scene_ends_its_fight(troupe: Troupe) -> None:
    lucien = npc(troupe, "Lucien")
    scene = new_scene(troupe.storyteller, troupe, "Pier", characters=[lucien])
    url = f"/troupes/{troupe.id}/scenes/{scene['id']}"
    ok(troupe.storyteller.client.post(f"{url}/fight", json={"started_by": lucien}))
    assert troupe.storyteller.client.delete(url).status_code == 204
    assert view(troupe.storyteller, lucien)["fight"] is None
