"""A cycle's NPC influence tab (#1363, horatio.npc_influence): the troupe's NPCs with
influence, their spends entered many at once, all or nothing, with warnings rather than
refusals, repeats adding up, assigned NPCs left to their assignees, and Copy last cycle."""

import uuid
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.models import InfluenceEntry, User
from tests.api_helpers import Person, Troupe
from tests.test_api_downtimes import my_downtime, new_cycle, open_cycle, question_id, save
from tests.test_api_game_xp import submit
from tests.test_api_npc_assignments import assigned, npc


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def rated(troupe: Troupe, npc_id: str, category: str, name: str, rating: int) -> None:
    response = troupe.storyteller.client.put(
        f"/characters/{npc_id}/npc/ratings",
        json={"category": category, "name": name, "rating": rating},
    )
    assert response.status_code == 200, response.text


def with_elite(troupe: Troupe, name: str, elite: int, specialization: str = "") -> str:
    npc_id = npc(troupe, name)
    rated(troupe, npc_id, "backgrounds", "Influences: The Elite", elite)
    if specialization:
        rated(troupe, npc_id, "influence_elite_specializations", specialization, 1)
    return npc_id


def tab(cycle: dict[str, Any], by: Person) -> Any:
    return by.client.get(f"/cycles/{cycle['id']}/npc-influence")


def rows(troupe: Troupe, cycle: dict[str, Any]) -> dict[str, dict[str, Any]]:
    found = tab(cycle, troupe.storyteller)
    assert found.status_code == 200, found.text
    return {r["name"]: r for r in found.json()["rows"]}


def spend(npc_id: str, action_key: str, **more: Any) -> dict[str, Any]:
    return {"character_id": npc_id, "type": "elite", "action_key": action_key, **more}


def saving(cycle: dict[str, Any], by: Person, *spends: dict[str, Any]) -> Any:
    return by.client.post(f"/cycles/{cycle['id']}/npc-influence", json={"spends": list(spends)})


def saved(troupe: Troupe, cycle: dict[str, Any], *spends: dict[str, Any]) -> dict[str, Any]:
    response = saving(cycle, troupe.storyteller, *spends)
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def entries(session: Session) -> list[InfluenceEntry]:
    return list(session.scalars(select(InfluenceEntry).order_by(InfluenceEntry.number)))


def test_the_tab_lists_the_troupes_npcs_with_influence(troupe: Troupe) -> None:
    lucien = with_elite(troupe, "Lucien", 3, "Finance")
    npc(troupe, "Marcel")  # no influence
    rated(troupe, npc(troupe, "Gutter Sal"), "backgrounds", "Influences: The Underworld", 2)
    cycle = open_cycle(troupe, new_cycle(troupe))

    found = rows(troupe, cycle)

    assert sorted(found) == ["Gutter Sal", "Lucien"]
    elite = next(t for t in found["Lucien"]["types"] if t["type"] == "elite")
    assert elite == {
        "type": "elite",
        "rating": 3,
        "specializations": ["Finance"],
        "actions": 3,
        "logged": 0,
    }
    assert found["Lucien"]["character_id"] == lucien
    assert (found["Lucien"]["assigned_to"], found["Lucien"]["downtime"]) == ([], None)


def test_staff_save_many_npcs_spends_at_once_as_npc_entries(
    troupe: Troupe, session: Session
) -> None:
    lucien = with_elite(troupe, "Lucien", 3, "Finance")
    marcel = with_elite(troupe, "Marcel", 2)
    cycle = open_cycle(troupe, new_cycle(troupe))

    result = saved(
        troupe,
        cycle,
        spend(lucien, "defend"),
        spend(marcel, "defend"),
        spend(lucien, "gossip_and_insider_trading", specialization="Finance", purpose="The mayor"),
    )

    assert result == {"made": ["E1", "E2", "E3"], "added_to": [], "warnings": []}
    logged = entries(session)
    assert {e.source for e in logged} == {"npc"}
    assert {str(e.cycle_id) for e in logged} == {cycle["id"]}
    assert [(e.name, e.action_key, e.needs_details) for e in logged] == [
        ("Lucien", "defend", False),
        ("Marcel", "defend", False),
        ("Lucien", "gossip_and_insider_trading", False),
    ]
    # The influence log shows them, and can show them alone.
    log = troupe.storyteller.client.get(
        f"/troupes/{troupe.id}/influence-log", params={"source": "npc"}
    ).json()
    assert log["total"] == 3
    # And the tab counts them against each NPC's actions.
    assert [t["logged"] for t in rows(troupe, cycle)["Lucien"]["types"]] == [2, 0]


def test_a_repeat_adds_to_the_times_of_the_entry_already_made(
    troupe: Troupe, session: Session
) -> None:
    lucien = with_elite(troupe, "Lucien", 5)
    cycle = open_cycle(troupe, new_cycle(troupe))
    saved(troupe, cycle, spend(lucien, "a_friend_in_need", purpose="Bail for Renfield"))

    again = saved(
        troupe,
        cycle,
        spend(lucien, "a_friend_in_need", purpose="  bail for renfield", times=2),
        spend(lucien, "a_friend_in_need", purpose="Bail for Renfield"),
    )

    assert again == {"made": [], "added_to": ["E1"], "warnings": []}
    assert [(e.number, e.times) for e in entries(session)] == [(1, 4)]


def test_going_past_its_actions_or_rating_warns_and_saves_all_the_same(
    troupe: Troupe, session: Session
) -> None:
    lucien = with_elite(troupe, "Lucien", 2, "Finance")
    cycle = open_cycle(troupe, new_cycle(troupe))

    result = saved(
        troupe,
        cycle,
        # Level 3 with a specialisation: reachable at Elite 2.
        spend(lucien, "bureaucratic_errors", specialization="Finance"),
        # Level 4: not.
        spend(lucien, "smooth_over"),
        spend(lucien, "defend"),
    )

    assert result["made"] == ["E1", "E2", "E3"]
    assert result["warnings"] == [
        "Lucien: 4: Smooth Over needs Elite 4, or 3 with one of its Elite specialisations; "
        "it has Elite 2.",
        "Lucien has 2 Elite actions in October 2026, and this makes 3.",
    ]
    assert len(entries(session)) == 3


def test_all_or_nothing(troupe: Troupe, session: Session) -> None:
    lucien = with_elite(troupe, "Lucien", 3)
    cycle = open_cycle(troupe, new_cycle(troupe))

    refused = saving(
        cycle, troupe.storyteller, spend(lucien, "defend"), spend(lucien, "no_such_action")
    )

    assert refused.status_code == 422, refused.text
    assert entries(session) == []


def test_a_targeted_action_without_a_target_needs_details(troupe: Troupe, session: Session) -> None:
    lucien = with_elite(troupe, "Lucien", 3)
    marcel = with_elite(troupe, "Marcel", 3)
    cycle = open_cycle(troupe, new_cycle(troupe))

    saved(
        troupe,
        cycle,
        spend(lucien, "attack"),
        spend(lucien, "boost", target={"character_id": marcel}),
    )

    attack, boost = entries(session)
    assert (attack.action_key, attack.needs_details, attack.target_character_id) == (
        "attack",
        True,
        None,
    )
    assert (boost.action_key, boost.needs_details, str(boost.target_character_id)) == (
        "boost",
        False,
        marcel,
    )


def test_an_assigned_npc_is_shown_with_whom_and_takes_no_spends(
    troupe: Troupe, session: Session
) -> None:
    lucien = with_elite(troupe, "Lucien", 3)
    assigned(troupe, lucien, troupe.narrator)
    # One assigned to no one doesn't take part in downtime.
    with_elite(troupe, "Marcel", 2)
    cycle = open_cycle(troupe, new_cycle(troupe))

    found = rows(troupe, cycle)
    narrator = session.get_one(User, uuid.UUID(troupe.narrator.id))
    assert found["Lucien"]["assigned_to"] == [narrator.display_name]
    # It takes part in the cycle through the narrator (#1361), who hasn't started yet.
    assert found["Lucien"]["downtime"] == "not_started"
    assert (found["Marcel"]["assigned_to"], found["Marcel"]["downtime"]) == ([], None)

    refused = saving(cycle, troupe.storyteller, spend(lucien, "defend"))
    assert refused.status_code == 409, refused.text
    assert "spends its influence in its downtime" in refused.json()["detail"]
    assert entries(session) == []

    # Where its downtime stands follows the narrator's form: saved, then submitted.
    form = my_downtime(troupe.narrator, lucien)
    assert form.status_code == 200, form.text
    action = question_id(form.json(), "Downtime action")
    answer = [{"question_id": action, "body": "Watch the docks"}]
    assert save(troupe.narrator, lucien, answer).status_code == 200
    assert rows(troupe, cycle)["Lucien"]["downtime"] == "draft"
    assert submit(troupe.narrator, lucien).status_code == 200
    row = rows(troupe, cycle)["Lucien"]
    assert row["downtime"] == "submitted"
    # Its actions are its allowance in the cycle.
    assert next(t for t in row["types"] if t["type"] == "elite")["actions"] == 3


def test_only_the_troupes_sheeted_npcs_spend_here(troupe: Troupe) -> None:
    bites = npc(troupe, "Bites", npc_kind="werewolf", npc_form="stock")
    cycle = open_cycle(troupe, new_cycle(troupe))

    refused = saving(cycle, troupe.storyteller, spend(bites, "defend"))

    assert refused.status_code == 422, refused.text


def test_not_before_the_cycle_opens(troupe: Troupe) -> None:
    lucien = with_elite(troupe, "Lucien", 3)
    cycle = new_cycle(troupe)

    refused = saving(cycle, troupe.storyteller, spend(lucien, "defend"))

    assert refused.status_code == 409, refused.text


def test_the_tab_offers_the_cycle_befores_spends_to_copy(troupe: Troupe) -> None:
    lucien = with_elite(troupe, "Lucien", 3)
    last = open_cycle(troupe, new_cycle(troupe))
    saved(troupe, last, spend(lucien, "defend"), spend(lucien, "a_friend_in_need", purpose="Bail"))
    # A hand entry for the same cycle isn't one of the tab's, so it isn't copied.
    hand = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/influence-log",
        json={
            "type": "elite",
            "happened_at": "2026-07-11T19:30:00+00:00",
            "character_id": lucien,
            "action_key": "a_friend_in_need",
            "cycle_id": last["id"],
        },
    )
    assert hand.status_code == 201, hand.text
    closed = troupe.storyteller.client.post(f"/cycles/{last['id']}/close")
    assert closed.status_code == 200, closed.text
    this = new_cycle(troupe, closes_in=timedelta(days=30))

    found = tab(this, troupe.storyteller).json()

    assert found["previous_cycle"] == {"id": last["id"], "name": "October 2026"}
    row = next(r for r in found["rows"] if r["name"] == "Lucien")
    assert [(e["action_key"], e["purpose"]) for e in row["previous"]] == [
        ("defend", ""),
        ("a_friend_in_need", "Bail"),
    ]
    assert row["entries"] == []


def test_only_those_who_keep_the_influence_log(troupe: Troupe) -> None:
    lucien = with_elite(troupe, "Lucien", 3)
    cycle = open_cycle(troupe, new_cycle(troupe))

    for person in (troupe.narrator, troupe.player, troupe.stranger):
        assert tab(cycle, person).status_code in (403, 404)
        assert saving(cycle, person, spend(lucien, "defend")).status_code in (403, 404)
    assert tab(cycle, troupe.assistant).status_code == 200
    assert saving(cycle, troupe.lead, spend(lucien, "defend")).status_code == 200
