"""A downtime cycle's feeding on the map, for staff (#1626): who fed in each territory, who
patrolled and who poached, the same as the cycle's Feeding tab has it; and that nobody who
can't read downtimes gets any of it, from the route itself or from any of the map's."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.models import Troupe as TroupeRecord
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_downtimes import new_cycle, open_cycle
from tests.test_api_feeding import (
    answer_url,
    character_view,
    feeding_form,
    save_feeding,
    set_feeding,
    staff_view,
    submit,
    territory,
    vampire,
)
from tests.test_api_maps import area_named, drawn, made_map, read

pytestmark = pytest.mark.usefixtures("without_bank")


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def by_territory(person: Person, cycle_id: str) -> Any:
    return person.client.get(f"/cycles/{cycle_id}/feeding/territories")


def uses(troupe: Troupe, cycle_id: str) -> dict[str, dict[str, Any]]:
    """Each territory's use by its name, which the Feeding tab has the same."""
    got = by_territory(troupe.assistant, cycle_id)
    assert got.status_code == 200, got.text
    found = got.json()["territories"]
    assert found == staff_view(troupe, cycle_id).json()["territories"]
    return {t["name"]: t for t in found}


def fed(use: dict[str, Any]) -> list[tuple[str, bool, list[str], bool]]:
    return [(f["character_name"], f["poaching"], f["caught_by"], f["answered"]) for f in use["fed"]]


def test_book_feeding_counts_submitted_downtimes_as_the_tab_does(troupe: Troupe) -> None:
    set_feeding(troupe, feeding="book", territories=True)
    player = troupe.player
    agnes = vampire(troupe, player, "Agnes", "Toreador")
    bram = vampire(troupe, player, "Bram", "Brujah")
    cara = vampire(troupe, player, "Cara", "Brujah")
    dora = vampire(troupe, player, "Dora", "Brujah")
    docks = territory(troupe, "Docks", "small", agnes, held_by="the Harbour Coterie")
    square = territory(troupe, "Union Square", "small", holder_kind="rack")
    territory(troupe, "Old Mill", "large")
    lost = territory(troupe, "Lost Lane", "small")
    cycle = open_cycle(troupe, new_cycle(troupe))["id"]

    patrol = [{"territory_id": docks, "actions": 2}]
    assert save_feeding(player, agnes, territory=docks, patrols=patrol).status_code == 200
    for poacher in (bram, cara):
        assert save_feeding(player, poacher, territory=docks).status_code == 200
    assert save_feeding(player, dora, territory=square).status_code == 200
    # Nothing counts until it is submitted.
    assert all(not u["fed"] and not u["patrols"] for u in uses(troupe, cycle).values())
    submit(player, agnes)
    submit(player, bram)
    found = uses(troupe, cycle)["Docks"]
    assert (len(found["fed"]), found["room"], found["crowded"]) == (2, 2, False)
    submit(player, cara)
    submit(player, dora)

    caught = {"result": "half", "caught_by": [agnes]}
    answered = troupe.storyteller.client.put(answer_url(troupe, cycle, "Bram"), json=caught)
    assert answered.status_code == 200, answered.text
    gone = troupe.storyteller.client.delete(f"/troupes/{troupe.id}/feeding-territories/{lost}")
    assert gone.status_code == 204
    found = uses(troupe, cycle)
    assert set(found) == {"Docks", "Union Square", "Old Mill"}
    assert fed(found["Docks"]) == [
        ("Agnes", False, [], False),
        ("Bram", True, ["Agnes"], True),
        ("Cara", True, [], False),
    ]
    assert (found["Docks"]["room"], found["Docks"]["crowded"]) == (2, True)
    assert [(p["character_name"], p["actions"]) for p in found["Docks"]["patrols"]] == [
        ("Agnes", 2)
    ]
    # Anyone feeds on the Rack's ground; and no one fed at the mill.
    assert fed(found["Union Square"]) == [("Dora", False, [], False)]
    assert (found["Old Mill"]["fed"], found["Old Mill"]["patrols"]) == ([], [])

    # Whoever is taken out of the cycle is out of the count.
    participant = character_view(troupe, cycle, "Cara")["participant_id"]
    removed = troupe.storyteller.client.delete(f"/cycles/{cycle}/participants/{participant}")
    assert removed.status_code < 300, removed.text
    assert [f[0] for f in fed(uses(troupe, cycle)["Docks"])] == ["Agnes", "Bram"]
    assert uses(troupe, cycle)["Docks"]["crowded"] is False


def test_with_the_rack_those_who_took_a_card_fed_there(troupe: Troupe) -> None:
    set_feeding(troupe, feeding="book", resonance=True, territories=True, rack=True)
    player = troupe.player
    agnes = vampire(troupe, player, "Agnes", "Toreador")
    bram = vampire(troupe, player, "Bram", "Brujah")
    cara = vampire(troupe, player, "Cara", "Brujah")
    docks = territory(troupe, "Docks", "small", agnes)
    territory(troupe, "Union Square", "large", holder_kind="rack")
    cycle = open_cycle(troupe, new_cycle(troupe))["id"]
    dealt = troupe.storyteller.client.post(f"/cycles/{cycle}/rack", json={"count": 3})
    assert dealt.status_code == 200, dealt.text

    def take(character: str, source: str) -> None:
        cards = feeding_form(player, character)["cards"]
        card = next(c for c in cards if c["source"] == source and not c["taken_by"])
        url = f"/characters/{character}/downtime/vessel"
        took = player.client.post(url, json={"card_id": card["id"]})
        assert took.status_code == 200, took.text

    take(agnes, "territory")
    take(bram, "territory")
    take(cara, "rack")
    patrol = [{"territory_id": docks, "actions": 1}]
    assert save_feeding(player, agnes, patrols=patrol).status_code == 200
    for character in (agnes, bram):
        submit(player, character)
    found = uses(troupe, cycle)
    assert fed(found["Docks"]) == [("Agnes", False, [], False), ("Bram", True, [], False)]
    assert (found["Docks"]["room"], found["Docks"]["crowded"]) == (2, False)
    assert [p["character_name"] for p in found["Docks"]["patrols"]] == ["Agnes"]
    # Cara's card is taken, but her downtime isn't in yet. The Rack holds the cards laid out.
    assert (found["Union Square"]["fed"], found["Union Square"]["room"]) == ([], 3)
    submit(player, cara)
    assert fed(uses(troupe, cycle)["Union Square"]) == [("Cara", False, [], False)]
    assert by_territory(troupe.storyteller, cycle).json()["rack"] is True


def test_only_staff_who_read_downtimes_get_it_and_no_map_tells(
    troupe: Troupe, session: Session
) -> None:
    """A player, the poacher's own among them, a domain's editor, a narrator and a stranger
    are refused; and every answer the map gives, theirs and staff's, today's, the past's and
    the view as a player, is the same as before anyone fed."""
    record = session.get_one(TroupeRecord, uuid.UUID(troupe.id))
    record.feeding, record.feeding_territories, record.map_past = "book", True, True
    session.flush()
    editor = sign_up(troupe.client_for, "domaineditor")
    agnes = vampire(troupe, troupe.player, "Agnes", "Toreador")
    bram = vampire(troupe, editor, "Bram", "Brujah")
    docks = territory(troupe, "Docks", "small", agnes)
    city = made_map(troupe)["id"]
    claim = {"kind": "claim", "claimant": "sect", "claimant_name": "Camarilla", "name": "Domain"}
    domain = area_named(drawn(troupe, city, **claim), "Domain")["id"]
    drawn(troupe, city, kind="territory", territory_id=docks, domain_id=domain)
    granted = troupe.storyteller.client.put(
        f"/maps/{city}/areas/{domain}/editors/{bram}", json={"level": "borders"}
    )
    assert granted.status_code == 200, granted.text
    cycle = open_cycle(troupe, new_cycle(troupe))["id"]

    def answers() -> dict[str, Any]:
        found: dict[str, Any] = {}
        for person in (troupe.player, editor, troupe.narrator, troupe.storyteller):
            found[person.id] = read(person, city)
            for path in (f"/maps/{city}/past", f"/troupes/{troupe.id}/feeding-territories"):
                got = person.client.get(path)
                assert got.status_code == 200, got.text
                found[person.id + path] = got.json()
            for path in (f"/maps/{city}/as/{person.id}", f"/maps/{city}/as/{person.id}/past"):
                got = troupe.storyteller.client.get(path)
                assert got.status_code == 200, got.text
                found[path] = got.json()
        return found

    before = answers()
    assert read(editor, city)["editing"]
    patrol = [{"territory_id": docks, "actions": 1}]
    saved = save_feeding(troupe.player, agnes, territory=docks, patrols=patrol)
    assert saved.status_code == 200, saved.text
    assert save_feeding(editor, bram, territory=docks).status_code == 200
    submit(troupe.player, agnes)
    submit(editor, bram)
    assert answers() == before

    for person in (troupe.lead, troupe.storyteller, troupe.assistant, troupe.custodian):
        got = by_territory(person, cycle)
        assert got.status_code == 200, got.text
        [use] = got.json()["territories"]
        assert [f["character_name"] for f in use["fed"]] == ["Agnes", "Bram"]
    for person in (troupe.player, editor, troupe.narrator, troupe.stranger):
        refused = by_territory(person, cycle)
        assert refused.status_code == 403, person.email
        assert "Docks" not in refused.text and "Bram" not in refused.text
        assert staff_view(troupe, cycle, person).status_code == 403
    signed_out = troupe.client_for().get(f"/cycles/{cycle}/feeding/territories")
    assert signed_out.status_code == 401


def test_theres_none_while_the_troupe_plays_no_territories(troupe: Troupe) -> None:
    cycle = open_cycle(troupe, new_cycle(troupe))["id"]
    refused = by_territory(troupe.storyteller, cycle)
    assert refused.status_code == 409
    assert "feeding territories" in refused.json()["detail"]
    set_feeding(troupe, feeding="off", territories=True)
    assert by_territory(troupe.storyteller, cycle).status_code == 409
    assert by_territory(troupe.storyteller, str(uuid.uuid4())).status_code == 404
