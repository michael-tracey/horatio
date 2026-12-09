"""Flaws that cost an action every cycle (horatio.flaw_upkeep, #1375): Humble Gardener's
and Spell Components' upkeep on the downtime form for those who hold them, paid from
the allowance or (Spell Components) by another; left unpaid, a Beast trait next game or
a reminder on the Play View; staff's waiver; and Feeding Fetish's extra feeding action."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.models import Character
from tests.api_helpers import Person, Troupe
from tests.test_api_downtimes import my_downtime, new_cycle, open_cycle, question_id
from tests.test_api_feeding import feeding_form, vampire

GARDENER = "Tzimisce: Humble Gardener"
COMPONENTS = "Tremere: Spell Components"


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def ok(response: Any, code: int = 200) -> Any:
    assert response.status_code == code, response.text
    return response.json()


def gardener(troupe: Troupe, name: str = "Agnes") -> str:
    return vampire(troupe, troupe.player, name, "Tzimisce", ("flaws", GARDENER, 1))


def tremere(troupe: Troupe, name: str = "Bram") -> str:
    return vampire(troupe, troupe.player, name, "Tremere", ("flaws", COMPONENTS, 1))


def save(
    person: Person,
    character_id: str,
    upkeep: list[dict[str, Any]],
    answers: list[Any] | None = None,
) -> Any:
    return person.client.put(
        f"/characters/{character_id}/downtime/answers",
        json={"answers": answers or [], "upkeep": upkeep},
    )


def submit(person: Person, character_id: str) -> Any:
    return ok(person.client.post(f"/characters/{character_id}/downtime/submit"))


def close(troupe: Troupe, cycle: dict[str, Any]) -> None:
    ok(troupe.storyteller.client.post(f"/cycles/{cycle['id']}/close"))


def beast_kept(session: Session, character_id: str) -> int:
    session.expire_all()
    character = session.get_one(Character, character_id)
    return character.beast_next_game


def participant(troupe: Troupe, cycle: dict[str, Any], name: str) -> dict[str, Any]:
    found = ok(troupe.storyteller.client.get(f"/cycles/{cycle['id']}/participants"))
    return next(p for p in found if p["character_name"] == name)


def test_the_upkeep_shows_only_for_those_who_hold_it(troupe: Troupe) -> None:
    agnes = gardener(troupe)
    plain = vampire(troupe, troupe.player, "Cleo", "Tzimisce")
    cycle = open_cycle(troupe, new_cycle(troupe))

    [line] = ok(my_downtime(troupe.player, agnes))["upkeep"]
    assert (line["flaw"], line["name"], line["page"]) == (
        GARDENER,
        "Humble Gardener",
        "Vol. 2, p. 278",
    )
    assert (line["action_kind"], line["actions"], line["delegable"]) == ("general", 1, False)
    assert line["paid"] == "no"
    assert line["unpaid_text"] == "Starts the next game with 1 Beast trait"
    assert ok(my_downtime(troupe.player, plain))["upkeep"] == []

    # Staff see it on the Participants tab too.
    assert [u["flaw"] for u in participant(troupe, cycle, "Agnes")["upkeep"]] == [GARDENER]
    assert participant(troupe, cycle, "Cleo")["upkeep"] == []

    # Only a flaw the sheet holds can be paid.
    refused = save(troupe.player, plain, [{"flaw": GARDENER, "paid": "self"}])
    assert refused.status_code == 422, refused.text


def test_paid_upkeep_comes_off_the_allowance(troupe: Troupe) -> None:
    agnes = gardener(troupe)
    open_cycle(troupe, new_cycle(troupe))
    downtime = ok(my_downtime(troupe.player, agnes))
    general = downtime["allowance"]["general"]
    question = question_id(downtime, "Downtime action")
    every = [
        {"question_id": question, "slot": i + 1, "body": f"Act {i + 1}"} for i in range(general)
    ]

    # Paying the upkeep leaves one action fewer for the questions.
    refused = save(troupe.player, agnes, [{"flaw": GARDENER, "paid": "self"}], every)
    assert refused.status_code == 422, refused.text
    assert "1 on upkeep" in refused.text
    saved = ok(save(troupe.player, agnes, [{"flaw": GARDENER, "paid": "self"}], every[:-1]))
    assert saved["upkeep"][0]["paid"] == "self"

    # Saved without the upkeep, the choice stays and still counts.
    left = troupe.player.client.put(
        f"/characters/{agnes}/downtime/answers", json={"answers": every}
    )
    assert left.status_code == 422, left.text
    # Left unpaid, every action is the questions' again.
    ok(save(troupe.player, agnes, [{"flaw": GARDENER, "paid": "no"}], every))

    # Humble Gardener's upkeep is the character's own to do.
    refused = save(
        troupe.player, agnes, [{"flaw": GARDENER, "paid": "delegated", "delegate": "Cleo"}]
    )
    assert refused.status_code == 422, refused.text


def test_unpaid_upkeep_starts_the_next_game_with_a_beast_trait(
    troupe: Troupe, session: Session
) -> None:
    unpaid = gardener(troupe, "Agnes")
    paid = gardener(troupe, "Cleo")
    absent = gardener(troupe, "Dora")
    cycle = open_cycle(troupe, new_cycle(troupe))
    ok(save(troupe.player, paid, [{"flaw": GARDENER, "paid": "self"}]))
    submit(troupe.player, paid)
    submit(troupe.player, unpaid)
    # Dora's downtime is never submitted: her upkeep is unpaid too, though ticked.
    ok(save(troupe.player, absent, [{"flaw": GARDENER, "paid": "self"}]))

    close(troupe, cycle)

    assert beast_kept(session, unpaid) == 1
    assert beast_kept(session, paid) == 0
    assert beast_kept(session, absent) == 1
    log = [e["message"] for e in ok(troupe.player.client.get(f"/characters/{unpaid}/log"))]
    assert (
        "Agnes (player) left Humble Gardener's upkeep unpaid:"
        " Starts the next game with 1 Beast trait." in log
    ), log


def test_staff_can_waive_the_upkeep(troupe: Troupe, session: Session) -> None:
    agnes = gardener(troupe)
    plain = vampire(troupe, troupe.player, "Cleo", "Tzimisce")
    cycle = open_cycle(troupe, new_cycle(troupe))
    found = participant(troupe, cycle, "Agnes")
    url = f"/cycles/{cycle['id']}/participants/{found['id']}/upkeep-waivers"

    assert troupe.player.client.put(url, json={"flaw": GARDENER, "waived": True}).status_code == 403
    waived = ok(troupe.storyteller.client.put(url, json={"flaw": GARDENER, "waived": True}))
    assert waived["upkeep"][0]["waived"] is True
    # Only a flaw the character holds.
    other = participant(troupe, cycle, "Cleo")
    refused = troupe.storyteller.client.put(
        f"/cycles/{cycle['id']}/participants/{other['id']}/upkeep-waivers",
        json={"flaw": GARDENER, "waived": True},
    )
    assert refused.status_code == 422, refused.text
    assert plain

    close(troupe, cycle)
    assert beast_kept(session, agnes) == 0
    # Once closed, a waiver can't change.
    refused = troupe.storyteller.client.put(url, json={"flaw": GARDENER, "waived": False})
    assert refused.status_code == 409, refused.text


def test_spell_components_may_be_delegated_or_leave_a_reminder(troupe: Troupe) -> None:
    bram = tremere(troupe)
    cycle = open_cycle(troupe, new_cycle(troupe))
    [line] = ok(my_downtime(troupe.player, bram))["upkeep"]
    assert (line["delegable"], line["page"]) == (True, "Vol. 2, p. 277")

    # Delegated, it names who does it, and spends none of Bram's actions.
    refused = save(troupe.player, bram, [{"flaw": COMPONENTS, "paid": "delegated"}])
    assert refused.status_code == 422, refused.text
    saved = ok(
        save(
            troupe.player,
            bram,
            [{"flaw": COMPONENTS, "paid": "delegated", "delegate": "  Agnes the apprentice "}],
        )
    )
    assert (saved["upkeep"][0]["paid"], saved["upkeep"][0]["delegate"]) == (
        "delegated",
        "Agnes the apprentice",
    )
    seen = participant(troupe, cycle, "Bram")["upkeep"][0]
    assert (seen["paid"], seen["delegate"]) == ("delegated", "Agnes the apprentice")
    submit(troupe.player, bram)
    close(troupe, cycle)

    def notes() -> list[str]:
        found = ok(troupe.player.client.get(f"/characters/{bram}/play/reference"))
        return [n for n in found["notes"] if n.startswith("Spell Components")]

    assert notes() == []

    # Unpaid the next cycle, the Play View reminds the player what Thaumaturgy costs.
    cycle = open_cycle(troupe, new_cycle(troupe))
    submit(troupe.player, bram)
    close(troupe, cycle)
    assert notes() == [
        "Spell Components: upkeep unpaid at the last downtime. Using Thaumaturgy costs 1"
        " Willpower, for an hour's use, until a downtime's upkeep is paid (Vol. 2, p. 277)."
    ]

    # Paid at the next, the reminder goes.
    cycle = open_cycle(troupe, new_cycle(troupe))
    ok(save(troupe.player, bram, [{"flaw": COMPONENTS, "paid": "self"}]))
    submit(troupe.player, bram)
    close(troupe, cycle)
    assert notes() == []


def test_feeding_fetish_needs_one_more_feeding_action(troupe: Troupe) -> None:
    agnes = vampire(
        troupe, troupe.player, "Agnes", "Malkavian", ("flaws", "Malkavian: Feeding Fetish", 1)
    )
    open_cycle(troupe, new_cycle(troupe))

    need = feeding_form(troupe.player, agnes)["need"]
    assert need["needed"] == 2
    [line] = [x for x in need["lines"] if "Feeding Fetish" in x["text"]]
    assert line["text"] == "Malkavian: Feeding Fetish +1"
    assert line["page"] == "Vol. 2, p. 274"
