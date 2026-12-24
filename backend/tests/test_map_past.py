"""A troupe's map through time (#1640; horatio.map_past): what was on it on each day before
today, who is sent which of it, the troupe's switch for its players, and the claimants and
the secrecy a claim keeps through time."""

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

from horatio.models import FeedingTerritory, ScheduledGame
from horatio.models import Troupe as TroupeRecord
from tests import test_api_place_history
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_downtimes import member_character
from tests.test_api_feeding import territory
from tests.test_api_location_pictures import described
from tests.test_api_maps import SQUARE, drawn, location, made_map, pinned, with_haven
from tests.test_api_place_history import (
    WIDER,
    Claimed,
    Clock,
    assign,
    given_again,
    of_location,
    of_territory,
)
from tests.test_api_posts import News
from tests.test_api_quests import ok

clock = test_api_place_history.clock

SECT = {"kind": "claim", "claimant": "sect", "claimant_name": "Camarilla"}


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    found = Troupe(client_for, session)
    record = session.get_one(TroupeRecord, uuid.UUID(found.id))
    record.feeding, record.feeding_territories = "book", True
    session.flush()
    return found


def let_players(troupe: Troupe, on: bool = True) -> None:
    ok(troupe.storyteller.client.patch(f"/troupes/{troupe.id}", json={"map_past": on}))


def past(person: Person, map_id: str) -> dict[str, Any]:
    return ok(person.client.get(f"/maps/{map_id}/past"))


def on(found: dict[str, Any], day: str) -> dict[str, dict[str, Any]]:
    """Everything there on the day, by name, as the screen picks it out."""
    there: dict[str, dict[str, Any]] = {}
    for spans, what in (("areas", "area"), ("pins", "pin"), ("stories", "story")):
        for s in found[spans]:
            if (s["since"] or "") <= day and (s["until"] is None or day < s["until"]):
                thing = s[what]
                name = thing["title"] if what == "story" else thing["name"]
                assert name not in there, "shown twice"
                there[name] = thing
    return there


class City:
    """A map with one of everything through time, and two players at home in the troupe."""

    def __init__(self, troupe: Troupe) -> None:
        self.troupe = troupe
        self.other = sign_up(troupe.client_for, "otherplayer")
        self.agnes = member_character(troupe, troupe.player, "Agnes")
        self.bella = member_character(troupe, self.other, "Bella")
        self.map = made_map(troupe)["id"]
        self.dated_areas()
        self.dated_pins()
        self.held_ground()

    def dated_areas(self) -> None:
        def area(**body: Any) -> None:
            drawn(self.troupe, self.map, **body)

        area(kind="district", name="Old Town")
        area(kind="district", name="Shanty town", starts_on="1950-01-01", ends_on="1960-01-01")
        area(**SECT, name="Prince's domain", starts_on="1991-05-01")
        area(**SECT, name="Old claim", starts_on="1970-01-01", ends_on="1980-01-01")
        area(**SECT, name="Secret claim", starts_on="1920-01-01", public=False)
        gone = {"starts_on": "1930-01-01", "ends_on": "1980-01-01", "public": False}
        area(**SECT, name="Old secret claim", **gone)
        area(**SECT, name="Coming claim", starts_on=self.day(30))
        area(**SECT, name="Ending claim", starts_on="2000-01-01", ends_on=self.day(30))

    def dated_pins(self) -> None:
        troupe = self.troupe

        def pin(name: str, **body: Any) -> str:
            made = location(troupe, name, **body)
            pinned(troupe, self.map, location_id=made)
            return made

        self.museum = pin("The Museum", elysium_since=1990)
        self.theatre = pin("The Theatre", elysium_since=1975, ends_on="1985-01-01")
        self.cellar = pin("The Cellar", ends_on="1985-01-01")
        self.club = pin("The Club", control="named", controller_name="Zacharias")
        self.docks = pin("The Docks", control="character", controller_id=self.agnes)
        self.venue = pin("The Warehouse")
        self.haven = with_haven(troupe, self.agnes)
        self.others_haven = with_haven(troupe, self.bella)
        for each in (self.haven, self.others_haven):
            pinned(troupe, self.map, location_id=each)
        end = datetime.now(UTC) + timedelta(hours=30)
        troupe.session.add(
            ScheduledGame(
                troupe_id=uuid.UUID(troupe.id),
                starts_at=end - timedelta(hours=5),
                ends_at=end,
                location_id=uuid.UUID(self.venue),
            )
        )
        troupe.session.flush()
        old = {"starts_on": "1960-01-01", "ends_on": "1985-01-01"}
        pinned(troupe, self.map, label="The Lighthouse", public=True, **old)
        pinned(troupe, self.map, label="The Secret Lair", notes="Staff only", **old)
        dug = {"starts_on": "1910-01-01", "notes": "Staff only"}
        pinned(troupe, self.map, label="The Secret Tunnel", **dug)
        burns = {"ends_on": self.day(400), "fade_days": 30}
        pinned(troupe, self.map, label="The Doomed Mill", public=True, **burns)

    def held_ground(self) -> None:
        self.rose = territory(self.troupe, "Rose Quarter", "large", holder_kind="rack")
        drawn(self.troupe, self.map, kind="territory", territory_id=self.rose)
        tremere = {"starts_on": "1987-01-01", "ends_on": "2004-01-01", "kind": "clan"}
        staff = self.troupe.assistant.client
        ok(
            staff.post(of_territory(self.troupe, self.rose), json={**tremere, "clan": "Tremere"}),
            201,
        )

    def day(self, days: int) -> str:
        return (datetime.now(UTC).date() + timedelta(days=days)).isoformat()

    @property
    def yesterday(self) -> str:
        return self.day(-1)


@pytest.fixture
def city(troupe: Troupe) -> City:
    return City(troupe)


THROUGHOUT = {"Old Town", "Rose Quarter", "The Doomed Mill"}


# --- the switch -------------------------------------------------------------------------


def test_players_are_refused_the_past_until_the_troupe_lets_them(city: City) -> None:
    troupe = city.troupe
    url = f"/maps/{city.map}/past"
    grant = f"/maps/{city.map}/areas/{area_id(troupe, city.map, 'Secret claim')}/editors"
    ok(troupe.assistant.client.put(f"{grant}/{city.agnes}", json={"level": "borders"}))
    players = (troupe.player, city.other, troupe.narrator)
    for person in players:
        refused = person.client.get(url)
        assert refused.status_code == 403
        assert refused.json() == {
            "detail": "This troupe doesn't let its players look back through its maps."
        }
        assert ok(person.client.get(f"/maps/{city.map}"))["looks_back"] is False
        # Staff who look as they do get no more.
        assert troupe.assistant.client.get(as_url(city, person)).status_code == 403
        seen = ok(troupe.assistant.client.get(f"/maps/{city.map}/as/{person.id}"))
        assert seen["looks_back"] is False
    # What a player asks for by any other name isn't there to have.
    today = ok(troupe.player.client.get(f"/maps/{city.map}"))
    assert ok(troupe.player.client.get(f"/maps/{city.map}?on=1975-01-01")) == today
    for person in (troupe.lead, troupe.storyteller, troupe.assistant, troupe.custodian):
        assert past(person, city.map)["earliest"] == "1910-01-01"
        assert ok(person.client.get(f"/maps/{city.map}"))["looks_back"] is True

    let_players(troupe)
    for person in players:
        assert ok(person.client.get(f"/maps/{city.map}"))["looks_back"] is True
        own = past(person, city.map)
        assert ok(troupe.assistant.client.get(as_url(city, person))) == own
    # No one outside the troupe, and only its staff look as another does.
    assert troupe.stranger.client.get(url).status_code == 404
    assert city.other.client.get(as_url(city, troupe.player)).status_code == 403
    assert troupe.assistant.client.get(as_url(city, troupe.stranger)).status_code == 404

    let_players(troupe, False)
    assert troupe.player.client.get(url).status_code == 403
    log = ok(troupe.lead.client.get(f"/troupes/{troupe.id}/log"))
    said = [e["message"] for e in log if "looking back" in e["message"]]
    assert [m.rsplit(" for ")[-1] for m in said] == ["staff only.", "players and staff."]


def as_url(city: City, person: Person) -> str:
    return f"/maps/{city.map}/as/{person.id}/past"


def area_id(troupe: Troupe, map_id: str, name: str) -> str:
    seen = ok(troupe.assistant.client.get(f"/maps/{map_id}"))
    return str(next(a["id"] for a in seen["areas"] if a["name"] == name))


# --- who sees what ----------------------------------------------------------------------


def test_staff_see_what_was_there_on_any_day(city: City) -> None:
    found = past(city.troupe.assistant, city.map)
    places = {"The Museum", "The Club", "The Docks", "The Warehouse", "Agnes's Haven"}
    always = THROUGHOUT | places | {"Bella's Haven", "The Secret Tunnel"}
    then = on(found, "1975-06-01")
    ended = {"The Theatre", "The Cellar", "The Lighthouse", "The Secret Lair"}
    assert set(then) == always | ended | {"Old claim", "Secret claim", "Old secret claim"}
    assert (then["Secret claim"]["public"], then["Old claim"]["public"]) == (False, True)
    assert then["The Secret Lair"]["notes"] == "Staff only"
    # An Elysium since that year, and before it a location as any.
    assert (then["The Theatre"]["layer"], then["The Museum"]["layer"]) == ("elysiums", "locations")
    now = on(found, city.yesterday)
    assert set(now) == always | {"Secret claim", "Prince's domain", "Ending claim"}
    assert now["The Museum"]["layer"] == "elysiums"
    # Neither today nor anything planned is here, for staff either.
    assert found["today"] == city.day(0)
    assert "Coming claim" not in str(found)


def test_players_see_only_what_was_public_then_and_is_now(city: City) -> None:
    troupe = city.troupe
    let_players(troupe)
    # Everyone sees what the whole troupe could; and each their own places, as today.
    for person, own in (
        (troupe.narrator, set[str]()),
        (city.other, {"Bella's Haven"}),
        (troupe.player, {"Agnes's Haven", "The Docks"}),
    ):
        found = past(person, city.map)
        always = THROUGHOUT | own
        assert set(on(found, "1955-01-01")) == always | {"Shanty town"}
        assert set(on(found, "1974-12-31")) == always | {"Old claim", "The Lighthouse"}
        there = always | {"Old claim", "The Lighthouse", "The Theatre"}
        assert set(on(found, "1975-06-01")) == there
        assert set(on(found, "1986-01-01")) == always
        now = always | {"The Museum", "Prince's domain", "Ending claim"}
        assert set(on(found, city.yesterday)) == now
        told = str(found)
        # On no day at all: what is secret, staff's, someone else's or to come; and who
        # controlled a location.
        for hidden in (
            "Secret",
            "Staff only",
            "Cellar",
            "Club",
            "Zacharias",
            "Warehouse",
            "Coming",
        ):
            assert hidden not in told, (person.handle, hidden)
        for name in ("Agnes", "Bella"):
            assert (name in told) == (f"{name}'s Haven" in own)
        for s in found["pins"]:
            pin = s["pin"]
            assert not (pin["mine"] or pin["venue"] or pin["movable"] or pin["placed_from"])


def test_the_range_starts_where_the_viewer_may_know_of_something(city: City) -> None:
    troupe = city.troupe
    let_players(troupe)
    # Staff know of a tunnel dug in 1910 and a claim of 1920; players, of a district.
    assert past(troupe.assistant, city.map)["earliest"] == "1910-01-01"
    found = past(troupe.player, city.map)
    assert found["earliest"] == "1950-01-01"
    spans = [*found["areas"], *found["pins"], *found["stories"]]
    days = [day for s in spans for day in (s["since"], s["until"])]
    hidden = {"1910-01-01", "1920-01-01", "1930-01-01", city.day(30), city.day(400)}
    assert not hidden & set(days)


def test_a_map_with_no_dates_has_no_past(troupe: Troupe) -> None:
    let_players(troupe)
    member_character(troupe, troupe.player, "Agnes")
    the_map = made_map(troupe)["id"]
    drawn(troupe, the_map, kind="district", name="Old Town")
    drawn(troupe, the_map, **SECT, name="Secret claim", public=False, starts_on="1920-01-01")
    assert past(troupe.player, the_map)["earliest"] is None
    assert past(troupe.assistant, the_map)["earliest"] == "1920-01-01"
    # What ended with no start known goes back to the day before it did.
    pinned(troupe, the_map, label="The Mill", public=True, ends_on="1985-01-01")
    assert past(troupe.player, the_map)["earliest"] == "1984-12-31"


def test_an_end_to_come_is_no_players_to_know(city: City) -> None:
    troupe = city.troupe
    let_players(troupe)
    mill = on(past(troupe.player, city.map), "1990-01-01")["The Doomed Mill"]
    assert (mill["ends_on"], mill["fade_days"], mill["faded"]) == (None, None, 0)
    staff = on(past(troupe.assistant, city.map), "1990-01-01")["The Doomed Mill"]
    assert (staff["ends_on"], staff["fade_days"]) == (city.day(400), 30)
    # Fading already, everyone sees that it is, and when it goes; and one gone, that it went.
    body = {"label": "The Old Mill", "public": True, "ends_on": city.day(5), "fade_days": 30}
    pinned(troupe, city.map, **body)
    found = past(troupe.player, city.map)
    [fading] = [s for s in found["pins"] if s["pin"]["name"] == "The Old Mill"]
    assert (fading["fades_from"], fading["pin"]["ends_on"]) == (city.day(-25), city.day(5))
    assert on(found, "1975-06-01")["The Lighthouse"]["ends_on"] == "1985-01-01"


def test_a_domains_editor_is_a_player_of_its_past(city: City) -> None:
    troupe = city.troupe
    let_players(troupe)
    secret = area_id(troupe, city.map, "Secret claim")
    grant = f"/maps/{city.map}/areas/{secret}/editors/{city.agnes}"
    ok(troupe.assistant.client.put(grant, json={"level": "borders"}))
    today = ok(troupe.player.client.get(f"/maps/{city.map}"))
    assert "Secret claim" in {a["name"] for a in today["areas"]}
    found = past(troupe.player, city.map)
    assert "Secret claim" not in str(found) and secret not in str(found)


def test_claims_hidden_on_a_map_are_hidden_in_its_past(city: City) -> None:
    troupe = city.troupe
    let_players(troupe)
    ok(troupe.assistant.client.patch(f"/maps/{city.map}", json={"claims_shown": False}))
    assert not [s for s in past(troupe.player, city.map)["areas"] if s["area"]["kind"] == "claim"]
    assert "Old claim" in on(past(troupe.assistant, city.map), "1975-06-01")


def test_what_is_only_known_of_today_is_left_out(city: City, session: Session) -> None:
    """A place's description and picture, a territory's size and who may feed there."""
    troupe = city.troupe
    let_players(troupe)
    ok(
        troupe.assistant.client.patch(
            f"/locations/{city.theatre}",
            json={"description": "Burnt by Zacharias", "details_shown": True},
        )
    )
    for person in (troupe.player, troupe.assistant):
        found = past(person, city.map)
        assert "Burnt" not in str(found)
        rose = on(found, "1990-01-01")["Rose Quarter"]
        assert rose["territory"] is None
        assert "large" not in str(rose)


# --- who held what ----------------------------------------------------------------------


def test_a_territory_is_in_its_holders_colour_of_the_time(city: City) -> None:
    troupe = city.troupe
    let_players(troupe)
    for person in (troupe.player, troupe.assistant):
        found = past(person, city.map)

        def holder(day: str, found: dict[str, Any] = found) -> dict[str, Any] | None:
            return on(found, day)["Rose Quarter"]["holder"]

        # Nobody is known to have held it before, which isn't to say nobody did.
        assert holder("1986-12-31") is None
        tremere = holder("1987-01-01")
        assert tremere is not None
        assert (tremere["words"], tremere["clan"]) == ("the Tremere", "Tremere")
        assert tremere["colour"]
        rack = holder("2004-01-01")
        assert rack is not None and rack["kind"] == "rack"


def test_a_personal_domain_and_a_pack_are_named_as_today(
    troupe: Troupe, clock: Clock, session: Session
) -> None:
    let_players(troupe)
    agnes = member_character(troupe, troupe.player, "Agnes")
    the_map = made_map(troupe)["id"]
    rose = territory(troupe, "Rose Quarter", "small", holder_kind="character", holder_ids=[agnes])
    drawn(troupe, the_map, kind="territory", territory_id=rose)
    first = clock.today
    second = clock.on(10).isoformat()
    ok(assign(troupe, rose, held_by="The Pack"))
    revoked = clock.on(10).isoformat()
    ok_empty = troupe.assistant.client.delete(f"/troupes/{troupe.id}/feeding-territories/{rose}")
    assert ok_empty.status_code == 204
    archived = session.get_one(FeedingTerritory, uuid.UUID(rose))
    archived.archived_at = clock.now
    session.flush()
    clock.on(10)
    found = past(troupe.player, the_map)
    then = on(found, first)["Rose Quarter"]["holder"]
    assert (then["kind"], then["character_id"], then["words"]) == ("character", agnes, "Agnes")
    then = on(found, second)["Rose Quarter"]["holder"]
    assert (then["kind"], then["held_by"]) == ("named", "The Pack")
    # Off the list, it is on no one's map from that day; and has no record there to open.
    assert on(found, revoked) == on(past(troupe.assistant, the_map), revoked) == {}
    assert on(found, first)["Rose Quarter"]["territory_id"] is None


def test_a_territory_says_its_domain_only_to_who_sees_the_claim_then(
    troupe: Troupe, clock: Clock
) -> None:
    let_players(troupe)
    member_character(troupe, troupe.player, "Agnes")
    claim = Claimed(troupe, name="The Barony", points=WIDER)
    rose = territory(troupe, "Rose Quarter", "small")
    drawn(troupe, claim.map, kind="territory", territory_id=rose, domain_id=claim.area)
    secret = clock.today
    proclaimed = clock.on(10).isoformat()
    claim.change(public=True)
    clock.on(10)
    for person, before in ((troupe.player, None), (troupe.assistant, claim.area)):
        found = past(person, claim.map)
        assert on(found, secret)["Rose Quarter"]["domain_id"] == before
        assert on(found, proclaimed)["Rose Quarter"]["domain_id"] == claim.area
    # Secret again, it was never there; nor does anything tell a player when it changed.
    claim.change(public=False)
    found = past(troupe.player, claim.map)
    assert claim.area not in str(found) and found["earliest"] is None


# --- a claim's claimants ----------------------------------------------------------------


def claims(found: dict[str, Any]) -> list[tuple[Any, ...]]:
    return [
        (s["area"]["claimant"]["name"], s["area"]["public"], s["since"], s["until"])
        for s in found["areas"]
        if s["area"]["kind"] == "claim"
    ]


def test_a_change_of_claimant_or_of_secrecy_starts_a_period(troupe: Troupe, clock: Clock) -> None:
    let_players(troupe)
    agnes = member_character(troupe, troupe.player, "Agnes")
    claim = Claimed(troupe)
    first = clock.on(10).isoformat()
    claim.change(public=True)
    second = clock.on(10).isoformat()
    by_agnes = {"claimant": "character", "claimant_id": agnes, "claimant_name": ""}
    claim.change(**by_agnes, claimant_title="Baron", claimant_sect="Anarch")
    # Its name, notes and dates are no change of either.
    clock.on(10)
    claim.change(name="The Barony", notes="Weak")
    # Several in a day leave the last, and an Undo nothing.
    claim.change(claimant="unclaimed", claimant_id=None, claimant_title="", claimant_sect="")
    claim.change(**by_agnes, claimant_title="Baron", claimant_sect="Anarch")
    clock.on(1)

    staff = past(troupe.assistant, claim.map)
    assert claims(staff) == [
        ("Sabbat", False, None, first),
        ("Sabbat", True, first, second),
        ("Agnes", True, second, None),
    ]
    baron = on(staff, second)["The Barony"]
    assert (baron["claimant"]["title"], baron["claimant"]["sect"]) == ("Baron", "Anarch")
    assert baron["claimant"]["colour"] != on(staff, first)["The Barony"]["claimant"]["colour"]
    assert claims(past(troupe.player, claim.map)) == claims(staff)[1:]
    periods = ok(troupe.assistant.client.get(claim.url))
    assert [(p["claimant"]["name"], p["public"]) for p in periods] == [
        ("Agnes", True),
        ("Sabbat", True),
        ("Sabbat", False),
    ]


def test_staff_say_who_claimed_an_older_border(troupe: Troupe, clock: Clock) -> None:
    let_players(troupe)
    agnes = member_character(troupe, troupe.player, "Agnes")
    claim = Claimed(troupe, public=True, claimant_name="Camarilla")
    staff = troupe.assistant.client
    old = {"starts_on": "1987-01-01", "ends_on": "1995-01-01", "points": WIDER}
    # Unsaid, as the claim has it now.
    [_, added] = ok(staff.post(claim.url, json=old), 201)
    assert (added["claimant"]["name"], added["public"]) == ("Camarilla", True)
    one = f"{claim.url}/{added['id']}"
    dates = {k: old[k] for k in ("starts_on", "ends_on")}
    said = {"claimant": "character", "claimant_id": agnes, "claimant_title": "Prince"}
    [now, changed] = ok(staff.put(one, json={**dates, **said, "public": False}))
    assert (changed["claimant"]["name"], changed["claimant"]["title"]) == ("Agnes", "Prince")
    assert (changed["points"], changed["public"]) == (WIDER, False)
    assert now["claimant"]["name"] == "Camarilla"
    # Its dates alone changed, the rest stays.
    [_, kept] = ok(staff.put(one, json={**dates, "ends_on": "1996-01-01"}))
    assert (kept["claimant"], kept["public"]) == (changed["claimant"], False)
    # Secret then, no player sees it, though the claim is public now.
    assert on(past(troupe.player, claim.map), "1990-01-01") == {}
    assert "Agnes" not in str(past(troupe.player, claim.map))
    [then] = on(past(troupe.assistant, claim.map), "1990-01-01").values()
    assert then["points"] == WIDER

    for wrong in (
        {"claimant": "character"},
        {"claimant": "character", "claimant_id": str(uuid.uuid4())},
        {"claimant": "sect"},
        {"claimant": "named", "claimant_name": " "},
    ):
        refused = staff.put(one, json={**dates, **wrong})
        assert refused.status_code == 422, wrong
    [_, no_one] = ok(staff.put(one, json={**dates, "claimant": "unclaimed"}))
    assert (no_one["claimant"]["kind"], no_one["claimant"]["name"]) == ("unclaimed", "")


def test_a_claim_rubbed_out_and_undone_has_its_claimants_again(
    troupe: Troupe, clock: Clock
) -> None:
    claim = Claimed(troupe, claimant="named", claimant_name="The Warrens")
    claim.change(points=SQUARE)
    first = clock.on(5).isoformat()
    claim.change(claimant="sect", claimant_name="Camarilla", public=True)
    kept = [given_again(p) for p in ok(troupe.assistant.client.get(claim.url))]
    ok(troupe.assistant.client.delete(f"/maps/{claim.map}/areas/{claim.area}"))
    drawn(troupe, claim.map, **SECT, borders=kept)
    clock.on(1)
    assert claims(past(troupe.assistant, claim.map)) == [
        ("The Warrens", False, None, first),
        ("Camarilla", True, first, None),
    ]


def test_a_claimant_deleted_since_keeps_their_name(troupe: Troupe, clock: Clock) -> None:
    let_players(troupe)
    member_character(troupe, troupe.player, "Bella")
    npc = {"name": "Agnes"}
    agnes = ok(troupe.storyteller.client.post(f"/troupes/{troupe.id}/npcs", json=npc), 201)["id"]
    claim = Claimed(troupe, claimant="character", claimant_id=agnes, claimant_name="", public=True)
    clock.on(5)
    assert troupe.storyteller.client.delete(f"/characters/{agnes}").status_code == 204
    troupe.session.expire_all()
    clock.on(5)
    # What is saved next is no change of claimant.
    claim.change(notes="Vacant")
    assert claims(past(troupe.player, claim.map)) == [("Agnes", True, None, None)]
    [then] = [s["area"]["claimant"] for s in past(troupe.player, claim.map)["areas"]]
    assert (then["kind"], then["character_id"]) == ("named", None)


# --- news -------------------------------------------------------------------------------


def test_stories_come_and_fade_through_the_past(news: News) -> None:
    troupe = news.troupe
    ok(troupe.storyteller.client.patch(f"/troupes/{troupe.id}", json={"map_news": True}))
    let_players(troupe)
    the_map = made_map(troupe)["id"]
    place = {"map_id": the_map, "point": [0.25, 0.75]}
    news.published(title="Fire of 1994", place={**place, "counts_from": "1994-03-01"})
    news.draft(title="A draft", place={**place, "counts_from": "1990-01-01"})
    for person in (troupe.player, troupe.assistant):
        found = past(person, the_map)
        [story] = found["stories"]
        assert (story["since"], story["until"]) == ("1994-03-01", "1994-05-30")
        assert (story["fades_from"], story["story"]["ends_on"]) == ("1994-03-01", "1994-05-30")
        assert found["earliest"] == "1994-03-01" and "draft" not in str(found)
    # Off the maps, the news was never on them.
    ok(troupe.storyteller.client.patch(f"/troupes/{troupe.id}", json={"map_news": False}))
    assert past(troupe.player, the_map)["stories"] == []
    assert past(troupe.player, the_map)["earliest"] is None


@pytest.fixture
def news(client_for: Callable[[], TestClient], session: Session) -> News:
    return News(Troupe(client_for, session))


# --- how much it asks -------------------------------------------------------------------


def test_the_whole_past_is_one_answer_in_a_few_queries(city: City, session: Session) -> None:
    staff = city.troupe.assistant
    asked: list[str] = []
    connection = session.connection()

    def counted(*args: Any) -> None:
        asked.append(args[2])

    def queries() -> int:
        # As a request of its own begins, with nothing read yet.
        session.expire_all()
        asked.clear()
        event.listen(connection, "before_cursor_execute", counted)
        try:
            past(staff, city.map)
        finally:
            event.remove(connection, "before_cursor_execute", counted)
        return len(asked)

    few = queries()
    for n in range(4):
        body = {"starts_on": f"{1900 + n}-01-01", "name": f"Claim {n}"}
        drawn(city.troupe, city.map, **SECT, **body)
    for year in (1990, 1992):
        body = {"starts_on": f"{year}-01-01", "ends_on": f"{year + 1}-01-01", "kind": "people"}
        url = of_location(city.club)
        ok(staff.client.post(url, json={**body, "people": [{"name": "Victor"}]}), 201)
    assert queries() == few


# --- from before ------------------------------------------------------------------------


def test_each_period_there_was_takes_the_claim_as_it_is_now(
    engine: Engine, alembic_config: Config
) -> None:
    command.downgrade(alembic_config, "0361")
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
            insert(
                "insert into maps (id, troupe_id, name, kind) values (:map, :troupe, 'M', 'image')"
            )
            claim = (
                "with made as (insert into map_areas (map_id, kind, claimant, claimant_id,"
                " claimant_name, claimant_title, claimant_sect, public, points) values (:map,"
                " 'claim', :kind, :by, :name, :title, :sect, :public, '[[0,0],[1,0],[1,1]]')"
                " returning id, points) insert into place_periods (area_id, kind, points)"
                " select id, 'border', points from made"
            )
            blank = {"by": None, "name": "", "title": "", "sect": "", "public": True}
            baron = {"by": ids["kit"], "title": "Baron", "sect": "Anarch", "public": False}
            insert(claim, **{**blank, "kind": "character", **baron})
            insert(claim, **{**blank, "kind": "sect", "name": "Sabbat"})
            insert(claim, **{**blank, "kind": "unclaimed"})
        command.upgrade(alembic_config, "head")
        with engine.connect() as connection:
            found = connection.execute(
                text(
                    "select claimant, people, claimant_title, claimant_sect, public"
                    " from place_periods where area_id is not null"
                )
            ).all()
            assert connection.scalar(text("select map_past from troupes")) is False
        kit = [{"id": str(ids["kit"]), "name": "Kit"}]
        assert {row[0]: tuple(row[1:]) for row in found} == {
            "character": (kit, "Baron", "Anarch", False),
            "sect": ([{"id": None, "name": "Sabbat"}], "", "", True),
            "unclaimed": ([], "", "", True),
        }
    finally:
        command.upgrade(alembic_config, "head")
        with engine.begin() as connection:
            for sql in (
                "delete from maps where id = :map",
                "delete from characters where id = :kit",
                "delete from troupes where id = :troupe",
                "delete from users where id = :user",
            ):
                connection.execute(text(sql), ids)


def test_a_day_long_ago_is_asked_about_as_any_other(troupe: Troupe) -> None:
    the_map = made_map(troupe)["id"]
    first = date.min.isoformat()
    drawn(troupe, the_map, **SECT, name="Ancient", starts_on=first)
    assert set(on(past(troupe.assistant, the_map), "0500-01-01")) == {"Ancient"}


def test_a_picture_of_the_past_is_never_sent(
    city: City, tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    from horatio.config import get_settings

    monkeypatch.setattr(get_settings(), "upload_dir", str(tmp_path))
    described(city.troupe, city.museum)
    assert not [s for s in past(city.troupe.assistant, city.map)["pins"] if s["pin"]["picture"]]
