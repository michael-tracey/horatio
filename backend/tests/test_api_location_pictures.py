"""Locations' pictures and types of pin (#1608): who may see a location's description and
picture, by every way there is; how a picture is kept, in the folder and in the maps
bucket, which is stood in for (tests.fake_google); and what a failure leaves."""

import asyncio
import re
import time
import uuid
from collections.abc import Callable
from io import BytesIO
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from horatio import buckets, fetching, location_pictures, map_storage
from horatio.config import get_settings
from horatio.db import REQUESTS_AT_ONCE, Turn, turns
from horatio.models import AuditEvent, Character, Location, MapPin
from horatio.pin_types import PIN_TYPES
from tests.api_helpers import Person, Troupe, sign_up
from tests.fake_google import FakeGoogle
from tests.test_api_downtimes import member_character
from tests.test_api_maps import (
    Domain,
    kept,
    location,
    made_map,
    pin_named,
    pinned,
    read,
    troupe,
    with_haven,
)
from tests.test_api_pictures import photo

__all__ = ["kept", "troupe"]

WORDS = "The ledger is behind the third brick"
NGINX = Path(__file__).resolve().parents[2] / "deploy" / "nginx-horatio.conf.j2"


@pytest.fixture(autouse=True)
def straight_away(monkeypatch: pytest.MonkeyPatch, session: Session) -> None:
    """What is done in the background is done at once, on the test's own session."""

    class Shared:
        def __enter__(self) -> Session:
            return session

        def __exit__(self, *_: object) -> None:
            pass

    def now(work: Callable[[], None]) -> None:
        work()

    monkeypatch.setattr(fetching, "launch", now)
    monkeypatch.setattr(fetching, "open_session", Shared)


@pytest.fixture
def google(monkeypatch: pytest.MonkeyPatch) -> FakeGoogle:
    """The maps bucket, with a city's tiles in it."""
    found = FakeGoogle("maps")
    found.objects["tiles/a-city.pmtiles"] = b"PMTiles"
    monkeypatch.setattr(buckets, "transport", httpx.MockTransport(found.handle))
    monkeypatch.setattr(buckets, "_buckets", {})
    monkeypatch.setattr(get_settings(), "maps_bucket", "maps")
    return found


@pytest.fixture
def domain(troupe: Troupe, session: Session, kept: Path) -> Domain:
    return Domain(troupe, session)


def send(person: Person, path: str, size: tuple[int, int] = (1600, 900)) -> Any:
    return person.client.post(path, files={"file": ("p.jpg", photo(size), "image/jpeg")})


def id_of(session: Session, name: str) -> str:
    return str(session.scalars(select(Location.id).where(Location.name == name)).one())


def address(picture: str, name: str = "600.webp") -> str:
    return f"{picture.removeprefix('/api')}/{name}"


def pictured(staff: Person, location_id: str) -> str:
    up = send(staff, f"/locations/{location_id}/picture")
    assert up.status_code == 200, up.text
    return up.json()["picture"]


def described(troupe: Troupe, location_id: str, **body: Any) -> str:
    """The location with a description, a type and a picture; the picture's address."""
    changed = troupe.storyteller.client.patch(
        f"/locations/{location_id}", json={"description": WORDS, "pin_type": "museum", **body}
    )
    assert changed.status_code == 200, changed.text
    return pictured(troupe.storyteller, location_id)


def files_in(kept: Path) -> list[str]:
    root = kept / "location-pictures"
    return sorted(str(p.relative_to(root)) for p in root.rglob("*") if p.is_file())


# --- who sees what ------------------------------------------------------------------------


def test_who_sees_a_locations_description_and_picture(
    domain: Domain, session: Session, client_for: Callable[[], TestClient]
) -> None:
    """Each kind of location, its switch off and then on: what the map says to each
    person, and whether the picture's address answers them."""
    troupe = domain.troupe
    rival = sign_up(client_for, "rivalteller")
    elsewhere = troupe.custodian.client.post(
        "/troupes", json={"name": "The Other Court", "lead_handle": rival.handle}
    )
    assert elsewhere.status_code == 201, elsewhere.text
    # The pins each of them sees, of locations with something to hide.
    everyone = {"The Museum", "The Warehouse"}
    sees = {
        "player": everyone | {"The Docks", "The Club", "Agnes's Haven"},
        "other": everyone | {"Bella's Haven"},
        "narrator": everyone,
    }
    people = {"player": troupe.player, "other": domain.other, "narrator": troupe.narrator}
    haven_of = {"player": "Agnes's Haven", "other": "Bella's Haven", "narrator": ""}
    named = [
        "The Museum",
        "The Warehouse",
        "The Docks",
        "The Club",
        "Agnes's Haven",
        "Bella's Haven",
        "The Bank",
    ]
    found = {n: (loc := id_of(session, n), described(troupe, loc)) for n in named}

    for shown in (False, True):
        for location_id, _ in found.values():
            troupe.assistant.client.patch(
                f"/locations/{location_id}", json={"details_shown": shown}
            )
        for name, (_, picture) in found.items():
            staff = pin_named(read(troupe.assistant, domain.map), name)
            assert (staff["description"], staff["picture"]) == (WORDS, picture)
            assert (staff["pin_type"], staff["details_shown"]) == ("museum", shown)
            assert troupe.assistant.client.get(address(picture)).status_code == 200
            for who, person in people.items():
                where = f"{name}, {who}, {'on' if shown else 'off'}"
                pins = {p["name"]: p for p in read(person, domain.map)["pins"]}
                assert (name in pins) == (name in sees[who]), where
                allowed = name in sees[who] and (shown or haven_of[who] == name)
                got = person.client.get(address(picture))
                assert got.status_code == (200 if allowed else 404), where
                if name in pins:
                    seen = pins[name]
                    wanted = (WORDS, picture) if allowed else ("", None)
                    assert (seen["description"], seen["picture"]) == wanted, where
                    # Whoever sees the pin sees its type; whether others see more is staff's.
                    assert (seen["pin_type"], seen["details_shown"]) == ("museum", False)
            # Another troupe's staff, a stranger, and someone signed out.
            for person in (rival, troupe.stranger):
                assert person.client.get(address(picture)).status_code == 404, name
                assert person.client.get(f"/maps/{domain.map}").status_code == 404
            nobody = client_for()
            assert nobody.get(address(picture)).status_code == 401
            assert nobody.get(f"/maps/{domain.map}").status_code == 401


def test_nothing_hints_at_what_is_hidden(domain: Domain, session: Session) -> None:
    """A pin whose location has a description and a picture, not shown, is just as one
    whose location has neither; a location not seen leaks nothing, its type among it."""
    troupe = domain.troupe
    museum, bank = id_of(session, "The Museum"), id_of(session, "The Bank")
    before = read(troupe.player, domain.map)
    picture = described(troupe, museum, pin_type=None)
    hidden = described(troupe, bank, pin_type="graveyard")
    after = troupe.player.client.get(f"/maps/{domain.map}")
    assert after.json() == before
    for secret in (WORDS, picture, hidden, "graveyard", bank):
        assert secret not in after.text


def test_no_other_way_shows_them_to_a_player(domain: Domain, session: Session) -> None:
    """Every page a player can read that has to do with the locations they see, with the
    switches off: none has the words, or the picture's id."""
    troupe = domain.troupe
    names = ("The Museum", "The Warehouse", "The Docks", "The Club", "Bella's Haven")
    ids = {n: id_of(session, n) for n in names}
    told = [WORDS]
    for location_id in ids.values():
        told.append(described(troupe, location_id).rsplit("/", 1)[1])
    paths = [
        f"/maps/{domain.map}",
        f"/troupes/{troupe.id}/maps",
        f"/troupes/{troupe.id}/calendar",
        f"/troupes/{troupe.id}/games",
        f"/troupes/{troupe.id}/story-bible",
        f"/characters/{domain.agnes}",
        f"/characters/{domain.agnes}/haven",
        f"/characters/{domain.agnes}/locations",
        f"/characters/{domain.agnes}/held-locations",
        f"/characters/{domain.agnes}/backup",
        f"/characters/{domain.agnes}/log",
        "/search?q=museum",
        "/search?q=ledger",
        "/search?q=docks",
        f"/troupes/{troupe.id}/locations",
        f"/troupes/{troupe.id}/locations/catalogue",
        *(f"/locations/{i}" for i in ids.values()),
    ]
    answered = 0
    for path in paths:
        got = troupe.player.client.get(path)
        answered += got.status_code == 200
        for secret in told:
            assert secret not in got.text, path
    assert answered >= 6
    # Nor may a player give, take or show them.
    museum = ids["The Museum"]
    assert send(troupe.player, f"/locations/{museum}/picture").status_code == 404
    assert troupe.player.client.delete(f"/locations/{museum}/picture").status_code == 404
    refused = troupe.player.client.patch(f"/locations/{museum}", json={"details_shown": True})
    assert refused.status_code == 404


def test_a_picture_is_asked_for_anew_each_time(domain: Domain, session: Session) -> None:
    """Its answer says no shared cache may keep it, and a browser that has it is told it
    will do only while the person may still see it."""
    troupe = domain.troupe
    museum = id_of(session, "The Museum")
    picture = described(troupe, museum, details_shown=True)
    got = troupe.player.client.get(address(picture))
    assert got.headers["content-type"] == "image/webp"
    assert got.headers["cache-control"] == "private, no-cache"
    had = {"If-None-Match": got.headers["etag"]}
    again = troupe.player.client.get(address(picture), headers=had)
    assert (again.status_code, again.content) == (304, b"")
    assert again.headers["cache-control"] == "private, no-cache"

    # Hidden again; or taken off the map; or no longer an Elysium: gone at once.
    url = f"/locations/{museum}"
    troupe.assistant.client.patch(url, json={"details_shown": False})
    gone = troupe.player.client.get(address(picture), headers=had)
    assert gone.status_code == 404
    assert gone.headers["cache-control"] == "private, no-cache"
    troupe.assistant.client.patch(url, json={"details_shown": True, "elysium_since": None})
    assert troupe.player.client.get(address(picture), headers=had).status_code == 404
    troupe.assistant.client.patch(url, json={"elysium_since": 1990})
    assert troupe.player.client.get(address(picture)).status_code == 200
    pin = pin_named(read(troupe.assistant, domain.map), "The Museum")["id"]
    troupe.assistant.client.delete(f"/maps/{domain.map}/pins/{pin}")
    assert troupe.player.client.get(address(picture)).status_code == 404
    assert troupe.assistant.client.get(address(picture)).status_code == 200
    # Only the two sizes, and only by its own location's address.
    assert troupe.assistant.client.get(address(picture, "full.webp")).status_code == 404
    bank = id_of(session, "The Bank")
    assert troupe.assistant.client.get(address(picture).replace(museum, bank)).status_code == 404


def test_nginx_keeps_no_picture() -> None:
    """The one place nginx keeps answers in is for tiles, and a picture's address isn't one."""
    conf = NGINX.read_text()
    places = re.findall(r"location ([^{\n]*(?:\{\d+\}[^{\n]*)*) \{(.*?)\n    \}", conf, re.S)
    caching = [where for where, inside in places if "proxy_cache " in inside]
    assert len(caching) == 1, caching
    kept_there = re.compile(caching[0].removeprefix("~ ").strip('"'))
    here, picture = uuid.uuid4(), uuid.uuid4()
    assert kept_there.search(f"/api/map-files/tiles/{here}-1.pmtiles")
    found = location_pictures.url(here, picture)
    for name in ("1200.webp", "600.webp"):
        assert not kept_there.search(f"{found}/{name}")
        assert not kept_there.search(f"/api/map-files/tiles/../../{found}/{name}")
    # And its zone is named nowhere else.
    assert conf.count("proxy_cache horatio_map_tiles;") == 1


# --- keeping one --------------------------------------------------------------------------


def test_staff_give_a_location_a_picture_and_take_it_away(
    troupe: Troupe, session: Session, kept: Path
) -> None:
    bank = location(troupe, "The Bank")
    staff = troupe.assistant.client
    assert staff.get(f"/locations/{bank}").json()["picture"] is None
    first = pictured(troupe.assistant, bank)
    assert first == staff.get(f"/locations/{bank}").json()["picture"]
    for name, width in (("1200.webp", 1200), ("600.webp", 600)):
        got = staff.get(address(first, name))
        assert Image.open(BytesIO(got.content)).width == width
    picture_id = first.rsplit("/", 1)[1]
    assert files_in(kept) == [f"{picture_id}/1200.webp", f"{picture_id}/600.webp"]

    # Another in its place, whose files are the only ones left.
    second = pictured(troupe.assistant, bank)
    assert staff.get(address(first)).status_code == 404
    assert staff.get(address(second)).status_code == 200
    assert len(files_in(kept)) == 2
    # One that can't be used leaves it as it was.
    bad = staff.post(
        f"/locations/{bank}/picture", files={"file": ("x.jpg", b"not one", "image/jpeg")}
    )
    assert bad.status_code == 422
    assert staff.get(f"/locations/{bank}").json()["picture"] == second
    assert len(files_in(kept)) == 2

    gone = staff.delete(f"/locations/{bank}/picture")
    assert gone.json()["picture"] is None
    assert files_in(kept) == []
    fields = [
        e.data["fields"]
        for e in session.scalars(
            select(AuditEvent)
            .where(AuditEvent.action == "location.changed")
            .order_by(AuditEvent.id)
        )
    ]
    assert fields == ["picture", "picture", "picture removed"]
    # It goes with its location.
    pictured(troupe.assistant, bank)
    assert staff.delete(f"/locations/{bank}").status_code == 204
    assert files_in(kept) == []


def test_there_is_no_picture_where_they_are_not_set_up(troupe: Troupe) -> None:
    bank = location(troupe, "The Bank")
    assert send(troupe.assistant, f"/locations/{bank}/picture").status_code == 409
    location_pictures.tidy()


def test_a_havens_player_gives_it_a_picture(domain: Domain, session: Session, kept: Path) -> None:
    troupe = domain.troupe
    path = f"/characters/{domain.agnes}/haven"
    haven = id_of(session, "Agnes's Haven")
    up = send(troupe.player, f"{path}/picture")
    assert up.status_code == 200, up.text
    picture = up.json()["haven"]["picture"]
    assert troupe.player.client.get(path).json()["haven"]["picture"] == picture
    assert troupe.player.client.get(address(picture)).status_code == 200
    assert troupe.assistant.client.get(f"/locations/{haven}").json()["picture"] == picture
    for person in (domain.other, troupe.narrator, troupe.stranger):
        assert person.client.get(address(picture)).status_code == 404
        assert send(person, f"{path}/picture").status_code in (403, 404)
        assert person.client.delete(f"{path}/picture").status_code in (403, 404)

    # Read only to them, they see it still and can't change it: a stock location staff
    # made their Haven, and a retired character's.
    row = session.get_one(Location, uuid.UUID(haven))
    row.kind = "standard"
    session.flush()
    assert send(troupe.player, f"{path}/picture").status_code == 409
    row.kind = "haven"
    character = session.get_one(Character, uuid.UUID(domain.agnes))
    character.status = "retired"
    session.flush()
    assert troupe.player.client.delete(f"{path}/picture").status_code == 409
    assert troupe.player.client.get(address(picture)).status_code == 200
    character.status = "active"
    session.flush()
    gone = troupe.player.client.delete(f"{path}/picture")
    assert gone.json()["haven"]["picture"] is None
    assert files_in(kept) == []


def test_a_character_with_no_haven_has_no_picture(troupe: Troupe, kept: Path) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    assert send(troupe.player, f"/characters/{agnes}/haven/picture").status_code == 404
    haven = with_haven(troupe, agnes)
    assert send(troupe.player, f"/characters/{agnes}/haven/picture").status_code == 200
    assert troupe.assistant.client.get(f"/locations/{haven}").json()["picture"]


# --- types of pin -------------------------------------------------------------------------


def test_a_locations_type_is_the_same_on_every_map(troupe: Troupe, session: Session) -> None:
    bank = location(troupe, "The Bank", pin_type="office")
    first, second = made_map(troupe)["id"], made_map(troupe, "Outside the city")["id"]
    for city in (first, second):
        # A type given with a location's pin is the location's to say, so it is left out.
        seen = pinned(troupe, city, location_id=bank, pin_type="docks")
        assert pin_named(seen, "The Bank")["pin_type"] == "office"
    url = f"/locations/{bank}"
    for pin_type in (*PIN_TYPES, None):
        changed = troupe.assistant.client.patch(url, json={"pin_type": pin_type})
        assert changed.json()["pin_type"] == pin_type
    troupe.assistant.client.patch(url, json={"pin_type": "station"})
    for city in (first, second):
        assert pin_named(read(troupe.assistant, city), "The Bank")["pin_type"] == "station"
    # A change that says nothing of it leaves it.
    kept_type = troupe.assistant.client.patch(url, json={"rating": 3}).json()
    assert (kept_type["pin_type"], kept_type["details_shown"]) == ("station", False)
    assert troupe.assistant.client.patch(url, json={"pin_type": "lair"}).status_code == 422
    with pytest.raises(IntegrityError), session.begin_nested():
        session.get_one(Location, uuid.UUID(bank)).pin_type = "lair"
        session.flush()


def test_a_labelled_pin_has_a_type_of_its_own(troupe: Troupe, session: Session) -> None:
    city = made_map(troupe)["id"]
    seen = pinned(troupe, city, label="Central Station", public=True, pin_type="station")
    station = pin_named(seen, "Central Station")
    assert station["pin_type"] == "station"
    url = f"/maps/{city}/pins/{station['id']}"
    moved = troupe.assistant.client.patch(url, json={"x": 0.1}).json()
    assert pin_named(moved, "Central Station")["pin_type"] == "station"
    cleared = troupe.assistant.client.patch(url, json={"pin_type": None}).json()
    assert pin_named(cleared, "Central Station")["pin_type"] is None
    troupe.assistant.client.patch(url, json={"pin_type": "docks"})
    # Made a location's pin, it has its location's.
    bank = location(troupe, "The Bank")
    made = troupe.assistant.client.patch(url, json={"location_id": bank}).json()
    assert pin_named(made, "The Bank")["pin_type"] is None
    assert session.get_one(MapPin, uuid.UUID(station["id"])).pin_type is None


def test_a_player_placing_their_haven_gives_it_no_type(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    haven = with_haven(troupe, agnes)
    city = made_map(troupe)["id"]
    body = {"x": 0.5, "y": 0.5, "location_id": haven}
    url = f"/maps/{city}/pins"
    assert troupe.player.client.post(url, json={**body, "pin_type": "house"}).status_code == 403
    assert troupe.player.client.post(url, json=body).status_code == 201


# --- in the bucket ------------------------------------------------------------------------


def pictures_in(google: FakeGoogle) -> list[str]:
    return sorted(k for k in google.objects if k.startswith("location-pictures/"))


def test_pictures_are_kept_in_the_buckets_own_part(
    domain: Domain, session: Session, google: FakeGoogle, kept: Path
) -> None:
    troupe = domain.troupe
    museum = id_of(session, "The Museum")
    picture = described(troupe, museum, details_shown=True)
    picture_id = picture.rsplit("/", 1)[1]
    assert pictures_in(google) == [
        f"location-pictures/{picture_id}/1200.webp",
        f"location-pictures/{picture_id}/600.webp",
    ]
    assert files_in(kept) == []
    got = troupe.player.client.get(address(picture))
    assert got.content == google.objects[f"location-pictures/{picture_id}/600.webp"]
    assert got.headers["cache-control"] == "private, no-cache"
    # Someone who may not see it, or who has it already, isn't worth asking Google for.
    google.asked.clear()
    assert troupe.stranger.client.get(address(picture)).status_code == 404
    had = {"If-None-Match": got.headers["etag"]}
    assert troupe.player.client.get(address(picture), headers=had).status_code == 304
    assert google.asked == []
    troupe.assistant.client.delete(f"/locations/{museum}/picture")
    assert pictures_in(google) == []
    # Nothing else in the bucket was asked for or touched.
    assert list(google.objects) == ["tiles/a-city.pmtiles"]
    assert all(key.startswith("location-pictures/") for _, key in google.asked)


def test_an_upload_that_fails_partway_changes_nothing(
    troupe: Troupe, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    bank = location(troupe, "The Bank")
    first = pictured(troupe.assistant, bank)
    had = pictures_in(google)

    def fails() -> None:
        failed = send(troupe.assistant, f"/locations/{bank}/picture")
        assert failed.status_code == 503, failed.text
        assert "Try again" in failed.json()["detail"]
        assert troupe.assistant.client.get(f"/locations/{bank}").json()["picture"] == first
        assert pictures_in(google) == had

    google.down = True
    fails()
    google.down = False
    google.cuts_short = True
    fails()
    google.cuts_short = False
    # The first size is kept, and the second refused.
    real = buckets.Bucket.put

    def once(self: buckets.Bucket, key: str, path: Path, content_type: str) -> None:
        if key.endswith("/600.webp"):
            raise buckets.StorageError("Refused")
        real(self, key, path, content_type)

    monkeypatch.setattr(buckets.Bucket, "put", once)
    fails()


def test_a_location_gone_while_its_picture_was_uploaded_leaves_no_files(
    troupe: Troupe, session: Session, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    bank = location(troupe, "The Bank")
    real = location_pictures.keep

    def slowly(picture_id: uuid.UUID, image: Image.Image) -> None:
        real(picture_id, image)
        session.delete(session.get_one(Location, uuid.UUID(bank)))
        session.commit()

    monkeypatch.setattr(location_pictures, "keep", slowly)
    assert send(troupe.assistant, f"/locations/{bank}/picture").status_code == 404
    assert pictures_in(google) == []


def test_a_bucket_that_is_down_says_so(troupe: Troupe, google: FakeGoogle) -> None:
    bank = location(troupe, "The Bank")
    picture = pictured(troupe.assistant, bank)
    google.down = True
    got = troupe.assistant.client.get(address(picture))
    assert got.status_code == 503
    assert got.headers["cache-control"] == "private, no-cache"
    # Taken away all the same; its files wait for the tidying.
    gone = troupe.assistant.client.delete(f"/locations/{bank}/picture")
    assert gone.json()["picture"] is None
    google.down = False
    assert len(pictures_in(google)) == 2


# --- tidying ------------------------------------------------------------------------------


def aged(days: float) -> uuid.UUID:
    """A picture's id from this many days ago."""
    made = int((time.time() - days * 86400) * 1000)
    rest = uuid.uuid4().int & ((1 << 80) - 1)
    rest = rest & ~(0xF << 76) | (7 << 76)
    return uuid.UUID(int=(made << 80) | rest)


def test_the_tidying_deletes_only_what_no_location_has_named_for_a_day(
    troupe: Troupe, session: Session, google: FakeGoogle, kept: Path
) -> None:
    bank = location(troupe, "The Bank")
    named, left, fresh = aged(40), aged(1.1), aged(0.9)
    session.get_one(Location, uuid.UUID(bank)).picture_id = named
    session.flush()
    odd = "location-pictures/readme.txt"
    google.objects[odd] = b"someone's"
    for picture_id in (named, left, fresh):
        google.objects[f"location-pictures/{picture_id}/600.webp"] = b"a picture"
    location_pictures.tidy()
    assert set(google.objects) == {
        "tiles/a-city.pmtiles",
        odd,
        f"location-pictures/{named}/600.webp",
        f"location-pictures/{fresh}/600.webp",
    }


def test_pictures_from_before_the_bucket_are_shown_and_then_moved_there(
    troupe: Troupe, google: FakeGoogle, kept: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bank = location(troupe, "The Bank")
    monkeypatch.setattr(get_settings(), "maps_bucket", None)
    assert map_storage.location_pictures() is None
    picture = pictured(troupe.assistant, bank)
    before = troupe.assistant.client.get(address(picture)).content
    assert len(files_in(kept)) == 2

    monkeypatch.setattr(get_settings(), "maps_bucket", "maps")
    assert troupe.assistant.client.get(address(picture)).content == before
    # A bucket that doesn't take them leaves them where they are.
    google.cuts_short = True
    location_pictures.tidy()
    assert len(files_in(kept)) == 2
    google.cuts_short = False
    location_pictures.tidy()
    assert files_in(kept) == []
    assert len(pictures_in(google)) == 2
    assert troupe.assistant.client.get(address(picture)).content == before


# --- the database, while the bucket is waited for -----------------------------------------


def test_no_turn_is_held_while_the_bucket_is_waited_for(
    troupe: Troupe, session: Session, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A slow bucket holds up no one else: the request has given up its turn, and is in
    no transaction, both as a picture is written and as one is read."""
    held: list[Turn] = []
    take, give_up = Turn.take, Turn.give_up

    async def taken(self: Turn) -> None:
        await take(self)
        held.append(self)

    def given(self: Turn) -> None:
        give_up(self)
        if self in held:
            held.remove(self)

    monkeypatch.setattr(Turn, "take", taken)
    monkeypatch.setattr(Turn, "give_up", given)
    during: list[tuple[int, bool]] = []
    handle = google.handle

    def watched(request: httpx.Request) -> httpx.Response:
        during.append((len(held), session.in_transaction()))
        return handle(request)

    monkeypatch.setattr(buckets, "transport", httpx.MockTransport(watched))
    monkeypatch.setattr(buckets, "_buckets", {})
    bank = location(troupe, "The Bank")
    picture = pictured(troupe.assistant, bank)
    assert troupe.assistant.client.get(address(picture)).status_code == 200
    assert during and set(during) == {(0, False)}
    assert held == []


def test_a_turn_given_up_early_is_given_up_once() -> None:
    async def go() -> None:
        mine = Turn()
        await mine.take()
        mine.give_up()
        mine.give_up()
        async with mine.set_aside():
            assert not mine.held
        assert mine.held
        mine.give_up()
        # As many as there were, no more.
        for _ in range(REQUESTS_AT_ONCE):
            await turns.acquire()
        assert turns.locked()
        for _ in range(REQUESTS_AT_ONCE):
            turns.release()

    asyncio.run(go())
