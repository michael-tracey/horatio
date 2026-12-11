"""Epic Stock NPCs, giant monsters and Volume 2's hunters (issue #1382; Vol. 2
pp. 315-325, Issue 1 p. 113): troupe options, the Stock NPC rules they change, and
the Play View's Willpower and pools."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from tests.api_helpers import Person, Troupe
from tests.test_api_npc_kinds import made, specs, stock
from tests.test_api_play import send, tap, view


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def options(person: Person, troupe: Troupe, **body: Any) -> Any:
    return person.client.put(f"/troupes/{troupe.id}/stock-npcs", json=body)


def test_epic_stock_npcs_are_off_until_a_storyteller_switches_them_on(troupe: Troupe) -> None:
    npc_id = made(troupe, npc_kind="vampire", npc_form="stock")["id"]
    st = troupe.storyteller
    refused = stock(st, npc_id, npc_kind="vampire", rating=8)
    assert refused.status_code == 422
    assert "Epic Stock NPCs" in refused.json()["detail"]
    assert st.client.get(f"/troupes/{troupe.id}").json()["stock_epic"] is False

    assert options(troupe.player, troupe, epic=True).status_code == 403
    on = options(st, troupe, epic=True)
    assert on.status_code == 200, on.text
    assert on.json()["stock_epic"] is True

    body = stock(st, npc_id, npc_kind="vampire", rating=8).json()
    assert body["kind"]["rating_max"] == 10
    stats = body["stats"]
    assert (stats["pool"], stats["health"], stats["willpower"], stats["retests"]) == (
        16,
        8,
        8,
        True,
    )
    assert "Vol. 2 p. 315" in stats["rules"][0]

    # Switched off again, the NPC keeps its rating until it is changed.
    options(st, troupe, epic=False)
    assert st.client.get(f"/characters/{npc_id}/npc/stock").json()["rating"] == 8
    log = [e["message"] for e in troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()]
    assert any("Epic Stock NPCs on" in m for m in log)


def test_an_epic_stock_npc_taps_its_willpower_and_a_core_one_cannot(troupe: Troupe) -> None:
    options(troupe.storyteller, troupe, epic=True)
    npc_id = made(troupe, npc_kind="vampire", npc_form="stock", stock={"rating": 7})["id"]
    state = view(troupe.storyteller, npc_id)
    assert state["willpower"] == {"value": 7, "most": 7, "start": 7}
    assert send(troupe.storyteller, npc_id, tap("willpower", -2, at=1))["willpower"]["value"] == 5

    core = made(troupe, npc_kind="vampire", npc_form="stock", stock={"rating": 4})["id"]
    assert view(troupe.storyteller, core)["willpower"]["most"] == 0


def test_a_giant_monsters_size_is_kept_and_sets_its_attack_limit(troupe: Troupe) -> None:
    npc_id = made(troupe, npc_kind="werewolf", npc_form="stock")["id"]
    st = troupe.storyteller
    assert stock(st, npc_id, npc_kind="werewolf", rating=3).json()["stats"]["attacks"] == 2
    body = stock(st, npc_id, npc_kind="werewolf", rating=3, size="delta").json()
    assert body["stats"]["size"] == {
        "key": "delta",
        "name": "Delta",
        "like": "a semi-trailer or a house",
        "attacks": 10,
    }
    # Left out, it stays; "" makes it a human's size again.
    assert stock(st, npc_id, npc_kind="werewolf", rating=4).json()["stats"]["attacks"] == 10
    omega = stock(st, npc_id, npc_kind="werewolf", rating=4, size="omega").json()
    assert omega["stats"]["attacks"] is None
    assert stock(st, npc_id, npc_kind="werewolf", rating=4, size="").json()["stats"]["size"] is None
    assert stock(st, npc_id, npc_kind="werewolf", rating=4, size="huge").status_code == 422


def test_a_troupe_chooses_volume_2s_hunters(troupe: Troupe) -> None:
    st = troupe.storyteller
    core = {k["key"]: k for k in st.client.get(f"/npc-kinds?troupe_id={troupe.id}").json()}
    assert core["hunter_inquisition"]["name"] == "Vampire Hunter: Inquisition"
    assert core["hunter_inquisition"]["has_vol2"] is True
    assert core["twilight_drone"]["book"] == "Vol. 2"

    assert options(st, troupe, epic=True, vol2_kinds=["hunter_nobody"]).status_code == 422
    chosen = options(st, troupe, epic=True, vol2_kinds=["hunter_inquisition"]).json()
    assert chosen["vol2_npc_kinds"] == ["hunter_inquisition"]
    kinds = {k["key"]: k for k in st.client.get(f"/npc-kinds?troupe_id={troupe.id}").json()}
    assert kinds["hunter_inquisition"]["name"] == "Vampire Hunter: Faith"
    assert kinds["hunter_inquisition"]["rating_max"] == 10
    assert kinds["hunter_arcanum"]["book"] == ""
    # Only the troupe's staff ask for it as the troupe plays it.
    assert troupe.stranger.client.get(f"/npc-kinds?troupe_id={troupe.id}").status_code == 403
    assert troupe.stranger.client.get("/npc-kinds").status_code == 200


def test_a_rating_8_hunter_of_faith_has_true_faith_miracles_and_mana(troupe: Troupe) -> None:
    st = troupe.storyteller
    options(st, troupe, epic=True, vol2_kinds=["hunter_inquisition"])
    npc_id = made(troupe, npc_kind="hunter_inquisition", npc_form="stock")["id"]
    body = stock(
        st,
        npc_id,
        npc_kind="hunter_inquisition",
        rating=8,
        specializations=specs("+True Faith", "+Valeren", "Melee"),
    ).json()
    assert {"name": "True Faith", "dots": 4} in body["stats"]["powers"]
    assert [(p["name"], p["most"]) for p in body["stats"]["pools"]] == [
        ("True Faith traits", 4),
        ("Minor Miracles", 4),
        ("Major Miracle", 1),
    ]

    state = view(st, npc_id)
    assert state["blood_name"] == "Mana"
    assert state["blood"]["most"] == 16
    assert state["willpower"]["most"] == 8
    pools = {e["name"]: e for e in state["expendables"]}
    assert pools["Minor Miracles"]["left"] == 4
    after = send(st, npc_id, tap("pool:Minor Miracles", -1, at=1))
    left = {e["name"]: e["left"] for e in after["expendables"]}
    assert left["Minor Miracles"] == 3
    assert after["log"][0]["text"] == "Minor Miracles 4 → 3"

    # Back on the core book's, the same NPC is an Inquisition hunter again.
    options(st, troupe, epic=True, vol2_kinds=[])
    again = st.client.get(f"/characters/{npc_id}/npc/stock").json()
    assert again["kind"]["name"] == "Vampire Hunter: Inquisition"
    assert {"name": "True Faith", "dots": 5} in again["stats"]["powers"]


def test_the_options_are_shared_with_the_troupes_settings(troupe: Troupe) -> None:
    st = troupe.storyteller
    options(st, troupe, epic=True, vol2_kinds=["hunter_arcanum", "hunter_twilight"])
    exported = st.client.get(f"/troupes/{troupe.id}/settings-share").json()
    found = {
        item["key"]: item["value"]
        for item in exported["document"]["sections"]["at_game"]
        if item.get("type") == "setting"
    }
    assert found["stock_epic"] is True
    assert found["vol2_npc_kinds"] == ["hunter_arcanum", "hunter_twilight"]
