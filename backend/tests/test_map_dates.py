"""When something is on a troupe's maps (#1637): the day it begins, the day it ends, and
its fade (horatio.map_dates). Players are sent nothing that has ended or not yet begun,
staff see it still, and an ended location is kept with what uses it, but is picked for
nothing new."""

import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import address_lookups, map_placement, maps, targets, troupe_zones
from horatio.config import get_settings
from horatio.map_dates import Dates, ended, fade, problem, there, when
from horatio.models import Location
from horatio.models import Troupe as TroupeRecord
from tests.api_helpers import Troupe
from tests.test_api_checkin import game
from tests.test_api_downtimes import member_character, my_downtime, new_cycle, open_cycle
from tests.test_api_location_pictures import address, described, pictured
from tests.test_api_location_quests import ask, build, complete, held, plan
from tests.test_api_maps import (
    Domain,
    area_named,
    drawn,
    location,
    made_map,
    names,
    pin_named,
    pin_picture,
    pinned,
    read,
    today,
    with_haven,
)
from tests.test_api_quests import ok, quests_on
from tests.test_api_search import search
from tests.test_api_venues import listed, set_venue, venue_set
from tests.test_map_as_player import same

DAY = date(2026, 12, 24)


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def kept(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "uploads"
    directory.mkdir()
    monkeypatch.setattr(get_settings(), "upload_dir", str(directory))
    return directory


@pytest.fixture
def domain(troupe: Troupe, session: Session, kept: Path) -> Domain:
    return Domain(troupe, session)


def dated(troupe: Troupe, location_id: str, **body: Any) -> dict[str, Any]:
    return ok(troupe.assistant.client.patch(f"/locations/{location_id}", json=body))


def days(troupe: Troupe, count: int) -> str:
    """The day `count` days from today, on the troupe's clock."""
    return (today(troupe) + timedelta(days=count)).isoformat()


# --- the days themselves --------------------------------------------------------------------


def test_something_is_there_from_its_first_day_until_its_end() -> None:
    assert when(Dates(), DAY) == "now"
    month = Dates(date(2026, 12, 1), date(2027, 1, 1))
    asked = [date(2026, 11, 30), date(2026, 12, 1), date(2026, 12, 31), date(2027, 1, 1)]
    assert [when(month, d) for d in asked] == ["to_come", "now", "now", "ended"]
    assert [there(month, d) for d in asked] == [False, True, True, False]
    assert [ended(month, d) for d in asked] == [False, False, False, True]


def test_it_fades_evenly_over_the_days_before_its_end_and_never_for_its_age() -> None:
    # Never without an end or a fade, however old it is.
    assert fade(None, None, DAY) == fade(DAY, None, DAY) == fade(None, 30, DAY) == 0
    end = DAY + timedelta(days=10)
    faded = {n: fade(end, 10, DAY + timedelta(days=n)) for n in (-400, 0, 1, 5, 10, 400)}
    assert faded == {-400: 0, 0: 0, 1: pytest.approx(0.1), 5: 0.5, 10: 1, 400: 1}
    # At the edges of what a date can be.
    assert fade(date.min, 3650, date.max) == 1 and fade(date.max, 3650, date.min) == 0


def test_dates_that_make_no_sense_are_refused() -> None:
    assert problem(None, None, None) is None
    assert problem(DAY, DAY, 1) is None
    assert problem(DAY, DAY - timedelta(days=1), None) == "It ends after it begins."
    assert "end date" in str(problem(DAY, None, 30))
    assert "1 to 3650" in str(problem(None, DAY, 0))


# --- on the map -----------------------------------------------------------------------------


def test_players_are_sent_nothing_that_has_ended_or_not_begun(domain: Domain) -> None:
    """Each kind of thing a player sees, ended and then to come: gone from their map and
    from staff's preview of it, and there for staff, who are told when."""
    troupe, city = domain.troupe, domain.map
    staff = read(troupe.assistant, city)
    before = names(read(troupe.player, city))
    areas = ("Old Town", "Prince's domain", "Docklands")
    pins = ("The Museum", "The Warehouse", "The Docks", "Agnes's Haven", "Central Station")
    assert set(areas) <= before[0] and set(pins) <= before[1]

    def set_all(**body: Any) -> None:
        for name in areas:
            url = f"/maps/{city}/areas/{area_named(staff, name)['id']}"
            ok(troupe.assistant.client.patch(url, json=body))
        for name in pins:
            found = pin_named(staff, name)
            if found["location_id"]:
                dated(troupe, found["location_id"], **body)
            else:
                url = f"/maps/{city}/pins/{found['id']}"
                ok(troupe.assistant.client.patch(url, json=body))

    for body, how in (
        ({"starts_on": days(troupe, -9), "ends_on": days(troupe, 0)}, "ended"),
        ({"starts_on": days(troupe, 1), "ends_on": None}, "to_come"),
    ):
        set_all(**body)
        seen = same(troupe, city, troupe.player)
        assert names(seen) == (before[0] - set(areas), before[1] - set(pins)), how
        assert not any(name in str(seen) for name in (*areas, *pins)), how
        kept = read(troupe.assistant, city)
        assert {area_named(kept, n)["when"] for n in areas} == {how}
        assert {pin_named(kept, n)["when"] for n in pins} == {how}

    # With its last day still to come, it is all there again; and with no dates, as it was.
    set_all(starts_on=days(troupe, 0), ends_on=days(troupe, 1))
    assert names(read(troupe.player, city)) == before
    set_all(starts_on=None, ends_on=None)
    assert names(read(troupe.player, city)) == before
    now = read(troupe.assistant, city)
    assert {p["when"] for p in now["pins"]} == {"now"}
    assert {(t["faded"], t["fade_days"]) for t in (*now["pins"], *now["areas"])} == {(0, None)}


def test_a_day_is_the_troupes_own(domain: Domain, monkeypatch: pytest.MonkeyPatch) -> None:
    troupe = domain.troupe
    record = troupe.session.get_one(TroupeRecord, uuid.UUID(troupe.id))
    museum = pin_named(read(troupe.assistant, domain.map), "The Museum")
    dated(troupe, museum["location_id"], ends_on="2027-01-10")
    # 02:00 on the 10th in London is still the 9th in Toronto.
    monkeypatch.setattr(troupe_zones, "now", lambda: datetime(2027, 1, 10, 2, tzinfo=UTC))
    for zone, there_still in (("Europe/London", False), ("America/Toronto", True)):
        record.time_zone = zone
        troupe.session.flush()
        assert ("The Museum" in names(read(troupe.player, domain.map))[1]) is there_still


def test_something_fades_and_a_player_is_told_its_end_only_then(domain: Domain) -> None:
    troupe, city = domain.troupe, domain.map
    staff = read(troupe.assistant, city)
    museum = pin_named(staff, "The Museum")["location_id"]
    town = f"/maps/{city}/areas/{area_named(staff, 'Old Town')['id']}"

    def told(name: str = "The Museum") -> tuple[Any, ...]:
        found = pin_named(read(troupe.player, city), name)
        return found["ends_on"], found["fade_days"], found["faded"]

    end = days(troupe, 5)
    dated(troupe, museum, ends_on=end)
    assert told() == (None, None, 0)
    dated(troupe, museum, fade_days=4)
    assert told() == (None, None, 0)
    dated(troupe, museum, fade_days=10)
    assert told() == (end, None, 0.5)
    ok(troupe.assistant.client.patch(town, json={"ends_on": end, "fade_days": 20}))
    kept = read(troupe.assistant, city)
    shown = pin_named(kept, "The Museum")
    assert (shown["ends_on"], shown["fade_days"], shown["faded"]) == (end, 10, 0.5)
    assert area_named(kept, "Old Town")["faded"] == 0.75
    assert area_named(read(troupe.player, city), "Old Town")["ends_on"] == end


def test_dates_are_checked_and_can_be_put_back(domain: Domain) -> None:
    """As Undo does: each change's opposite leaves the thing as it was."""
    troupe, city = domain.troupe, domain.map
    before = read(troupe.assistant, city)
    town, station = area_named(before, "Old Town"), pin_named(before, "Central Station")
    museum = pin_named(before, "The Museum")["location_id"]
    urls = [
        f"/maps/{city}/areas/{town['id']}",
        f"/maps/{city}/pins/{station['id']}",
        f"/locations/{museum}",
    ]
    client = troupe.assistant.client
    for url in urls:
        backwards = client.patch(url, json={"starts_on": "2026-05-02", "ends_on": "2026-05-01"})
        assert backwards.status_code == 422, url
        assert client.patch(url, json={"fade_days": 30}).status_code == 422, url
        endless = client.patch(url, json={"ends_on": "2027-05-01", "fade_days": 0})
        assert endless.status_code == 422, url
        given = {"starts_on": "2026-05-01", "ends_on": "2027-05-01", "fade_days": 30}
        ok(client.patch(url, json=given))
        # Its end can't go and leave its fade.
        assert client.patch(url, json={"ends_on": None}).status_code == 422, url
        ok(client.patch(url, json={"starts_on": None, "ends_on": None, "fade_days": None}))
    assert read(troupe.assistant, city) == before


def test_only_staff_give_dates_and_a_locations_pin_has_none_of_its_own(domain: Domain) -> None:
    troupe, city = domain.troupe, domain.map
    mine = pin_named(read(troupe.player, city), "Agnes's Haven")
    given = {"ends_on": days(troupe, 0)}
    url = f"/maps/{city}/pins/{mine['id']}"
    assert troupe.player.client.patch(url, json=given).status_code == 403
    placed = {"x": 0.5, "y": 0.5, "location_id": mine["location_id"]}
    assert (
        troupe.player.client.post(f"/maps/{city}/pins", json={**placed, **given}).status_code == 403
    )
    ok(troupe.assistant.client.patch(url, json=given))
    assert pin_named(read(troupe.assistant, city), "Agnes's Haven")["ends_on"] is None


def test_the_pictures_of_what_has_ended_are_staffs_alone(domain: Domain) -> None:
    troupe, city = domain.troupe, domain.map
    before = read(troupe.assistant, city)
    museum = pin_named(before, "The Museum")["location_id"]
    haven = pin_named(before, "Agnes's Haven")["location_id"]
    station = pin_named(before, "Central Station")["id"]
    pinned_ = ok(pin_picture(troupe, city, station))
    label = pin_named(pinned_, "Central Station")["picture"]
    pictures = [
        address(described(troupe, museum, details_shown=True)),
        address(pictured(troupe.storyteller, haven)),
        address(label),
    ]
    for each in pictures:
        assert troupe.player.client.get(each).status_code == 200, each
    for of in (museum, haven):
        dated(troupe, of, ends_on=days(troupe, 0))
    ok(
        troupe.assistant.client.patch(
            f"/maps/{city}/pins/{station}", json={"ends_on": days(troupe, 0)}
        )
    )
    for each in pictures:
        assert troupe.player.client.get(each).status_code == 404, each
        assert troupe.assistant.client.get(each).status_code == 200, each


def test_an_ended_place_is_still_offered_to_staff_to_pin(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    haven = with_haven(troupe, agnes)
    city = made_map(troupe)["id"]
    assert [p["name"] for p in read(troupe.player, city)["placeable"]] == ["Agnes's Haven"]
    dated(troupe, haven, ends_on=days(troupe, 0))
    assert read(troupe.player, city)["placeable"] == []
    [offered] = read(troupe.assistant, city)["placeable"]
    assert (offered["name"], offered["ended"]) == ("Agnes's Haven", True)
    refused = troupe.player.client.post(
        f"/maps/{city}/pins", json={"x": 0.5, "y": 0.5, "location_id": haven}
    )
    assert refused.status_code == 403
    pinned(troupe, city, location_id=haven)


# --- what uses a location -------------------------------------------------------------------


def test_an_ended_location_stays_on_the_list_marked_and_logged(troupe: Troupe) -> None:
    opera = location(troupe, "Opera House", elysium_since=1990, notes="Box five")
    was = ok(troupe.assistant.client.get(f"/locations/{opera}"))
    assert (was["when"], was["ends_on"]) == ("now", None)
    end = days(troupe, 0)
    found = dated(troupe, opera, ends_on=end)
    assert (found["when"], found["ends_on"], found["notes"]) == ("ended", end, "Box five")
    [listed_] = ok(troupe.assistant.client.get(f"/troupes/{troupe.id}/locations"))
    assert (listed_["name"], listed_["when"]) == ("Opera House", "ended")
    log = ok(troupe.assistant.client.get(f"/locations/{opera}"))["log"]
    assert f"end date {end}" in log[0]["message"]
    [locale] = ok(troupe.assistant.client.get(f"/troupes/{troupe.id}/story-bible"))["locales"]
    assert locale["ended_on"] == end
    [hit] = search(troupe.assistant, "Opera")["locations"]["hits"]
    assert hit["detail"] == "Ended"


def test_no_new_quest_targets_an_ended_location_but_one_under_way_goes_on(troupe: Troupe) -> None:
    quests_on(troupe, per_cycle=5)
    agnes = member_character(troupe, troupe.player, "Agnes")
    bar = location(troupe, "Ruby's Bar", qualities=[{"name": "Hangout", "detail": "Regulars"}])
    under_way = ok(build(troupe, bar, {"kind": "acquire"}, name="Ruby's", leader_id=agnes), 201)
    dated(troupe, bar, ends_on=days(troupe, 0))
    says = "Ruby's Bar has ended: no new quest may target it."
    assert plan(troupe, bar, {"kind": "acquire"})["refusal"] == says
    refused = build(troupe, bar, {"kind": "acquire"}, name="Again")
    assert (refused.status_code, refused.json()["detail"]) == (409, says)
    complete(troupe, under_way)
    done = ok(troupe.assistant.client.get(f"/locations/{bar}"))
    assert (done["controller"]["name"], done["when"]) == ("Agnes", "ended")


def test_an_ended_location_gives_its_controller_nothing_and_is_not_counted(
    troupe: Troupe,
) -> None:
    quests_on(troupe, per_cycle=5)
    agnes = member_character(troupe, troupe.player, "Agnes")
    mine: dict[str, Any] = {"control": "character", "controller_id": agnes}
    gala = location(troupe, "The Gala", rating=4, qualities=[{"name": "Fancy"}], **mine)
    for n in range(4):
        location(troupe, f"Shop {n}", **mine)
    path = f"/troupes/{troupe.id}/locations"
    sixth = {"name": "Shop 5", "rating": 1, **mine}
    assert troupe.storyteller.client.post(path, json=sixth).status_code == 409
    assert "The Gala" in str(held(troupe.player, agnes))
    assert "locations" in search(troupe.player, "The Gala")

    dated(troupe, gala, ends_on=days(troupe, 0))
    assert "The Gala" not in str(held(troupe.player, agnes))
    assert search(troupe.player, "The Gala") == {}
    refused = ask(troupe.player, agnes, kind="quality", location_id=gala, quality="Hangout")
    assert refused.status_code == 422
    open_cycle(troupe, new_cycle(troupe))
    assert "The Gala" not in str(my_downtime(troupe.player, agnes).json()["breakdown"])
    # Another takes its place; and its end can't then be taken back, which would be one over.
    ok(troupe.storyteller.client.post(path, json=sixth), 201)
    standing = ok(troupe.storyteller.client.get(f"/characters/{agnes}/locations"))
    assert (standing["controls"], standing["limit"]) == (5, 5)
    assert {h["name"]: h["not_counted"] for h in standing["locations"]}[
        "The Gala"
    ] == "it has ended"
    back = troupe.assistant.client.patch(f"/locations/{gala}", json={"ends_on": None})
    assert back.status_code == 409


def test_an_ended_conglomerate_is_given_no_new_subsidiary(troupe: Troupe) -> None:
    tower = location(troupe, "The Tower")
    shop = location(troupe, "The Shop", parent_id=tower)
    dated(troupe, tower, ends_on=days(troupe, 0))
    refused = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/locations",
        json={"name": "The Kiosk", "rating": 1, "parent_id": tower},
    )
    assert refused.status_code == 422
    assert dated(troupe, shop, notes="Still trading")["parent"]["name"] == "The Tower"


def test_a_game_is_held_only_where_is_there_on_its_day(troupe: Troupe) -> None:
    member_character(troupe, troupe.player, "Agnes")
    tonight = game(troupe)
    opera = location(troupe, "Opera House", elysium_since=1990)
    hall = location(troupe, "Old Hall", ends_on=days(troupe, 0))
    late = location(troupe, "New Hall", starts_on=days(troupe, 400))
    night = venue_set(troupe, tonight, location_id=opera)
    choices = {c["name"]: c["there"] for c in night["venue_choices"]}
    assert choices == {"Opera House": True}
    for gone in (hall, late):
        assert set_venue(troupe, tonight, location_id=gone).status_code == 422

    # Ended since: staff see it is still chosen, to change; members aren't told of it.
    dated(troupe, opera, ends_on=days(troupe, 0))
    assert listed(troupe.player, troupe, tonight)["venue"] is None
    night = venue_set(troupe, tonight, location_id=opera)
    assert night["venue_location_id"] == opera
    assert [(c["name"], c["there"]) for c in night["venue_choices"]] == [("Opera House", False)]
    assert venue_set(troupe, tonight, venue_name="Hired hall")["venue_choices"] == []


def test_a_haven_that_has_ended_leaves_its_owners_sheet_and_they_make_another(
    troupe: Troupe, session: Session
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    haven = with_haven(troupe, agnes)
    dated(troupe, haven, haven_advantages=["Location"])
    whose = {uuid.UUID(agnes)}
    assert targets.with_location(session, uuid.UUID(troupe.id), whose) == whose
    url = f"/characters/{agnes}/haven"
    assert ok(troupe.player.client.get(url))["haven"]["name"] == "Agnes's Haven"
    dated(troupe, haven, ends_on=days(troupe, 0))
    gone = ok(troupe.player.client.get(url))
    assert (gone["haven"], gone["cannot_create"]) == (None, None)
    assert troupe.player.client.get(f"/locations/{haven}/placement").status_code == 404
    assert targets.with_location(session, uuid.UUID(troupe.id), whose) == set()
    made = ok(troupe.player.client.post(url, json={"name": "The Attic"}), 201)
    assert made["haven"]["name"] == "The Attic"
    everything = ok(troupe.assistant.client.get(f"/troupes/{troupe.id}/locations"))
    assert {(loc["name"], loc["when"]) for loc in everything} == {
        ("Agnes's Haven", "ended"),
        ("The Attic", "now"),
    }


def test_an_ended_location_no_longer_follows_its_address(
    troupe: Troupe, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    haven = session.get_one(Location, uuid.UUID(with_haven(troupe, agnes)))
    monkeypatch.setattr(address_lookups, "available", lambda: True)
    assert map_placement.location_follows(session, haven)
    haven.ends_on = today(troupe)
    assert not map_placement.location_follows(session, haven)


def test_the_map_can_be_asked_for_any_day(domain: Domain) -> None:
    """What #1640 builds on: a viewer whose day is another sees the map of that day."""
    from dataclasses import replace

    from horatio.models import Map, User

    troupe, session = domain.troupe, domain.troupe.session
    drawn(
        troupe,
        domain.map,
        kind="district",
        name="The Fair",
        starts_on="2026-05-01",
        ends_on="2026-06-01",
    )
    record = session.get_one(TroupeRecord, uuid.UUID(troupe.id))
    who = maps.viewer(session, session.get_one(User, uuid.UUID(troupe.player.id)), record)
    assert who is not None
    the_map = session.get_one(Map, uuid.UUID(domain.map))

    def on(day: date) -> bool:
        shown = maps.seen(session, replace(who, today=day), the_map)
        return "The Fair" in {a.name for a, _ in shown.areas}

    assert [on(date(2026, m, 1)) for m in (4, 5, 6)] == [False, True, False]
