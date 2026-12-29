"""NPCs made from pasted stat blocks (#1693): the review, which saves nothing, and making
them, all or none, by the same rules as one built by hand. How the text is read is
the page's, and tested there. Every NPC here is made up."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.models import Character
from horatio.permissions import TROUPE_POLICY, TroupeAction
from tests.api_helpers import Person, Troupe
from tests.test_api_quick_npcs import logged, new_scene, ok, quick_npcs, roster_names, stock_npc
from tests.test_api_scenes import npc


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def rats(**more: Any) -> dict[str, Any]:
    return {
        "name": "Pier Rats",
        "npc_kind": "vampire",
        "rating": 4,
        "count": 2,
        "specializations": [
            {"type": "power", "name": "Potence"},
            {"type": "skill", "name": "Brawl"},
        ],
        **more,
    }


def send(
    troupe: Troupe,
    *npcs: dict[str, Any],
    review: bool = False,
    by: Person | None = None,
    scene_id: str | None = None,
) -> Any:
    return (by or troupe.storyteller).client.post(
        f"/troupes/{troupe.id}/npcs/pasted{'/review' if review else ''}",
        json={"npcs": list(npcs), "scene_id": scene_id},
    )


def stock(troupe: Troupe, character_id: str) -> dict[str, Any]:
    return ok(troupe.storyteller.client.get(f"/characters/{character_id}/npc/stock"))


def block(troupe: Troupe, character_id: str) -> dict[str, Any]:
    found = troupe.storyteller.client.get(
        f"/troupes/{troupe.id}/stat-blocks", params={"characters": [character_id]}
    )
    return ok(found)[0]


# --- the review ------------------------------------------------------------------------------


def test_the_review_says_what_would_be_made_and_saves_nothing(troupe: Troupe) -> None:
    found = ok(send(troupe, rats(numbers={"health": {"Health levels": 6}}), review=True))
    [one] = found["npcs"]
    assert one["error"] is None
    assert one["same_name"] == []
    source = one["source"]
    assert (source["name"], source["npc_kind_name"]) == ("Pier Rats", "Vampire")
    assert (source["stock"]["count"], source["stock"]["stats"]["pool"]) == (2, 8)
    assert source["numbers"]["health"][0] == {
        "name": "Health levels",
        "now": 6,
        "book": 4,
        "own": 6,
    }
    assert roster_names(troupe) == []


def test_the_review_says_why_one_cannot_be_made_and_goes_on_to_the_next(troupe: Troupe) -> None:
    three = [{"type": "skill", "name": n} for n in ("Brawl", "Dodge", "Stealth")]
    found = ok(
        send(
            troupe,
            rats(rating=2, specializations=three),
            rats(name="Nobody", npc_kind="dragon"),
            rats(name="Rusty"),
            review=True,
        )
    )["npcs"]
    assert "as many specialisations as its rating" in found[0]["error"]
    assert "no NPC kind" in found[1]["error"]
    assert (found[2]["error"], found[2]["source"]["name"]) == (None, "Rusty")


def test_the_review_points_out_a_name_the_troupes_npcs_have(troupe: Troupe) -> None:
    here = stock_npc(troupe, "pier  RATS")
    npc(troupe, "Rusty")
    found = ok(send(troupe, rats(), rats(name="Rusty"), review=True))["npcs"]
    [same] = found[0]["same_name"]
    assert (same["character_id"], same["stock"]["rating"], same["quick"]) == (here, 2, False)
    # One with a full sheet can't be updated from a Stock NPC's block.
    assert [s["stock"] for s in found[1]["same_name"]] == [None]


# --- making them -----------------------------------------------------------------------------


def test_several_are_made_in_one_go(troupe: Troupe) -> None:
    numbers = {
        "health": {"Health levels": 6},
        "resource_size": 10,
        "resource_per_turn": 3,
        "tracks": [{"name": "Tarred coat", "boxes": 3}],
        "heals": "1 normal a round",
        "members": {"2": "Nettle"},
    }
    line = {"line": "damage", "label": "Damage", "text": "2 (3 exceptional)", "replaced": ""}
    made = ok(
        send(
            troupe,
            rats(numbers=numbers, lines=[line], notes="Paid by the harbourmaster."),
            rats(name="Watchman", npc_kind="mortal", rating=1, count=1, specializations=[]),
        ),
        201,
    )["npcs"]
    assert [(m["name"], m["result"]) for m in made] == [("Pier Rats", "made"), ("Watchman", "made")]
    assert sorted(roster_names(troupe)) == ["Pier Rats", "Watchman"]
    found = stock(troupe, made[0]["character_id"])
    assert (found["count"], found["notes"]) == (2, "Paid by the harbourmaster.")
    own = found["numbers"]
    assert (own["health"][0]["own"], own["resource_per_turn"]["own"]) == (6, 3)
    # Horatio's own number is left to follow its rating.
    assert own["resource_size"] == {"now": 10, "book": 10, "own": None}
    assert (own["tracks"][0]["name"], own["members"]) == ("Tarred coat", {"2": "Nettle"})
    [change] = block(troupe, made[0]["character_id"])["changes"]
    assert (change["line"], change["text"], change["for_good"]) == (
        "damage",
        "2 (3 exceptional)",
        True,
    )
    assert "storyteller set lines of Pier Rats's stat block from a pasted one." in logged(troupe)


def test_a_custom_kind_is_made_as_it_was_set_up(troupe: Troupe) -> None:
    kind = {
        "name": "Tide spirit",
        "nature": "supernatural",
        "resource": {"name": "Brine", "size": 7, "per_turn": 2},
    }
    body = rats(name="Undertow", npc_kind="custom", custom_kind=kind, specializations=[])
    [made] = ok(send(troupe, body), 201)["npcs"]
    source = block(troupe, made["character_id"])
    assert source["npc_kind_name"] == "Tide spirit"
    assert (source["numbers"]["resource_name"], source["numbers"]["resource_size"]["now"]) == (
        "Brine",
        7,
    )


def test_one_refused_means_none_are_made(troupe: Troupe, session: Session) -> None:
    refused = send(troupe, rats(), rats(name="Rusty", rating=9))
    assert refused.status_code == 422
    assert refused.json()["detail"].startswith("Rusty: Vampire Stock NPCs are rated 1 to 5")
    assert roster_names(troupe) == []
    assert not any("Pier Rats" in entry for entry in logged(troupe))


def test_a_name_already_here_needs_a_decision(troupe: Troupe) -> None:
    here = stock_npc(troupe, "Pier Rats")
    refused = send(troupe, rats(name="Rusty"), rats(name="pier rats"))
    assert refused.status_code == 409
    assert "already" in refused.json()["detail"]
    assert roster_names(troupe) == ["Pier Rats"]

    ok(send(troupe, rats(another=True)), 201)
    assert roster_names(troupe) == ["Pier Rats", "Pier Rats"]
    assert stock(troupe, here)["rating"] == 2


def test_updating_one_keeps_its_notes_and_what_is_marked(troupe: Troupe) -> None:
    [first] = ok(
        send(
            troupe,
            rats(
                notes="Paid by the harbourmaster.",
                numbers={"tracks": [{"name": "Tarred coat", "boxes": 3}]},
                lines=[{"line": "pools", "label": "Pools", "text": "9", "replaced": ""}],
            ),
        ),
        201,
    )["npcs"]
    here = first["character_id"]
    track = stock(troupe, here)["numbers"]["tracks"][0]["id"]
    change = rats(
        rating=5,
        count=3,
        notes="Afraid of the dog.",
        numbers={"tracks": [{"name": "tarred coat", "boxes": 4}]},
        put_back=["pools"],
        update=here,
    )
    # The review shows it changed, and leaves it as it was.
    assert ok(send(troupe, change, review=True))["npcs"][0]["source"]["stock"]["rating"] == 5
    assert stock(troupe, here)["rating"] == 4

    [updated] = ok(send(troupe, change), 201)["npcs"]
    assert (updated["character_id"], updated["result"]) == (here, "updated")
    found = stock(troupe, here)
    assert (found["rating"], found["count"]) == (5, 3)
    assert found["notes"] == "Paid by the harbourmaster.\n\nAfraid of the dog."
    assert found["numbers"]["tracks"] == [{"id": track, "name": "tarred coat", "boxes": 4}]
    assert block(troupe, here)["changes"] == []
    assert roster_names(troupe) == ["Pier Rats"]

    # The same again adds nothing to its notes.
    ok(send(troupe, change), 201)
    assert stock(troupe, here)["notes"] == found["notes"]


def test_only_the_troupes_own_stock_npcs_are_updated(troupe: Troupe) -> None:
    sheeted = npc(troupe, "Rusty")
    assert send(troupe, rats(update=sheeted)).status_code == 409
    elsewhere = troupe.custodian.client.post(
        "/troupes", json={"name": "Elsewhere", "lead_handle": troupe.storyteller.handle}
    )
    theirs = npc(troupe, "Rusty", ok(elsewhere, 201)["id"])
    assert send(troupe, rats(update=theirs)).status_code == 404
    assert send(troupe, rats(update=str(uuid.uuid4()))).status_code == 404
    here = stock_npc(troupe, "Pier Rats")
    twice = send(troupe, rats(update=here), rats(name="Rusty", update=here))
    assert twice.status_code == 409
    assert stock(troupe, here)["rating"] == 2


# --- in a scene ------------------------------------------------------------------------------


def test_in_a_scene_they_are_quick_npcs_pinned_in_order(troupe: Troupe) -> None:
    scene_id = new_scene(troupe)
    here = stock_npc(troupe, "Rusty")
    made = ok(
        send(troupe, rats(), rats(name="Rusty", update=here), scene_id=scene_id),
        201,
    )["npcs"]
    scene = ok(troupe.storyteller.client.get(f"/troupes/{troupe.id}/scenes/{scene_id}"))
    assert scene["characters"] == [m["character_id"] for m in made]
    assert [(q["name"], q["scene_name"]) for q in quick_npcs(troupe)] == [("Pier Rats", "The Rack")]
    # One of the troupe's NPCs stays one of them.
    assert roster_names(troupe) == ["Rusty"]
    assert "storyteller made the Quick NPC Pier Rats in the scene The Rack." in logged(troupe)
    assert send(troupe, rats(another=True), scene_id=str(uuid.uuid4())).status_code == 404


# --- who may, and limits ---------------------------------------------------------------------


@pytest.mark.parametrize("review", [True, False])
def test_only_staff_who_manage_npcs_may(
    troupe: Troupe, monkeypatch: pytest.MonkeyPatch, review: bool, session: Session
) -> None:
    for person in (troupe.narrator, troupe.player, troupe.stranger):
        assert send(troupe, rats(), review=review, by=person).status_code == 403
    monkeypatch.setitem(TROUPE_POLICY, TroupeAction.MANAGE_NPCS, frozenset[str]())
    assert send(troupe, rats(), review=review).status_code == 403
    monkeypatch.undo()
    # Making them for a scene takes running scenes too.
    scene_id = new_scene(troupe)
    monkeypatch.setitem(TROUPE_POLICY, TroupeAction.RUN_SCENES, frozenset[str]())
    assert send(troupe, rats(), review=review, scene_id=scene_id).status_code == 403
    assert session.query(Character).filter_by(name="Pier Rats").count() == 0


def test_there_is_a_limit_to_how_much_is_made_at_once(troupe: Troupe) -> None:
    assert send(troupe, *[rats(name=f"Rat {n}") for n in range(41)]).status_code == 422
    assert send(troupe).status_code == 422
    assert send(troupe, rats(name="  ")).status_code == 422
    assert send(troupe, rats(notes="x" * 10001)).status_code == 422
    explained = {"line": "damage", "text": "2", "explained": True}
    assert send(troupe, rats(lines=[explained])).status_code == 422
