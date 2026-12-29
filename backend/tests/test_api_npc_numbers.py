"""An NPC's own numbers (issue #1691): health levels, Willpower and its resource set by
staff in place of what Horatio works out, extra tracks such as armour, and how it heals
and what it resists. For Stock NPCs, groups of them and sheeted NPCs, never a player's
character."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from tests.api_helpers import Person, Troupe, backstory_optional, sign_up
from tests.test_api_downtimes import member_character
from tests.test_api_npc_assignments import assigned, playing
from tests.test_api_npc_gifts import built, given, preview
from tests.test_api_npc_kinds import made
from tests.test_api_play import send, tap, texts, view
from tests.test_api_play_stock import stock_npc
from tests.test_api_renames import character_log
from tests.test_api_stock_groups import change
from tests.test_api_troupe_import import review, rezip, run, troupe_zip


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def wolf(troupe: Troupe, count: int = 1) -> str:
    """A werewolf rated 4: 8 health levels, 10 Rage, 3 a turn (MET: VTM pp. 494-495)."""
    return stock_npc(troupe, "werewolf", 4, stock={"rating": 4, "count": count})


def put(person: Person, npc: str, **numbers: Any) -> Any:
    return person.client.put(f"/characters/{npc}/npc/numbers", json=numbers)


def numbers(troupe: Troupe, npc: str, **own: Any) -> dict[str, Any]:
    response = put(troupe.storyteller, npc, **own)
    assert response.status_code == 200, response.text
    return response.json()


def refused(troupe: Troupe, npc: str, **own: Any) -> str:
    response = put(troupe.storyteller, npc, **own)
    assert response.status_code == 422, response.text
    return str(response.json()["detail"])


def levels(state: dict[str, Any]) -> list[tuple[str, int]]:
    return [(x["name"], x["boxes"]) for x in state["health"]["levels"]]


def left(state: dict[str, Any], key: str) -> int:
    found: int = next(e["left"] for e in state["expendables"] if e["key"] == key)
    return found


def undo(of: dict[str, Any], at: int) -> dict[str, Any]:
    return {
        "id": str(uuid.uuid4()),
        "happened_at": tap(at=at)["happened_at"],
        "kind": "undo",
        "undoes": of["id"],
    }


def test_each_number_is_set_and_cleared(troupe: Troupe) -> None:
    npc = wolf(troupe)
    before = view(troupe.storyteller, npc)
    assert before["numbers"]["health"] == [
        {"name": "Health levels", "now": 8, "book": 8, "own": None}
    ]

    found = numbers(
        troupe,
        npc,
        health={"Health levels": 12},
        willpower=3,
        resource_size=15,
        resource_per_turn=5,
        heals=" 1 normal a round ",
        resists="ignores 2 damage",
    )
    assert found["health"] == [{"name": "Health levels", "now": 12, "book": 8, "own": 12}]
    assert found["willpower"] == {"now": 3, "book": 0, "own": 3}
    assert found["resource_name"] == "Rage"
    assert found["resource_size"] == {"now": 15, "book": 10, "own": 15}
    assert found["resource_per_turn"] == {"now": 5, "book": 3, "own": 5}
    assert (found["heals"], found["resists"]) == ("1 normal a round", "ignores 2 damage")

    # The Play View, its stat block and the numbers' own address all say the same.
    state = view(troupe.storyteller, npc)
    assert state["numbers"] == found == state["stock"]["numbers"]
    assert levels(state) == [("Health levels", 12)]
    assert state["blood"] == {"value": 15, "most": 15, "start": 15}
    assert state["blood_per_turn"] == 5
    assert state["willpower"] == {"value": 3, "most": 3, "start": 3}
    stats = state["stock"]["stats"]
    assert (stats["health"], stats["willpower"], stats["retests"]) == (12, 3, True)
    assert (stats["resource"]["size"], stats["resource"]["per_turn"]) == (15, 5)
    assert not any(r.startswith("No Willpower") for r in stats["rules"])
    state = send(troupe.storyteller, npc, tap("willpower", -1), tap("blood", -2, at=1))
    assert (state["willpower"]["value"], state["blood"]["value"]) == (2, 13)

    # One left out goes back to Horatio's; with none left, it is as it was.
    assert numbers(troupe, npc, willpower=3)["health"][0]["now"] == 8
    numbers(troupe, npc)
    after = view(troupe.storyteller, npc)
    for same in ("numbers", "health", "stock", "blood_per_turn"):
        assert after[same] == before[same]
    assert after["willpower"]["most"] == 0

    said = character_log(troupe.storyteller, npc)
    assert any("Health 12; Willpower 3; resource 15; spends 5 a turn" in s for s in said)
    assert any("all as Horatio works them out" in s for s in said)


def test_a_track_is_tapped_undone_and_reset(troupe: Troupe) -> None:
    npc = wolf(troupe)
    found = numbers(troupe, npc, tracks=[{"name": "Armour", "boxes": 3}])
    key = f"track:{found['tracks'][0]['id']}"

    first = tap(key, -1)
    state = send(troupe.storyteller, npc, first, tap(key, -5, at=1))
    assert left(state, key) == 0
    assert texts(state) == ["Armour 2 → 0", "Armour 3 → 2"]
    assert left(send(troupe.storyteller, npc, undo(first, 2)), key) == 0

    # Renamed, it is the same track, and its log says the new name.
    track = {"id": found["tracks"][0]["id"], "name": "Plate", "boxes": 6}
    numbers(troupe, npc, tracks=[track])
    state = view(troupe.storyteller, npc)
    assert left(state, key) == 1
    assert texts(state)[-1] == "Plate 3 → 2"

    response = troupe.storyteller.client.post(f"/characters/{npc}/play/reset", json={})
    assert response.status_code == 200, response.text
    assert left(response.json(), key) == 6

    # Taken off, a tap a phone sends late changes nothing, and still has its name.
    numbers(troupe, npc)
    state = send(troupe.storyteller, npc, tap(key, -1))
    assert not state["expendables"]
    assert texts(state) == ["Plate −1 (not on the sheet now)"]


def test_a_number_lowered_below_what_is_marked(troupe: Troupe) -> None:
    npc = wolf(troupe)
    track = numbers(troupe, npc, tracks=[{"name": "Armour", "boxes": 5}])["tracks"][0]
    key = f"track:{track['id']}"
    send(
        troupe.storyteller,
        npc,
        tap("health", 6, damage="normal"),
        tap("blood", -7, at=1),
        tap(key, -4, at=2),
    )

    numbers(
        troupe,
        npc,
        health={"Health levels": 4},
        resource_size=5,
        tracks=[{**track, "boxes": 2}],
    )
    state = view(troupe.storyteller, npc)
    # Every level it has is marked, and nothing goes below none.
    assert state["health"]["marks"] == ["normal"] * 4
    assert (state["blood"]["value"], left(state, key)) == (0, 0)
    state = send(troupe.storyteller, npc, tap("health", -1, at=3, damage="normal"))
    assert state["health"]["marks"] == ["normal"] * 3

    # Put back, what was marked stands again.
    numbers(troupe, npc, tracks=[track])
    state = view(troupe.storyteller, npc)
    assert len(state["health"]["marks"]) == 5
    assert (state["blood"]["value"], left(state, key)) == (3, 1)


def test_a_groups_members_each_have_them_and_their_own_names(troupe: Troupe) -> None:
    group = wolf(troupe, 3)
    found = numbers(
        troupe,
        group,
        health={"Health levels": 2},
        willpower=2,
        resource_size=4,
        tracks=[{"name": "Hide", "boxes": 2}],
        members={"2": " Bramble ", "3": "", "9": "Nobody"},
    )
    assert found["members"] == {"2": "Bramble"}
    hide = f"track:{found['tracks'][0]['id']}"

    state = send(
        troupe.storyteller,
        group,
        tap(f"member:2/{hide}", -1),
        tap("member:2/willpower", -1, at=1),
        tap("member:2/health", 3, at=2, damage="normal"),
        tap("member:1/blood", -1, at=3),
    )
    one, two, three = state["stock_members"]
    assert [m["name"] for m in state["stock_members"]] == ["Member 1", "Bramble", "Member 3"]
    assert two["tracks"] == [{"key": hide, "name": "Hide", "value": 1, "most": 2, "start": 2}]
    assert two["willpower"] == {"value": 1, "most": 2, "start": 2}
    assert two["marks"] == ["normal", "normal"]
    assert one["blood"] == {"value": 3, "most": 4, "start": 4}
    assert three["tracks"][0]["value"] == 2
    assert texts(state) == [
        "Member 1: Rage 4 → 3",
        "Bramble: took 3 normal (0 → 2 marked)",
        "Bramble: Willpower 2 → 1",
        "Bramble: Hide 2 → 1",
    ]
    # The group has none of its own.
    assert state["expendables"] == []

    # A member gone takes its name, and one that comes back has none.
    assert change(troupe, group, count=1).json()["numbers"]["members"] == {}
    assert change(troupe, group, count=3).json()["numbers"]["members"] == {}


def test_a_group_with_nothing_set_is_as_it_was(troupe: Troupe) -> None:
    state = view(troupe.storyteller, wolf(troupe, 2))
    member = state["stock_members"][1]
    assert (member["name"], member["willpower"], member["tracks"]) == ("Member 2", None, [])


def test_a_sheeted_npcs_health_keeps_its_three_parts(troupe: Troupe) -> None:
    npc = built(troupe)
    before = view(troupe.storyteller, npc)
    book = dict(levels(before))
    found = numbers(
        troupe,
        npc,
        health={"Healthy": 6, "Incapacitated": 1},
        willpower=9,
        resource_size=25,
        resource_per_turn=4,
        tracks=[{"name": "Hound", "boxes": 4}],
    )
    assert [(h["name"], h["now"], h["book"]) for h in found["health"]] == [
        ("Healthy", 6, book["Healthy"]),
        ("Injured", book["Injured"], book["Injured"]),
        ("Incapacitated", 1, book["Incapacitated"]),
    ]
    state = view(troupe.storyteller, npc)
    assert levels(state) == [("Healthy", 6), ("Injured", book["Injured"]), ("Incapacitated", 1)]
    assert state["willpower"]["value"] == 9
    assert (state["blood"]["value"], state["blood"]["most"]) == (25, 25)
    assert state["blood_per_turn"] == 4
    assert [(e["name"], e["left"]) for e in state["expendables"]] == [("Hound", 4)]
    total = 7 + book["Injured"]
    state = send(troupe.storyteller, npc, tap("health", total + 2, damage="aggravated"))
    assert len(state["health"]["marks"]) == total

    # Its sheet is untouched, and is what it has once they are cleared.
    numbers(troupe, npc)
    assert dict(levels(view(troupe.storyteller, npc))) == book


@pytest.mark.usefixtures("ghoul_rules")
def test_a_ghouls_vitae_can_be_set(troupe: Troupe) -> None:
    npc = made(troupe, name="Bettany", npc_kind="ghoul")["id"]
    numbers(troupe, npc, resource_size=12)
    state = view(troupe.storyteller, npc)
    assert (state["blood"]["value"], state["blood"]["most"]) == (12, 12)
    assert state["vitae"]["human"] == 0
    state = send(troupe.storyteller, npc, tap("blood", -2))
    assert (state["blood"]["value"], state["vitae"]["human"]) == (10, 0)


def test_made_a_full_sheet_it_keeps_them(troupe: Troupe) -> None:
    npc = wolf(troupe)
    track = numbers(
        troupe,
        npc,
        health={"Health levels": 11},
        willpower=4,
        tracks=[{"name": "Armour", "boxes": 3}],
        heals="1 normal a round",
    )["tracks"][0]
    send(troupe.storyteller, npc, tap(f"track:{track['id']}", -1))
    response = troupe.storyteller.client.post(f"/characters/{npc}/npc/sheeted")
    assert response.status_code == 200, response.text

    state = view(troupe.storyteller, npc)
    assert levels(state) == [("Healthy", 4), ("Injured", 4), ("Incapacitated", 3)]
    assert state["willpower"]["most"] == 4
    assert left(state, f"track:{track['id']}") == 2
    assert state["numbers"]["heals"] == "1 normal a round"


def test_what_an_npc_cant_have(troupe: Troupe) -> None:
    npc = wolf(troupe)
    assert "at least 1 health level" in refused(troupe, npc, health={"Health levels": 0})
    assert "no health called 'Healthy'" in refused(troupe, npc, health={"Healthy": 3})
    twice = [{"name": "Armour", "boxes": 1}, {"name": "armour", "boxes": 2}]
    assert "two extra tracks called armour" in refused(troupe, npc, tracks=twice)
    assert "needs a name" in refused(troupe, npc, tracks=[{"name": "  ", "boxes": 1}])
    refused(troupe, npc, willpower=-1)
    refused(troupe, npc, tracks=[{"name": "Armour", "boxes": 0}])
    # A drone has nothing to spend (Vol. 2 p. 324), but can have a track.
    drone = stock_npc(troupe, "twilight_drone", 5)
    assert "nothing to spend" in refused(troupe, drone, resource_size=5)
    numbers(troupe, drone, tracks=[{"name": "Plating", "boxes": 5}])


def test_never_a_players_character_and_only_its_staff(troupe: Troupe) -> None:
    pc = member_character(troupe, troupe.player, "Agnes")
    for person in (troupe.player, troupe.storyteller):
        assert put(person, pc, willpower=5).status_code in (403, 409)
    assert view(troupe.player, pc)["numbers"] is None

    npc = wolf(troupe)
    assert put(troupe.player, npc, willpower=5).status_code in (403, 404)


def test_whoever_it_is_assigned_to_sees_them_and_cant_change_them(troupe: Troupe) -> None:
    npc = wolf(troupe)
    numbers(troupe, npc, health={"Health levels": 12}, heals="1 normal a round")
    playing(troupe)
    assigned(troupe, npc, troupe.player)
    state = view(troupe.player, npc)
    assert levels(state) == [("Health levels", 12)]
    assert state["numbers"]["heals"] == "1 normal a round"
    assert troupe.player.client.get(f"/characters/{npc}/npc/numbers").json() == state["numbers"]
    assert put(troupe.player, npc).status_code == 404


def test_an_archived_npc_keeps_them(troupe: Troupe) -> None:
    npc = wolf(troupe)
    numbers(troupe, npc, health={"Health levels": 12})
    for step in ("archive", "unarchive"):
        response = troupe.storyteller.client.post(f"/characters/{npc}/{step}")
        assert response.status_code in (200, 204), response.text
        assert levels(view(troupe.storyteller, npc)) == [("Health levels", 12)]


def test_given_to_a_player_it_loses_them_and_staff_are_told_first(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    heir = sign_up(client_for, "heir")
    npc = built(troupe)
    book = levels(view(troupe.storyteller, npc))
    assert preview(troupe.lead, npc).json()["numbers"] == []
    numbers(troupe, npc, health={"Healthy": 9}, tracks=[{"name": "Armour", "boxes": 3}])
    assert preview(troupe.lead, npc, heir.handle).json()["numbers"] == ["Healthy 9", "Armour 3"]

    given(troupe.lead, npc, heir)
    state = view(heir, npc)
    assert levels(state) == book
    assert state["numbers"] is None
    assert not [e for e in state["expendables"] if e["key"].startswith("track:")]


def test_a_copy_from_an_export_has_them(troupe: Troupe) -> None:
    backstory_optional(troupe.session, troupe.id)
    group, sheeted = wolf(troupe, 2), built(troupe)
    numbers(
        troupe,
        group,
        health={"Health levels": 12},
        resource_per_turn=6,
        tracks=[{"name": "Hide", "boxes": 2}],
        resists="ignores 2 damage",
        members={"1": "Bramble"},
    )
    numbers(troupe, sheeted, health={"Injured": 7}, willpower=8)
    name = troupe.storyteller.client.get(f"/characters/{group}").json()["name"]
    copies = {name: {"choice": "copy"}, "Lucien": {"choice": "copy"}}
    response = run(troupe.storyteller, troupe.id, troupe_zip(troupe), **copies)
    assert response.status_code == 201, response.text

    listed = troupe.storyteller.client.get(f"/troupes/{troupe.id}/npcs").json()
    new = {n["name"]: n["id"] for n in listed if n["id"] not in (group, sheeted)}
    assert len(new) == 2

    def same(copy: str, original: str) -> None:
        theirs, ours = (view(troupe.storyteller, n)["numbers"] for n in (copy, original))
        # The copy's tracks are its own.
        ids = [{t.pop("id") for t in found["tracks"]} for found in (theirs, ours)]
        assert not ids[0] & ids[1]
        assert theirs == ours

    same(next(i for n, i in new.items() if n.startswith(name)), group)
    same(next(i for n, i in new.items() if n.startswith("Lucien")), sheeted)


def test_an_npc_replaced_from_a_file_has_the_files(troupe: Troupe) -> None:
    npc = wolf(troupe)
    name = troupe.storyteller.client.get(f"/characters/{npc}").json()["name"]
    track = numbers(troupe, npc, willpower=3, tracks=[{"name": "Hide", "boxes": 2}])["tracks"][0]
    saved = troupe_zip(troupe)
    numbers(troupe, npc, health={"Health levels": 20}, tracks=[track])
    send(troupe.storyteller, npc, tap(f"track:{track['id']}", -1))

    replace = {name: {"choice": "replace"}}

    def reviewed(content: bytes) -> list[tuple[str, str | None, str | None]]:
        entry = review(troupe.storyteller, troupe.id, content, **replace)["entries"][0]
        items = [i for part in entry["review"]["parts"] for i in part["items"]]
        return [
            (i["status"], i["before"], i["after"]) for i in items if i["label"] == "Its own numbers"
        ]

    assert reviewed(saved) == [("differs", "Health 20; Hide 2", "Willpower 3; Hide 2")]
    assert run(troupe.storyteller, troupe.id, saved, **replace).status_code == 201
    assert reviewed(saved) == [("kept", "Willpower 3; Hide 2", "Willpower 3; Hide 2")]
    state = view(troupe.storyteller, npc)
    assert levels(state) == [("Health levels", 8)]
    assert state["willpower"]["most"] == 3
    # The same track by its name, with what was marked on it.
    assert left(state, f"track:{track['id']}") == 1

    # A file from before NPCs had them, or with some it can't have.
    def without(_: str, document: dict[str, Any]) -> None:
        document.pop("npc_numbers")

    def wrong(_: str, document: dict[str, Any]) -> None:
        document["npc_numbers"]["health"] = {"Healthy": 3}

    assert reviewed(rezip(saved, wrong)) == [("cannot", None, None)]
    assert run(troupe.storyteller, troupe.id, rezip(saved, without), **replace).status_code == 201
    assert view(troupe.storyteller, npc)["numbers"]["willpower"]["own"] is None
