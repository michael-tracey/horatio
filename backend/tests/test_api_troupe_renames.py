"""Renaming a troupe (#1405): who may, the name it had kept and found by a search, the
Overview's "Formerly …" for 90 days, who is told, and keeping an abbreviation made from
the old name."""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from horatio.models import TroupeFormerName
from horatio.troupe_renames import FORMERLY_DAYS
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_public_troupes import another, found
from tests.test_api_renames import troupe_log


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def ok(response: Any, code: int = 200) -> Any:
    assert response.status_code == code, response.text
    return response.json()


def rename(person: Person, troupe_id: str, name: str, **more: Any) -> Any:
    return person.client.patch(f"/troupes/{troupe_id}", json={"name": name, **more})


def read(person: Person, troupe_id: str) -> dict[str, Any]:
    return ok(person.client.get(f"/troupes/{troupe_id}"))


def renames_told(person: Person) -> list[str]:
    items = person.client.get("/notifications").json()["items"]
    return [i["summary"] for i in items if i["kind"] == "troupe.renamed"]


def test_the_lead_and_the_custodian_rename_and_nobody_else(
    troupe: Troupe, client_for: Callable[[], TestClient], session: Session
) -> None:
    for person in (troupe.storyteller, troupe.assistant, troupe.narrator, troupe.player):
        assert rename(person, troupe.id, "Taken").status_code == 403
    # The custodian needs custodian access on.
    off = sign_up(client_for, "keeper", custodian=True, session=session, switched_on=False)
    assert rename(off, troupe.id, "Taken").status_code == 403
    assert read(troupe.lead, troupe.id)["name"] == "Lords of the Night"

    assert ok(rename(troupe.lead, troupe.id, " Court of Ashes "))["name"] == "Court of Ashes"
    assert ok(rename(troupe.custodian, troupe.id, "Court of Embers"))["name"] == "Court of Embers"
    assert rename(troupe.lead, troupe.id, "   ").status_code == 422

    assert troupe_log(troupe.lead, troupe.id)[:2] == [
        "custodian renamed the troupe to Court of Embers.",
        "lead renamed the troupe to Court of Ashes.",
    ]


def test_the_custodian_renames_an_archived_troupe(troupe: Troupe) -> None:
    ok(troupe.lead.client.post(f"/troupes/{troupe.id}/archive", json={"reason": "Done"}))
    assert rename(troupe.lead, troupe.id, "Court of Ashes").status_code == 403
    assert ok(rename(troupe.custodian, troupe.id, "Court of Ashes"))["name"] == "Court of Ashes"
    archived = ok(troupe.custodian.client.get("/troupes/archived"))
    assert [t["name"] for t in archived] == ["Court of Ashes"]
    # Its staff are told, sent to the troupe list, as the troupe is closed to them.
    items = troupe.lead.client.get("/notifications").json()["items"]
    assert [i["link"] for i in items if i["kind"] == "troupe.renamed"] == ["/troupes"]


def test_former_names_are_kept_and_the_overview_says_formerly_for_90_days(
    troupe: Troupe, session: Session
) -> None:
    # Saving the same name, as the profile's Name and description does, renames nothing.
    ok(rename(troupe.lead, troupe.id, "Lords of the Night", description="Leeds"))
    shown = read(troupe.player, troupe.id)
    assert (shown["former_names"], shown["formerly"]) == ([], None)
    assert not [m for m in troupe_log(troupe.lead, troupe.id) if "renamed" in m]

    ok(rename(troupe.lead, troupe.id, "Court of Ashes"))
    ok(rename(troupe.lead, troupe.id, "Court of Embers"))
    shown = read(troupe.player, troupe.id)
    assert shown["former_names"] == ["Court of Ashes", "Lords of the Night"]
    assert shown["formerly"] == "Court of Ashes"
    listed = {t["name"]: t for t in ok(troupe.player.client.get("/troupes"))}
    assert listed["Court of Embers"]["former_names"] == ["Court of Ashes", "Lords of the Night"]

    # Back to an old name: the one it has now isn't a former one.
    ok(rename(troupe.lead, troupe.id, "Court of Ashes"))
    shown = read(troupe.player, troupe.id)
    assert shown["former_names"] == ["Court of Embers", "Lords of the Night"]
    assert shown["formerly"] == "Court of Embers"

    # Past 90 days the Overview stops saying it; the names stay for good.
    long_ago = datetime.now(UTC) - timedelta(days=FORMERLY_DAYS + 1)
    session.execute(update(TroupeFormerName).values(renamed_at=long_ago))
    session.flush()
    shown = read(troupe.player, troupe.id)
    assert shown["formerly"] is None
    assert shown["former_names"] == ["Court of Embers", "Lords of the Night"]
    assert len(session.scalars(select(TroupeFormerName)).all()) == 3


def test_the_directory_finds_a_troupe_by_a_former_name(troupe: Troupe) -> None:
    other = another(troupe, "Court of York")
    ok(rename(troupe.lead, other, "Shadows over York"))
    anyone = troupe.client_for()
    assert found(anyone, name="court of york") == ["Shadows over York"]
    assert found(anyone, name="shadows") == ["Shadows over York"]
    assert found(anyone, name="Lords") == []


def test_staff_and_the_custodian_are_told_and_players_are_not(
    troupe: Troupe, client_for: Callable[[], TestClient], session: Session
) -> None:
    keeper = sign_up(client_for, "keeper", custodian=True, session=session, switched_on=False)
    ok(rename(troupe.lead, troupe.id, "Court of Ashes"))
    said = "lead renamed Lords of the Night to Court of Ashes"
    for person in (troupe.storyteller, troupe.assistant, troupe.narrator):
        assert renames_told(person) == [said]
    assert renames_told(troupe.custodian) == [said]
    assert renames_told(keeper) == [said]
    # Not whoever renamed it, nor its players or anyone else.
    for person in (troupe.lead, troupe.player, troupe.stranger):
        assert renames_told(person) == []

    ok(rename(troupe.custodian, troupe.id, "Court of Embers"))
    assert renames_told(troupe.lead) == ["custodian renamed Court of Ashes to Court of Embers"]


def test_an_abbreviation_made_from_the_name_follows_it_unless_kept(troupe: Troupe) -> None:
    before = read(troupe.lead, troupe.id)
    assert (before["abbreviation"], before["abbreviation_set"]) == ("LotN", None)
    renamed = ok(rename(troupe.lead, troupe.id, "Court of Ashes"))
    assert (renamed["abbreviation"], renamed["abbreviation_set"]) == ("CoA", None)

    # Kept: renamed and set in one change, as the dialog's Keep does.
    kept = ok(rename(troupe.lead, troupe.id, "Court of Embers", abbreviation="CoA"))
    assert (kept["name"], kept["abbreviation"], kept["abbreviation_set"]) == (
        "Court of Embers",
        "CoA",
        "CoA",
    )
