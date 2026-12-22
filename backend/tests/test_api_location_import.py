"""Importing a troupe's locations from its spreadsheet (#1550; horatio.location_import):
the custodian, with custodian access on, adds or changes them by the rules staff's
changes keep, a control limit gone over noted rather than refused; a dry run changes
nothing; running it again changes nothing."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.location_quests import requirement_parts
from horatio.models import AuditEvent, Location
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_downtimes import member_character
from tests.test_api_equipment_passing import npc
from tests.test_api_maps import made_map


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def send(troupe: Troupe, by: Person | None = None, **body: Any) -> Any:
    return (by or troupe.custodian).client.post(f"/troupes/{troupe.id}/locations/import", json=body)


def imported(troupe: Troupe, **body: Any) -> dict[str, Any]:
    done = send(troupe, **body)
    assert done.status_code == 200, done.text
    return done.json()


def listed(troupe: Troupe) -> dict[str, dict[str, Any]]:
    found = troupe.storyteller.client.get(f"/troupes/{troupe.id}/locations")
    assert found.status_code == 200, found.text
    return {loc["name"]: loc for loc in found.json()}


def give(troupe: Troupe, character_id: str, category: str, name: str, rating: int) -> None:
    given = troupe.storyteller.client.post(
        f"/characters/{character_id}/give",
        json={
            "category": category,
            "name": name,
            "detail": "",
            "rating": rating,
            "free": True,
            "reason": "test",
        },
    )
    assert given.status_code == 200, given.text


def results(done: dict[str, Any]) -> list[tuple[str, str]]:
    return [(d["name"], d["result"]) for d in done["locations"]]


def sheet(agnes: str, lucien: str) -> dict[str, Any]:
    """A made-up sheet, as tools/import_locations.py sends it."""
    return {
        "qualities": [
            {
                "name": "Rooftop Garden",
                "text": "A garden on the roof.",
                "suggested": [{"text": "Survival"}],
            }
        ],
        "locations": [
            {
                "name": "Grove Market",
                "kind": "prestige",
                "rating": 3,
                "qualities": [{"name": "Conglomerate"}, {"name": "Guards"}],
                "control": "character",
                "controller_id": agnes,
                "address": "1 Market Square, Ashford",
                "feeding_block": "The Rack",
                "quest_requirements": "Streetwise 3, Fame 1",
                "pin": {"lat": 35.5951, "lon": -82.5515},
            },
            {
                "name": "Grove Market Bakery",
                "rating": 1,
                "parent": "Grove Market",
                "qualities": [{"name": "Rooftop Garden"}],
                "control": "character",
                "controller_id": lucien,
                "locked": True,
                "web_address": "https://bakery.example.com",
            },
            {
                "name": "The Pale Lantern",
                "rating": 2,
                "control": "named",
                "controller_name": "The Night Baron",
                "influence_type": "underworld",
                "influence_area": "Street",
                "feeding_block": "A1",
            },
            {
                "name": "Agnes's loft",
                "kind": "haven",
                "haven_of_id": agnes,
                "address": "4 Mill Lane, Ashford",
                "haven_advantages": ["Luxury"],
                "notes": "Up three flights.",
            },
        ],
    }


def with_ids(body: dict[str, Any], troupe: Troupe) -> dict[str, Any]:
    """The same sheet run again: each location matched to the one it made."""
    found = listed(troupe)
    return {
        **body,
        "locations": [{**row, "id": found[row["name"]]["id"]} for row in body["locations"]],
    }


def test_the_custodian_imports_a_sheet_and_again_changes_nothing(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    give(troupe, agnes, "backgrounds", "Haven", 2)
    lucien = npc(troupe, "Lucien")
    world = made_map(troupe, "Ashford", kind="world", view={"lat": 35.6, "lon": -82.55, "zoom": 12})
    body = sheet(agnes, lucien)

    # A dry run says what would happen, and changes nothing.
    dry = imported(troupe, dry_run=True, **body)
    assert dry["dry_run"] is True
    assert [(q["name"], q["result"]) for q in dry["qualities"]] == [("Rooftop Garden", "added")]
    assert results(dry) == [
        ("Grove Market", "added"),
        ("Grove Market Bakery", "added"),
        ("The Pale Lantern", "added"),
        ("Agnes's loft", "added"),
    ]
    assert listed(troupe) == {}
    own = troupe.storyteller.client.get(f"/troupes/{troupe.id}/locations/catalogue").json()["own"]
    assert own == []

    done = imported(troupe, **body)
    assert results(done) == results(dry)
    assert all(d["warnings"] == [] for d in done["locations"]), done
    found = listed(troupe)
    market, bakery = found["Grove Market"], found["Grove Market Bakery"]
    lantern, loft = found["The Pale Lantern"], found["Agnes's loft"]
    assert (market["kind"], market["rating"], market["controller"]["id"]) == ("prestige", 3, agnes)
    assert [q["name"] for q in market["qualities"]] == ["Conglomerate", "Guards"]
    assert market["quest_requirements"] == "Streetwise 3, Fame 1"
    assert market["feeding_block"] == "The Rack"
    assert bakery["parent"]["name"] == "Grove Market"
    assert (bakery["controller"]["id"], bakery["locked"]) == (lucien, True)
    assert bakery["qualities"][0]["name"] == "Rooftop Garden"
    assert lantern["controller"] == {"id": None, "name": "The Night Baron"}
    assert (lantern["influence_type"], lantern["influence_area"]) == ("underworld", "Street")
    # A Haven rated by its owner's dots of Haven, as their own would be.
    assert (loft["kind"], loft["rating"], loft["haven_of"]["id"]) == ("haven", 2, agnes)
    assert (loft["haven_advantages"], loft["notes"]) == (["Luxury"], "Up three flights.")

    pins = troupe.storyteller.client.get(f"/maps/{world['id']}").json()["pins"]
    assert [(p["name"], p["x"], p["y"], p["auto"]) for p in pins] == [
        ("Grove Market", -82.5515, 35.5951, False)
    ]

    # In the location's own log, by the custodian, and the import in the troupe's.
    log = troupe.storyteller.client.get(f"/locations/{market['id']}").json()["log"]
    assert [e["message"] for e in log] == ["custodian added the location Grove Market."]
    event = troupe.session.scalars(
        select(AuditEvent).where(AuditEvent.action == "location.imported")
    ).one()
    assert (event.data["added"], event.data["changed"], event.data["failed"]) == (4, 0, 0)

    # Again, each matched to the one it made: nothing changes.
    again = imported(troupe, **with_ids(body, troupe))
    assert [(q["name"], q["result"]) for q in again["qualities"]] == [("Rooftop Garden", "already")]
    assert {d["result"] for d in again["locations"]} == {"unchanged"}
    assert listed(troupe) == found
    assert (
        len(
            troupe.session.scalars(
                select(AuditEvent).where(AuditEvent.action == "location.imported")
            ).all()
        )
        == 1
    )

    # A change from the sheet changes what it gives, and leaves the rest.
    staff_said = troupe.storyteller.client.patch(
        f"/locations/{lantern['id']}", json={"description": "Smoky."}
    )
    assert staff_said.status_code == 200, staff_said.text
    rows = with_ids(body, troupe)["locations"]
    rows[0]["pin"] = {"lat": 35.6, "lon": -82.55}
    rows[2]["rating"] = 3
    changed = imported(troupe, locations=[rows[0], rows[2]])
    assert [(d["name"], d["result"], d["detail"]) for d in changed["locations"]] == [
        ("Grove Market", "changed", "its pin"),
        ("The Pale Lantern", "changed", "type standard 3"),
    ]
    assert listed(troupe)["The Pale Lantern"]["description"] == "Smoky."


def test_only_the_custodian_with_custodian_access_on_imports(
    troupe: Troupe, client_for: Callable[[], TestClient], session: Session
) -> None:
    body = {"locations": [{"name": "Shed", "rating": 1}]}
    keeper = sign_up(client_for, "keeper", custodian=True, session=session, switched_on=False)
    off = send(troupe, keeper, **body)
    assert off.status_code == 403
    assert off.json()["detail"] == "Switch on custodian access to do that."
    for person in (troupe.lead, troupe.storyteller, troupe.player, troupe.stranger):
        refused = send(troupe, person, **body)
        assert refused.status_code == 403
        assert refused.json()["detail"] == "Only the custodian imports locations."
    assert listed(troupe) == {}


def test_one_refused_leaves_the_rest_and_a_limit_is_noted(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    rows: list[dict[str, Any]] = [
        {"name": f"Shop {n}", "control": "character", "controller_id": agnes} for n in range(6)
    ]
    rows += [
        # Too many qualities for a standard 1.
        {"name": "Hut", "rating": 1, "qualities": [{"name": "Guards"}, {"name": "Staff"}]},
        {"name": "Kiosk", "parent": "Nowhere Mall"},
        {"name": "Stall", "rating": 1, "pin": {"lat": 1, "lon": 1}},
    ]
    done = imported(troupe, locations=rows)
    by_name = {d["name"]: d for d in done["locations"]}
    assert by_name["Hut"]["result"] == "failed"
    assert "Hut" not in listed(troupe)
    # The troupe refuses going over the limit; the import notes it.
    assert by_name["Shop 5"]["result"] == "added"
    assert by_name["Shop 5"]["warnings"][0].startswith("Agnes would control 6 locations")
    assert by_name["Kiosk"]["warnings"] == [
        "Its conglomerate, Nowhere Mall, isn't one of the troupe's locations."
    ]
    assert by_name["Stall"]["warnings"] == [
        "Its pin isn't placed: the troupe's main map isn't a real-world map."
    ]
    assert troupe.session.scalar(select(Location).where(Location.name == "Kiosk")) is not None


def test_a_dry_run_in_parts_knows_what_earlier_parts_add(troupe: Troupe) -> None:
    done = imported(
        troupe,
        dry_run=True,
        planned=["Grove Market"],
        locations=[{"name": "Bakery", "parent": "Grove Market"}],
    )
    assert done["locations"][0]["warnings"] == []


def test_a_locations_own_quest_requirements_are_offered(troupe: Troupe) -> None:
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/locations",
        json={"name": "Docks", "rating": 2, "quest_requirements": "Streetwise 2; Fame 1"},
    )
    assert made.status_code == 201, made.text
    plan = troupe.storyteller.client.post(
        f"/locations/{made.json()['id']}/quest-plan", json={"change": {"kind": "acquire"}}
    )
    assert plan.status_code == 200, plan.text
    assert [(s["source"], s["label"]) for s in plan.json()["suggestions"]] == [
        ("its quest requirements", "Streetwise 2"),
        ("its quest requirements", "Fame 1"),
    ]


def test_requirement_parts_split_outside_brackets() -> None:
    assert requirement_parts("Presence: Entrancement, Fame 1,  Academics 2") == [
        "Presence: Entrancement",
        "Fame 1",
        "Academics 2",
    ]
    assert requirement_parts("Lore (Sabbat, Camarilla)\nStreetwise 3;") == [
        "Lore (Sabbat, Camarilla)",
        "Streetwise 3",
    ]
    assert requirement_parts("  ") == []
