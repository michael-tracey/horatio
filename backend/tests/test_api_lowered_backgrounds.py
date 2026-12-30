"""Any background staff lower for a while (#1373): from a downtime response or from the
character's page, a dot back every two games or a month, whichever is longer (MET: VtM
core p. 98), all back on a date, or when staff say."""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import downtime_effects, lowered_backgrounds
from horatio.models import Character, User
from horatio.models import Troupe as TroupeRow
from tests.api_helpers import Person, Troupe
from tests.test_api_downtime_allowances import Answered
from tests.test_api_downtimes import new_cycle, open_cycle
from tests.test_api_feeding import feeding_form, vampire
from tests.test_api_influence_effects import play_a_game
from tests.test_api_quests import give
from tests.test_api_sheets import sheet

pytestmark = pytest.mark.usefixtures("without_bank")

REAL_NOW = datetime.now(UTC)


@pytest.fixture
def answered(client_for: Callable[[], TestClient], session: Session) -> Answered:
    return Answered(Troupe(client_for, session))


def lower(person: Person, character_id: str, **body: Any) -> Any:
    return person.client.post(
        f"/characters/{character_id}/background-changes",
        json={"reason": "Their gang was broken up", "recovery": "book", **body},
    )


def changes(person: Person, character_id: str) -> list[dict[str, Any]]:
    found = person.client.get(f"/characters/{character_id}/background-changes")
    assert found.status_code == 200, found.text
    result: list[dict[str, Any]] = found.json()
    return result


def uses(person: Person, character_id: str, name: str) -> int:
    view = person.client.get(f"/characters/{character_id}/play").json()
    return int(next(e["uses"] for e in view["expendables"] if e["name"] == name))


def later(monkeypatch: pytest.MonkeyPatch, days: int) -> None:
    """The clock moved on: what counts the months reads it here."""
    monkeypatch.setattr(downtime_effects, "now", lambda: REAL_NOW + timedelta(days=days))


def test_allies_come_back_a_dot_at_a_time_by_the_slower_of_games_and_months(
    answered: Answered, monkeypatch: pytest.MonkeyPatch
) -> None:
    troupe, agnes = answered.troupe, answered.agnes
    give(troupe.session, agnes, "backgrounds", "Allies", 3)
    before = sheet(troupe.player, agnes)
    assert uses(troupe.player, agnes, "Allies") == 3

    lowered = lower(troupe.storyteller, agnes, trait="Allies", dots=2)
    assert lowered.status_code == 200, lowered.text
    [allies] = lowered.json()
    assert (allies["trait"], allies["rating"], allies["now"]) == ("Allies", 3, 1)
    [change] = allies["changes"]
    assert (change["source"], change["delta"], change["recovery"]) == ("lowered", -2, "book")
    assert change["games_left"] == 2
    assert uses(troupe.player, agnes, "Allies") == 1

    # Nothing bought or refunded: the sheet and its experience are as they were.
    after = sheet(troupe.player, agnes)
    assert after["xp"] == before["xp"]
    held = next(t for t in after["traits"] if t["name"] == "Allies")
    assert held["rating"] == 3

    # Two games, but not a month yet: still down by 2.
    for _ in range(2):
        play_a_game(troupe.player, agnes)
    assert changes(troupe.player, agnes)[0]["now"] == 1

    # A month on, with two games played: one dot back.
    later(monkeypatch, 35)
    [allies] = changes(troupe.player, agnes)
    assert allies["now"] == 2
    assert allies["changes"][0]["delta"] == -1
    assert allies["changes"][0]["games_left"] == 2
    assert uses(troupe.player, agnes, "Allies") == 2

    # Two months on, but no more games: the second waits for them.
    later(monkeypatch, 70)
    assert changes(troupe.player, agnes)[0]["now"] == 2
    for _ in range(2):
        play_a_game(troupe.player, agnes)
    assert changes(troupe.player, agnes) == []
    assert uses(troupe.player, agnes, "Allies") == 3


def test_herd_lowered_from_a_response_counts_in_feeding_and_is_taken_back_there(
    answered: Answered,
) -> None:
    troupe, other = answered.troupe, answered.other
    cass = vampire(troupe, other, "Cass", "Toreador", ("backgrounds", "Herd", 3))
    answer = "Paint and sell a portrait"
    response = answered.response(answer)
    choices = troupe.storyteller.client.get(f"/characters/{cass}/background-lowering").json()
    assert [(c["trait"], c["now"]) for c in choices] == [("Herd", 3)]

    no_details = answered.apply(answer, "lowered", character_id=cass)
    assert no_details.status_code == 422
    lowering = {"trait": "Herd", "dots": 2, "reason": "Agnes drove off her flock"}
    narrator = answered.apply(
        answer,
        "lowered",
        troupe.narrator,
        character_id=cass,
        lowered={**lowering, "recovery": "staff"},
    )
    assert narrator.status_code == 403
    applied = answered.apply(
        answer, "lowered", character_id=cass, lowered={**lowering, "recovery": "staff"}
    )
    assert applied.status_code == 200, applied.text
    [effect] = applied.json()["applied"]
    assert effect["text"] == "Cass's Herd −2, lowered: until staff give it back"
    assert uses(other, cass, "Herd") == 1
    assert other.client.get(f"/characters/{cass}/play").json()["herd"] == 1

    # The next cycle's feeding is worked out from Herd 1.
    troupe.storyteller.client.post(f"/cycles/{answered.cycle['id']}/close")
    open_cycle(troupe, new_cycle(troupe))
    assert feeding_form(other, cass)["herd"] == 1

    # Taken back on the response, it's as it was.
    removed = troupe.storyteller.client.delete(f"/responses/{response}/effects/{effect['id']}")
    assert removed.status_code == 200, removed.text
    assert removed.json()["applied"] == []
    assert changes(other, cass) == []
    assert uses(other, cass, "Herd") == 3


def test_staff_choose_whether_its_player_sees_why(answered: Answered) -> None:
    troupe, agnes = answered.troupe, answered.agnes
    give(troupe.session, agnes, "backgrounds", "Contacts", 2)
    give(troupe.session, agnes, "backgrounds", "Fame", 2)
    assert lower(troupe.storyteller, agnes, trait="Contacts", dots=1).status_code == 200
    shown = lower(
        troupe.storyteller, agnes, trait="Fame", dots=1, reason="A scandal", reason_shown=True
    )
    assert shown.status_code == 200, shown.text

    mine = {c["trait"]: c["changes"][0]["reason"] for c in changes(troupe.player, agnes)}
    assert mine == {"Contacts": None, "Fame": "A scandal"}
    theirs = {c["trait"]: c["changes"][0]["reason"] for c in changes(troupe.storyteller, agnes)}
    assert theirs == {"Contacts": "Their gang was broken up", "Fame": "A scandal"}

    # Nor does its log tell its player why.
    log = troupe.player.client.get(f"/characters/{agnes}/log").json()
    lowered = [e["message"] for e in log if e["action"] == "background.lowered"]
    assert len(lowered) == 2
    assert not any("gang" in m for m in lowered)


def test_back_on_a_date_or_when_staff_say(
    answered: Answered, monkeypatch: pytest.MonkeyPatch
) -> None:
    troupe, agnes = answered.troupe, answered.agnes
    give(troupe.session, agnes, "backgrounds", "Resources", 3)
    give(troupe.session, agnes, "backgrounds", "Herd", 2)
    past = (REAL_NOW - timedelta(days=1)).isoformat()
    assert (
        lower(
            troupe.storyteller, agnes, trait="Resources", dots=1, recovery="date", until=past
        ).status_code
        == 422
    )
    until = (REAL_NOW + timedelta(days=10)).isoformat()
    dated = lower(
        troupe.storyteller, agnes, trait="Resources", dots=1, recovery="date", until=until
    )
    assert dated.status_code == 200, dated.text
    held = lower(troupe.storyteller, agnes, trait="Herd", dots=2, recovery="staff")
    assert held.status_code == 200, held.text
    assert {c["trait"]: c["now"] for c in held.json()} == {"Resources": 2, "Herd": 0}

    # Nothing left to lower, and the player can't give it back.
    assert lower(troupe.storyteller, agnes, trait="Herd", dots=1).status_code == 422
    herd = next(c for c in held.json() if c["trait"] == "Herd")["changes"][0]["id"]
    back = f"/characters/{agnes}/background-changes/{herd}/give-back"
    assert troupe.player.client.post(back).status_code == 403
    given = troupe.assistant.client.post(back)
    assert given.status_code == 200, given.text
    assert [c["trait"] for c in given.json()] == ["Resources"]
    assert troupe.assistant.client.post(back).status_code == 422

    later(monkeypatch, 11)
    assert changes(troupe.player, agnes) == []


def test_what_cannot_be_lowered(answered: Answered) -> None:
    troupe, agnes = answered.troupe, answered.agnes
    give(troupe.session, agnes, "backgrounds", "Generation", 2)
    give(troupe.session, agnes, "backgrounds", "Allies", 2)
    choices = troupe.storyteller.client.get(f"/characters/{agnes}/background-lowering").json()
    assert [c["trait"] for c in choices] == ["Allies"]
    assert troupe.player.client.get(f"/characters/{agnes}/background-lowering").status_code == 403

    influence = lower(troupe.storyteller, agnes, trait="Influences: The Elite", dots=1)
    assert influence.status_code == 422
    assert "influence attacks" in influence.json()["detail"]
    assert lower(troupe.storyteller, agnes, trait="Generation", dots=1).status_code == 422
    assert lower(troupe.storyteller, agnes, trait="Herd", dots=1).status_code == 422  # none
    assert lower(troupe.storyteller, agnes, trait="Allies", dots=3).status_code == 422
    assert lower(troupe.storyteller, agnes, trait="Allies", dots=1, reason=" ").status_code == 422
    assert lower(troupe.player, agnes, trait="Allies", dots=1).status_code == 403


def test_the_service_lowers_for_other_features(answered: Answered) -> None:
    """A quest's consequence (#1378) lowers a background through the service."""
    troupe, agnes = answered.troupe, answered.agnes
    give(troupe.session, agnes, "backgrounds", "Allies", 2)
    session = troupe.session
    character = session.get_one(Character, UUID(agnes))
    home = session.get_one(TroupeRow, UUID(troupe.id))
    lead = session.get_one(User, home.lead_user_id)
    change = lowered_backgrounds.lower(
        session,
        lead,
        character,
        home,
        trait="Allies",
        dots=1,
        reason="The quest went badly",
        recovery="book",
    )
    session.commit()
    assert change.delta == -1
    assert changes(troupe.player, agnes)[0]["now"] == 1


def test_the_day_the_dots_are_back_is_named_on_the_troupe_s_clock(answered: Answered) -> None:
    troupe, agnes = answered.troupe, answered.agnes
    give(troupe.session, agnes, "backgrounds", "Allies", 2)
    troupe.session.get_one(TroupeRow, UUID(troupe.id)).time_zone = "Europe/Berlin"
    troupe.session.flush()
    # Midnight as 1 November begins in Berlin: still 31 October in UTC (#1771).
    year = REAL_NOW.year + 1
    until = datetime(year, 10, 31, 23, tzinfo=UTC)

    lowered = lower(
        troupe.storyteller,
        agnes,
        trait="Allies",
        dots=1,
        recovery="date",
        until=until.isoformat(),
    )

    assert lowered.status_code == 200, lowered.text
    # When they come back is the moment staff chose, as it was.
    assert datetime.fromisoformat(lowered.json()[0]["changes"][0]["ends_at"]) == until
    log = troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()
    [message] = [e["message"] for e in log if e["action"] == "background.lowered"]
    assert f"all back on {year}-11-01" in message
