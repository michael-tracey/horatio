"""A scene's encounter sheet and NPCs' stat blocks (issue #1692): what the page builds
them from, staff's own lines for good and for one scene, and who may open them."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.models import Scene, StatBlockLine
from tests.api_helpers import Person, Troupe
from tests.test_api_downtimes import member_character
from tests.test_api_quick_npcs import logged, made, new_scene, ok
from tests.test_api_scenes import npc


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def rate(
    troupe: Troupe, character_id: str, category: str, name: str, rating: int | None = None
) -> None:
    ok(
        troupe.storyteller.client.put(
            f"/characters/{character_id}/npc/ratings",
            json={"category": category, "name": name, "rating": rating, "detail": ""},
        )
    )


def shovelheads(troupe: Troupe, **stock: Any) -> str:
    body = {
        "name": "Pier Rats",
        "npc_kind": "vampire",
        "npc_form": "stock",
        "stock": {
            "rating": 4,
            "count": 2,
            "notes": "Loyal to whoever pays.",
            "specializations": [
                {"type": "power", "name": "Potence"},
                {"type": "skill", "name": "Brawl"},
                {"type": "skill", "name": "Dodge"},
            ],
            **stock,
        },
    }
    return ok(troupe.storyteller.client.post(f"/troupes/{troupe.id}/npcs", json=body), 201)["id"]


def pin(troupe: Troupe, scene_id: str, *characters: str) -> None:
    for character_id in characters:
        ok(
            troupe.storyteller.client.put(
                f"/troupes/{troupe.id}/scenes/{scene_id}/characters/{character_id}"
            )
        )


def encounter(troupe: Troupe, scene_id: str, by: Person | None = None) -> dict[str, Any]:
    client = (by or troupe.storyteller).client
    return ok(client.get(f"/troupes/{troupe.id}/scenes/{scene_id}/encounter-sheet"))


def lines(troupe: Troupe, character_id: str) -> str:
    return f"/troupes/{troupe.id}/stat-blocks/{character_id}/lines"


def changes(block: dict[str, Any]) -> dict[str, tuple[str, bool]]:
    return {c["line"]: (c["text"], c["for_good"]) for c in block["changes"]}


def test_the_sheet_has_a_stock_group_a_sheeted_npc_and_a_quick_npc(troupe: Troupe) -> None:
    scene_id = new_scene(troupe, "Pier Nine")
    rats = shovelheads(troupe)
    odile = npc(troupe, "Odile")
    rate(troupe, odile, "clan", "Toreador")
    rate(troupe, odile, "attributes", "Physical", 7)
    rate(troupe, odile, "focus_physicals", "Dexterity", 1)
    rate(troupe, odile, "disciplines", "Celerity", 3)
    pin(troupe, scene_id, rats, odile)
    bouncer = made(troupe, scene_id, "Bouncer", rating=2)

    sheet = encounter(troupe, scene_id)
    assert (sheet["scene_name"], sheet["tactics"]) == ("Pier Nine", "")
    assert [t["name"] for t in sheet["turns"]] == ["Pier Rats", "Odile", "Bouncer"]
    group, sheeted, quick = sheet["blocks"]

    assert group["character_id"] == rats
    assert (group["stock"]["count"], group["stock"]["stats"]["pool"]) == (2, 8)
    assert group["stock"]["stats"]["skill_pools"] == [
        {"name": "Brawl", "pool": 13},
        {"name": "Dodge", "pool": 13},
    ]
    assert group["sheet"] is None
    # A power a dot, each with Horatio's summary and the discipline's page.
    might = [p for p in group["powers"] if p["of"] == "Potence"]
    assert len(might) == 4
    assert all(p["key"] == f"power:Potence/{p['name']}" and p["note"] for p in might)
    assert all(p["page"] for p in might)

    assert sheeted["stock"] is None
    assert sheeted["npc_kind_name"] == "Vampire"
    assert sheeted["sheet"]["blood"]["per_turn"] >= 1
    assert [p["of"] for p in sheeted["powers"]] == ["Celerity"] * 3
    assert sheeted["celerity_rounds"] == sheet["turns"][1]["celerity_rounds"] > 0

    assert (quick["character_id"], quick["quick"]) == (bouncer, True)
    assert quick["stock"]["stats"]["pool"] == 4

    # The turn order: a Stock NPC's is its stat block's, a sheeted NPC's from its pools.
    stock_turn, turn, _ = sheet["turns"]
    assert stock_turn["stock"] and stock_turn["pools"] == []
    initiative = next(p for p in turn["pools"] if p["key"] == "initiative")
    assert initiative["total"] == 7
    assert [s["value"] for s in initiative["switched"]] == [3]
    assert turn["attributes"]["Physical"] == 7
    assert turn["focused"] == ["Physical"]


def test_a_players_character_is_a_line_in_the_turn_order_and_no_more(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    scene_id = new_scene(troupe)
    pin(troupe, scene_id, agnes)

    sheet = encounter(troupe, scene_id)
    assert sheet["blocks"] == []
    (turn,) = sheet["turns"]
    assert (turn["name"], turn["kind"]) == ("Agnes", "pc")
    assert {p["key"].split(":")[0] for p in turn["pools"]} == {"initiative", "dodge", "attack"}
    # The totals, with nothing of what makes them but the attribute.
    for pool in turn["pools"]:
        assert len(pool["parts"]) == 1
        assert (pool["notes"], pool["variants"], pool["damage"]) == ([], [], None)
    # And no stat block of its own, to read or to change.
    staff = troupe.storyteller.client
    assert (
        staff.get(f"/troupes/{troupe.id}/stat-blocks", params={"characters": [agnes]}).status_code
        == 404
    )
    assert staff.put(lines(troupe, agnes), json={"line": "own", "text": "Hm"}).status_code == 404


def test_only_running_staff_and_the_custodian_open_it(troupe: Troupe) -> None:
    scene_id = new_scene(troupe)
    rats = shovelheads(troupe)
    pin(troupe, scene_id, rats)
    base = f"/troupes/{troupe.id}"
    for person in (troupe.narrator, troupe.player, troupe.stranger):
        c = person.client
        assert c.get(f"{base}/scenes/{scene_id}/encounter-sheet").status_code == 403
        assert c.get(f"{base}/stat-blocks", params={"characters": [rats]}).status_code == 403
        assert c.put(f"{base}/scenes/{scene_id}/tactics", json={"tactics": "x"}).status_code == 403
        assert c.put(lines(troupe, rats), json={"line": "own", "text": "x"}).status_code == 403
        assert c.delete(lines(troupe, rats), params={"line": "own"}).status_code == 403
    for person in (troupe.lead, troupe.assistant, troupe.custodian):
        assert len(encounter(troupe, scene_id, person)["blocks"]) == 1


def test_an_npc_assigned_to_a_narrator_shows_them_no_stat_block(troupe: Troupe) -> None:
    rats = shovelheads(troupe)
    ok(
        troupe.storyteller.client.post(
            f"/troupes/{troupe.id}/npc-assignments",
            json={"character_id": rats, "user_id": troupe.narrator.id},
        ),
        201,
    )
    read = troupe.narrator.client.get(
        f"/troupes/{troupe.id}/stat-blocks", params={"characters": [rats]}
    )
    assert read.status_code == 403


def test_staff_write_the_scenes_tactics(troupe: Troupe) -> None:
    scene_id = new_scene(troupe)
    url = f"/troupes/{troupe.id}/scenes/{scene_id}/tactics"
    ok(troupe.assistant.client.put(url, json={"tactics": " Hit the lights first. "}), 204)
    assert encounter(troupe, scene_id)["tactics"] == "Hit the lights first."
    assert troupe.lead.client.put(url, json={"tactics": "x" * 4001}).status_code == 422
    ok(troupe.lead.client.put(url, json={"tactics": ""}), 204)
    assert encounter(troupe, scene_id)["tactics"] == ""


def test_a_line_changed_for_a_scene_wins_there_over_one_for_good(troupe: Troupe) -> None:
    here, there = new_scene(troupe, "Pier Nine"), new_scene(troupe, "Chapel")
    rats = shovelheads(troupe)
    pin(troupe, here, rats)
    pin(troupe, there, rats)
    staff = troupe.storyteller.client

    def block(scene_id: str) -> dict[str, tuple[str, bool]]:
        return changes(encounter(troupe, scene_id)["blocks"][0])

    good = {"line": "combat", "text": "Brawl 15.", "replaced": "Brawl 13."}
    saved = ok(staff.put(lines(troupe, rats), json=good))
    assert saved["changes"][0]["replaced"] == "Brawl 13."
    night = {**good, "text": "Brawl 10, hungry.", "scene_id": here, "for_good": False}
    ok(staff.put(lines(troupe, rats), json=night))
    # Saved again, it takes its own place.
    ok(staff.put(lines(troupe, rats), json={**night, "text": "Brawl 9, starving."}))

    assert block(here) == {"combat": ("Brawl 9, starving.", False)}
    assert block(there) == {"combat": ("Brawl 15.", True)}
    # Its own page and the Roster's print have those for good.
    read = ok(staff.get(f"/troupes/{troupe.id}/stat-blocks", params={"characters": [rats]}))
    assert changes(read[0]) == {"combat": ("Brawl 15.", True)}

    # Put back, the scene's gives way to the one for good, and that to Horatio's.
    params = {"line": "combat", "scene_id": here}
    assert changes(ok(staff.delete(lines(troupe, rats), params=params))) == {
        "combat": ("Brawl 15.", True)
    }
    assert changes(ok(staff.delete(lines(troupe, rats), params=params))) == {}
    assert changes(ok(staff.delete(lines(troupe, rats), params=params))) == {}
    # Only what is for good is in the troupe's log.
    said = [m for m in logged(troupe) if "stat block" in m]
    assert said == [
        "storyteller put a line of Pier Rats's stat block back.",
        "storyteller changed a line of Pier Rats's stat block.",
    ]


def test_a_change_for_good_from_a_scene_shows_there(troupe: Troupe) -> None:
    scene_id = new_scene(troupe)
    rats = shovelheads(troupe)
    pin(troupe, scene_id, rats)
    staff = troupe.storyteller.client
    night = {"line": "own", "text": "Drunk.", "scene_id": scene_id, "for_good": False}
    ok(staff.put(lines(troupe, rats), json=night))
    good = ok(staff.put(lines(troupe, rats), json={**night, "text": "Armed.", "for_good": True}))
    assert changes(good) == {"own": ("Armed.", True)}


def test_a_power_is_explained_with_a_note_and_another_line_is_not(troupe: Troupe) -> None:
    rats = shovelheads(troupe)
    staff = troupe.storyteller.client
    might = ok(staff.get(f"/troupes/{troupe.id}/stat-blocks", params={"characters": [rats]}))[0][
        "powers"
    ][0]["key"]
    saved = ok(
        staff.put(lines(troupe, rats), json={"line": might, "text": "Once.", "explained": True})
    )
    (change,) = saved["changes"]
    assert (change["line"], change["text"], change["explained"]) == (might, "Once.", True)
    refused = staff.put(lines(troupe, rats), json={"line": "combat", "explained": True})
    assert refused.status_code == 422


def test_a_change_is_for_a_scene_of_the_npcs_own_troupe(troupe: Troupe) -> None:
    rats = shovelheads(troupe)
    staff = troupe.storyteller.client
    nowhere = {"line": "own", "text": "x", "for_good": False}
    assert staff.put(lines(troupe, rats), json=nowhere).status_code == 422
    other = {**nowhere, "scene_id": str(uuid.uuid4())}
    assert staff.put(lines(troupe, rats), json=other).status_code == 404


def test_removing_the_scene_takes_its_changes_and_leaves_those_for_good(
    troupe: Troupe, session: Session
) -> None:
    scene_id = new_scene(troupe)
    rats = shovelheads(troupe)
    pin(troupe, scene_id, rats)
    staff = troupe.storyteller.client
    ok(staff.put(lines(troupe, rats), json={"line": "own", "text": "Kept."}))
    ok(
        staff.put(
            lines(troupe, rats),
            json={"line": "combat", "text": "Gone.", "scene_id": scene_id, "for_good": False},
        )
    )
    ok(staff.delete(f"/troupes/{troupe.id}/scenes/{scene_id}"), 204)
    session.expire_all()
    assert session.get(Scene, uuid.UUID(scene_id)) is None
    assert [c.text for c in session.scalars(select(StatBlockLine))] == ["Kept."]


def test_a_block_has_the_numbers_staff_set_on_the_npc(troupe: Troupe) -> None:
    scene_id = new_scene(troupe)
    rats = shovelheads(troupe)
    odile = npc(troupe, "Odile")
    rate(troupe, odile, "clan", "Toreador")
    rate(troupe, odile, "attributes", "Mental", 4)
    pin(troupe, scene_id, rats, odile)
    staff = troupe.storyteller.client
    ok(
        staff.put(
            f"/characters/{rats}/npc/numbers",
            json={
                "health": {"Health levels": 6},
                "willpower": 2,
                "resource_size": 15,
                "resource_per_turn": 3,
                "tracks": [{"name": "Tarred coats", "boxes": 3}],
                "heals": "1 normal a round",
                "resists": "ignores 2 damage",
                "members": {"2": "Nettle"},
            },
        )
    )
    ok(
        staff.put(
            f"/characters/{odile}/npc/numbers",
            json={"health": {"Healthy": 9}, "willpower": 11, "resource_size": 20},
        )
    )
    group, sheeted = encounter(troupe, scene_id)["blocks"]

    def now(block: dict[str, Any]) -> tuple[Any, ...]:
        n = block["numbers"]
        return (
            [(h["name"], h["now"]) for h in n["health"]],
            n["willpower"]["now"],
            (n["resource_name"], n["resource_size"]["now"], n["resource_per_turn"]["now"]),
        )

    assert now(group) == ([("Health levels", 6)], 2, ("Blood", 15, 3))
    n = group["numbers"]
    assert [(t["name"], t["boxes"]) for t in n["tracks"]] == [("Tarred coats", 3)]
    assert (n["heals"], n["resists"]) == ("1 normal a round", "ignores 2 damage")
    assert n["members"] == {"2": "Nettle"}
    health, willpower, resource = now(sheeted)
    assert health[0] == ("Healthy", 9)
    assert (willpower, resource[:2]) == (11, ("Blood", 20))
    # Printed on their own, or from the NPC's page, they are the same.
    alone = ok(staff.get(f"/troupes/{troupe.id}/stat-blocks", params={"characters": [rats, odile]}))
    assert [b["numbers"] for b in alone] == [group["numbers"], sheeted["numbers"]]
