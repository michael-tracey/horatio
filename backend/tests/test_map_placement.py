"""Players' pins (#1523): a Haven's pin, and a player's controlled location's, placed
on the troupe's real-world maps from its address, in the background; moved by its
player, unless staff lock it; placed by hand on a picture map, or where an address
isn't found; and who may move which pin. Nominatim is stood in for, and the job runs
when each test says (horatio.map_placement)."""

import uuid
from collections.abc import Callable, Iterator
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import Connection
from sqlalchemy.orm import Session

from horatio import address_lookups, fetching, map_placement, map_tiles
from horatio.config import get_settings
from horatio.models import Character, MapPin, MapTileArea
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_address_lookups import Clock, Nominatim
from tests.test_api_downtimes import member_character
from tests.test_api_maps import location, made_map, pinned, read, with_haven

TOWER = "290 Bremner Boulevard, Toronto"
MARKET = "93 Front Street East, Toronto"
FALLS = "6650 Niagara Parkway, Niagara Falls"
NOWHERE = "1 Nowhere Lane"
PLACES = {
    TOWER: (43.6426, -79.3871),
    MARKET: (43.6487, -79.3716),
    FALLS: (43.0896, -79.0849),
}
TORONTO = {"view": {"lat": 43.65, "lon": -79.38, "zoom": 13}, "bounds": [-79.6, 43.5, -79.1, 43.9]}


class Jobs:
    """The background job, run when the test says, in a session of its own."""

    def __init__(self, session: Session) -> None:
        self.session = session
        self.waiting: list[Callable[[], None]] = []

    def run(self) -> None:
        while self.waiting:
            self.waiting.pop(0)()
        self.session.expire_all()


@pytest.fixture
def nominatim(monkeypatch: pytest.MonkeyPatch) -> Nominatim:
    fake = Nominatim()
    for address, (lat, lon) in PLACES.items():
        fake.answers[address] = httpx.Response(
            200, json=[{"lat": str(lat), "lon": str(lon), "display_name": address}]
        )
    clock = Clock()
    monkeypatch.setattr(get_settings(), "world_maps", True)
    monkeypatch.setattr(address_lookups, "transport", httpx.MockTransport(fake))
    monkeypatch.setattr(address_lookups, "clock", clock)
    monkeypatch.setattr(address_lookups, "sleep", clock.sleep)
    monkeypatch.setattr(address_lookups, "_next", 0.0)
    return fake


@pytest.fixture
def jobs(
    monkeypatch: pytest.MonkeyPatch, connection: Connection, session: Session
) -> Iterator[Jobs]:
    found = Jobs(session)
    monkeypatch.setattr(fetching, "launch", found.waiting.append)
    monkeypatch.setattr(
        fetching,
        "open_session",
        lambda: Session(bind=connection, join_transaction_mode="create_savepoint"),
    )
    monkeypatch.setattr(map_placement, "_running", False)
    yield found


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def give_haven(troupe: Troupe, character_id: str) -> None:
    given = troupe.storyteller.client.post(
        f"/characters/{character_id}/give",
        json={
            "category": "backgrounds",
            "name": "Haven",
            "detail": "",
            "rating": 1,
            "free": True,
            "reason": "test",
        },
    )
    assert given.status_code == 200, given.text


def save_haven(player: Person, character_id: str, address: str, new: bool = False) -> str:
    """The player's own Haven, saved with this address, as its form does."""
    url = f"/characters/{character_id}/haven"
    body = {"name": "The Belfry", "address": address}
    saved = player.client.post(url, json=body) if new else player.client.put(url, json=body)
    assert saved.status_code in (200, 201), saved.text
    return str(saved.json()["haven"]["id"])


def placement(person: Person, location_id: str) -> dict[str, Any]:
    got = person.client.get(f"/locations/{location_id}/placement")
    assert got.status_code == 200, got.text
    return got.json()


def pin_of(seen: dict[str, Any], name: str) -> dict[str, Any]:
    return next(p for p in seen["pins"] if p["name"] == name)


def move(person: Person, map_id: str, pin_id: str, x: float, y: float) -> Response:
    return person.client.patch(f"/maps/{map_id}/pins/{pin_id}", json={"x": x, "y": y})


# --- placed from the address ------------------------------------------------------------


def test_a_havens_pin_follows_its_address_until_its_player_moves_it(
    troupe: Troupe, nominatim: Nominatim, jobs: Jobs
) -> None:
    world = made_map(troupe, "Toronto", kind="world", **TORONTO)["id"]
    agnes = member_character(troupe, troupe.player, "Agnes")
    give_haven(troupe, agnes)

    # Saving never waits for Nominatim: the lookup is left for the job.
    haven = save_haven(troupe.player, agnes, TOWER, new=True)
    assert nominatim.asked == []
    waiting = placement(troupe.player, haven)
    assert (waiting["lookup"], waiting["message"]) == ("waiting", map_placement.MESSAGES["waiting"])
    assert read(troupe.player, world)["pins"] == []

    jobs.run()
    assert len(nominatim.asked) == 1
    assert placement(troupe.player, haven)["lookup"] == "found"
    placed = pin_of(read(troupe.player, world), "The Belfry")
    assert (placed["x"], placed["y"]) == (-79.3871, 43.6426)
    assert (placed["auto"], placed["placed_from"], placed["mine"], placed["movable"]) == (
        True,
        TOWER,
        True,
        True,
    )

    # A new address moves a pin that follows it.
    save_haven(troupe.player, agnes, MARKET)
    jobs.run()
    followed = pin_of(read(troupe.player, world), "The Belfry")
    assert (followed["x"], followed["y"], followed["placed_from"]) == (-79.3716, 43.6487, MARKET)

    # Its player moves it: it no longer follows the address, which it remembers.
    moved = move(troupe.player, world, placed["id"], -79.38, 43.65)
    assert moved.status_code == 200, moved.text
    by_hand = pin_of(moved.json(), "The Belfry")
    assert (by_hand["x"], by_hand["auto"], by_hand["placed_from"]) == (-79.38, False, MARKET)

    # A new address leaves it where they put it, and offers to place it from the new one.
    save_haven(troupe.player, agnes, TOWER)
    assert placement(troupe.player, haven)["lookup"] == "found"  # kept: no job needed
    assert jobs.waiting == []
    assert pin_of(read(troupe.player, world), "The Belfry")["x"] == -79.38
    offered = placement(troupe.player, haven)
    assert [m["name"] for m in offered["moved"]] == ["Toronto"]
    again = troupe.player.client.post(f"/locations/{haven}/placement/from-address")
    assert again.status_code == 200, again.text
    assert again.json()["moved"] == []
    back = pin_of(read(troupe.player, world), "The Belfry")
    assert (back["x"], back["auto"], back["placed_from"]) == (-79.3871, True, TOWER)
    nothing = troupe.player.client.post(f"/locations/{haven}/placement/from-address")
    assert nothing.status_code == 409
    # Each address was asked once.
    assert [r.url.params["q"] for r in nominatim.asked] == [TOWER, MARKET]


def test_an_address_not_found_says_so_and_is_placed_by_hand(
    troupe: Troupe, nominatim: Nominatim, jobs: Jobs
) -> None:
    world = made_map(troupe, "Toronto", kind="world", **TORONTO)["id"]
    agnes = member_character(troupe, troupe.player, "Agnes")
    give_haven(troupe, agnes)
    haven = save_haven(troupe.player, agnes, NOWHERE, new=True)
    jobs.run()
    found = placement(troupe.player, haven)
    assert (found["lookup"], found["message"]) == ("not_found", address_lookups.NOT_FOUND)
    assert found["by_hand"]["id"] == world
    assert [m["id"] for m in found["unplaced"]] == [world]

    # Placed by hand, by its player, where they say.
    placed = troupe.player.client.post(
        f"/maps/{world}/pins", json={"x": -79.4, "y": 43.66, "location_id": haven}
    )
    assert placed.status_code == 201, placed.text
    pin = pin_of(placed.json(), "The Belfry")
    assert (pin["auto"], pin["placed_from"], pin["movable"]) == (False, NOWHERE, True)
    assert placement(troupe.player, haven)["unplaced"] == []

    # A failed lookup isn't kept: saving again tries again.
    nominatim.answers[NOWHERE] = httpx.Response(500)
    save_haven(troupe.player, agnes, "2 Nowhere Lane")
    jobs.run()
    assert placement(troupe.player, haven)["lookup"] == "not_found"
    nominatim.answers["3 Nowhere Lane"] = httpx.Response(500)
    save_haven(troupe.player, agnes, "3 Nowhere Lane")
    jobs.run()
    failed = placement(troupe.player, haven)
    assert (failed["lookup"], failed["message"]) == ("failed", map_placement.MESSAGES["failed"])
    nominatim.answers["3 Nowhere Lane"] = httpx.Response(200, json=[])
    save_haven(troupe.player, agnes, "3 Nowhere Lane")
    jobs.run()
    assert placement(troupe.player, haven)["lookup"] == "not_found"


def test_a_world_map_made_later_places_the_havens_and_players_locations_on_it(
    troupe: Troupe, nominatim: Nominatim, jobs: Jobs, session: Session
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    haven = with_haven(troupe, agnes)
    staff = troupe.storyteller.client
    assert staff.patch(f"/locations/{haven}", json={"address": TOWER}).status_code == 200
    docks = location(troupe, "The Docks", control="character", controller_id=agnes, address=MARKET)
    falls = location(troupe, "The Falls", control="character", controller_id=agnes, address=FALLS)
    # Staff's own locations are theirs to place, by hand.
    bank = location(troupe, "The Bank", address=TOWER)
    # No world map yet: nothing to look up for.
    assert jobs.waiting == [] and nominatim.asked == []
    assert placement(troupe.storyteller, haven)["lookup"] == ""

    made_map(troupe, "The city", kind="image")
    world = made_map(troupe, "Toronto", kind="world", **TORONTO)["id"]
    jobs.run()
    assert sorted(r.url.params["q"] for r in nominatim.asked) == sorted([TOWER, MARKET, FALLS])
    staff_view = read(troupe.storyteller, world)
    assert {p["name"] for p in staff_view["pins"]} == {"Agnes's Haven", "The Docks"}
    assert all(p["auto"] for p in staff_view["pins"])
    # Found, but outside the map: it says so.
    outside = placement(troupe.storyteller, falls)
    assert (outside["lookup"], outside["message"]) == ("outside", map_placement.MESSAGES["outside"])
    assert placement(troupe.storyteller, bank)["lookup"] == ""
    assert placement(troupe.storyteller, docks)["lookup"] == "found"

    # On a real-world map, a player moves the pins of the locations their character
    # controls, too; on the picture map staff place those, and the player their Haven.
    seen = read(troupe.player, world)
    assert {p["name"] for p in seen["pins"] if p["movable"]} == {"Agnes's Haven", "The Docks"}
    mine = placement(troupe.player, haven)
    assert [m["name"] for m in mine["unplaced"]] == ["The city"]
    assert [m["name"] for m in placement(troupe.player, docks)["unplaced"]] == []
    assert troupe.player.client.get(f"/locations/{bank}/placement").status_code == 404

    # A second world map, made once the addresses were looked up, is placed at once.
    other = made_map(troupe, "Downtown", kind="world", **TORONTO)["id"]
    assert jobs.waiting == []
    assert {p["name"] for p in read(troupe.storyteller, other)["pins"]} == {
        "Agnes's Haven",
        "The Docks",
    }


def test_wider_tiles_pin_the_havens_they_take_in_and_leave_every_other_pin(
    troupe: Troupe, nominatim: Nominatim, jobs: Jobs, session: Session
) -> None:
    """#1604: a map's tiles come to reach Niagara Falls."""
    was = map_tiles.Box(-79.5, 43.55, -79.2, 43.75)
    area = MapTileArea(
        west=was.west, south=was.south, east=was.east, north=was.north, max_zoom=15, state="ready"
    )
    session.add(area)
    session.commit()
    tiles = {"kind": "world", "view": TORONTO["view"], "tile_area_id": str(area.id)}
    city = made_map(troupe, "Toronto", **tiles)["id"]
    second = made_map(troupe, "Toronto by night", **tiles)["id"]
    bounded = made_map(troupe, "Downtown", **tiles, bounds=TORONTO["bounds"])["id"]
    agnes = member_character(troupe, troupe.player, "Agnes")

    def controlled(name: str, address: str) -> str:
        return location(troupe, name, control="character", controller_id=agnes, address=address)

    falls = controlled("The Falls", FALLS)
    mill = controlled("The Mill", FALLS)
    docks = controlled("The Docks", MARKET)
    tower = controlled("The Tower", TOWER)
    nowhere = controlled("The Void", NOWHERE)
    location(troupe, "The Bank", address=FALLS)
    jobs.run()
    asked = len(nominatim.asked)
    assert placement(troupe.storyteller, falls)["lookup"] == "outside"
    # The Mill was put on the first map by hand, the Docks' pin moved and locked, and
    # the Tower's taken off.
    staff = troupe.storyteller.client
    by_hand = {"x": -79.3, "y": 43.6, "location_id": mill}
    assert staff.post(f"/maps/{city}/pins", json=by_hand).status_code == 201
    pins = {p["name"]: p["id"] for p in read(troupe.storyteller, city)["pins"]}
    kept = staff.patch(
        f"/maps/{city}/pins/{pins['The Docks']}", json={"x": -79.4, "y": 43.6, "locked": True}
    )
    assert kept.status_code == 200, kept.text
    assert staff.delete(f"/maps/{city}/pins/{pins['The Tower']}").status_code in (200, 204)
    before = {m: read(troupe.storyteller, m)["pins"] for m in (city, second, bounded)}

    area.west, area.south, area.east, area.north = -79.85, 43.05, -78.85, 44.0
    session.commit()
    map_placement.widened(session, area.id, was)
    session.commit()

    after = {m: read(troupe.storyteller, m)["pins"] for m in (city, second, bounded)}
    new = {m: {p["name"] for p in after[m]} - {p["name"] for p in before[m]} for m in after}
    assert new == {city: {"The Falls"}, second: {"The Falls", "The Mill"}, bounded: set()}
    for each, had in before.items():
        assert [p for p in after[each] if p["name"] in {h["name"] for h in had}] == had
    pin = next(p for p in after[city] if p["name"] == "The Falls")
    assert (pin["x"], pin["y"], pin["auto"], pin["placed_from"]) == (-79.0849, 43.0896, True, FALLS)
    assert placement(troupe.storyteller, falls)["lookup"] == "found"
    assert placement(troupe.storyteller, nowhere)["lookup"] == "not_found"
    assert placement(troupe.storyteller, docks)["lookup"] == "found"
    assert placement(troupe.storyteller, tower)["lookup"] == "found"
    # Nothing was asked again.
    assert jobs.waiting == [] and len(nominatim.asked) == asked


def test_nothing_is_looked_up_while_world_maps_are_off(troupe: Troupe, jobs: Jobs) -> None:
    world = made_map(troupe, "Toronto", kind="world", **TORONTO)["id"]
    agnes = member_character(troupe, troupe.player, "Agnes")
    give_haven(troupe, agnes)
    haven = save_haven(troupe.player, agnes, TOWER, new=True)
    assert jobs.waiting == []
    shown = placement(troupe.player, haven)
    assert (shown["lookup"], shown["message"]) == ("", "")
    assert read(troupe.player, world)["pins"] == []


# --- who may move which pin -------------------------------------------------------------


def test_who_may_move_which_pin(troupe: Troupe, session: Session) -> None:
    city = made_map(troupe)["id"]
    world = made_map(troupe, "Toronto", kind="world", **TORONTO)["id"]
    other = sign_up(troupe.client_for, "otherplayer")
    agnes = member_character(troupe, troupe.player, "Agnes")
    bella = member_character(troupe, other, "Bella")
    havens = {who: with_haven(troupe, c) for who, c in (("agnes", agnes), ("bella", bella))}
    docks = location(troupe, "The Docks", control="character", controller_id=agnes)
    museum = location(troupe, "The Museum", elysium_since=1990)

    # A player places their own Haven's pin by hand on a picture map, and nothing else
    # of theirs there, nor anyone else's, nor a labelled point.
    player = troupe.player.client
    own = player.post(
        f"/maps/{city}/pins", json={"x": 0.2, "y": 0.3, "location_id": havens["agnes"]}
    )
    assert own.status_code == 201, own.text
    for body in (
        {"location_id": docks},
        {"location_id": havens["bella"]},
        {"location_id": museum},
        {"label": "My spot"},
        {"location_id": havens["agnes"], "public": True},
    ):
        refused = player.post(f"/maps/{city}/pins", json={"x": 0.5, "y": 0.5, **body})
        assert refused.status_code == 403, (body, refused.text)
    # On a real-world map, the locations their character controls too.
    controlled = player.post(
        f"/maps/{world}/pins", json={"x": -79.4, "y": 43.6, "location_id": docks}
    )
    assert controlled.status_code == 201, controlled.text

    for each in (havens["bella"], docks, museum):
        pinned(troupe, city, location_id=each)
    on_city = {p["name"]: p["id"] for p in read(troupe.assistant, city)["pins"]}
    on_world = {p["name"]: p["id"] for p in read(troupe.assistant, world)["pins"]}
    pins = {
        "agnes": on_city["Agnes's Haven"],
        "bella": on_city["Bella's Haven"],
        "docks_city": on_city["The Docks"],
        "museum": on_city["The Museum"],
        "docks_world": on_world["The Docks"],
    }

    # A player moves their own pins; another player's isn't there for them; what they
    # see but don't own (an Elysium), or a controlled location's on a picture, isn't
    # theirs to move; nor is anything but where it is.
    assert move(troupe.player, city, pins["agnes"], 0.6, 0.6).status_code == 200
    assert move(troupe.player, world, pins["docks_world"], -79.39, 43.61).status_code == 200
    assert move(troupe.player, city, pins["bella"], 0.6, 0.6).status_code == 404
    assert move(troupe.player, city, pins["museum"], 0.6, 0.6).status_code == 403
    assert move(troupe.player, city, pins["docks_city"], 0.6, 0.6).status_code == 403
    renamed = player.patch(f"/maps/{city}/pins/{pins['agnes']}", json={"x": 0.1, "notes": "x"})
    assert renamed.status_code == 403
    unlocked = player.patch(f"/maps/{city}/pins/{pins['agnes']}", json={"locked": False})
    assert unlocked.status_code == 403
    assert move(other, city, pins["bella"], 0.7, 0.7).status_code == 200
    assert move(other, city, pins["agnes"], 0.7, 0.7).status_code == 404

    # Staff lock a pin: its player can't move it, and sees so; staff still can.
    locked = troupe.assistant.client.patch(
        f"/maps/{city}/pins/{pins['agnes']}", json={"locked": True}
    )
    assert locked.status_code == 200, locked.text
    theirs = pin_of(read(troupe.player, city), "Agnes's Haven")
    assert (theirs["locked"], theirs["movable"]) == (True, False)
    assert move(troupe.player, city, pins["agnes"], 0.1, 0.1).status_code == 403
    assert move(troupe.assistant, city, pins["agnes"], 0.15, 0.15).status_code == 200
    held = session.get_one(MapPin, uuid.UUID(pins["agnes"]))
    session.refresh(held)
    assert (held.x, held.locked) == (0.15, True)

    # Running staff move any pin.
    for person in (troupe.lead, troupe.storyteller, troupe.assistant):
        for name in ("bella", "museum", "docks_city"):
            assert move(person, city, pins[name], 0.4, 0.4).status_code == 200, person.email

    # A narrator moves nothing: what they see (the Elysium) is staff's; Havens aren't
    # there for them.
    assert move(troupe.narrator, city, pins["museum"], 0.4, 0.4).status_code == 403
    assert move(troupe.narrator, city, pins["agnes"], 0.4, 0.4).status_code == 404
    narrated = troupe.narrator.client.post(
        f"/maps/{city}/pins", json={"x": 0.5, "y": 0.5, "location_id": havens["bella"]}
    )
    assert narrated.status_code == 403

    # The custodian, with custodian access on, moves any as staff do; without it, and
    # no member, the map isn't there.
    assert move(troupe.custodian, city, pins["agnes"], 0.3, 0.3).status_code == 200
    dormant = sign_up(
        troupe.client_for, "dormant", custodian=True, session=troupe.session, switched_on=False
    )
    assert move(dormant, city, pins["agnes"], 0.3, 0.3).status_code == 404

    # A retired character's places are no longer its player's to move, nor to see.
    session.get_one(Character, uuid.UUID(agnes)).status = "retired"
    session.flush()
    assert move(troupe.player, world, pins["docks_world"], -79.3, 43.6).status_code == 404


def test_the_e2e_suites_made_up_addresses_ask_no_one(
    monkeypatch: pytest.MonkeyPatch, session: Session
) -> None:
    """HORATIO_FAKE_ADDRESSES, which the e2e suite sets: a made-up place for any
    address, the same each time, and none for one with "Nowhere" in it. conftest's
    stand-in for Nominatim fails the test if it is reached."""
    clock = Clock()
    monkeypatch.setattr(get_settings(), "fake_addresses", True)
    monkeypatch.setattr(address_lookups, "clock", clock)
    monkeypatch.setattr(address_lookups, "sleep", clock.sleep)
    monkeypatch.setattr(address_lookups, "_next", 0.0)
    assert address_lookups.available()
    found = address_lookups.look_up(session, "12 Test Street")
    assert found.result == "found" and found.latitude and found.longitude
    assert 43.6 < found.latitude < 43.7 and -79.41 < found.longitude < -79.35
    other = address_lookups.ask("13 Test Street")
    assert other is not None and other[:2] != (found.latitude, found.longitude)
    assert address_lookups.ask("12 TEST street")[:2] == address_lookups.ask("12 test street")[:2]  # type: ignore[index]
    assert address_lookups.look_up(session, NOWHERE).result == "not_found"
