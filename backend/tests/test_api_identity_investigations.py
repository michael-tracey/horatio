"""Investigating an Alternate Identity (Vol. II Issue 1 p. 88; #1376): staff count
aimed actions toward a target's identity, the tally adds up across cycles, a test
with enough actions can break the cover, and only running staff ever see any of it."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_downtimes import (
    member_character,
    my_downtime,
    new_cycle,
    open_cycle,
    question_id,
    save,
)


class Scene:
    """Agnes investigates Basil, who holds a 2-dot Alternate Identity, "Mr Smith"."""

    def __init__(self, client_for: Callable[[], TestClient], troupe: Troupe) -> None:
        self.troupe = troupe
        self.basil_player = sign_up(client_for, "idbasil_player")
        self.agnes = member_character(troupe, troupe.player, "Agnes")
        self.basil = member_character(troupe, self.basil_player, "Basil")
        self.give(self.basil, "backgrounds", "Alternate Identity", 2, "Mr Smith")
        self.give(self.basil, "attributes", "Mental", 3)
        self.give(self.basil, "skills", "Subterfuge", 2)
        self.give(self.agnes, "attributes", "Mental", 4)
        self.give(self.agnes, "skills", "Investigation", 3)
        self.cycle = open_cycle(troupe, new_cycle(troupe))

    def give(
        self, character_id: str, category: str, name: str, rating: int, detail: str = ""
    ) -> None:
        given = self.troupe.storyteller.client.post(
            f"/characters/{character_id}/give",
            json={
                "category": category,
                "name": name,
                "detail": detail,
                "rating": rating,
                "free": True,
                "reason": "x",
            },
        )
        assert given.status_code == 200, given.text

    def submit(self, body: str, **structured: Any) -> str:
        """Agnes's player submits one action; its response's id."""
        form = my_downtime(self.troupe.player, self.agnes).json()
        answer = {
            "question_id": question_id(form, "Downtime action"),
            "slot": 1,
            "body": body,
            "structured": structured,
        }
        saved = save(self.troupe.player, self.agnes, [answer])
        assert saved.status_code == 200, saved.text
        submitted = self.troupe.player.client.post(f"/characters/{self.agnes}/downtime/submit")
        assert submitted.status_code == 200, submitted.text
        found = self.troupe.storyteller.client.get(f"/cycles/{self.cycle['id']}/responses").json()
        return next(r["id"] for r in found if r["answer"] == body)

    def next_cycle(self) -> None:
        closed = self.troupe.storyteller.client.post(f"/cycles/{self.cycle['id']}/close")
        assert closed.status_code == 200, closed.text
        self.cycle = open_cycle(self.troupe, new_cycle(self.troupe))

    def count(
        self, response_id: str, identity: str | None = "Mr Smith", actions: int = 1, **kw: Any
    ) -> Any:
        person: Person = kw.get("person", self.troupe.storyteller)
        return person.client.put(
            f"/responses/{response_id}/investigation",
            json={
                "target_id": kw.get("target", self.basil),
                "identity": identity,
                "actions": actions,
            },
        )

    def test(self, response_id: str, result: str, person: Person | None = None) -> Any:
        return (person or self.troupe.storyteller).client.post(
            f"/responses/{response_id}/identity-test", json={"result": result}
        )

    def identities(self, person: Person) -> list[dict[str, Any]]:
        found = person.client.get(f"/characters/{self.basil}/identities")
        assert found.status_code == 200, found.text
        return found.json()["identities"]


@pytest.fixture
def scene(client_for: Callable[[], TestClient], session: Session) -> Scene:
    return Scene(client_for, Troupe(client_for, session))


def test_the_tally_adds_up_across_cycles_and_enough_actions_can_break_the_cover(
    scene: Scene,
) -> None:
    troupe = scene.troupe
    first = scene.submit("Dig into Basil's papers", aimed_at=[scene.basil])
    choices = troupe.storyteller.client.get(f"/responses/{first}/investigation/targets").json()
    assert choices == [
        {
            "character_id": scene.basil,
            "character_name": "Basil",
            "identities": [{"name": "Mr Smith", "dots": 2}],
        }
    ]
    counted = scene.count(first)
    assert counted.status_code == 200, counted.text
    investigation = counted.json()["aim"]["investigation"]
    assert (investigation["identity_name"], investigation["spent"], investigation["dots"]) == (
        "Mr Smith",
        1,
        2,
    )
    assert investigation["enough"] is False and investigation["pools"] is None
    # Not enough yet: it can't be broken.
    assert scene.test(first, "broken").status_code == 409

    scene.next_cycle()
    second = scene.submit("Check Mr Smith's records", aimed_at=[scene.basil])
    investigation = scene.count(second).json()["aim"]["investigation"]
    assert (investigation["spent"], investigation["enough"]) == (2, True)
    assert investigation["pools"] == {
        "investigator": 7,
        "investigator_parts": "Mental 4 + Investigation 3",
        "target": 5,
        "target_parts": "Mental 3 + Subterfuge 2",
    }
    # The Aimed at tab shows it beside the action.
    [basil] = troupe.storyteller.client.get(f"/cycles/{scene.cycle['id']}/aimed").json()
    assert basil["actions"][0]["investigation"]["enough"] is True

    tested = scene.test(second, "broken")
    assert tested.status_code == 200, tested.text
    after = tested.json()["aim"]["investigation"]
    assert after["test"]["result"] == "broken" and after["test"]["here"] is True
    assert after["broken"]["investigator_name"] == "Agnes"
    assert (after["spent"], after["enough"]) == (2, False)

    # Marked on the identity for staff, with who broke it and in which cycle.
    [smith] = scene.identities(troupe.storyteller)
    assert (smith["broken_by"], smith["broken_in"]) == ("Agnes", "October 2026")
    assert [
        (i["character_name"], i["spent"], [t["result"] for t in i["tests"]])
        for i in smith["investigations"]
    ] == [("Agnes", 0, ["broken"])]
    # Never for the identity's player.
    [own] = scene.identities(scene.basil_player)
    assert (own["investigations"], own["broken_by"], own["broken_in"]) == ([], None, None)

    # The troupe's log, for its staff, notes it; no character's log does.
    log = [e["message"] for e in troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()]
    assert any("tested Agnes's investigation of Basil (Mr Smith)" in m for m in log)
    for character, player in ((scene.agnes, troupe.player), (scene.basil, scene.basil_player)):
        entries = player.client.get(f"/characters/{character}/log").json()
        assert not any("investigat" in e["message"] for e in entries)


def test_a_test_uses_the_actions_up_and_undoing_it_gives_them_back(scene: Scene) -> None:
    response_id = scene.submit("Spy on Basil", aimed_at=[scene.basil])
    assert scene.count(response_id, actions=2).json()["aim"]["investigation"]["enough"] is True

    # The cover holds: the actions are spent, so investigating again starts from nothing.
    held = scene.test(response_id, "holds").json()["aim"]["investigation"]
    assert (held["test"]["result"], held["test"]["actions"], held["broken"]) == ("holds", 2, None)
    # Spent: it can't be changed or tested again.
    assert scene.count(response_id, actions=1).status_code == 409
    assert scene.test(response_id, "broken").status_code == 409
    assert scene.identities(scene.troupe.storyteller)[0]["investigations"][0]["spent"] == 0

    undone = scene.troupe.storyteller.client.delete(f"/responses/{response_id}/identity-test")
    assert undone.status_code == 200, undone.text
    back = undone.json()["aim"]["investigation"]
    assert (back["test"], back["spent"], back["enough"]) == (None, 2, True)

    removed = scene.troupe.storyteller.client.delete(f"/responses/{response_id}/investigation")
    assert removed.status_code == 200, removed.text
    assert removed.json()["aim"]["investigation"] is None


def test_no_identity_can_be_counted_but_never_broken(scene: Scene) -> None:
    response_id = scene.submit("Look into Basil", aimed_at=[scene.basil])
    investigation = scene.count(response_id, identity=None, actions=5).json()["aim"][
        "investigation"
    ]
    assert (investigation["identity_name"], investigation["dots"], investigation["enough"]) == (
        "no identity",
        None,
        False,
    )
    assert scene.test(response_id, "broken").status_code == 409
    assert scene.test(response_id, "holds").status_code == 200


def test_counting_is_checked(scene: Scene) -> None:
    aimed = scene.submit("Spy on Basil", aimed_at=[scene.basil])
    # Only against someone the action is aimed at, and an identity they hold.
    assert scene.count(aimed, target=scene.agnes).status_code == 422
    assert scene.count(aimed, identity="Mrs Jones").status_code == 422
    assert scene.count(aimed, actions=0).status_code == 422
    assert scene.test(aimed, "holds").status_code == 409


def test_only_running_staff_count_test_or_see_it(scene: Scene) -> None:
    troupe = scene.troupe
    response_id = scene.submit("Spy on Basil", aimed_at=[scene.basil])
    assert scene.count(response_id, person=troupe.assistant).status_code == 200
    for outsider in (troupe.narrator, troupe.player, scene.basil_player):
        assert scene.count(response_id, person=outsider).status_code == 403
        assert scene.test(response_id, "holds", person=outsider).status_code == 403
        targets = outsider.client.get(f"/responses/{response_id}/investigation/targets")
        assert targets.status_code == 403

    # A narrator writing the response sees nothing of it.
    assigned = troupe.assistant.client.put(
        f"/responses/{response_id}/assignment", json={"user_id": troupe.narrator.id}
    )
    assert assigned.status_code == 200, assigned.text
    mine = troupe.narrator.client.get(f"/cycles/{scene.cycle['id']}/responses/mine").json()
    assert [r["aim"] for r in mine] == [None]
    assert "investigation" not in str(mine)

    # The investigator's own downtime says nothing of it.
    form = my_downtime(troupe.player, scene.agnes).json()
    assert "Mr Smith" not in str(form) and "investigation" not in str(form)
