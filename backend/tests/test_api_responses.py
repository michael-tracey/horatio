"""Answering downtimes: assignment, narrators, writing, fill tables and delivery."""

from collections.abc import Callable
from datetime import datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from tests.api_helpers import Troupe, sign_up
from tests.test_api_downtimes import (
    member_character,
    my_downtime,
    new_cycle,
    open_cycle,
    question_id,
    save,
    set_questions,
)


class Scene:
    """A troupe with an open cycle and one submitted downtime: two general actions,
    one elite influence action, and a nomination."""

    def __init__(self, troupe: Troupe) -> None:
        self.troupe = troupe
        self.agnes = member_character(troupe, troupe.player, "Agnes", elite=1)
        cycle = new_cycle(troupe)
        cycle = set_questions(
            troupe, cycle, cycle["questions"] + [{"kind": "custom", "prompt": "Nominations?"}]
        )
        self.cycle = open_cycle(troupe, cycle)
        form = my_downtime(troupe.player, self.agnes).json()
        self.general = question_id(form, "Downtime action")
        self.elite = question_id(form, "Elite influence action")
        self.nominations = question_id(form, "Nominations?")
        self.answers = [
            {"question_id": self.general, "slot": 1, "body": "Feed at the docks"},
            {"question_id": self.general, "slot": 2, "body": "Patrol the park"},
            {
                "question_id": self.elite,
                "slot": 1,
                "body": "Lean on the mayor",
                "structured": {"action": "a_friend_in_need"},
            },
            {"question_id": self.nominations, "slot": 1, "body": "Vera, for courtesy"},
        ]
        assert save(troupe.player, self.agnes, self.answers).status_code == 200
        assert (
            troupe.player.client.post(f"/characters/{self.agnes}/downtime/submit").status_code
            == 200
        )

    def responses(self) -> list[dict[str, Any]]:
        response = self.troupe.assistant.client.get(f"/cycles/{self.cycle['id']}/responses")
        assert response.status_code == 200, response.text
        return response.json()

    def response_for(self, answer: str) -> dict[str, Any]:
        return next(r for r in self.responses() if r["answer"] == answer)

    def assign(self, answer: str, **assignment: Any) -> Any:
        return self.troupe.assistant.client.put(
            f"/responses/{self.response_for(answer)['id']}/assignment", json=assignment
        )


@pytest.fixture
def scene(client_for: Callable[[], TestClient], session: Session) -> Scene:
    return Scene(Troupe(client_for, session))


def test_submitting_gives_every_answer_a_response(scene: Scene) -> None:
    items = scene.responses()

    assert [(i["question"], i["answer"], i["status"]) for i in items] == [
        ("Downtime action", "Feed at the docks", "unassigned"),
        ("Downtime action", "Patrol the park", "unassigned"),
        ("Elite influence action", "Lean on the mayor", "unassigned"),
        ("Nominations?", "Vera, for courtesy", "unassigned"),
    ]
    assert items[2]["structured"] == {"action": "a_friend_in_need"}
    assert items[2]["influence"]["action"] == "1: A Friend in Need"


def test_narrators_see_only_their_work_and_never_the_sheet(scene: Scene) -> None:
    troupe = scene.troupe
    narrator_id = troupe.narrator.id
    scene.assign("Feed at the docks", user_id=narrator_id)
    scene.assign("Patrol the park", any_narrator=True)

    assert troupe.narrator.client.get(f"/cycles/{scene.cycle['id']}/responses").status_code == 403
    mine = troupe.narrator.client.get(f"/cycles/{scene.cycle['id']}/responses/mine").json()

    assert [m["answer"] for m in mine] == ["Feed at the docks", "Patrol the park"]
    assert set(mine[0]) == {
        "id",
        "cycle_id",
        "character_id",
        "character_name",
        # An NPC's, the people it is assigned to: none for a PC, or a narrator (#1361).
        "npc_played_by",
        "question",
        "action_kind",
        # What the cycle's progress counts it under by kind (#1431).
        "progress_kind",
        "answer",
        "structured",
        "influence",
        "influence_entry",
        "influence_blocks",
        # A Quest action's quest: its scenario and requirements, never a sheet.
        "quest",
        # A Produce action's numbers, from the sheet: always empty for a narrator.
        "production",
        # A Send a package action's own fields (#1497): who, its subject, what it encloses.
        "package",
        # Who an action is aimed at: always empty for a narrator.
        "aim",
        "countered_by",
        # Its keyword and where it comes in the resolution order (#509).
        "keyword",
        "keyword_key",
        "step",
        "step_name",
        "resolution",
        "keyword_actions",
        "keyword_details",
        "status",
        "assigned_to_user_id",
        "assigned_to_any_narrator",
        "body",
        # Equipment it gives, as the player will read it; how it was built only for
        # those who give equipment (test_api_response_items).
        "items",
        "can_give",
    }
    assert troupe.narrator.client.get(f"/characters/{scene.agnes}/sheet").status_code == 404


def test_narrators_write_what_is_assigned_to_them(scene: Scene) -> None:
    troupe = scene.troupe
    scene.assign("Feed at the docks", user_id=troupe.narrator.id)
    assigned = scene.response_for("Feed at the docks")["id"]
    unassigned = scene.response_for("Patrol the park")["id"]

    written = troupe.narrator.client.put(f"/responses/{assigned}", json={"body": "You feed well."})
    assert written.json()["status"] == "written"
    assert (
        troupe.narrator.client.put(f"/responses/{unassigned}", json={"body": "x"}).status_code
        == 403
    )
    # Storytellers and assistants write any response.
    assert (
        troupe.assistant.client.put(
            f"/responses/{unassigned}", json={"body": "Quiet night."}
        ).status_code
        == 200
    )


def test_narrators_accept_from_the_any_narrator_pool(scene: Scene) -> None:
    troupe = scene.troupe
    scene.assign("Patrol the park", any_narrator=True)
    pooled = scene.response_for("Patrol the park")["id"]

    accepted = troupe.narrator.client.post(f"/responses/{pooled}/accept")

    assert accepted.json()["assigned_to_user_id"] == troupe.narrator.id
    assert accepted.json()["assigned_to_any_narrator"] is False
    assert (
        troupe.narrator.client.put(f"/responses/{pooled}", json={"body": "All quiet."}).status_code
        == 200
    )


def test_declining_sends_it_back_to_be_reassigned(scene: Scene) -> None:
    troupe = scene.troupe
    scene.assign("Feed at the docks", user_id=troupe.narrator.id)
    assigned = scene.response_for("Feed at the docks")["id"]

    declined = troupe.narrator.client.post(f"/responses/{assigned}/decline")

    assert declined.json()["status"] == "unassigned"
    assert declined.json()["assigned_to_user_id"] is None
    assert troupe.narrator.client.get(f"/cycles/{scene.cycle['id']}/responses/mine").json() == []


def test_only_running_staff_assign_and_only_to_staff(scene: Scene) -> None:
    troupe = scene.troupe
    target = scene.response_for("Feed at the docks")["id"]

    assert (
        troupe.narrator.client.put(
            f"/responses/{target}/assignment", json={"user_id": troupe.narrator.id}
        ).status_code
        == 403
    )
    assert scene.assign("Feed at the docks", user_id=troupe.player.id).status_code == 422
    assert scene.assign("Feed at the docks", user_id=troupe.lead.id).status_code == 200


def bulk_assign(scene: Scene, client: TestClient, ids: list[str], **assignment: Any) -> Any:
    return client.put(
        f"/cycles/{scene.cycle['id']}/responses/assignment",
        json={"response_ids": ids, **assignment},
    )


def test_several_responses_are_assigned_in_one_go(scene: Scene) -> None:
    troupe = scene.troupe
    ids = [scene.response_for(a)["id"] for a in ("Feed at the docks", "Patrol the park")]
    troupe.assistant.client.put(f"/responses/{ids[1]}", json={"body": "Quiet night."})

    done = bulk_assign(scene, troupe.assistant.client, ids, user_id=troupe.narrator.id)

    assert done.status_code == 200, done.text
    assert done.json() == {"assigned": 2}
    by_answer = {r["answer"]: r for r in scene.responses()}
    assert by_answer["Feed at the docks"]["assigned_to_user_id"] == troupe.narrator.id
    assert by_answer["Feed at the docks"]["status"] == "assigned"
    # A written response keeps its status, as with one at a time.
    assert by_answer["Patrol the park"]["status"] == "written"
    assert by_answer["Lean on the mayor"]["status"] == "unassigned"

    # And back to any narrator, or to no one.
    bulk_assign(scene, troupe.assistant.client, ids, any_narrator=True)
    assert scene.response_for("Feed at the docks")["assigned_to_any_narrator"] is True
    bulk_assign(scene, troupe.assistant.client, ids)
    assert scene.response_for("Feed at the docks")["status"] == "unassigned"


def test_bulk_assignment_checks_as_one_at_a_time_does(scene: Scene) -> None:
    troupe = scene.troupe
    ids = [scene.response_for(a)["id"] for a in ("Feed at the docks", "Patrol the park")]

    # Narrators don't assign; responses go only to staff, and to one of them or any narrator.
    assert bulk_assign(scene, troupe.narrator.client, ids, any_narrator=True).status_code == 403
    assert bulk_assign(scene, troupe.player.client, ids, any_narrator=True).status_code == 403
    assert (
        bulk_assign(scene, troupe.assistant.client, ids, user_id=troupe.player.id).status_code
        == 422
    )
    assert (
        bulk_assign(
            scene, troupe.assistant.client, ids, user_id=troupe.lead.id, any_narrator=True
        ).status_code
        == 422
    )
    assert bulk_assign(scene, troupe.assistant.client, []).status_code == 422
    # A response from elsewhere fails the lot: nothing is assigned.
    stray = "00000000-0000-0000-0000-000000000000"
    assert (
        bulk_assign(scene, troupe.assistant.client, [*ids, stray], any_narrator=True).status_code
        == 404
    )
    assert {r["status"] for r in scene.responses()} == {"unassigned"}


def test_answers_with_written_responses_are_locked(scene: Scene) -> None:
    troupe = scene.troupe
    feed = scene.response_for("Feed at the docks")["id"]
    troupe.assistant.client.put(f"/responses/{feed}", json={"body": "You feed well."})

    changed = [dict(a) for a in scene.answers]
    changed[0]["body"] = "Feed somewhere else"
    assert save(troupe.player, scene.agnes, changed).status_code == 409

    # Other answers can still change; a new one gets a response.
    changed = [dict(a) for a in scene.answers]
    changed[1]["body"] = "Patrol the river"
    changed.append({"question_id": scene.general, "slot": 3, "body": "Visit the library"})
    assert save(troupe.player, scene.agnes, changed).status_code == 200
    assert [r["answer"] for r in scene.responses()][:3] == [
        "Feed at the docks",
        "Patrol the river",
        "Visit the library",
    ]


def test_progress(scene: Scene) -> None:
    troupe = scene.troupe
    scene.assign("Feed at the docks", user_id=troupe.narrator.id)
    scene.assign("Patrol the park", any_narrator=True)
    feed = scene.response_for("Feed at the docks")["id"]
    troupe.narrator.client.put(f"/responses/{feed}", json={"body": "Done."})

    progress = troupe.assistant.client.get(f"/cycles/{scene.cycle['id']}/progress").json()

    assert progress["participants"] == 1
    assert progress["submitted"] == 1
    assert (
        progress["responses"],
        progress["unassigned"],
        progress["assigned"],
        progress["written"],
    ) == (4, 2, 1, 1)
    assert progress["by_assignee"] == {
        "narrator": {"written": 1, "total": 1},
        "Any narrator": {"written": 0, "total": 1},
        "Unassigned": {"written": 0, "total": 2},
    }
    assert progress["by_action_kind"]["general"] == {"written": 1, "total": 2}
    # By state too, keyed for the Downtime dashboard's links to the work (#1431):
    # unassigned first, then any narrator, then staff by name.
    assert progress["assignees"] == [
        {
            "key": "none",
            "name": "Unassigned",
            "unassigned": 2,
            "assigned": 0,
            "written": 0,
            "total": 2,
        },
        {
            "key": "any",
            "name": "Any narrator",
            "unassigned": 0,
            "assigned": 1,
            "written": 0,
            "total": 1,
        },
        {
            "key": troupe.narrator.id,
            "name": "narrator",
            "unassigned": 0,
            "assigned": 0,
            "written": 1,
            "total": 1,
        },
    ]
    assert progress["kinds"] == [
        {"kind": "general", "unassigned": 0, "assigned": 1, "written": 1, "total": 2},
        {"kind": "influence_elite", "unassigned": 1, "assigned": 0, "written": 0, "total": 1},
        {"kind": "custom", "unassigned": 1, "assigned": 0, "written": 0, "total": 1},
    ]
    # Each response says the kind it is counted under, for the Responses tab to filter by.
    assert [r["progress_kind"] for r in scene.responses()] == [
        "general",
        "general",
        "influence_elite",
        "custom",
    ]
    # The troupe's list of cycles says as much, for every cycle at once.
    [listed] = troupe.assistant.client.get(f"/troupes/{troupe.id}/cycles").json()
    assert (
        listed["participants"],
        listed["submitted"],
        listed["responses"],
        listed["written"],
    ) == (
        1,
        1,
        4,
        1,
    )
    assert listed["closes_at"] == scene.cycle["closes_at"]


def test_progress_of_an_empty_cycle_and_only_for_running_staff(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    troupe = Troupe(client_for, session)
    cycle = open_cycle(troupe, new_cycle(troupe))

    progress = troupe.assistant.client.get(f"/cycles/{cycle['id']}/progress").json()

    assert (progress["participants"], progress["submitted"], progress["responses"]) == (0, 0, 0)
    assert (progress["assignees"], progress["kinds"]) == ([], [])
    # Players and narrators never see how the cycle is going.
    for who in (troupe.player, troupe.narrator):
        assert who.client.get(f"/cycles/{cycle['id']}/progress").status_code in (403, 404)


def deliveries(scene: Scene) -> list[dict[str, Any]]:
    response = scene.troupe.assistant.client.get(f"/cycles/{scene.cycle['id']}/deliveries")
    assert response.status_code == 200, response.text
    return response.json()["participants"]


def test_delivering_results_to_the_player(scene: Scene) -> None:
    troupe = scene.troupe
    cycle_id = scene.cycle["id"]
    feed = scene.response_for("Feed at the docks")["id"]
    troupe.assistant.client.put(f"/responses/{feed}", json={"body": "You feed well."})

    assert troupe.assistant.client.post(f"/cycles/{cycle_id}/deliver").status_code == 409
    troupe.assistant.client.post(f"/cycles/{cycle_id}/close")
    assert troupe.narrator.client.post(f"/cycles/{cycle_id}/deliver").status_code == 403
    # 1 of 4 written: not finished, so delivering sends nothing unless asked to.
    [agnes] = deliveries(scene)
    assert (agnes["answered"], agnes["to_answer"], agnes["due"]) == (1, 4, True)
    assert troupe.assistant.client.post(f"/cycles/{cycle_id}/deliver").json() == {
        "delivered": 0,
        "updated": 0,
        "queued": 0,
    }
    partly = troupe.assistant.client.post(f"/cycles/{cycle_id}/deliver", json={"partial": True})
    assert partly.json() == {"delivered": 1, "updated": 0, "queued": 0}

    results = troupe.player.client.get(f"/characters/{scene.agnes}/downtime/results").json()
    assert len(results) == 1
    assert results[0]["updated"] is False
    assert results[0]["message"] == (
        "**Downtime results for Agnes (October 2026)**\n\n"
        "**Downtime action**\n*Your action:* Feed at the docks\n*Result:* You feed well."
    )
    # Never twice while nothing changes.
    [agnes] = deliveries(scene)
    assert (agnes["delivered"], agnes["changed"], agnes["due"]) == (True, False, False)
    assert troupe.assistant.client.post(
        f"/cycles/{cycle_id}/deliver", json={"partial": True}
    ).json() == {"delivered": 0, "updated": 0, "queued": 0}
    assert troupe.assistant.client.post(f"/cycles/{cycle_id}/complete").status_code == 200


def test_what_waits_for_the_player_between_games(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    troupe = Troupe(client_for, session)
    bram = member_character(troupe, troupe.player, "Bram")

    def waiting() -> dict[str, Any]:
        response = troupe.player.client.get(f"/characters/{bram}/downtime/waiting")
        assert response.status_code == 200, response.text
        return response.json()

    # Nothing is due until a cycle opens, and a draft is still due.
    cycle = new_cycle(troupe)
    assert waiting() == {"due": False, "delivered": [], "takes_part": True}
    open_cycle(troupe, cycle)
    assert waiting()["due"] is True
    general = question_id(my_downtime(troupe.player, bram).json(), "Downtime action")
    save(troupe.player, bram, [{"question_id": general, "slot": 1, "body": "Read"}])
    assert waiting()["due"] is True
    troupe.player.client.post(f"/characters/{bram}/downtime/submit")
    assert waiting()["due"] is False

    # Once delivered, the results' time shows; the staff never see it.
    troupe.assistant.client.post(f"/cycles/{cycle['id']}/close")
    response = next(
        r
        for r in troupe.assistant.client.get(f"/cycles/{cycle['id']}/responses").json()
        if r["answer"] == "Read"
    )
    troupe.assistant.client.put(f"/responses/{response['id']}", json={"body": "You learn."})
    troupe.assistant.client.post(f"/cycles/{cycle['id']}/deliver", json={"partial": True})
    assert len(waiting()["delivered"]) == 1
    staff = troupe.storyteller.client.get(f"/characters/{bram}/downtime/waiting")
    assert staff.status_code == 403


def test_the_players_list_says_where_each_character_stands_and_what_waits(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    troupe = Troupe(client_for, session)
    bram = member_character(troupe, troupe.player, "Bram")
    cleo = member_character(troupe, troupe.player, "Cleo")

    def listed() -> dict[str, dict[str, Any]]:
        response = troupe.player.client.get("/characters")
        assert response.status_code == 200, response.text
        return {c["id"]: c for c in response.json()}

    assert listed()[bram]["home_troupe_name"] == "Lords of the Night"
    assert (listed()[bram]["downtime_due"], listed()[bram]["delivered"]) == (None, [])
    # Each character's downtime, as its own tabs count it: Cleo submits hers, Bram not yet.
    cycle = open_cycle(troupe, new_cycle(troupe))
    general = question_id(my_downtime(troupe.player, cleo).json(), "Downtime action")
    save(troupe.player, cleo, [{"question_id": general, "slot": 1, "body": "Read"}])
    troupe.player.client.post(f"/characters/{cleo}/downtime/submit")
    found = listed()
    assert found[bram]["downtime_due"] is not None
    assert datetime.fromisoformat(found[bram]["downtime_due"]) == datetime.fromisoformat(
        cycle["closes_at"]
    )
    assert found[cleo]["downtime_due"] is None

    troupe.assistant.client.post(f"/cycles/{cycle['id']}/close")
    response = next(
        r
        for r in troupe.assistant.client.get(f"/cycles/{cycle['id']}/responses").json()
        if r["answer"] == "Read"
    )
    troupe.assistant.client.put(f"/responses/{response['id']}", json={"body": "You learn."})
    troupe.assistant.client.post(f"/cycles/{cycle['id']}/deliver", json={"partial": True})
    found = listed()
    assert (
        found[cleo]["delivered"]
        == troupe.player.client.get(f"/characters/{cleo}/downtime/waiting").json()["delivered"]
    )
    assert len(found[cleo]["delivered"]) == 1
    assert found[bram]["delivered"] == []


def test_a_response_written_after_delivery_reaches_the_player(scene: Scene) -> None:
    troupe = scene.troupe
    cycle_id = scene.cycle["id"]
    for answer in ("Feed at the docks", "Patrol the park", "Lean on the mayor"):
        response = scene.response_for(answer)["id"]
        troupe.assistant.client.put(f"/responses/{response}", json={"body": f"Done: {answer}."})
    troupe.assistant.client.post(f"/cycles/{cycle_id}/close")
    troupe.assistant.client.post(f"/cycles/{cycle_id}/deliver", json={"partial": True})

    # The last response is written after delivery, and the downtime shows as changed.
    nominations = scene.response_for("Vera, for courtesy")["id"]
    written = troupe.assistant.client.put(f"/responses/{nominations}", json={"body": "Noted."})
    assert written.status_code == 200, written.text
    [agnes] = deliveries(scene)
    assert (agnes["answered"], agnes["to_answer"]) == (4, 4)
    assert (agnes["delivered"], agnes["changed"], agnes["due"]) == (True, True, True)

    # Finished now, it goes by default, as an update.
    assert troupe.assistant.client.post(f"/cycles/{cycle_id}/deliver").json() == {
        "delivered": 1,
        "updated": 1,
        "queued": 0,
    }
    [result] = troupe.player.client.get(f"/characters/{scene.agnes}/downtime/results").json()
    assert result["updated"] is True
    assert result["message"].endswith("*Your action:* Vera, for courtesy\n*Result:* Noted.")
    assert "*Result:* Done: Feed at the docks." in result["message"]
    notes = troupe.player.client.get("/notifications").json()
    summaries = [n["summary"] for n in notes["items"]]
    assert "Downtime results for Agnes (October 2026) have been updated." in summaries
    assert "Downtime results for Agnes (October 2026) are ready." in summaries
    [agnes] = deliveries(scene)
    assert (agnes["changed"], agnes["due"]) == (False, False)

    # A changed response is an update too; once the cycle is complete, nothing changes.
    feed = scene.response_for("Feed at the docks")["id"]
    troupe.assistant.client.put(f"/responses/{feed}", json={"body": "You feed very well."})
    assert deliveries(scene)[0]["changed"] is True
    assert troupe.assistant.client.post(f"/cycles/{cycle_id}/deliver").json()["updated"] == 1
    assert troupe.assistant.client.post(f"/cycles/{cycle_id}/complete").status_code == 200
    assert (
        troupe.assistant.client.put(f"/responses/{feed}", json={"body": "Changed"}).status_code
        == 409
    )


def test_fill_tables(scene: Scene) -> None:
    troupe = scene.troupe
    base = f"/troupes/{troupe.id}/random-tables"
    assert (
        troupe.narrator.client.put(base, json={"name": "Feed", "entries": ["x"]}).status_code == 403
    )
    troupe.assistant.client.put(
        base, json={"name": "Feed", "entries": ["You hunt near [Location]."]}
    )
    troupe.assistant.client.put(base, json={"name": "Location", "entries": ["the docks"]})

    rolled = troupe.narrator.client.post(f"{base}/feed/roll")

    assert rolled.json() == {"text": "You hunt near the docks."}
    assert [t["name"] for t in troupe.narrator.client.get(base).json()] == ["Feed", "Location"]
    assert troupe.player.client.post(f"{base}/feed/roll").status_code == 403


def test_staff_from_other_troupes_see_nothing(scene: Scene) -> None:
    outsider = sign_up(scene.troupe.client_for, "outsider")
    target = scene.response_for("Feed at the docks")["id"]

    assert outsider.client.get(f"/cycles/{scene.cycle['id']}/responses/mine").status_code == 403
    assert outsider.client.get(f"/responses/{target}").status_code == 403


def test_narrators_find_the_cycles_they_work_on(scene: Scene) -> None:
    troupe = scene.troupe
    new_cycle(troupe)  # a draft, which nobody works on yet
    scene.assign("Feed at the docks", user_id=troupe.narrator.id)
    scene.assign("Patrol the park", any_narrator=True)
    scene.assign("Lean on the mayor", user_id=troupe.narrator.id)
    mayor = scene.response_for("Lean on the mayor")["id"]
    troupe.narrator.client.put(f"/responses/{mayor}", json={"body": "He owes you."})

    cycles = troupe.narrator.client.get(f"/troupes/{troupe.id}/work-cycles").json()

    assert [(c["name"], c["status"]) for c in cycles] == [("October 2026", "open")]
    # What is still to write: one of the narrator's two, and one open to any narrator.
    assert (cycles[0]["to_write"], cycles[0]["open_to_narrators"]) == (1, 1)
    assert cycles[0]["closes_at"] == scene.cycle["closes_at"]
    assert troupe.player.client.get(f"/troupes/{troupe.id}/work-cycles").status_code == 403
