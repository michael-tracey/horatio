"""Who controls the locations on a troupe's map (#1655; horatio.map_control): told to the staff
who keep its locations, today and on any day gone by, and to nobody else in any way."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session

from horatio.models import Character
from horatio.models import Troupe as TroupeRecord
from horatio.permissions import TROUPE_POLICY, Role, TroupeAction
from tests import test_api_place_history
from tests.api_helpers import Person, Troupe, without_ids
from tests.test_api_downtimes import member_character
from tests.test_api_feeding import vampire
from tests.test_api_location_quests import build
from tests.test_api_maps import Domain, location, made_map, pin_named, pinned, read
from tests.test_api_place_history import Clock, of_location
from tests.test_api_quests import ok, quests_on
from tests.test_map_past import let_players, on, past

clock = test_api_place_history.clock

NEEDS = [{"options": [{"kind": "text", "text": "A key to the back door"}]}]
NOBODY = {"control": "none", "controller_id": None, "controller_name": "", "joint_id": None}


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def domain(troupe: Troupe, session: Session) -> Domain:
    return Domain(troupe, session)


def by(pin: dict[str, Any]) -> list[tuple[str, str | None]]:
    """Its controllers, each with their clan."""
    return [(c["name"], c["clan"]) for c in pin["control"]["by"]]


def change(troupe: Troupe, location_id: str, **body: Any) -> None:
    ok(troupe.assistant.client.patch(f"/locations/{location_id}", json={**NOBODY, **body}))


def older(troupe: Troupe, location_id: str, starts: str | None, ends: str, *people: Any) -> None:
    body = {"kind": "people", "starts_on": starts, "ends_on": ends, "people": list(people)}
    ok(troupe.assistant.client.post(of_location(location_id), json=body), 201)


class City:
    """A map with a location of every kind of controller."""

    def __init__(self, troupe: Troupe) -> None:
        self.troupe = troupe
        self.kit = vampire(troupe, troupe.player, "Kit", "Toreador: Ishtarri")
        self.ann = vampire(troupe, troupe.player, "Ann", "Assamite")
        self.map = made_map(troupe)["id"]
        self.docks = self.pinned("The Docks", control="character", controller_id=self.kit)
        self.club = self.pinned(
            "The Club", control="character", controller_id=self.ann, joint_name="Victor"
        )
        self.bank = self.pinned("The Bank")
        pinned(troupe, self.map, label="Central Station", public=True)

    def pinned(self, name: str, **body: Any) -> str:
        made = location(self.troupe, name, **body)
        pinned(self.troupe, self.map, location_id=made)
        return made


@pytest.fixture
def city(troupe: Troupe) -> City:
    return City(troupe)


# --- what staff are told ----------------------------------------------------------------


def test_staff_are_told_who_controls_each_location(city: City) -> None:
    troupe = city.troupe
    for person in (troupe.lead, troupe.storyteller, troupe.assistant, troupe.custodian):
        seen = read(person, city.map)
        docks = pin_named(seen, "The Docks")["control"]
        assert docks == {
            "by": [
                {"character_id": city.kit, "name": "Kit", "clan": "Toreador", "colour": "#e72b99"}
            ],
            "since": None,
        }
        # As the troupe calls the clan, and whoever shares it with no clan known.
        assert by(pin_named(seen, "The Club")) == [("Ann", "Banu Haqim"), ("Victor", None)]
        assert pin_named(seen, "The Club")["control"]["by"][1]["colour"] is None
        assert pin_named(seen, "The Bank")["control"] is None
        assert pin_named(seen, "Central Station")["control"] is None
    # In the troupe's own colour for the clan.
    ok(
        troupe.assistant.client.put(
            f"/troupes/{troupe.id}/clan-colours", json={"clan": "Toreador", "colour": "#123456"}
        )
    )
    docks = pin_named(read(troupe.assistant, city.map), "The Docks")
    assert docks["control"]["by"][0]["colour"] == "#123456"


def test_a_ghoul_a_mortal_and_one_with_no_clan_yet_have_no_colour(
    city: City, session: Session
) -> None:
    troupe = city.troupe
    npcs = f"/troupes/{troupe.id}/npcs"
    vera = ok(troupe.storyteller.client.post(npcs, json={"name": "Vera"}), 201)["id"]
    change(troupe, city.bank, control="character", controller_id=vera)
    # A ghoul's sheet has its domitor's clan, which isn't its own.
    session.get_one(Character, uuid.UUID(city.kit)).splat = "ghoul"
    # And a mortal has none, whatever was once on its sheet.
    mortal = session.get_one(Character, uuid.UUID(city.ann))
    mortal.kind, mortal.owner_troupe_id = "npc", uuid.UUID(troupe.id)
    mortal.npc_kind, mortal.npc_form = "mortal", "sheeted"
    session.flush()
    seen = read(troupe.assistant, city.map)
    for name, who in (("The Bank", "Vera"), ("The Docks", "Kit"), ("The Club", "Ann")):
        first = pin_named(seen, name)["control"]["by"][0]
        assert (first["name"], first["clan"], first["colour"]) == (who, None, None)


def test_a_quest_is_told_while_it_is_under_way(city: City, session: Session) -> None:
    troupe = city.troupe
    quests_on(troupe, per_cycle=5)

    def told() -> list[str]:
        return [
            q["name"] for q in pin_named(read(troupe.assistant, city.map), "The Bank")["quests"]
        ]

    body = {"name": "Take the Bank", "leader_id": city.kit, "requirements": NEEDS}
    quest = ok(build(troupe, city.bank, {"kind": "acquire"}, **body), 201)
    # Not one still being built.
    assert told() == []
    ok(troupe.storyteller.client.post(f"/quests/{quest['id']}/send"))
    assert told() == ["Take the Bank"]
    # It is of today alone.
    older(troupe, city.bank, "1990-01-01", "1995-01-01", {"name": "Victor"})
    assert "Take the Bank" not in str(past(troupe.assistant, city.map))
    record = session.get_one(TroupeRecord, uuid.UUID(troupe.id))
    record.quests_enabled = False
    session.flush()
    assert told() == []
    record.quests_enabled = True
    session.flush()
    for s in quest["scenarios"]:
        url = f"/quests/{quest['id']}/scenarios/{s['number']}/result"
        ok(troupe.storyteller.client.post(url, json={"result": "passed"}))
    # Completed, the location is its leader's.
    assert told() == []
    assert by(pin_named(read(troupe.assistant, city.map), "The Bank")) == [("Kit", "Toreador")]


def test_staff_are_told_who_controlled_it_on_a_day_gone_by(city: City, clock: Clock) -> None:
    troupe = city.troupe
    older(troupe, city.bank, "1987-01-01", "1995-01-01", {"id": city.kit}, {"name": "Victor"})
    older(troupe, city.bank, "2001-01-01", "2004-01-01", {"id": city.ann})
    first = clock.on(5).isoformat()
    change(troupe, city.bank, control="character", controller_id=city.kit)
    second = clock.on(5).isoformat()
    change(troupe, city.bank)
    clock.on(5)
    found = past(troupe.assistant, city.map)
    # The last day before anyone is known to have held it.
    assert found["earliest"] == "1986-12-31"

    def held(day: str) -> dict[str, Any] | None:
        return on(found, day)["The Bank"]["control"]

    assert held("1986-12-31") is None
    shared = on(found, "1987-01-01")["The Bank"]
    # Kit's clan is known from the day it was put on the sheet, and isn't said of 1987.
    assert by(shared) == [("Kit", None), ("Victor", None)]
    assert [c["colour"] for c in shared["control"]["by"]] == [None, None]
    assert shared["control"]["since"] == "1987-01-01"
    assert held("1995-01-01") is None
    assert by(on(found, "2003-12-31")["The Bank"]) == [("Ann", None)]
    assert held("2004-01-01") is None
    now = on(found, first)["The Bank"]
    assert (by(now), now["control"]["since"]) == ([("Kit", "Toreador")], first)
    assert held(second) is None
    assert pin_named(read(troupe.assistant, city.map), "The Bank")["control"] is None


def test_a_clan_is_said_from_the_day_it_is_known(city: City, clock: Clock) -> None:
    """Of one who controlled it all along, before it was on their sheet and since."""
    made = clock.today
    clock.on(3)
    spans = [
        (by(s["pin"]), s["since"])
        for s in past(city.troupe.assistant, city.map)["pins"]
        if s["pin"]["name"] == "The Docks"
    ]
    [(before, start), (after, known)] = spans
    assert (before, start, after) == ([("Kit", None)], None, [("Kit", "Toreador")])
    assert known is not None and known <= made


def test_a_controller_deleted_since_keeps_their_name(city: City, clock: Clock) -> None:
    troupe = city.troupe
    npcs = f"/troupes/{troupe.id}/npcs"
    vera = ok(troupe.storyteller.client.post(npcs, json={"name": "Vera"}), 201)["id"]
    older(troupe, city.bank, "1987-01-01", "1995-01-01", {"id": vera})
    assert troupe.storyteller.client.delete(f"/characters/{vera}").status_code == 204
    troupe.session.expire_all()
    then = on(past(troupe.assistant, city.map), "1990-01-01")["The Bank"]["control"]["by"]
    assert then == [{"character_id": None, "name": "Vera", "clan": None, "colour": None}]


def test_one_that_has_ended_keeps_its_last_controller(city: City, clock: Clock) -> None:
    troupe = city.troupe
    ended = clock.on(5).isoformat()
    ok(troupe.assistant.client.patch(f"/locations/{city.docks}", json={"ends_on": ended}))
    docks = pin_named(read(troupe.assistant, city.map), "The Docks")
    assert (docks["when"], by(docks)) == ("ended", [("Kit", "Toreador")])
    clock.on(5)
    assert "The Docks" not in on(past(troupe.assistant, city.map), ended)


# --- and nobody else --------------------------------------------------------------------


def answers(domain: Domain, looks_back: bool) -> dict[str, str]:
    """Everything the maps send each member who isn't told, word for word: their own
    answers, and staff's looking as each of the troupe's members, staff among them."""
    troupe, the_map = domain.troupe, domain.map
    ends = ("", "/past") if looks_back else ("",)
    found: dict[str, str] = {}
    for person in (troupe.player, domain.other, troupe.narrator):
        for end in ends:
            got = person.client.get(f"/maps/{the_map}{end}")
            assert got.status_code == 200, got.text
            found[f"{person.handle}{end}"] = got.text
    for person in (troupe.player, domain.other, troupe.narrator, troupe.lead, troupe.assistant):
        for end in ends:
            got = troupe.assistant.client.get(f"/maps/{the_map}/as/{person.id}{end}")
            assert got.status_code == 200, got.text
            found[f"as {person.handle}{end}"] = got.text
    return found


def location_ids(domain: Domain) -> dict[str, str]:
    seen = read(domain.troupe.assistant, domain.map)
    return {p["name"]: p["location_id"] for p in seen["pins"] if p["location_id"]}


def test_nothing_sent_to_anyone_else_changes_with_who_controls_what(
    domain: Domain, clock: Clock
) -> None:
    """Byte for byte: no name, no flag, no null in place of nothing, and through time no
    span cut in two and no earlier day to go back to."""
    troupe = domain.troupe
    let_players(troupe)
    quests_on(troupe, per_cycle=5)
    # The other player edits a domain, though it is secret.
    claims = read(troupe.assistant, domain.map)["areas"]
    secret = next(a["id"] for a in claims if a["name"] == "Secret claim")
    grant = f"/maps/{domain.map}/areas/{secret}/editors/{domain.bella}"
    ok(troupe.assistant.client.put(grant, json={"level": "borders"}))
    places = location_ids(domain)
    zed = member_character(troupe, troupe.lead, "Zedekiah")
    clock.on(20)
    before = answers(domain, looks_back=True)
    staff = past(troupe.assistant, domain.map)

    # An Elysium and a venue everyone sees, a place nobody does, another's Haven and the
    # viewer's own: each held before, changing hands since, and with a quest under way.
    everyones = ("The Museum", "The Warehouse", "The Bank", "Agnes's Haven", "Bella's Haven")
    for name in everyones:
        older(troupe, places[name], "1901-02-03", "1911-04-05", {"id": zed}, {"name": "Mordecai"})
        change(troupe, places[name], control="character", controller_id=zed)
    for name in ("The Museum", "The Warehouse"):
        body = {"name": f"Wrest {name}", "leader_id": zed, "requirements": NEEDS}
        change(troupe, places[name])
        quest = ok(build(troupe, places[name], {"kind": "acquire"}, **body), 201)
        ok(troupe.storyteller.client.post(f"/quests/{quest['id']}/send"))
        change(troupe, places[name], control="named", controller_name="Mordecai", joint_id=zed)
    # And who shares the viewer's own, or held them before her.
    for name in ("The Docks", "The Club"):
        older(troupe, places[name], "1901-02-03", "1911-04-05", {"name": "Mordecai"})
    held = {"control": "character", "controller_id": domain.agnes}
    change(troupe, places["The Docks"], **held, joint_id=zed)

    after = answers(domain, looks_back=True)
    # The lead's own characters see what Zedekiah controls, as any player's do.
    lead_as = f"as {troupe.lead.handle}"
    for who, text in after.items():
        if not who.startswith(lead_as):
            assert text == before[who], who
        for hidden in ("Zedekiah", "Mordecai", "Wrest", zed):
            assert hidden not in text, (who, hidden)
        for year in ("1901", "1911"):
            assert year not in without_ids(text), (who, year)
    # While staff's own say all of it.
    told = past(troupe.assistant, domain.map)
    assert told["earliest"] == "1901-02-02" and told != staff
    assert "Zedekiah" in str(told) and "Mordecai" in str(read(troupe.assistant, domain.map))


def test_every_pin_says_the_same_nothing_to_anyone_else(domain: Domain) -> None:
    """Controlled or not, theirs or not; and in the answer to a change they may make."""
    troupe = domain.troupe
    let_players(troupe)
    for person in (troupe.player, domain.other, troupe.narrator):
        pins = read(person, domain.map)["pins"]
        pins += [s["pin"] for s in past(person, domain.map)["pins"]]
        assert pins
        for pin in pins:
            assert (pin["control"], pin["quests"]) == (None, []), pin["name"]
    haven = pin_named(read(troupe.player, domain.map), "Agnes's Haven")
    url = f"/maps/{domain.map}/pins/{haven['id']}"
    moved = ok(troupe.player.client.patch(url, json={"x": 0.2, "y": 0.2}))
    assert {(p["control"], len(p["quests"])) for p in moved["pins"]} == {(None, 0)}
    # What they control is marked as theirs, as it was.
    assert {p["name"] for p in moved["pins"] if p["mine"]} == {
        "Agnes's Haven",
        "The Docks",
        "The Club",
    }


def test_staff_who_dont_keep_the_locations_arent_told(
    city: City, monkeypatch: pytest.MonkeyPatch
) -> None:
    troupe = city.troupe
    older(troupe, city.bank, "1987-01-01", "1995-01-01", {"name": "Victor"})
    allowed = frozenset({Role.LEAD_STORYTELLER})
    monkeypatch.setitem(TROUPE_POLICY, TroupeAction.MANAGE_LOCATIONS, allowed)
    assert by(pin_named(read(troupe.lead, city.map), "The Docks")) == [("Kit", "Toreador")]
    seen = read(troupe.assistant, city.map)
    found = past(troupe.assistant, city.map)
    assert seen["can_edit"] is True
    pins: list[dict[str, Any]] = [*seen["pins"], *(s["pin"] for s in found["pins"])]
    assert {(p["control"], len(p["quests"])) for p in pins} == {(None, 0)}
    assert found["earliest"] is None and "Victor" not in str(found)


# --- how much it asks -------------------------------------------------------------------


def test_a_map_of_controlled_locations_asks_no_more_for_each(city: City, session: Session) -> None:
    troupe = city.troupe
    asked: list[str] = []
    connection = session.connection()

    def counted(*args: Any) -> None:
        asked.append(args[2])

    def queries(person: Person, get: Callable[[Person, str], Any]) -> int:
        session.expire_all()
        asked.clear()
        event.listen(connection, "before_cursor_execute", counted)
        try:
            get(person, city.map)
        finally:
            event.remove(connection, "before_cursor_execute", counted)
        return len(asked)

    few = [queries(troupe.assistant, get) for get in (read, past)]
    for n in range(4):
        city.pinned(f"Shop {n}", control="character", controller_id=city.kit, joint_id=city.ann)
    assert [queries(troupe.assistant, get) for get in (read, past)] == few
