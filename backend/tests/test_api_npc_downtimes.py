"""Assigned NPCs take part in downtime through the person they're assigned to (#1361,
horatio.downtime_players): who joins a cycle, who fills it in, who is reminded and
told, and what passes an NPC over."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from tests.api_helpers import Person, Troupe
from tests.test_api_downtimes import (
    member_character,
    my_downtime,
    new_cycle,
    open_cycle,
    question_id,
    save,
)
from tests.test_api_game_xp import configure, submit
from tests.test_api_npc_assignments import assigned, npc, playing, take_back
from tests.test_api_npc_detail import rated


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def influential(troupe: Troupe, name: str = "Lucien", elite: int = 2) -> str:
    """A sheeted NPC of the troupe's, with Influences: The Elite."""
    npc_id = npc(troupe, name)
    rated(troupe.storyteller, npc_id, "backgrounds", "Influences: The Elite", elite)
    return npc_id


def participants(troupe: Troupe, cycle: dict[str, Any]) -> dict[str, dict[str, Any]]:
    found = troupe.assistant.client.get(f"/cycles/{cycle['id']}/participants")
    assert found.status_code == 200, found.text
    return {p["character_name"]: p for p in found.json()}


def choices(troupe: Troupe, cycle: dict[str, Any]) -> list[dict[str, Any]]:
    found = troupe.assistant.client.get(f"/cycles/{cycle['id']}/participant-choices")
    assert found.status_code == 200, found.text
    result: list[dict[str, Any]] = found.json()
    return result


def bell(person: Person, kind: str) -> list[dict[str, Any]]:
    items = person.client.get("/notifications").json()["items"]
    return [i for i in items if i["kind"] == kind]


def test_an_assigned_sheeted_npc_joins_a_cycle_as_it_opens(troupe: Troupe) -> None:
    member_character(troupe, troupe.player, "Agnes")
    lucien = influential(troupe)
    influential(troupe, "Marcel")
    grunt = npc(troupe, "Grunt", npc_form="stock")
    assigned(troupe, lucien, troupe.narrator)
    assigned(troupe, grunt, troupe.narrator)

    cycle = open_cycle(troupe, new_cycle(troupe))

    # Lucien is assigned; Marcel is assigned to no one, and a Stock NPC has no sheet.
    found = participants(troupe, cycle)
    assert sorted(found) == ["Agnes", "Lucien"]
    assert (found["Lucien"]["npc"], found["Agnes"]["npc"]) == (True, False)
    assert [p["handle"] for p in found["Lucien"]["players"]] == [troupe.narrator.handle]
    # Its actions come from its sheet, as a PC's do: one Elite action a dot.
    assert found["Lucien"]["allowance"]["influence_elite"] == 2


def test_the_person_it_is_assigned_to_fills_in_and_submits_its_whole_form(
    troupe: Troupe,
) -> None:
    playing(troupe)
    lucien = influential(troupe)
    assigned(troupe, lucien, troupe.player)
    cycle = open_cycle(troupe, new_cycle(troupe))

    form = my_downtime(troupe.player, lucien)
    assert form.status_code == 200, form.text
    downtime = form.json()
    # The whole form, as a player's: its general action as well as its influence.
    prompts = [q["prompt"] for q in downtime["questions"]]
    assert "Downtime action" in prompts
    assert any(q["action_kind"] == "influence_elite" for q in downtime["questions"])
    # No experience for it, and no nominations or remembrances: those are a player's.
    assert downtime["completion_xp"] == 0
    assert (downtime["player_nominations"], downtime["remembrances"]) == (False, False)

    action = question_id(downtime, "Downtime action")
    saved = save(troupe.player, lucien, [{"question_id": action, "body": "Watch the docks"}])
    assert saved.status_code == 200, saved.text
    assert submit(troupe.player, lucien).status_code == 200
    assert participants(troupe, cycle)["Lucien"]["submission_status"] == "submitted"
    # The counts on its tabs, for the person it is assigned to.
    waiting = troupe.player.client.get(f"/characters/{lucien}/downtime/waiting")
    assert waiting.status_code == 200, waiting.text
    assert waiting.json()["takes_part"] is True
    # Staff's page shows its Downtime tab only for one that takes part.
    marcel = influential(troupe, "Marcel")
    unassigned = troupe.storyteller.client.get(f"/characters/{marcel}/downtime/waiting")
    assert unassigned.json() == {"due": False, "delivered": [], "takes_part": False}


def test_no_one_else_fills_it_in_but_its_running_staff(troupe: Troupe) -> None:
    playing(troupe)
    lucien = influential(troupe)
    assigned(troupe, lucien, troupe.narrator)
    open_cycle(troupe, new_cycle(troupe))

    assert my_downtime(troupe.narrator, lucien).status_code == 200
    assert my_downtime(troupe.storyteller, lucien).status_code == 200
    # A player it isn't assigned to doesn't see it at all.
    assert my_downtime(troupe.player, lucien).status_code == 404
    assert troupe.player.client.get(f"/characters/{lucien}/downtime/results").status_code == 404


def test_one_assigned_while_a_cycle_is_open_joins_it(troupe: Troupe) -> None:
    playing(troupe)
    lucien = influential(troupe)
    marcel = influential(troupe, "Marcel")
    grunt = npc(troupe, "Grunt", npc_form="stock")
    cycle = open_cycle(troupe, new_cycle(troupe))
    assert choices(troupe, cycle) == []

    assigned(troupe, lucien, troupe.narrator)
    assigned(troupe, grunt, troupe.narrator)

    # Lucien joins at once, with its actions; a Stock NPC doesn't.
    found = participants(troupe, cycle)
    assert sorted(found) == ["Lucien"]
    assert found["Lucien"]["allowance"]["influence_elite"] == 2
    assert my_downtime(troupe.narrator, lucien).status_code == 200
    # Assigned to a second person, it is still the one participant.
    assigned(troupe, lucien, troupe.player)
    players = participants(troupe, cycle)["Lucien"]["players"]
    assert sorted(p["handle"] for p in players) == sorted(
        [troupe.narrator.handle, troupe.player.handle]
    )
    # One assigned to no one can't be added.
    refused = troupe.assistant.client.post(
        f"/cycles/{cycle['id']}/participants", json={"character_id": marcel}
    )
    assert refused.status_code == 409
    assert "assigned to someone" in refused.json()["detail"]


def test_staff_take_one_out_and_add_it_back_on_participants(troupe: Troupe) -> None:
    playing(troupe)
    lucien = influential(troupe)
    assigned(troupe, lucien, troupe.narrator)
    cycle = open_cycle(troupe, new_cycle(troupe))
    taken = participants(troupe, cycle)["Lucien"]
    removed = troupe.assistant.client.delete(f"/cycles/{cycle['id']}/participants/{taken['id']}")
    assert removed.status_code == 204

    # Assigning it to someone else doesn't overrule staff taking it out.
    assigned(troupe, lucien, troupe.player)
    assert participants(troupe, cycle)["Lucien"]["removed"] is True
    [offered] = choices(troupe, cycle)
    assert (offered["name"], offered["npc"], offered["removed"]) == ("Lucien", True, True)
    assert sorted(offered["player_handles"]) == sorted(
        [troupe.narrator.handle, troupe.player.handle]
    )
    added = troupe.assistant.client.post(
        f"/cycles/{cycle['id']}/participants", json={"character_id": lucien}
    )
    assert added.status_code == 201, added.text
    assert participants(troupe, cycle)["Lucien"]["removed"] is False


def test_reminders_go_to_the_people_it_is_assigned_to(troupe: Troupe) -> None:
    playing(troupe)
    lucien = influential(troupe)
    assigned(troupe, lucien, troupe.narrator)
    assigned(troupe, lucien, troupe.player)
    cycle = open_cycle(troupe, new_cycle(troupe))

    reminded = troupe.assistant.client.post(f"/cycles/{cycle['id']}/reminders")
    assert reminded.status_code == 200, reminded.text
    assert reminded.json() == {"players": 2, "characters": 1}
    for person in (troupe.narrator, troupe.player):
        [item] = bell(person, "downtime.reminder")
        assert item["link"] == f"/characters/{lucien}/downtime"
    # The storyteller who made it is never reminded as its player.
    assert bell(troupe.storyteller, "downtime.reminder") == []


def test_one_whose_assignment_ended_keeps_its_place_and_reminds_no_one(troupe: Troupe) -> None:
    lucien = influential(troupe)
    assignment = assigned(troupe, lucien, troupe.narrator)
    cycle = open_cycle(troupe, new_cycle(troupe))
    assert take_back(troupe.storyteller, troupe, assignment).status_code == 204

    found = participants(troupe, cycle)["Lucien"]
    assert (found["removed"], found["players"]) == (False, [])
    refused = troupe.assistant.client.post(f"/cycles/{cycle['id']}/reminders")
    assert refused.status_code == 409
    assert "assigned to no one" in refused.json()["detail"]
    # Nor does the person it was assigned to open it any longer.
    assert my_downtime(troupe.narrator, lucien).status_code == 404


def test_the_absentee_rule_passes_an_npc_over(troupe: Troupe) -> None:
    lucien = influential(troupe)
    assigned(troupe, lucien, troupe.narrator)
    configure(troupe, absentee=True, absentee_downtime=True, absentee_lookback_days=60)
    open_cycle(troupe, new_cycle(troupe))

    assert my_downtime(troupe.narrator, lucien).json()["closed"] is None
    assert submit(troupe.narrator, lucien).status_code == 200


def test_staff_see_it_on_responses_and_its_results_reach_the_person(troupe: Troupe) -> None:
    playing(troupe)
    lucien = influential(troupe)
    assigned(troupe, lucien, troupe.player)
    cycle = open_cycle(troupe, new_cycle(troupe))
    downtime = my_downtime(troupe.player, lucien).json()
    action = question_id(downtime, "Downtime action")
    saved = save(troupe.player, lucien, [{"question_id": action, "body": "Watch the docks"}])
    assert saved.status_code == 200, saved.text
    assert submit(troupe.player, lucien).status_code == 200

    listed = troupe.assistant.client.get(f"/cycles/{cycle['id']}/responses").json()
    [response] = [r for r in listed if r["character_name"] == "Lucien"]
    assert response["npc_played_by"] == [troupe.player.handle]
    written = troupe.assistant.client.put(
        f"/responses/{response['id']}", json={"body": "The docks are quiet."}
    )
    assert written.status_code == 200, written.text
    troupe.assistant.client.post(f"/cycles/{cycle['id']}/close")
    delivered = troupe.assistant.client.post(f"/cycles/{cycle['id']}/deliver", json={})
    assert delivered.status_code == 200, delivered.text

    [told] = bell(troupe.player, "downtime.delivered")
    assert told["link"] == f"/characters/{lucien}/results"
    assert bell(troupe.storyteller, "downtime.delivered") == []
    results = troupe.player.client.get(f"/characters/{lucien}/downtime/results")
    assert results.status_code == 200, results.text
    assert "The docks are quiet." in results.json()[0]["message"]


def test_its_own_form_shows_nothing_aimed_at_it_and_never_offers_itself(troupe: Troupe) -> None:
    """With #1362: the person an NPC is assigned to, filling in its downtime, learns no
    more of what is aimed at it than a target's player does."""
    agnes = member_character(troupe, troupe.stranger, "Agnes")
    playing(troupe)
    lucien = influential(troupe)
    listed = troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/npcs/{lucien}/whos-who", json={"listed": True}
    )
    assert listed.status_code == 200, listed.text
    cycle = open_cycle(troupe, new_cycle(troupe))
    action = question_id(my_downtime(troupe.stranger, agnes).json(), "Downtime action")
    spying = {"question_id": action, "body": "Spy on Lucien", "structured": {"aimed_at": [lucien]}}
    assert save(troupe.stranger, agnes, [spying]).status_code == 200
    assert submit(troupe.stranger, agnes).status_code == 200

    assigned(troupe, lucien, troupe.player)
    form = my_downtime(troupe.player, lucien)
    assert form.status_code == 200, form.text
    # Its own answers only, and its targets the troupe's, but never itself.
    assert "Spy on Lucien" not in form.text
    assert form.json()["answers"] == []
    names = [t["name"] for t in form.json()["targets"]]
    assert "Agnes" in names and "Lucien" not in names
    # Nor is the cycle's Aimed at open to them.
    assert troupe.player.client.get(f"/cycles/{cycle['id']}/aimed").status_code == 403
