"""The troupe's trends across downtime cycles (#1432), for the Downtime dashboard: each
cycle's participants, submissions, responses and those written, its Elite and
Underworld influence actions kept apart, and the earlier cycles each comparison
baseline is made of. Storytellers and assistant storytellers only."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import downtime_trends
from horatio.models import DowntimeCycle
from tests.api_helpers import Person, Troupe
from tests.test_api_downtimes import member_character, my_downtime, question_id, save

NOW = datetime.now(UTC)
DAY = timedelta(days=1)


def cycle(troupe: Troupe, name: str, closes: datetime, status: str = "closed") -> dict[str, Any]:
    """A cycle closing at `closes`, taken as far as `status`: draft, open or closed."""
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/cycles",
        json={
            "name": name,
            "closes_at": closes.isoformat(),
            "grace_ends_at": (closes + 2 * DAY).isoformat(),
        },
    )
    assert made.status_code == 201, made.text
    found: dict[str, Any] = made.json()
    for step in ("open", "close")[: ("draft", "open", "closed").index(status)]:
        done = troupe.storyteller.client.post(f"/cycles/{found['id']}/{step}", json={})
        assert done.status_code == 200, done.text
    return found


def log(troupe: Troupe, **body: Any) -> dict[str, Any]:
    entry = {"type": "elite", "happened_at": NOW.isoformat(), "name": "The Prince", **body}
    logged = troupe.storyteller.client.post(f"/troupes/{troupe.id}/influence-log", json=entry)
    assert logged.status_code == 201, logged.text
    return logged.json()


def trends(troupe: Troupe, by: Person | None = None) -> Any:
    return (by or troupe.assistant).client.get(f"/troupes/{troupe.id}/downtime-trends")


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def test_each_cycle_its_measures_and_its_elite_and_underworld_apart(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes", elite=2)
    member_character(troupe, troupe.player, "Bea")
    august = cycle(troupe, "August", NOW - 60 * DAY)
    september = cycle(troupe, "September", NOW - 30 * DAY)
    october = cycle(troupe, "October", NOW + 7 * DAY, status="open")
    # A draft has had no one take part: it is no trend yet.
    cycle(troupe, "November", NOW + 37 * DAY, status="draft")

    # Agnes submits two actions in October, and one is written.
    general = question_id(my_downtime(troupe.player, agnes).json(), "Downtime action")
    answers = [
        {"question_id": general, "slot": 1, "body": "Feed at the docks"},
        {"question_id": general, "slot": 2, "body": "Patrol the park"},
    ]
    assert save(troupe.player, agnes, answers).status_code == 200
    assert troupe.player.client.post(f"/characters/{agnes}/downtime/submit").status_code == 200
    [first, _] = troupe.assistant.client.get(f"/cycles/{october['id']}/responses").json()
    written = troupe.assistant.client.put(f"/responses/{first['id']}", json={"body": "Fed."})
    assert written.status_code == 200, written.text

    # September's influence: three Elite general actions in two entries, an Underworld one.
    log(
        troupe,
        cycle_id=september["id"],
        specialization="Finance",
        action_key="bureaucratic_errors",
        times=2,
    )
    log(troupe, cycle_id=september["id"], specialization="", action_key="bureaucratic_errors")
    log(
        troupe,
        type="underworld",
        cycle_id=september["id"],
        specialization="Transportation",
        action_key="lockdown",
    )
    # October's: an Underworld Block, and an Elite entry still waiting for its details.
    log(
        troupe,
        type="underworld",
        cycle_id=october["id"],
        specialization="Transportation",
        action_key="block",
        target={"activity": "acquiring firearms"},
        times=4,
    )
    log(troupe, cycle_id=october["id"], needs_details=True)
    # One logged with no cycle (as a game's tap is) counts in the cycle whose window it
    # fell in: after August closed and before September did.
    log(
        troupe,
        type="underworld",
        happened_at=(NOW - 45 * DAY).isoformat(),
        specialization="Street",
        action_key="lockdown",
    )

    found = trends(troupe)

    assert found.status_code == 200, found.text
    cycles = found.json()["cycles"]
    # Every cycle that has opened, oldest first.
    assert [c["name"] for c in cycles] == ["August", "September", "October"]
    aug, sep, octo = cycles
    assert (octo["status"], octo["participants"], octo["submitted"]) == ("open", 2, 1)
    assert (octo["responses"], octo["written"]) == (2, 1)
    assert (aug["participants"], aug["submitted"], aug["responses"], aug["written"]) == (2, 0, 0, 0)

    # Elite and Underworld each on their own, never one total.
    assert "influence" not in sep and "total" not in sep
    assert (sep["elite"]["actions"], sep["elite"]["entries"]) == (3, 2)
    assert sep["elite"]["categories"] == [
        {"key": "general", "label": "General actions", "actions": 3}
    ]
    assert sep["elite"]["specializations"] == [
        {"key": "Finance", "label": "Finance", "actions": 2},
        {"key": "", "label": "No specialisation", "actions": 1},
    ]
    # The Street lockdown with no cycle falls in September's window.
    assert (sep["underworld"]["actions"], sep["underworld"]["entries"]) == (2, 2)
    assert [s["key"] for s in sep["underworld"]["specializations"]] == ["Street", "Transportation"]
    assert octo["underworld"]["categories"] == [{"key": "block", "label": "Block", "actions": 4}]
    assert octo["elite"]["categories"] == [
        {"key": "details", "label": "Needs details", "actions": 1}
    ]
    assert aug["elite"] == {"actions": 0, "entries": 0, "categories": [], "specializations": []}
    assert aug["underworld"]["actions"] == 0

    # Each cycle says which earlier ones each baseline is made of.
    assert octo["baselines"]["previous"] == [september["id"]]
    assert octo["baselines"]["last_three"] == [august["id"], september["id"]]
    # No cycle a year before October: it falls back to the previous one, and says so.
    assert octo["baselines"]["last_year"] == [september["id"]]
    assert octo["baselines"]["last_year_fell_back"] is True
    assert aug["baselines"] == {
        "previous": [],
        "last_three": [],
        "last_year": [],
        "last_year_fell_back": True,
    }


def test_an_empty_troupe_has_no_trends(troupe: Troupe) -> None:
    assert trends(troupe).json() == {"cycles": []}
    cycle(troupe, "A draft", NOW + 7 * DAY, status="draft")
    assert trends(troupe).json() == {"cycles": []}


def test_only_storytellers_and_assistants_see_the_trends(troupe: Troupe) -> None:
    cycle(troupe, "August", NOW - 30 * DAY)
    for who in (troupe.lead, troupe.storyteller, troupe.assistant):
        assert trends(troupe, who).status_code == 200
    for who in (troupe.narrator, troupe.player, troupe.stranger):
        assert trends(troupe, who).status_code in (403, 404)


def made(*days_ago: int) -> list[DowntimeCycle]:
    """Cycles that closed so many days ago, oldest first."""
    return [
        DowntimeCycle(id=uuid.uuid4(), name=f"{d} days ago", closes_at=NOW - d * DAY)
        for d in days_ago
    ]


def test_baselines_previous_last_three_and_the_same_cycle_last_year() -> None:
    cycles = made(400, 370, 340, 90, 60, 30, 0)
    ids = [c.id for c in cycles]

    now = downtime_trends.baselines(cycles, 6)

    assert now.previous == [ids[5]]
    assert now.last_three == ids[3:6]
    # Of the cycles about a year before, the one that closed nearest a year ago.
    assert (now.last_year, now.last_year_fell_back) == ([ids[1]], False)
    # A cycle with fewer than three before it averages those it has.
    assert downtime_trends.baselines(cycles, 2).last_three == ids[:2]


def test_with_no_cycle_a_year_before_it_falls_back_to_the_previous_one() -> None:
    # Monthly for half a year only.
    cycles = made(150, 120, 90, 60, 30, 0)
    found = downtime_trends.baselines(cycles, 5)
    assert (found.last_year, found.last_year_fell_back) == ([cycles[4].id], True)
    # A year of history, but nothing within six weeks or so of a year before: a gap.
    gapped = made(450, 60, 30, 0)
    found = downtime_trends.baselines(gapped, 3)
    assert (found.last_year, found.last_year_fell_back) == ([gapped[2].id], True)
    # The very first cycle has nothing to compare with.
    first = downtime_trends.baselines(cycles, 0)
    assert (first.previous, first.last_three, first.last_year) == ([], [], [])
