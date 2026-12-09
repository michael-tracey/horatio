"""Downtime production (horatio.production, #1374): a troupe option whose downtime form
has a Produce action; the book's yield, uses, cap and spoil date worked out for staff;
approving puts the items on the response to arrive with the results, refusing makes
none; the oldest goes past the most kept; and a use counts down at a game."""

import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import production, troupe_zones
from horatio.models import CharacterTrait, EquipmentItem, RuleSet, TraitCategory, TraitDefinition
from tests.api_helpers import Person, Troupe
from tests.test_api_downtimes import member_character, my_downtime, new_cycle, open_cycle, save


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def ok(response: Any, code: int = 200) -> Any:
    assert response.status_code == code, response.text
    return response.json()


def put(
    troupe: Troupe, character_id: str, category: str, name: str, rating: int, detail: str = ""
) -> None:
    """A trait on the sheet without going through the rules, for set-up."""
    definition = troupe.session.scalars(
        select(TraitDefinition)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .join(RuleSet, TraitCategory.rule_set_id == RuleSet.id)
        .where(
            RuleSet.splat == "vampire",
            TraitCategory.key == category,
            TraitDefinition.name == name,
            TraitDefinition.troupe_id.is_(None),
        )
    ).one()
    troupe.session.add(
        CharacterTrait(
            character_id=uuid.UUID(character_id),
            trait_definition_id=definition.id,
            rating=rating,
            detail=detail,
        )
    )
    troupe.session.flush()


def production_on(troupe: Troupe, on: bool = True) -> None:
    found = ok(troupe.storyteller.client.put(f"/troupes/{troupe.id}/production", json={"on": on}))
    assert found == {"on": on}


def produce_question(form: dict[str, Any]) -> str | None:
    return next((q["id"] for q in form["questions"] if q["kind"] == "produce"), None)


def botanist(troupe: Troupe, name: str = "Agnes") -> str:
    """A character with the Green Path's Sanguine Harvest and Science: Botany 2."""
    character_id = member_character(troupe, troupe.player, name)
    put(troupe, character_id, "disciplines", "Thaumaturgy: Green Path", 1)
    put(troupe, character_id, "skills", "Science", 2, detail="Botany")
    return character_id


def produce(
    person: Person, character_id: str, structured: dict[str, Any], body: str = ""
) -> dict[str, Any]:
    """Put in a Produce action, and submit."""
    question = produce_question(ok(my_downtime(person, character_id)))
    assert question is not None
    ok(
        save(
            person,
            character_id,
            [{"question_id": question, "body": body, "structured": structured}],
        )
    )
    return ok(person.client.post(f"/characters/{character_id}/downtime/submit"))


def produce_item(troupe: Troupe, cycle: dict[str, Any]) -> dict[str, Any]:
    items = ok(troupe.storyteller.client.get(f"/cycles/{cycle['id']}/responses"))
    [item] = [i for i in items if i["production"] is not None]
    return item


def decide(troupe: Troupe, response_id: str, **body: Any) -> Any:
    return troupe.storyteller.client.post(f"/responses/{response_id}/production", json=body)


def held(person: Person, character_id: str) -> list[dict[str, Any]]:
    found = ok(person.client.get(f"/characters/{character_id}/equipment"))
    return [i for i in found["items"] if i["status"] == "held"]


def written_and_delivered(troupe: Troupe, cycle: dict[str, Any], response_id: str) -> None:
    ok(troupe.storyteller.client.put(f"/responses/{response_id}", json={"body": "It grows."}))
    ok(troupe.storyteller.client.post(f"/cycles/{cycle['id']}/close"))
    found = ok(
        troupe.storyteller.client.post(f"/cycles/{cycle['id']}/deliver", json={"partial": True})
    )
    assert found["delivered"] == 1


def today(troupe: Troupe) -> date:
    return troupe_zones.rule_day(None)


def a_month_on(day: date) -> date:
    return production.add_months(day, 1)


# --- the setting ----------------------------------------------------------------------------


def test_the_setting_gates_the_produce_action(troupe: Troupe) -> None:
    agnes = botanist(troupe)
    plain = member_character(troupe, troupe.player, "Bram")
    cycle = new_cycle(troupe)
    # Off at first: no Produce action, and the troupe says so.
    assert [q for q in cycle["questions"] if q["kind"] == "produce"] == []
    shown = ok(troupe.storyteller.client.get(f"/troupes/{troupe.id}"))
    assert shown["downtime_production"] is False

    # Switched on, the draft cycle's form gains it, spending a general action...
    production_on(troupe)
    cycle = open_cycle(troupe, cycle)
    [question] = [q for q in cycle["questions"] if q["kind"] == "produce"]
    assert (question["prompt"], question["action_kind"]) == ("Produce", "general")
    shown = ok(troupe.storyteller.client.get(f"/troupes/{troupe.id}"))
    assert shown["downtime_production"] is True

    # ...shown to a character that can make something, with what it can make.
    form = ok(my_downtime(troupe.player, agnes))
    assert produce_question(form) is not None
    assert [r["key"] for r in form["recipes"]] == ["sanguine_harvest"]
    assert [o["name"] for o in form["recipes"][0]["options"]][:2] == ["Aesthetic", "Blood Sack"]
    # Not to one that can't.
    form = ok(my_downtime(troupe.player, plain))
    assert produce_question(form) is None and form["recipes"] == []

    # A new cycle's form has it too, once.
    later = new_cycle(troupe)
    assert [q["kind"] for q in later["questions"]].count("produce") == 1

    # Switched off, it is gone from the form again.
    production_on(troupe, False)
    assert produce_question(ok(my_downtime(troupe.player, agnes))) is None


def test_only_what_the_character_can_make(troupe: Troupe) -> None:
    production_on(troupe)
    agnes = botanist(troupe)
    open_cycle(troupe, new_cycle(troupe))
    question = produce_question(ok(my_downtime(troupe.player, agnes)))

    def answer(structured: dict[str, Any]) -> Any:
        return save(
            troupe.player,
            agnes,
            [{"question_id": question, "body": "", "structured": structured}],
        )

    assert answer({"recipe": "abyssal_ichor"}).status_code == 422
    # A Sanguine Harvest needs its kind chosen.
    assert answer({"recipe": "sanguine_harvest"}).status_code == 422
    saved = ok(answer({"recipe": "sanguine_harvest", "choice": "toxin"}))
    [kept] = saved["answers"]
    assert kept["structured"] == {"recipe": "sanguine_harvest", "choice": "toxin"}
    # Nothing said, it reads as what is made.
    assert kept["body"] == "Sanguine Harvest: Toxin"


# --- the book's numbers -----------------------------------------------------------------------


def test_a_sanguine_harvest_by_the_book(troupe: Troupe) -> None:
    production_on(troupe)
    agnes = botanist(troupe)
    cycle = open_cycle(troupe, new_cycle(troupe))
    produce(troupe.player, agnes, {"recipe": "sanguine_harvest", "choice": "toxin"})

    found = produce_item(troupe, cycle)["production"]
    # 1 plant, and one more for each dot of Science: Botany; 3 doses each; a month's life.
    assert (found["count"], found["uses"], found["unit"]) == (3, 3, "dose")
    assert found["working"] == ["1 and 2 for Science: Botany"]
    assert found["spoils_on"] == a_month_on(today(troupe)).isoformat()
    assert found["page"] == "Vol. 2 pp. 149-150"
    assert (found["cap"], found["decision"], found["given"]) == (None, None, False)

    # With the Intelligence focus, 2 more on each.
    put(troupe, agnes, "focus_mentals", "Intelligence", 1)
    found = produce_item(troupe, cycle)["production"]
    assert found["uses"] == 5


def test_abyssal_ichor_by_the_book(troupe: Troupe) -> None:
    production_on(troupe)
    agnes = member_character(troupe, troupe.player, "Agnes")
    put(troupe, agnes, "rituals", "Abyssal: Abyssal Ichor", 1)
    cycle = open_cycle(troupe, new_cycle(troupe))
    produce(troupe.player, agnes, {"recipe": "abyssal_ichor"})

    found = produce_item(troupe, cycle)["production"]
    # 5 vials an action, 3 doses each, and they keep.
    made = (found["count"], found["uses"], found["unit"], found["spoils_on"])
    assert made == (5, 3, "dose", None)


# --- staff decide -----------------------------------------------------------------------------


def test_approving_makes_the_items_with_the_results(troupe: Troupe) -> None:
    production_on(troupe)
    agnes = botanist(troupe)
    cycle = open_cycle(troupe, new_cycle(troupe))
    produce(troupe.player, agnes, {"recipe": "sanguine_harvest", "choice": "blood_sack"})
    item = produce_item(troupe, cycle)
    spoils = a_month_on(today(troupe)).isoformat()

    # Staff change the numbers: 2 plants, not the book's 3.
    decided = ok(decide(troupe, item["id"], decision="approved", count=2, uses=3, spoils_on=spoils))
    assert decided["production"]["decision"] == "approved"
    assert decided["production"]["approved_count"] == 2
    assert [r["text"] for r in decided["items"]] == ["Sanguine Harvest: Blood Sack (3 items)"] * 2
    # Nothing yet: they come with the results.
    assert held(troupe.player, agnes) == []
    # Approving again replaces what the last approval put there.
    decided = ok(decide(troupe, item["id"], decision="approved", count=3, uses=3, spoils_on=spoils))
    assert len(decided["items"]) == 3

    written_and_delivered(troupe, cycle, item["id"])
    made = held(troupe.player, agnes)
    assert [(i["name"], i["uses_left"], i["uses_unit"]) for i in made] == [
        ("Sanguine Harvest: Blood Sack", 3, "item")
    ] * 3
    stored = troupe.session.scalars(
        select(EquipmentItem).where(EquipmentItem.character_id == uuid.UUID(agnes))
    ).all()
    assert {(i.recipe, i.expiry_kind, i.expires_on) for i in stored} == {
        ("sanguine_harvest", "date", date.fromisoformat(spoils))
    }
    # Gone with the results, the decision can't change.
    again = decide(troupe, item["id"], decision="refused")
    assert again.status_code == 409


def test_refusing_makes_none(troupe: Troupe) -> None:
    production_on(troupe)
    agnes = botanist(troupe)
    cycle = open_cycle(troupe, new_cycle(troupe))
    produce(troupe.player, agnes, {"recipe": "sanguine_harvest", "choice": "aesthetic"})
    item = produce_item(troupe, cycle)
    ok(decide(troupe, item["id"], decision="approved", count=1, uses=5))

    refused = ok(decide(troupe, item["id"], decision="refused"))
    assert refused["production"]["decision"] == "refused"
    assert refused["items"] == []
    written_and_delivered(troupe, cycle, item["id"])
    assert held(troupe.player, agnes) == []


def test_only_storytellers_decide_and_only_while_it_is_on(troupe: Troupe) -> None:
    production_on(troupe)
    agnes = botanist(troupe)
    cycle = open_cycle(troupe, new_cycle(troupe))
    produce(troupe.player, agnes, {"recipe": "sanguine_harvest", "choice": "toxin"})
    item = produce_item(troupe, cycle)

    narrator = troupe.narrator.client.post(
        f"/responses/{item['id']}/production", json={"decision": "approved"}
    )
    assert narrator.status_code in (403, 404)
    # A narrator answering it sees nothing worked out from the sheet.
    ok(
        troupe.storyteller.client.put(
            f"/responses/{item['id']}/assignment", json={"user_id": troupe.narrator.id}
        )
    )
    seen = ok(troupe.narrator.client.get(f"/responses/{item['id']}"))
    assert seen["production"] is None
    production_on(troupe, False)
    assert decide(troupe, item["id"], decision="approved").status_code == 409
    gone = ok(troupe.storyteller.client.get(f"/responses/{item['id']}"))
    assert gone["production"] is None


def test_past_the_most_kept_the_oldest_goes(troupe: Troupe) -> None:
    production_on(troupe)
    agnes = member_character(troupe, troupe.player, "Agnes")
    put(troupe, agnes, "rituals", "Thaumaturgy: Milk of Set (Setite)", 1)
    # Three batches already, the oldest first.
    for days in (3, 2, 1):
        troupe.session.add(
            EquipmentItem(
                character_id=uuid.UUID(agnes),
                troupe_id=uuid.UUID(troupe.id),
                given_at=datetime.now(UTC) - timedelta(days=days),
                name=f"Milk of Set {days}",
                kind="miscellaneous",
                grade="standard",
                status="held",
                recipe="milk_of_set",
                uses_left=1,
                uses_unit="use",
            )
        )
    troupe.session.flush()
    cycle = open_cycle(troupe, new_cycle(troupe))
    produce(troupe.player, agnes, {"recipe": "milk_of_set"})
    item = produce_item(troupe, cycle)

    found = item["production"]
    assert (found["cap"], found["held"], found["losing"]) == (3, 3, ["Milk of Set 3"])
    ok(decide(troupe, item["id"], decision="approved", count=1, uses=1))
    written_and_delivered(troupe, cycle, item["id"])

    names = sorted(i["name"] for i in held(troupe.player, agnes))
    assert names == ["Milk of Set", "Milk of Set 1", "Milk of Set 2"]


def test_no_more_past_a_most_that_loses_none(troupe: Troupe) -> None:
    production_on(troupe)
    agnes = member_character(troupe, troupe.player, "Agnes")
    put(troupe, agnes, "rituals", "Abyssal: Oubliette", 1)
    put(troupe, agnes, "skills", "Occult", 1)
    troupe.session.add(
        EquipmentItem(
            character_id=uuid.UUID(agnes),
            troupe_id=uuid.UUID(troupe.id),
            given_at=datetime.now(UTC),
            name="Oubliette crystal",
            kind="miscellaneous",
            grade="standard",
            status="held",
            recipe="oubliette",
        )
    )
    troupe.session.flush()
    cycle = open_cycle(troupe, new_cycle(troupe))
    produce(troupe.player, agnes, {"recipe": "oubliette"})
    item = produce_item(troupe, cycle)

    assert item["production"]["blocked"] is not None
    refused = decide(troupe, item["id"], decision="approved", count=1, uses=1)
    assert refused.status_code == 409


def test_blood_of_a_character(troupe: Troupe) -> None:
    production_on(troupe)
    agnes = member_character(troupe, troupe.player, "Agnes")
    bram = member_character(troupe, troupe.player, "Bram")
    put(troupe, agnes, "skills", "Medicine", 2)
    cycle = open_cycle(troupe, new_cycle(troupe))
    produce(troupe.player, agnes, {"recipe": "preserved_blood", "whose": "Bram", "points": 2})
    item = produce_item(troupe, cycle)

    found = item["production"]
    # A month for each dot of Medicine; its points are its uses.
    assert found["spoils_on"] == production.add_months(today(troupe), 2).isoformat()
    assert (found["uses"], found["unit"], found["whose"]) == (2, "point", "Bram")
    assert bram in [c["id"] for c in found["characters"]]
    ok(decide(troupe, item["id"], decision="approved", count=1, uses=2, blood_of_id=bram))
    written_and_delivered(troupe, cycle, item["id"])

    [blood] = held(troupe.player, agnes)
    kept = (blood["name"], blood["blood_of_name"], blood["uses_left"])
    assert kept == ("Blood of Bram", "Bram", 2)
    listed = ok(troupe.storyteller.client.get(f"/troupes/{troupe.id}/blood-held"))
    assert [(b["holder_name"], b["blood_of_name"], b["points"]) for b in listed] == [
        ("Agnes", "Bram", 2)
    ]


# --- used at a game ---------------------------------------------------------------------------


def tap(**fields: Any) -> dict[str, Any]:
    return {"id": str(uuid.uuid4()), "happened_at": datetime.now(UTC).isoformat(), **fields}


def send(person: Person, character_id: str, *taps: dict[str, Any]) -> list[dict[str, Any]]:
    found = ok(person.client.post(f"/characters/{character_id}/play/taps", json={"taps": taps}))
    return found["log"]


def test_a_use_counts_down_and_stops_at_none(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    # Uses set by hand, with the setting off.
    given = ok(
        troupe.storyteller.client.post(
            f"/troupes/{troupe.id}/equipment",
            json={
                "character_id": agnes,
                "name": "Hand of Glory",
                "kind": "miscellaneous",
                "grade": "standard",
                "uses": 2,
                "unit": "use",
            },
        ),
        201,
    )
    used = tap(kind="change", tracker=f"use:{given['id']}", amount=-1)
    log = send(troupe.player, agnes, used)
    assert log[0]["text"] == "Used Hand of Glory: 1 use left"
    [item] = held(troupe.player, agnes)
    assert item["uses_left"] == 1

    # Undo gives it back.
    send(troupe.player, agnes, tap(kind="undo", undoes=used["id"]))
    assert held(troupe.player, agnes)[0]["uses_left"] == 2

    send(troupe.player, agnes, tap(kind="change", tracker=f"use:{given['id']}", amount=-1))
    log = send(troupe.player, agnes, tap(kind="change", tracker=f"use:{given['id']}", amount=-1))
    assert log[0]["text"] == "Used Hand of Glory: used up"
    # At none left it is used up, still held, and another use changes nothing.
    log = send(troupe.player, agnes, tap(kind="change", tracker=f"use:{given['id']}", amount=-1))
    assert log[0]["text"] == "Couldn't use Hand of Glory: Hand of Glory is used up."
    [item] = held(troupe.player, agnes)
    assert item["uses_left"] == 0
