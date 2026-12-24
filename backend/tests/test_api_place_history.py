"""Who held each location and feeding territory, and each domain claim's border, through
time (#1638; horatio.place_history): what a change records, what an Undo leaves, what
staff add by hand, and who is told of any of it."""

import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, text
from sqlalchemy.orm import Session

from horatio import place_history, troupe_zones
from horatio.models import Character, Map, TroupeMembership
from horatio.models import Troupe as TroupeRecord
from tests.api_helpers import Troupe, new_character, sign_up
from tests.test_api_downtimes import member_character
from tests.test_api_feeding import territory
from tests.test_api_location_quests import ruby
from tests.test_api_maps import SQUARE, drawn, location, made_map, pinned
from tests.test_api_quests import ok, quests_on

WIDER = [[0.1, 0.1], [0.6, 0.1], [0.6, 0.4], [0.1, 0.4]]
WIDEST = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.4], [0.1, 0.4]]


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    found = Troupe(client_for, session)
    record = session.get_one(TroupeRecord, uuid.UUID(found.id))
    record.feeding, record.feeding_territories = "book", True
    session.flush()
    return found


class Clock:
    """The troupe's clock (troupe_zones.now), turned on by the test: noon, so a few
    hours either way stay in the day. It starts today, when things are made."""

    def __init__(self) -> None:
        self.now = datetime.now(UTC).replace(hour=12, minute=0)

    def on(self, days: int = 0, **more: int) -> date:
        self.now += timedelta(days=days, **more)
        return self.now.date()

    @property
    def today(self) -> str:
        return self.now.date().isoformat()


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    found = Clock()
    monkeypatch.setattr(troupe_zones, "now", lambda: found.now)
    return found


def of_location(location_id: str) -> str:
    return f"/locations/{location_id}/holders"


def of_territory(troupe: Troupe, territory_id: str) -> str:
    return f"/troupes/{troupe.id}/feeding-territories/{territory_id}/holders"


def held(troupe: Troupe, url: str) -> list[tuple[str, str | None, str | None]]:
    """Its holders in words with their dates, the latest first."""
    found = ok(troupe.assistant.client.get(url))
    return [(p["words"], p["starts_on"], p["ends_on"]) for p in found]


def control(troupe: Troupe, location_id: str, name: str = "", **body: Any) -> None:
    given = {"control": "named" if name else "none", "controller_name": name, **body}
    ok(troupe.assistant.client.patch(f"/locations/{location_id}", json=given))


def assign(troupe: Troupe, territory_id: str, name: str = "Rose Quarter", **body: Any) -> Any:
    return troupe.assistant.client.put(
        f"/troupes/{troupe.id}/feeding-territories/{territory_id}",
        json={"name": name, "size": "small", **body},
    )


def people(*names: str) -> list[dict[str, Any]]:
    return [{"name": n} for n in names]


# --- what a change records ------------------------------------------------------------------


def test_a_new_controller_ends_the_ones_before(troupe: Troupe, clock: Clock) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    chantry = location(troupe, "The Chantry", control="named", controller_name="The Tremere")
    url = of_location(chantry)
    # Who holds it as it is put on the list may have for a century.
    assert held(troupe, url) == [("The Tremere", None, None)]

    first = clock.on(10).isoformat()
    control(troupe, chantry, control="character", controller_id=agnes, joint_name="Victor")
    second = clock.on(5).isoformat()
    control(troupe, chantry, joint_name="")
    third = clock.on(5).isoformat()
    control(troupe, chantry, "Hester")
    assert held(troupe, url) == [
        ("Hester", third, None),
        ("Agnes and Victor", first, second),
        ("The Tremere", None, first),
    ]
    # Anything else changed about it leaves them be.
    ok(troupe.assistant.client.patch(f"/locations/{chantry}", json={"notes": "Warded"}))
    assert len(held(troupe, url)) == 3


def test_changes_the_day_it_is_added_fill_it_in(troupe: Troupe, clock: Clock) -> None:
    hall = location(troupe, "The Hall", control="named", controller_name="Vitcor")
    control(troupe, hall, "Victor")
    assert held(troupe, of_location(hall)) == [("Victor", None, None)]
    rose = territory(troupe, "Rose Quarter", "small")
    assert held(troupe, of_territory(troupe, rose)) == []
    ok(assign(troupe, rose, holder_kind="rack"))
    assert held(troupe, of_territory(troupe, rose)) == [("the Rack", None, None)]


def test_a_location_that_has_ended_keeps_its_last_holder(troupe: Troupe, clock: Clock) -> None:
    hall = location(troupe, "The Hall", control="named", controller_name="Victor")
    url = of_location(hall)
    began = clock.on(10).isoformat()
    control(troupe, hall, "Hester")
    ended = clock.on(10).isoformat()
    ok(troupe.assistant.client.patch(f"/locations/{hall}", json={"ends_on": ended}))
    kept = ("Victor", None, began)
    # Its own dates say it has ended: who held it last is still on its record.
    assert held(troupe, url) == [("Hester", began, None), kept]
    clock.on(30)
    # A change now corrects who held it last, and none closes it at the location's end.
    control(troupe, hall, "Hester Vane")
    assert held(troupe, url) == [("Hester Vane", began, None), kept]
    control(troupe, hall)
    assert held(troupe, url) == [("Hester Vane", began, ended), kept]
    clock.on(2)
    control(troupe, hall, "Ann")
    assert held(troupe, url) == [("Ann", began, None), kept]
    now = ok(troupe.assistant.client.get(url))[0]
    late = {"starts_on": ended, "ends_on": None, "kind": "people", "people": people("Ann")}
    refused = troupe.assistant.client.put(f"{url}/{now['id']}", json=late)
    assert refused.status_code == 422
    assert f"ended on {ended}" in refused.json()["detail"]


def test_two_changes_in_a_day_leave_the_last(troupe: Troupe, clock: Clock) -> None:
    hall = location(troupe, "The Hall", control="named", controller_name="Victor")
    url = of_location(hall)
    day = clock.on(3).isoformat()
    control(troupe, hall, "Hester")
    control(troupe, hall, "Jacques")
    assert held(troupe, url) == [("Jacques", day, None), ("Victor", None, day)]
    # And nobody, by the end of it.
    control(troupe, hall)
    assert held(troupe, url) == [("Victor", None, day)]


def test_an_undo_leaves_no_false_entry(troupe: Troupe, clock: Clock) -> None:
    hall = location(troupe, "The Hall", control="named", controller_name="Victor")
    url = of_location(hall)
    clock.on(3)
    for changed in ("Hester", ""):
        control(troupe, hall, changed)
        control(troupe, hall, "Victor")
        assert held(troupe, url) == [("Victor", None, None)]

    # Though the day turned between the change and its Undo.
    for changed in ("Hester", ""):
        clock.on(hours=11, minutes=50)
        control(troupe, hall, changed)
        clock.on(minutes=20)
        control(troupe, hall, "Victor")
        assert held(troupe, url) == [("Victor", None, None)]
        clock.on(hours=11, minutes=50)

    # Put back the next day, it is a change: Hester held it for a day.
    lost = clock.today
    control(troupe, hall, "Hester")
    back = clock.on(1).isoformat()
    control(troupe, hall, "Victor")
    assert held(troupe, url) == [
        ("Victor", back, None),
        ("Hester", lost, back),
        ("Victor", None, lost),
    ]


def test_a_quest_and_a_forfeit_are_recorded(troupe: Troupe, clock: Clock) -> None:
    quests_on(troupe, per_cycle=5)
    agnes = member_character(troupe, troupe.player, "Agnes")
    bar = ruby(troupe, agnes)
    url = of_location(bar["id"])
    assert held(troupe, url) == [("Agnes", None, None)]
    day = clock.on(3).isoformat()
    negatives = {"negatives": [{"name": "Insolvent", "level": 2}]}
    ok(troupe.assistant.client.patch(f"/locations/{bar['id']}", json=negatives))
    ok(troupe.assistant.client.post(f"/locations/{bar['id']}/forfeit"))
    assert held(troupe, url) == [("Agnes", None, day)]


def test_a_territorys_holders_through_changes_and_revoking(troupe: Troupe, clock: Clock) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    rose = territory(troupe, "Rose Quarter", "small", holder_kind="clan", holder_clan="Assamite")
    url = of_territory(troupe, rose)
    assert held(troupe, url) == [("the Banu Haqim", None, None)]
    first = clock.on(10).isoformat()
    ok(assign(troupe, rose, holder_kind="character", holder_ids=[agnes]))
    # Its name, or who else may feed there, is no change of holder.
    second = clock.on(10).isoformat()
    ok(assign(troupe, rose, "The Quarter", held_by="The Pack"))
    ok(assign(troupe, rose, "The Quarter", held_by="The Pack", holder_ids=[agnes]))
    expected = [
        ("The Pack", second, None),
        ("Agnes", first, second),
        ("the Banu Haqim", None, first),
    ]
    assert held(troupe, url) == expected

    # Revoked, nobody holds it; an Undo puts it back as if it never was.
    revoked = clock.on(10).isoformat()
    listed = f"/troupes/{troupe.id}/feeding-territories/{rose}"
    assert troupe.assistant.client.delete(listed).status_code == 204
    assert held(troupe, url)[0] == ("The Pack", second, revoked)
    ok(troupe.assistant.client.post(f"{listed}/restore"))
    assert held(troupe, url) == expected
    # Won back later, there is a gap.
    assert troupe.assistant.client.delete(listed).status_code == 204
    won = clock.on(30).isoformat()
    ok(troupe.assistant.client.post(f"{listed}/restore"))
    assert held(troupe, url)[:2] == [("The Pack", won, None), ("The Pack", second, revoked)]


class Claimed:
    """A secret claim on a picture map, and the ways to change and read its borders."""

    def __init__(self, troupe: Troupe, **body: Any) -> None:
        self.troupe = troupe
        self.map = made_map(troupe)["id"]
        claim = {"kind": "claim", "claimant": "sect", "claimant_name": "Sabbat", "public": False}
        [area] = drawn(troupe, self.map, **{**claim, **body})["areas"]
        self.area = str(area["id"])

    @property
    def url(self) -> str:
        return f"/maps/{self.map}/areas/{self.area}/borders"

    def change(self, **body: Any) -> None:
        ok(self.troupe.assistant.client.patch(f"/maps/{self.map}/areas/{self.area}", json=body))

    def borders(self) -> list[tuple[Any, str | None, str | None]]:
        found = ok(self.troupe.assistant.client.get(self.url))
        return [(p["points"], p["starts_on"], p["ends_on"]) for p in found]


def given_again(period: dict[str, Any]) -> dict[str, Any]:
    """A claim's border as the screen gives it back for an Undo."""
    who = period["claimant"]
    return {
        **{k: period[k] for k in ("starts_on", "ends_on", "points", "public")},
        "claimant": who["kind"],
        "claimant_id": who["character_id"],
        "claimant_name": who["name"],
        "claimant_title": who["title"],
        "claimant_sect": who["sect"] or "",
    }


def test_a_claims_borders_are_kept_and_an_undo_leaves_none(troupe: Troupe, clock: Clock) -> None:
    claim = Claimed(troupe)
    claim.change(points=WIDER)
    claim.change(points=SQUARE)
    assert claim.borders() == [(SQUARE, None, None)]
    day = clock.on(5).isoformat()
    # Dragged a point at a time, the day's last border is kept.
    claim.change(points=WIDER)
    claim.change(points=WIDEST)
    moved = [(WIDEST, day, None), (SQUARE, None, day)]
    assert claim.borders() == moved
    claim.change(points=SQUARE)
    assert claim.borders() == [(SQUARE, None, None)]
    claim.change(points=WIDEST)
    # Its other details, and its ending, are no change of border.
    clock.on(5)
    claim.change(name="The Barrens", notes="Quiet")
    claim.change(ends_on=clock.today)
    assert claim.borders() == moved
    # Ended, a point put right is a correction: it holds nothing now.
    clock.on(5)
    claim.change(points=WIDER)
    assert claim.borders() == [(WIDER, day, None), (SQUARE, None, day)]


def test_a_domains_editor_moves_a_border_that_is_kept(troupe: Troupe, clock: Clock) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    claim = Claimed(troupe)
    editor = f"/maps/{claim.map}/areas/{claim.area}/editors/{agnes}"
    ok(troupe.assistant.client.put(editor, json={"level": "borders"}))
    day = clock.on(5).isoformat()
    moved = troupe.player.client.patch(
        f"/maps/{claim.map}/areas/{claim.area}", json={"points": WIDER}
    )
    assert "borders" not in ok(moved)["areas"][0]
    assert claim.borders() == [(WIDER, day, None), (SQUARE, None, day)]


def test_a_claim_rubbed_out_and_undone_has_its_borders_again(troupe: Troupe, clock: Clock) -> None:
    claim = Claimed(troupe)
    day = clock.on(5).isoformat()
    claim.change(points=WIDER)
    kept = [given_again(p) for p in ok(troupe.assistant.client.get(claim.url))]
    area = f"/maps/{claim.map}/areas/{claim.area}"
    assert ok(troupe.assistant.client.delete(area))["areas"] == []
    again = {"kind": "claim", "claimant": "sect", "claimant_name": "Sabbat", "public": False}
    [back] = drawn(troupe, claim.map, **again, points=WIDER, borders=kept)["areas"]
    claim.area = back["id"]
    assert claim.borders() == [(WIDER, day, None), (SQUARE, None, day)]


def test_a_holder_renamed_or_deleted_is_still_named(
    troupe: Troupe, clock: Clock, session: Session
) -> None:
    made = ok(
        troupe.storyteller.client.post(f"/troupes/{troupe.id}/npcs", json={"name": "Jacques"}), 201
    )
    jacques = made["id"]
    docks = location(troupe, "The Docks", control="character", controller_id=jacques)
    club = location(troupe, "The Club", control="character", controller_id=jacques)
    rose = territory(troupe, "Rose Quarter", "small", jacques, holder_kind="character")
    day = clock.on(5).isoformat()
    control(troupe, club, "Hester")
    session.get_one(Character, uuid.UUID(jacques)).name = "Old Jacques"
    session.flush()
    past = [("Hester", day, None), ("Old Jacques", None, day)]
    assert held(troupe, of_location(club)) == past

    clock.on(5)
    assert troupe.storyteller.client.delete(f"/characters/{jacques}").status_code == 204
    session.expire_all()
    assert held(troupe, of_location(club)) == past
    assert held(troupe, of_territory(troupe, rose)) == [("Old Jacques", None, None)]
    # Held by its name alone now, it is held by the same person.
    ok(troupe.assistant.client.patch(f"/locations/{docks}", json={"notes": "Quiet"}))
    assert held(troupe, of_location(docks)) == [("Old Jacques", None, None)]


# --- by hand --------------------------------------------------------------------------------


def test_staff_add_correct_and_take_out_older_holders(troupe: Troupe, clock: Clock) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    chantry = location(troupe, "The Chantry", control="named", controller_name="Hester")
    url = of_location(chantry)
    staff = troupe.assistant.client
    tremere = {"starts_on": "1987-01-01", "ends_on": "2004-06-01", "people": people("the Tremere")}
    [_, added] = ok(staff.post(url, json=tremere), 201)
    # One with no start known, before it; and a gap between two.
    ok(staff.post(url, json={"ends_on": "1980-01-01", "people": people("Mithras")}), 201)
    assert held(troupe, url) == [
        ("Hester", None, None),
        ("the Tremere", "1987-01-01", "2004-06-01"),
        ("Mithras", None, "1980-01-01"),
    ]

    # No two share a day.
    for starts_on, ends_on in (
        ("2004-05-31", "2005-01-01"),
        ("1986-01-01", "1987-01-02"),
        (None, "1990-01-01"),
        ("1970-01-01", "2010-01-01"),
        ("1987-01-01", "2004-06-01"),
        ("1970-01-01", "1980-01-01"),
    ):
        clash = {"starts_on": starts_on, "ends_on": ends_on, "people": people("Victor")}
        refused = staff.post(url, json=clash)
        assert refused.status_code == 409, (clash, refused.text)
        assert "overlaps another period" in refused.json()["detail"]
    for wrong in (
        {"starts_on": "2005-01-01", "ends_on": "2005-01-01", "people": people("Victor")},
        {"starts_on": "2005-01-01", "people": people("Victor")},
        {"ends_on": clock.on(1).isoformat(), "people": []},
        {"ends_on": "2050-01-01", "people": people("Victor")},
        {"ends_on": "2005-01-01", "people": people("A", "B", "C")},
        {"ends_on": "2005-01-01", "kind": "rack"},
    ):
        assert staff.post(url, json=wrong).status_code == 422, wrong

    # Corrected: a character of the troupe held it, to the day Hester took it.
    corrected = {"starts_on": "1987-01-01", "ends_on": "2005-01-01", "people": [{"id": agnes}]}
    ok(staff.put(f"{url}/{added['id']}", json=corrected))
    now = ok(staff.get(url))[0]
    assert staff.put(f"{url}/{now['id']}", json={"starts_on": "2004-01-01"}).status_code == 409
    ok(staff.put(f"{url}/{now['id']}", json={"starts_on": "2005-01-01"}))
    assert held(troupe, url)[:2] == [
        ("Hester", "2005-01-01", None),
        ("Agnes", "1987-01-01", "2005-01-01"),
    ]
    assert staff.delete(f"{url}/{now['id']}").status_code == 409
    ok(staff.delete(f"{url}/{added['id']}"))
    assert [h[0] for h in held(troupe, url)] == ["Hester", "Mithras"]
    assert staff.delete(f"{url}/{added['id']}").status_code == 404
    other = location(troupe, "The Hall")
    assert staff.delete(f"{of_location(other)}/{now['id']}").status_code == 404

    log = [e["message"] for e in ok(troupe.lead.client.get(f"/locations/{chantry}"))["log"]]
    assert any("added the Tremere, 1987-01-01 to 2004-06-01" in m for m in log), log


def test_a_holder_added_is_the_troupes_character_or_a_name(
    troupe: Troupe, clock: Clock, session: Session
) -> None:
    hall = location(troupe, "The Hall")
    url = of_location(hall)
    staff = troupe.assistant.client
    stranger = new_character(troupe, troupe.stranger, "Nobody's")
    refused = staff.post(url, json={"ends_on": "2000-01-01", "people": [{"id": stranger}]})
    assert refused.status_code == 422
    # One who left the troupe held it once, all the same.
    session.add(
        TroupeMembership(
            troupe_id=uuid.UUID(troupe.id),
            character_id=uuid.UUID(stranger),
            left_at=clock.now + timedelta(days=1),
        )
    )
    session.flush()
    ok(staff.post(url, json={"ends_on": "2000-01-01", "people": [{"id": stranger}]}), 201)
    # Taken out and put back by an Undo, one deleted since is a name.
    gone = {"id": str(uuid.uuid4()), "name": "Old Jacques"}
    body = {"starts_on": "2000-01-01", "ends_on": "2001-01-01", "people": [gone]}
    assert ok(staff.post(url, json=body), 201)[0]["people"] == [{"id": None, "name": "Old Jacques"}]


def test_a_territorys_older_holders_are_a_clan_the_rack_or_people(
    troupe: Troupe, clock: Clock
) -> None:
    rose = territory(troupe, "Rose Quarter", "small")
    url = of_territory(troupe, rose)
    staff = troupe.assistant.client
    clan = {"ends_on": "2000-01-01", "kind": "clan"}
    assert staff.post(url, json={**clan, "clan": "Nobody"}).status_code == 422
    ok(staff.post(url, json={**clan, "clan": "Toreador"}), 201)
    ok(staff.post(url, json={"ends_on": "2010-01-01", "kind": "rack"}), 201)
    ok(staff.post(url, json={"ends_on": "2020-01-01", "people": people("The Pack")}), 201)
    assert [h[0] for h in held(troupe, url)] == ["The Pack", "the Rack", "the Toreador"]


def test_staff_add_a_claims_older_border(troupe: Troupe, clock: Clock) -> None:
    claim = Claimed(troupe, starts_on="1990-01-01")
    staff = troupe.assistant.client
    old = {"ends_on": "2000-01-01", "points": WIDER}
    [_, added] = ok(staff.post(claim.url, json=old), 201)
    assert claim.borders() == [(SQUARE, None, None), (WIDER, None, "2000-01-01")]
    ok(staff.put(f"{claim.url}/{added['id']}", json={"ends_on": "1995-01-01"}))
    assert claim.borders()[1] == (WIDER, None, "1995-01-01")
    # Before the claim began it had none; and a border is a shape on the map.
    assert staff.post(claim.url, json={**old, "ends_on": "1989-01-01"}).status_code == 422
    assert staff.post(claim.url, json={"ends_on": "1994-01-01"}).status_code == 422
    flat = {"ends_on": "1994-01-01", "points": SQUARE[:2]}
    assert staff.post(claim.url, json=flat).status_code == 422
    ok(staff.delete(f"{claim.url}/{added['id']}"))
    assert claim.borders() == [(SQUARE, None, None)]


# --- on any date ----------------------------------------------------------------------------


def test_a_whole_map_answers_for_any_date_in_two_queries(
    troupe: Troupe, clock: Clock, session: Session
) -> None:
    claim = Claimed(troupe)
    staff = troupe.assistant.client
    places = [
        location(troupe, f"Hall {n}", control="named", controller_name=f"Holder {n}")
        for n in range(4)
    ]
    for place in places:
        pinned(troupe, claim.map, location_id=place)
    elsewhere = location(troupe, "Elsewhere", control="named", controller_name="Nobody asked")
    rose = territory(troupe, "Rose Quarter", "small", holder_kind="clan", holder_clan="Toreador")
    drawn(troupe, claim.map, kind="territory", territory_id=rose)
    for ends_on, starts_on in (("2004-01-01", "1987-01-01"), ("2010-01-01", "2006-01-01")):
        body = {"starts_on": starts_on, "ends_on": ends_on}
        url = of_location(places[0])
        ok(staff.post(url, json={**body, "people": people(f"Held to {ends_on}")}), 201)
    ok(staff.post(claim.url, json={"ends_on": "2000-01-01", "points": WIDER}), 201)
    ok(staff.post(of_territory(troupe, rose), json={"ends_on": "2000-01-01", "kind": "rack"}), 201)

    the_map = session.get_one(Map, uuid.UUID(claim.map))
    asked: list[str] = []
    connection = session.connection()

    def counted(*args: Any) -> None:
        asked.append(args[2])

    event.listen(connection, "before_cursor_execute", counted)
    try:
        history = place_history.of_map(session, the_map)
        days = {year: history.on(date(year, 1, 1)) for year in range(1980, 2027)}
    finally:
        event.remove(connection, "before_cursor_execute", counted)
    assert len(asked) <= 2, asked

    def who(year: int, thing: str) -> str | None:
        found = days[year].get(uuid.UUID(thing))
        record = session.get_one(TroupeRecord, uuid.UUID(troupe.id))
        return place_history.words(record, found.state) if found else None

    # A start is the first day, an end the first day after.
    assert [who(y, places[0]) for y in (1986, 1987, 2003, 2004, 2006, 2010, 2026)] == [
        None,
        "Held to 2004-01-01",
        "Held to 2004-01-01",
        None,
        "Held to 2010-01-01",
        "Holder 0",
        "Holder 0",
    ]
    assert who(1980, places[1]) == "Holder 1"
    assert (who(1999, rose), who(2000, rose)) == ("the Rack", "the Toreador")
    area = uuid.UUID(claim.area)
    assert [days[y][area].state.points for y in (1999, 2000)] == [WIDER, SQUARE]
    assert uuid.UUID(elsewhere) not in history.periods


# --- who sees it ----------------------------------------------------------------------------


def test_only_running_staff_are_told_of_any_of_it(troupe: Troupe, clock: Clock) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    other = sign_up(troupe.client_for, "otherplayer")
    member_character(troupe, other, "Bella")
    claim = Claimed(troupe, name="The Barrens")
    # Agnes's player edits the claim's border, and controls the location now.
    editor = f"/maps/{claim.map}/areas/{claim.area}/editors/{agnes}"
    ok(troupe.assistant.client.put(editor, json={"level": "borders"}))
    hall = location(
        troupe, "The Hall", control="named", controller_name="Zacharias", elysium_since=1990
    )
    pinned(troupe, claim.map, location_id=hall)
    rose = territory(troupe, "Rose Quarter", "small", held_by="Yolanda")
    drawn(troupe, claim.map, kind="territory", territory_id=rose)
    clock.on(5)
    control(troupe, hall, control="character", controller_id=agnes)
    ok(assign(troupe, rose, holder_kind="rack"))
    claim.change(points=WIDEST)

    urls = [of_location(hall), of_territory(troupe, rose), claim.url]
    for person in (troupe.lead, troupe.storyteller, troupe.assistant, troupe.custodian):
        for url in urls:
            assert len(ok(person.client.get(url))) == 2
    for person in (troupe.narrator, troupe.player, other, troupe.stranger):
        for url in urls:
            refused = person.client.get(url)
            assert refused.status_code in (403, 404), (person.handle, url)
            assert "Zacharias" not in refused.text and "Yolanda" not in refused.text
    # Nor does anything they do read say more than it did.
    for person in (troupe.narrator, troupe.player, other):
        for url in (
            f"/maps/{claim.map}",
            f"/troupes/{troupe.id}/feeding-territories",
            f"/characters/{agnes}/held-locations",
        ):
            seen = person.client.get(url).text
            assert "Zacharias" not in seen and "Yolanda" not in seen
    # The editor reads the border as it is now, and nothing of the one before.
    assert ok(troupe.player.client.get(f"/maps/{claim.map}"))["areas"][0]["points"] == WIDEST
    assert "The Barrens" not in other.client.get(f"/maps/{claim.map}").text


def test_a_players_delete_dialog_doesnt_name_places_held_once(
    troupe: Troupe, clock: Clock, session: Session
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    hall = location(troupe, "The Hall", control="character", controller_id=agnes)
    clock.on(5)
    control(troupe, hall, "Hester")
    said = ok(troupe.player.client.get(f"/characters/{agnes}/deletion/preview"))
    assert "The Hall" not in str(said) and "location" not in str(said).lower()


# --- from before ----------------------------------------------------------------------------


def test_what_was_recorded_before_is_each_ones_first_period(
    engine: Engine, alembic_config: Config
) -> None:
    command.downgrade(alembic_config, "0358")
    ids = {n: uuid.uuid4() for n in ("user", "troupe", "kit", "map")}
    try:
        with engine.begin() as connection:

            def insert(sql: str, **more: Any) -> None:
                connection.execute(text(sql), {**ids, **more})

            insert(
                "insert into users (id, email, display_name, handle)"
                " values (:user, 'mig@example.com', 'Mig', 'mig')"
            )
            insert("insert into troupes (id, name, lead_user_id) values (:troupe, 'Court', :user)")
            insert(
                "insert into characters (id, player_id, splat, name, home_troupe_id)"
                " values (:kit, :user, 'vampire', 'Kit', :troupe)"
            )
            place = (
                "insert into locations (troupe_id, name, kind, rating, control, controller_id,"
                " controller_name, joint_id, joint_name) values (:troupe, :name, 'standard', 1,"
                " :control, :by, :called, :joint, :shared)"
            )
            nobody = {"by": None, "called": "", "joint": None, "shared": ""}
            insert(place, **{**nobody, "name": "Empty", "control": "none"})
            insert(place, **{**nobody, "name": "Never", "control": "uncontrollable"})
            by_kit = {**nobody, "by": ids["kit"], "shared": "Ann"}
            insert(place, **{**by_kit, "name": "Kit's", "control": "character"})
            named = {**nobody, "called": "Victor", "joint": ids["kit"]}
            insert(place, **{**named, "name": "Victor's", "control": "named"})
            ground = (
                "insert into feeding_territories (troupe_id, name, holder_kind, holder_clan,"
                " held_by, holder_ids, archived_at) values (:troupe, :name, :kind, :clan, :by,"
                " cast(:held as jsonb), :gone)"
            )
            none = {"clan": "", "by": "", "held": "[]", "gone": None}
            kit = f'["{ids["kit"]}"]'
            insert(ground, **{**none, "name": "Unheld", "kind": "unassigned"})
            insert(ground, **{**none, "name": "Clan", "kind": "clan", "clan": "Toreador"})
            insert(ground, **{**none, "name": "Rack", "kind": "rack"})
            insert(ground, **{**none, "name": "Personal", "kind": "character", "held": kit})
            pack = {"kind": "named", "by": "The Pack", "held": kit}
            insert(ground, **{**none, "name": "Words", **pack})
            chosen = {"kind": "named", "held": f'["{uuid.uuid4()}", "{ids["kit"]}"]'}
            insert(ground, **{**none, "name": "Chosen", **chosen})
            gone = {"kind": "rack", "gone": datetime.now(UTC)}
            insert(ground, **{**none, "name": "Revoked", **gone})
            insert(
                "insert into maps (id, troupe_id, name, kind) values (:map, :troupe, 'M', 'image')"
            )
            insert(
                "insert into map_areas (map_id, kind, claimant, points) values"
                " (:map, 'claim', 'unclaimed', '[[0, 0], [1, 0], [1, 1]]')"
            )
            insert(
                "insert into map_areas (map_id, kind, name, points) values"
                " (:map, 'district', 'Old Town', '[[0, 0], [1, 0], [1, 1]]')"
            )
        command.upgrade(alembic_config, "head")
        with engine.connect() as connection:
            found = connection.execute(
                text(
                    "select coalesce(l.name, t.name, a.kind), p.kind, p.clan, p.people, p.points"
                    " from place_periods p left join locations l on l.id = p.location_id"
                    " left join feeding_territories t on t.id = p.territory_id"
                    " left join map_areas a on a.id = p.area_id"
                    " where p.starts_on is null and p.ends_on is null and p.recorded_at is null"
                )
            ).all()
        kit_is = {"id": str(ids["kit"]), "name": "Kit"}
        assert {row[0]: tuple(row[1:]) for row in found} == {
            "Kit's": ("people", "", [kit_is, {"id": None, "name": "Ann"}], None),
            "Victor's": ("people", "", [{"id": None, "name": "Victor"}, kit_is], None),
            "Clan": ("clan", "Toreador", [], None),
            "Rack": ("rack", "", [], None),
            "Personal": ("people", "", [kit_is], None),
            "Words": ("people", "", [{"id": None, "name": "The Pack"}], None),
            "Chosen": ("people", "", [kit_is], None),
            "claim": ("border", "", [], [[0, 0], [1, 0], [1, 1]]),
        }
    finally:
        command.upgrade(alembic_config, "head")
        with engine.begin() as connection:
            for sql in (
                "delete from maps where id = :map",
                "delete from locations where troupe_id = :troupe",
                "delete from feeding_territories where troupe_id = :troupe",
                "delete from characters where id = :kit",
                "delete from troupes where id = :troupe",
                "delete from users where id = :user",
            ):
                connection.execute(text(sql), ids)
