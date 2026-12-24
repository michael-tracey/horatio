"""Domain maps (#1519): a troupe's maps, kept by its running staff, with districts,
domain claims, feeding territories' shapes and pins drawn on them; and what each
member of the troupe sees of a map (horatio.maps.seen)."""

import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import troupe_zones
from horatio.config import get_settings
from horatio.models import AuditEvent, Character, HeldStatus, MapPin, MapTileArea, ScheduledGame
from horatio.models import Troupe as TroupeRecord
from tests.api_helpers import Person, Troupe, new_character, sign_up
from tests.test_api_downtimes import member_character, new_cycle, open_cycle
from tests.test_api_feeding import (
    character_view,
    feeding_form,
    save_feeding,
    set_feeding,
    submit,
    territory,
    vampire,
)
from tests.test_api_pictures import photo

SQUARE = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]]


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def kept(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "uploads"
    directory.mkdir()
    monkeypatch.setattr(get_settings(), "upload_dir", str(directory))
    return directory


def add_map(troupe: Troupe, name: str = "The city", by: Person | None = None, **body: Any) -> Any:
    return (by or troupe.storyteller).client.post(
        f"/troupes/{troupe.id}/maps", json={"name": name, "kind": "image", **body}
    )


def made_map(troupe: Troupe, name: str = "The city", **body: Any) -> dict[str, Any]:
    made = add_map(troupe, name, **body)
    assert made.status_code == 201, made.text
    return made.json()


def draw(troupe: Troupe, map_id: str, by: Person | None = None, **body: Any) -> Any:
    return (by or troupe.assistant).client.post(
        f"/maps/{map_id}/areas", json={"points": SQUARE, **body}
    )


def drawn(troupe: Troupe, map_id: str, **body: Any) -> dict[str, Any]:
    made = draw(troupe, map_id, **body)
    assert made.status_code == 201, made.text
    return made.json()


def pin(troupe: Troupe, map_id: str, by: Person | None = None, **body: Any) -> Any:
    return (by or troupe.assistant).client.post(
        f"/maps/{map_id}/pins", json={"x": 0.5, "y": 0.5, **body}
    )


def pinned(troupe: Troupe, map_id: str, **body: Any) -> dict[str, Any]:
    made = pin(troupe, map_id, **body)
    assert made.status_code == 201, made.text
    return made.json()


def location(troupe: Troupe, name: str, **body: Any) -> str:
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/locations", json={"name": name, "rating": 2, **body}
    )
    assert made.status_code == 201, made.text
    return str(made.json()["id"])


def with_haven(troupe: Troupe, character_id: str) -> str:
    """The character's Haven on the troupe's list, staff given it a dot of Haven."""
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
    name = troupe.session.get_one(Character, uuid.UUID(character_id)).name
    return location(troupe, f"{name}'s Haven", kind="haven", rating=1, haven_of_id=character_id)


def today(troupe: Troupe) -> date:
    """Today on the troupe's clock, by which a claim is current."""
    return troupe_zones.rule_day(troupe.session.get_one(TroupeRecord, uuid.UUID(troupe.id)))


def read(person: Person, map_id: str) -> dict[str, Any]:
    got = person.client.get(f"/maps/{map_id}")
    assert got.status_code == 200, got.text
    return got.json()


def names(seen: dict[str, Any]) -> tuple[set[str], set[str]]:
    """The areas' and pins' names a reader sees."""
    return {a["name"] for a in seen["areas"]}, {p["name"] for p in seen["pins"]}


# --- keeping the maps ---------------------------------------------------------------------


def test_running_staff_keep_the_maps_and_the_first_is_main(troupe: Troupe) -> None:
    city = made_map(troupe)
    assert city["main"] is True and city["kind"] == "image" and city["image"] is None
    assert city["can_edit"] is True and city["view"] is None
    outside = made_map(
        troupe,
        "Outside the city",
        kind="world",
        view={"lat": 51.45, "lon": -2.59, "zoom": 12},
        bounds=[-2.7, 51.4, -2.5, 51.5],
    )
    assert outside["main"] is False
    assert outside["view"] == {"lat": 51.45, "lon": -2.59, "zoom": 12}
    assert outside["bounds"] == [-2.7, 51.4, -2.5, 51.5]

    # A real-world map says where it opens; a picture map has no view.
    assert add_map(troupe, "Nowhere", kind="world").status_code == 422
    assert add_map(troupe, "Odd", view={"lat": 0, "lon": 0, "zoom": 1}).status_code == 422
    assert add_map(troupe, "  The   city ").status_code == 409

    url = f"/troupes/{troupe.id}/maps"
    for person in (troupe.lead, troupe.storyteller, troupe.assistant, troupe.custodian):
        listed = person.client.get(url)
        assert [m["name"] for m in listed.json()] == ["The city", "Outside the city"]

    # Main moves; the order changes.
    made_main = troupe.assistant.client.patch(f"/maps/{outside['id']}", json={"main": True})
    assert made_main.json()["main"] is True
    reordered = troupe.assistant.client.put(
        f"{url}/order", json={"ids": [outside["id"], city["id"]]}
    )
    assert [(m["name"], m["main"]) for m in reordered.json()] == [
        ("Outside the city", True),
        ("The city", False),
    ]
    assert troupe.assistant.client.put(f"{url}/order", json={"ids": [city["id"]]}).status_code == (
        422
    )

    renamed = troupe.assistant.client.patch(
        f"/maps/{outside['id']}",
        json={"name": "The county", "view": {"lat": 51, "lon": -2, "zoom": 9}, "bounds": None},
    ).json()
    assert (renamed["name"], renamed["view"]["zoom"], renamed["bounds"]) == ("The county", 9, None)
    assert (
        troupe.assistant.client.patch(
            f"/maps/{city['id']}", json={"view": {"lat": 1, "lon": 1, "zoom": 1}}
        ).status_code
        == 422
    )

    # Deleting the main map makes the next one main.
    assert troupe.assistant.client.delete(f"/maps/{outside['id']}").status_code == 204
    [left] = troupe.assistant.client.get(url).json()
    assert (left["name"], left["main"]) == ("The city", True)

    messages = [e["message"] for e in troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()]
    assert any("added the map The city" in m for m in messages)
    assert any("made Outside the city the troupe's main map" in m for m in messages)
    assert any("removed the map The county" in m for m in messages)


def test_a_world_map_shows_one_of_horatios_tile_areas(troupe: Troupe, session: Session) -> None:
    area = MapTileArea(west=-2.7, south=51.4, east=-2.5, north=51.5, max_zoom=15, state="ready")
    session.add(area)
    session.flush()
    world = made_map(troupe, "Bristol", kind="world", view={"lat": 51.45, "lon": -2.59, "zoom": 12})
    assert world["tile_area"] is None
    linked = troupe.assistant.client.patch(
        f"/maps/{world['id']}", json={"tile_area_id": str(area.id)}
    ).json()
    assert linked["tile_area"]["id"] == str(area.id)
    assert linked["tile_area"]["style"] and linked["tile_area"]["credits"]
    member_character(troupe, troupe.player, "Agnes")
    assert read(troupe.player, world["id"])["tile_area"]["id"] == str(area.id)

    missing = {"tile_area_id": str(uuid.uuid4())}
    assert troupe.assistant.client.patch(f"/maps/{world['id']}", json=missing).status_code == 422
    picture = made_map(troupe)
    tiled = troupe.assistant.client.patch(
        f"/maps/{picture['id']}", json={"tile_area_id": str(area.id)}
    )
    assert tiled.status_code == 422
    cleared = troupe.assistant.client.patch(f"/maps/{world['id']}", json={"tile_area_id": None})
    assert cleared.json()["tile_area"] is None


def test_only_running_staff_keep_maps_and_only_members_see_them(troupe: Troupe) -> None:
    city = made_map(troupe)
    member_character(troupe, troupe.player, "Agnes")
    for person in (troupe.narrator, troupe.player):
        assert add_map(troupe, "Mine", by=person).status_code == 403, person.email
        assert person.client.patch(f"/maps/{city['id']}", json={"name": "x"}).status_code == 403
        assert person.client.delete(f"/maps/{city['id']}").status_code == 403
        assert draw(troupe, city["id"], by=person, kind="district", name="x").status_code == 403
        assert pin(troupe, city["id"], by=person, label="x").status_code == 403
        assert read(person, city["id"])["can_edit"] is False
    # Not a member: the troupe's maps aren't there.
    other = sign_up(troupe.client_for, "outsider")
    new_character(troupe, other, "Wanderer")
    for person in (troupe.stranger, other):
        assert person.client.get(f"/troupes/{troupe.id}/maps").status_code == 404
        assert person.client.get(f"/maps/{city['id']}").status_code == 404
        assert add_map(troupe, "Theirs", by=person).status_code == 404
    # The custodian, with custodian access on, keeps them as staff do.
    assert add_map(troupe, "Custodian's", by=troupe.custodian).status_code == 201
    unswitched = sign_up(
        troupe.client_for, "dormant", custodian=True, session=troupe.session, switched_on=False
    )
    assert unswitched.client.get(f"/maps/{city['id']}").status_code == 404


def test_an_archived_troupes_maps_are_only_the_custodians(troupe: Troupe, session: Session) -> None:
    city = made_map(troupe)
    member_character(troupe, troupe.player, "Agnes")
    session.get_one(TroupeRecord, uuid.UUID(troupe.id)).archived_at = datetime.now(UTC)
    session.flush()
    for person in (troupe.lead, troupe.assistant, troupe.player):
        assert person.client.get(f"/maps/{city['id']}").status_code == 404, person.email
    assert read(troupe.custodian, city["id"])["name"] == "The city"


def test_a_picture_map_keeps_its_picture_whole(troupe: Troupe, kept: Path) -> None:
    city = made_map(troupe)
    member_character(troupe, troupe.player, "Agnes")
    url = f"/maps/{city['id']}/image"
    up = troupe.assistant.client.post(
        url, files={"file": ("city.png", photo((5000, 2500), "PNG", mode="RGBA"), "image/png")}
    )
    assert up.status_code == 200, up.text
    image = up.json()["image"]
    assert (image["width"], image["height"]) == (4096, 2048)
    for name, size in (("full.webp", (4096, 2048)), ("1024.webp", (1024, 512))):
        got = troupe.player.client.get(f"{image['url'].removeprefix('/api')}/{name}")
        assert got.status_code == 200, got.text
        picture = Image.open(BytesIO(got.content))
        assert picture.size == size and picture.mode == "RGBA"
        assert troupe.stranger.client.get(
            f"{image['url'].removeprefix('/api')}/{name}"
        ).status_code == (404)

    # A small one is never made bigger; the one it replaces goes.
    again = troupe.assistant.client.post(
        url, files={"file": ("city.jpg", photo((800, 600)), "image/jpeg")}
    ).json()["image"]
    assert (again["width"], again["height"]) == (800, 600)
    assert troupe.player.client.get(
        f"{image['url'].removeprefix('/api')}/full.webp"
    ).status_code == (404)
    assert len(list(kept.rglob("full.webp"))) == 1

    refused = troupe.assistant.client.post(
        url, files={"file": ("city.png", b"not a picture", "image/png")}
    )
    assert refused.status_code == 422
    assert (
        troupe.player.client.post(
            url, files={"file": ("city.jpg", photo(), "image/jpeg")}
        ).status_code
        == 403
    )
    world = made_map(troupe, "World", kind="world", view={"lat": 0, "lon": 0, "zoom": 2})
    assert (
        troupe.assistant.client.post(
            f"/maps/{world['id']}/image", files={"file": ("city.jpg", photo(), "image/jpeg")}
        ).status_code
        == 409
    )

    # Deleting the map takes its picture with it.
    assert troupe.assistant.client.delete(f"/maps/{city['id']}").status_code == 204
    assert not list(kept.rglob("*.webp"))


# --- drawing on a map ---------------------------------------------------------------------


def test_areas_are_checked_and_a_claim_ended_is_kept_as_history(troupe: Troupe) -> None:
    city = made_map(troupe)["id"]
    agnes = member_character(troupe, troupe.player, "Agnes")
    outsider = new_character(troupe, troupe.stranger, "Stray")

    assert draw(troupe, city, kind="district").status_code == 422  # no name
    assert draw(troupe, city, kind="district", name="Old Town", points=SQUARE[:2]).status_code == (
        422
    )
    off = [[0.1, 0.1], [1.5, 0.1], [0.4, 0.4]]
    assert draw(troupe, city, kind="district", name="Old Town", points=off).status_code == 422
    assert draw(troupe, city, kind="claim", name="Docks").status_code == 422  # no claimant
    assert draw(troupe, city, kind="claim", claimant="named").status_code == 422  # no name
    assert (
        draw(troupe, city, kind="claim", claimant="character", claimant_id=outsider).status_code
        == 422
    )
    assert (
        draw(
            troupe,
            city,
            kind="claim",
            claimant="sect",
            claimant_name="Camarilla",
            starts_on="2026-05-01",
            ends_on="2026-04-01",
        ).status_code
        == 422
    )

    seen = drawn(
        troupe,
        city,
        kind="claim",
        name="The Barony of the Docks",
        claimant="character",
        claimant_id=agnes,
        claimant_title="Baron",
        # Whatever a claim doesn't use is cleared.
        territory_id=str(uuid.uuid4()),
        starts_on="2026-01-01",
    )
    [claim] = seen["areas"]
    assert claim["claimant"] == {
        "kind": "character",
        "character_id": agnes,
        "name": "Agnes",
        "title": "Baron",
        "sect": None,
        "colour": "#7f7f7f",
    }
    assert claim["current"] is True and claim["territory_id"] is None

    url = f"/maps/{city}/areas/{claim['id']}"
    ends_on = today(troupe).isoformat()
    ended = troupe.assistant.client.patch(url, json={"ends_on": ends_on}).json()
    [claim] = ended["areas"]
    assert claim["current"] is False and claim["ends_on"] == ends_on
    messages = [e["message"] for e in troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()]
    assert any(
        "ended a domain claim on The city" in m and "claimed by Baron Agnes" in m for m in messages
    ), messages

    assert troupe.assistant.client.delete(url).json()["areas"] == []
    assert troupe.player.client.delete(url).status_code == 403


def test_a_claim_outlives_its_claimant_npc_by_name(troupe: Troupe) -> None:
    city = made_map(troupe)["id"]
    made = troupe.storyteller.client.post(f"/troupes/{troupe.id}/npcs", json={"name": "Jacques"})
    assert made.status_code == 201, made.text
    jacques = made.json()["id"]
    drawn(
        troupe,
        city,
        kind="claim",
        claimant="character",
        claimant_id=jacques,
        claimant_title="Baron",
        claimant_sect="Sabbat",
    )
    assert troupe.storyteller.client.delete(f"/characters/{jacques}").status_code == 204
    [claim] = read(troupe.assistant, city)["areas"]
    assert claim["claimant"] == {
        "kind": "named",
        "character_id": None,
        "name": "Jacques",
        "title": "Baron",
        "sect": "Sabbat",
        "colour": "#fa1900",
    }


def test_a_territory_has_one_shape_on_a_map(troupe: Troupe, session: Session) -> None:
    session.get_one(TroupeRecord, uuid.UUID(troupe.id)).feeding_territories = True
    session.flush()
    city = made_map(troupe)["id"]
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/feeding-territories", json={"name": "Docks", "size": "small"}
    )
    docks = made.json()["id"]
    shape = drawn(troupe, city, kind="territory", territory_id=docks)["areas"][0]
    assert shape["name"] == "Docks" and shape["territory_id"] == docks
    assert draw(troupe, city, kind="territory", territory_id=docks).status_code == 409
    assert draw(troupe, city, kind="territory", territory_id=str(uuid.uuid4())).status_code == 422
    assert draw(troupe, city, kind="territory").status_code == 422


def listed(person: Person, troupe: Troupe) -> dict[str, dict[str, Any]]:
    """The territories' list as a reader has it, by name."""
    got = person.client.get(f"/troupes/{troupe.id}/feeding-territories")
    assert got.status_code == 200, got.text
    return {t["name"]: t for t in got.json()}


def test_the_territories_list_says_which_maps_show_each(
    troupe: Troupe, session: Session, kept: Path
) -> None:
    """Show on the map and Draw it (#1623): only maps that can be drawn, and only running
    staff are offered one to draw on."""
    record = session.get_one(TroupeRecord, uuid.UUID(troupe.id))
    record.feeding, record.feeding_territories = "book", True
    session.flush()
    member_character(troupe, troupe.player, "Agnes")
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/feeding-territories", json={"name": "Docks", "size": "small"}
    )
    docks = made.json()["id"]

    def way(person: Person) -> tuple[list[str], bool, list[str]]:
        row = listed(person, troupe)["Docks"]
        shown, draws = ([m["name"] for m in row[k]] for k in ("shown_on", "draw_on"))
        return shown, row["undrawn"], draws

    # No map, then one with no picture yet and a real-world one with no part of the world.
    assert way(troupe.storyteller) == ([], False, [])
    city = made_map(troupe)["id"]
    made_map(troupe, "The world", kind="world", view={"lat": 43.6, "lon": -79.4, "zoom": 12})
    assert way(troupe.storyteller) == ([], False, [])
    # Drawn where it can't be shown, it is neither shown nor called undrawn.
    drawn(troupe, city, kind="territory", territory_id=docks)
    assert way(troupe.storyteller) == way(troupe.player) == ([], False, [])

    harbour = made_map(troupe, "The harbour")["id"]
    for each in (city, harbour):
        sent = troupe.assistant.client.post(
            f"/maps/{each}/image", files={"file": ("map.jpg", photo(), "image/jpeg")}
        )
        assert sent.status_code == 200, sent.text
    assert way(troupe.assistant) == way(troupe.player) == (["The city"], False, [])

    troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/feeding-territories", json={"name": "Quay", "size": "small"}
    )
    quay = listed(troupe.assistant, troupe)["Quay"]
    assert (quay["shown_on"], quay["undrawn"]) == ([], True)
    assert [m["name"] for m in quay["draw_on"]] == ["The city", "The harbour"]
    for person in (troupe.player, troupe.narrator):
        theirs = listed(person, troupe)["Quay"]
        assert (theirs["shown_on"], theirs["undrawn"], theirs["draw_on"]) == ([], True, [])


def test_a_revoked_territory_is_put_back_with_its_shapes(troupe: Troupe, session: Session) -> None:
    record = session.get_one(TroupeRecord, uuid.UUID(troupe.id))
    record.feeding, record.feeding_territories = "book", True
    session.flush()
    member_character(troupe, troupe.player, "Agnes")
    city = made_map(troupe)["id"]
    url = f"/troupes/{troupe.id}/feeding-territories"
    staff = troupe.assistant.client
    docks = staff.post(url, json={"name": "Docks", "size": "small"}).json()["id"]
    drawn(troupe, city, kind="territory", territory_id=docks)

    assert staff.delete(f"{url}/{docks}").status_code == 204
    assert listed(troupe.player, troupe) == {}
    assert names(read(troupe.player, city))[0] == set()

    assert troupe.player.client.post(f"{url}/{docks}/restore").status_code == 403
    back = staff.post(f"{url}/{docks}/restore")
    assert back.status_code == 200 and back.json()["name"] == "Docks", back.text
    assert set(listed(troupe.player, troupe)) == {"Docks"}
    assert names(read(troupe.player, city))[0] == {"Docks"}
    # Again changes nothing; and one whose name was taken since is refused.
    assert staff.post(f"{url}/{docks}/restore").status_code == 200
    staff.delete(f"{url}/{docks}")
    staff.post(url, json={"name": "Docks", "size": "large"})
    assert staff.post(f"{url}/{docks}/restore").status_code == 409


def test_a_territory_is_changed_completely_from_the_map_and_put_back(troupe: Troupe) -> None:
    """Its name, size, area and holder together (#1622), as its list has them; and an Undo
    puts back exactly what was there, or is refused with the reason."""
    set_feeding(troupe, feeding="book", territories=True)
    agnes = member_character(troupe, troupe.player, "Agnes")
    stella = vampire(troupe, troupe.assistant, "Stella", "Toreador")
    city, harbour = (made_map(troupe, name)["id"] for name in ("The city", "The harbour"))
    staff = troupe.assistant.client
    list_url = f"/troupes/{troupe.id}/feeding-territories"
    pack = {"holder_kind": "named", "held_by": "The Dockers", "holder_ids": [agnes]}
    made = staff.post(
        list_url, json={"name": "Docks", "size": "small", "area": "By the river", **pack}
    )
    assert made.status_code == 201, made.text
    docks = made.json()["id"]
    for each in (city, harbour):
        drawn(troupe, each, kind="territory", territory_id=docks)
    before = listed(troupe.assistant, troupe)["Docks"]
    shape = area_named(read(troupe.assistant, city), "Docks")
    facts = {"size": "small", "size_name": "Small", "vessels": 2, "area": "By the river"}
    poacher = {"character_id": stella, "name": "Stella", "may_feed": False}
    assert shape["territory"] == {**facts, "feeders": [poacher]}
    url = f"/maps/{city}/areas/{shape['id']}"

    change = {
        "territory": {"name": "Old Docks", "size": "large", "area": "Past the bridge"},
        "holder": {"kind": "clan", "clan": "Toreador"},
    }
    for person in (troupe.player, troupe.narrator):
        assert person.client.patch(url, json=change).status_code == 403
    changed = staff.patch(url, json=change)
    assert changed.status_code == 200, changed.text
    # The answer has what its card says as it is now: who may feed there too (#1621).
    card = area_named(changed.json(), "Old Docks")["territory"]
    assert (card["vessels"], card["area"]) == (10, "Past the bridge")
    assert feeds(changed.json())["Old Docks"] == {"Stella": True}
    after = listed(troupe.player, troupe)["Old Docks"]
    assert (after["size"], after["area"], after["holder_words"]) == (
        "large",
        "Past the bridge",
        "the Toreador",
    )
    # On every map, as a player sees it too.
    other = area_named(read(troupe.player, harbour), "Old Docks")
    assert (other["territory"]["size"], other["territory"]["area"]) == ("large", "Past the bridge")
    assert other["holder"]["words"] == "the Toreador"

    # Undone, all of it, the words and who may feed there among it.
    undo = {
        "territory": {"name": "Docks", "size": "small", "area": "By the river"},
        "holder": {"kind": "named", "held_by": "The Dockers", "holder_ids": [agnes]},
    }
    assert staff.patch(url, json=undo).status_code == 200
    assert listed(troupe.assistant, troupe)["Docks"] == before

    # The details alone leave who holds it.
    assert staff.patch(url, json={"territory": change["territory"]}).status_code == 200
    renamed = listed(troupe.assistant, troupe)["Old Docks"]
    assert (renamed["held_by"], renamed["holder_ids"]) == ("The Dockers", [agnes])
    # Its name taken since: refused, and nothing of the change is kept.
    staff.post(list_url, json={"name": "Docks", "size": "small"})
    refused = staff.patch(url, json=undo)
    assert refused.status_code == 409
    assert "already a territory called 'Docks'" in refused.json()["detail"]
    assert listed(troupe.assistant, troupe)["Old Docks"] == renamed
    # A name and a size are needed, and only a territory has them.
    blank = {"name": " ", "size": "small", "area": ""}
    assert staff.patch(url, json={"territory": blank}).status_code == 422
    district = drawn(troupe, city, kind="district", name="Old Town")
    town = area_named(district, "Old Town")["id"]
    wrong = staff.patch(f"/maps/{city}/areas/{town}", json={"territory": change["territory"]})
    assert wrong.status_code == 422


# A Prince's domain on the left of the picture, a Baron's on the right (#1543).
WEST = [[0.0, 0.0], [0.5, 0.0], [0.5, 1.0], [0.0, 1.0]]
EAST = [[0.5, 0.0], [1.0, 0.0], [1.0, 1.0], [0.5, 1.0]]
EAST_SQUARE = [[0.6, 0.1], [0.9, 0.1], [0.9, 0.4], [0.6, 0.4]]
LOW_SQUARE = [[0.1, 0.6], [0.4, 0.6], [0.4, 0.9], [0.1, 0.9]]


def area_named(seen: dict[str, Any], name: str) -> dict[str, Any]:
    return next(a for a in seen["areas"] if a["name"] == name)


def test_domains_hold_their_own_clan_territories_personal_domains_and_racks(
    troupe: Troupe, session: Session
) -> None:
    set_feeding(troupe, feeding="book", territories=True)
    member_character(troupe, troupe.player, "Agnes")
    city = made_map(troupe)["id"]
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npcs", json={"name": "Jacques", "wizard": False}
    )
    jacques = made.json()["id"]
    camarilla = {"kind": "claim", "claimant": "sect", "claimant_name": "Camarilla"}
    prince = area_named(
        drawn(troupe, city, **camarilla, name="Prince's domain", points=WEST), "Prince's domain"
    )["id"]
    baron = {"claimant": "character", "claimant_id": jacques, "claimant_title": "Baron"}
    barony = area_named(
        drawn(troupe, city, kind="claim", **baron, name="The Barony", points=EAST), "The Barony"
    )["id"]
    unclaimed = drawn(troupe, city, kind="claim", claimant="unclaimed", points=SQUARE)
    nobody = next(a["id"] for a in unclaimed["areas"] if a["claimant"]["kind"] == "unclaimed")

    def territory(name: str, domain: str, holder: dict[str, Any], **body: Any) -> Any:
        new = {"name": name, "size": "small"}
        return draw(
            troupe,
            city,
            kind="territory",
            new_territory=new,
            holder=holder,
            domain_id=domain,
            **body,
        )

    # A clan's territory in the Prince's domain, in the clan's colour.
    made = territory("Rose Quarter", prince, {"kind": "clan", "clan": "Toreador"})
    assert made.status_code == 201, made.text
    rose = area_named(made.json(), "Rose Quarter")
    assert rose["domain_id"] == prince
    assert rose["holder"] == {
        "kind": "clan",
        "clan": "Toreador",
        "character_id": None,
        "words": "the Toreador",
        "colour": "#e72b99",
        "held_by": "",
        "holder_ids": [],
    }
    # A shape reaching out of the domain is refused, and so is land no one claims.
    outside = territory(
        "Across", prince, {"kind": "unassigned"}, points=[[0.4, 0.1], [0.6, 0.1], [0.5, 0.3]]
    )
    assert outside.status_code == 422
    assert "outside the border of Prince's domain" in outside.json()["detail"]
    assert territory("Nowhere", nobody, {"kind": "unassigned"}).status_code == 422

    # The Baron's personal domain, in the barony; a Rack in each domain, and one only.
    made = territory(
        "Jacques's Docks",
        barony,
        {"kind": "character", "character_id": jacques},
        points=EAST_SQUARE,
    )
    assert made.status_code == 201, made.text
    docks = area_named(made.json(), "Jacques's Docks")
    assert (docks["domain_id"], docks["holder"]["kind"], docks["holder"]["words"]) == (
        barony,
        "character",
        "Jacques",
    )
    assert docks["holder"]["character_id"] == jacques
    rack = territory("Union Square", prince, {"kind": "rack"}, points=LOW_SQUARE)
    assert rack.status_code == 201, rack.text
    second = territory("Second Rack", prince, {"kind": "rack"}, points=LOW_SQUARE)
    assert second.status_code == 409
    assert "Prince's domain has its Rack already: Union Square." in second.json()["detail"]
    east_rack = [[0.6, 0.6], [0.9, 0.6], [0.9, 0.9], [0.6, 0.9]]
    assert territory("Fish Market", barony, {"kind": "rack"}, points=east_rack).status_code == 201

    # Each domain keeps its own territories.
    seen = read(troupe.storyteller, city)
    held = {a["name"]: a["domain_id"] for a in seen["areas"] if a["kind"] == "territory"}
    assert held == {
        "Rose Quarter": prince,
        "Union Square": prince,
        "Jacques's Docks": barony,
        "Fish Market": barony,
    }

    # Reassigned: to another clan; then the Rack, which the domain has already.
    url = f"/maps/{city}/areas/{rose['id']}"
    to_ventrue = troupe.assistant.client.patch(
        url, json={"holder": {"kind": "clan", "clan": "Ventrue"}}
    )
    assert to_ventrue.status_code == 200, to_ventrue.text
    assert area_named(to_ventrue.json(), "Rose Quarter")["holder"]["colour"] == "#5177ec"
    to_rack = troupe.assistant.client.patch(url, json={"holder": {"kind": "rack"}})
    assert to_rack.status_code == 409
    # Moved out of its domain, or its domain's border moved off it: refused, by name.
    moved = troupe.assistant.client.patch(url, json={"points": EAST_SQUARE})
    assert moved.status_code == 422
    shrunk = troupe.assistant.client.patch(
        f"/maps/{city}/areas/{prince}",
        json={"points": [[0.0, 0.5], [0.5, 0.5], [0.5, 1.0], [0.0, 1.0]]},
    )
    assert shrunk.status_code == 422
    assert "would leave Rose Quarter outside Prince's domain" in shrunk.json()["detail"]
    given_up = troupe.assistant.client.patch(
        f"/maps/{city}/areas/{prince}", json={"claimant": "unclaimed"}
    )
    assert given_up.status_code == 422
    # Into no domain, then back into one.
    loose = troupe.assistant.client.patch(url, json={"domain_id": None})
    assert area_named(loose.json(), "Rose Quarter")["domain_id"] is None
    back = troupe.assistant.client.patch(url, json={"domain_id": prince})
    assert area_named(back.json(), "Rose Quarter")["domain_id"] == prince

    # Revoked, it leaves the list and staff still see its shape; and back again.
    list_url = f"/troupes/{troupe.id}/feeding-territories"
    revoked = troupe.assistant.client.patch(url, json={"revoked": True})
    assert area_named(revoked.json(), "Rose Quarter")["territory_archived"] is True
    assert "Rose Quarter" not in {t["name"] for t in troupe.assistant.client.get(list_url).json()}
    restored = troupe.assistant.client.patch(url, json={"revoked": False})
    assert area_named(restored.json(), "Rose Quarter")["territory_archived"] is False
    # Only a territory has a holder; players draw none of it.
    assert (
        troupe.assistant.client.patch(
            f"/maps/{city}/areas/{prince}", json={"revoked": True}
        ).status_code
        == 422
    )
    assert territory_by(troupe, city, troupe.player).status_code == 403

    # The list says who holds each, as the map does.
    listed = {t["name"]: t["holder_words"] for t in troupe.assistant.client.get(list_url).json()}
    assert listed == {
        "Fish Market": "the Rack",
        "Jacques's Docks": "Jacques",
        "Rose Quarter": "the Ventrue",
        "Union Square": "the Rack",
    }

    # A player sees the territories and who holds them, but not which domain a territory is
    # in when its claim is secret.
    troupe.assistant.client.patch(f"/maps/{city}/areas/{barony}", json={"public": False})
    theirs = read(troupe.player, city)
    domains = {a["name"]: a["domain_id"] for a in theirs["areas"] if a["kind"] == "territory"}
    assert domains == {
        "Rose Quarter": prince,
        "Union Square": prince,
        "Jacques's Docks": None,
        "Fish Market": None,
    }
    assert area_named(theirs, "Jacques's Docks")["holder"]["words"] == "Jacques"


def test_a_domains_rack_taken_since_refuses_an_undo(troupe: Troupe) -> None:
    """A territory that was the Rack isn't put back as it once its domain has another
    (#1622); and one stops being the Rack as it moves to a domain that has its own."""
    set_feeding(troupe, feeding="book", territories=True)
    city = made_map(troupe)["id"]
    staff = troupe.assistant.client

    def domain(name: str, points: list[list[float]]) -> str:
        claim = {"kind": "claim", "claimant": "sect", "claimant_name": "Camarilla"}
        return area_named(drawn(troupe, city, **claim, name=name, points=points), name)["id"]

    def rack(name: str, within: str, points: list[list[float]]) -> str:
        body = {"new_territory": {"name": name}, "domain_id": within, "points": points}
        made = drawn(troupe, city, kind="territory", holder={"kind": "rack"}, **body)
        return f"/maps/{city}/areas/{area_named(made, name)['id']}"

    west, east = domain("West", WEST), domain("East", EAST)
    market = rack("Market", west, LOW_SQUARE)
    rack("Wharf", east, EAST_SQUARE)

    # To the other domain, which has its Rack, no longer the Rack itself; and back as it was.
    there = {"points": [[0.6, 0.6], [0.9, 0.6], [0.9, 0.9]], "domain_id": east}
    assert staff.patch(market, json=there).status_code == 409
    moved = staff.patch(market, json={**there, "holder": {"kind": "unassigned"}})
    assert moved.status_code == 200, moved.text
    back = {"points": LOW_SQUARE, "domain_id": west, "holder": {"kind": "rack"}}
    assert staff.patch(market, json=back).status_code == 200

    details = {"name": "Old Market", "size": "large", "area": ""}
    given = {"holder": {"kind": "unassigned"}, "territory": details}
    assert staff.patch(market, json=given).status_code == 200
    rack("Square", west, [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4]])
    undo = {"holder": {"kind": "rack"}, "territory": {"name": "Market", "size": "small"}}
    refused = staff.patch(market, json=undo)
    assert refused.status_code == 409
    assert "West has its Rack already: Square." in refused.json()["detail"]
    kept = listed(troupe.assistant, troupe)["Old Market"]
    assert (kept["size"], kept["holder_kind"]) == ("large", "unassigned")
    # Revoked while it was the Rack, it isn't put back on the list either.
    square = area_named(read(troupe.assistant, city), "Square")
    gone = f"/maps/{city}/areas/{square['id']}"
    assert staff.patch(gone, json={"revoked": True}).status_code == 200
    assert staff.patch(market, json=undo).status_code == 200
    again = staff.patch(gone, json={"revoked": False})
    assert again.status_code == 409
    assert "West has its Rack already: Market." in again.json()["detail"]


# --- what a territory's card says (#1621) -----------------------------------------------


def feeds(seen: dict[str, Any]) -> dict[str, dict[str, bool]]:
    """For each territory on the map, the reader's own characters, and whether each may
    feed there."""
    return {
        a["name"]: {f["name"]: f["may_feed"] for f in a["territory"]["feeders"]}
        for a in seen["areas"]
        if a["kind"] == "territory"
    }


def grounds(troupe: Troupe, agnes: str) -> str:
    """A map with a territory of each kind of holder, one of them Agnes's own."""
    city = made_map(troupe)["id"]
    for held in (
        territory(troupe, "Rose Quarter", "notable", holder_kind="clan", holder_clan="Toreador"),
        territory(troupe, "Agnes's Alley", "small", agnes, holder_kind="character"),
        territory(troupe, "Docks", "small", agnes, held_by="the Harbour Coterie"),
        territory(troupe, "Gold Coast", "large", held_by="the Prince", area="Lakeside mansions"),
        territory(troupe, "Union Square", "large", holder_kind="rack"),
        territory(troupe, "Old Mill", "moderate"),
    ):
        drawn(troupe, city, kind="territory", territory_id=held)
    return city


def test_a_territorys_card_says_what_the_downtime_form_does(troupe: Troupe) -> None:
    set_feeding(troupe, feeding="book", territories=True)
    agnes = vampire(troupe, troupe.player, "Agnes", "Toreador: Ishtarri")
    bram = vampire(troupe, troupe.player, "Bram", "Brujah")
    city = grounds(troupe, agnes)

    seen = read(troupe.player, city)
    coast = area_named(seen, "Gold Coast")["territory"]
    assert {k: v for k, v in coast.items() if k != "feeders"} == {
        "size": "large",
        "size_name": "Large",
        "vessels": 10,
        "area": "Lakeside mansions",
    }
    assert feeds(seen) == {
        "Rose Quarter": {"Agnes": True, "Bram": False},
        "Agnes's Alley": {"Agnes": True, "Bram": False},
        "Docks": {"Agnes": True, "Bram": False},
        "Gold Coast": {"Agnes": False, "Bram": False},
        "Union Square": {"Agnes": True, "Bram": True},
        "Old Mill": {"Agnes": False, "Bram": False},
    }

    # The downtime form says the same of each.
    open_cycle(troupe, new_cycle(troupe))
    for name, character in (("Agnes", agnes), ("Bram", bram)):
        form = feeding_form(troupe.player, character)["territories"]
        assert {t["name"]: t["mine"] for t in form} == {t: f[name] for t, f in feeds(seen).items()}
    assert feeds(read(troupe.player, city)) == feeds(seen)


def test_a_triumphant_character_poaches_nowhere_on_the_map(troupe: Troupe) -> None:
    """As its downtime counts it: from when it joined the open cycle, or now with none."""
    set_feeding(troupe, feeding="book", territories=True)
    agnes = vampire(troupe, troupe.player, "Agnes", "Toreador")
    bram = vampire(troupe, troupe.player, "Bram", "Brujah")
    city = grounds(troupe, agnes)

    def hold(character: str) -> None:
        troupe.session.add(
            HeldStatus(
                character_id=uuid.UUID(character), name="Triumphant", given_on=date(2026, 11, 1)
            )
        )
        troupe.session.flush()

    hold(bram)
    assert all(f["Bram"] for f in feeds(read(troupe.player, city)).values())
    cycle = open_cycle(troupe, new_cycle(troupe))
    # Agnes gains it once the cycle is open, which her downtime doesn't count.
    hold(agnes)
    seen = feeds(read(troupe.player, city))
    assert seen["Gold Coast"] == {"Agnes": False, "Bram": True}
    # The downtime form says the same of every territory (#1635).
    for name, character in (("Agnes", agnes), ("Bram", bram)):
        form = feeding_form(troupe.player, character)["territories"]
        assert {t["name"]: not t["poaching"] for t in form} == {t: f[name] for t, f in seen.items()}
    coast = next(
        t["id"]
        for t in feeding_form(troupe.player, agnes)["territories"]
        if t["name"] == "Gold Coast"
    )
    for character in (agnes, bram):
        assert save_feeding(troupe.player, character, territory=coast).status_code == 200
        submit(troupe.player, character)
    assert character_view(troupe, cycle["id"], "Agnes")["poaching"] == "Gold Coast"
    assert character_view(troupe, cycle["id"], "Bram")["poaching"] is None
    troupe.storyteller.client.post(f"/cycles/{cycle['id']}/close")
    assert feeds(read(troupe.player, city))["Gold Coast"] == {"Agnes": True, "Bram": True}


def test_a_territorys_card_speaks_only_of_the_viewers_own_characters_at_home(
    troupe: Troupe,
) -> None:
    set_feeding(troupe, feeding="book", territories=True)
    other = sign_up(troupe.client_for, "other")
    agnes = vampire(troupe, troupe.player, "Agnes", "Toreador")
    vampire(troupe, other, "Bram", "Brujah")
    # Not at home here; and one with no clan, which does not feed.
    new_character(troupe, troupe.player, "Wanda", clan="Toreador")
    member_character(troupe, troupe.player, "Clanless")
    city = grounds(troupe, agnes)
    claim = {"kind": "claim", "claimant": "sect", "claimant_name": "Camarilla", "name": "Domain"}
    domain = area_named(drawn(troupe, city, **claim), "Domain")["id"]

    # Bram's player edits the domain, and reads no more than a player.
    bram = troupe.session.scalars(select(Character).where(Character.name == "Bram")).one()
    granted = troupe.storyteller.client.put(
        f"/maps/{city}/areas/{domain}/editors/{bram.id}", json={"level": "feeding"}
    )
    assert granted.status_code == 200, granted.text
    # Agnes patrols her territory, which the map never says.
    open_cycle(troupe, new_cycle(troupe))
    docks = area_named(read(troupe.player, city), "Docks")["territory_id"]
    patrol = [{"territory_id": docks, "actions": 1}]
    assert save_feeding(troupe.player, agnes, patrols=patrol).status_code == 200

    assert {tuple(f) for f in feeds(read(troupe.player, city)).values()} == {("Agnes",)}
    edits = read(other, city)
    assert [e["domain_id"] for e in edits["editing"]] == [domain]
    assert {tuple(f) for f in feeds(edits).values()} == {("Bram",)}
    # Staff with no character here have the facts alone, until they play one.
    seen = read(troupe.storyteller, city)
    assert area_named(seen, "Gold Coast")["territory"]["vessels"] == 10
    assert {tuple(f) for f in feeds(seen).values()} == {()}
    vampire(troupe, troupe.storyteller, "Stella", "Toreador")
    seen = read(troupe.storyteller, city)
    assert feeds(seen)["Rose Quarter"] == {"Stella": True}
    assert feeds(seen)["Docks"] == {"Stella": False}
    for person in (troupe.player, other, troupe.storyteller):
        assert "patrol" not in str(read(person, city)).lower()

    # One off the list, which staff alone see, is no one's to feed in; nor is any while
    # territories aren't played.
    gone = troupe.storyteller.client.delete(f"/troupes/{troupe.id}/feeding-territories/{docks}")
    assert gone.status_code == 204
    assert feeds(read(troupe.storyteller, city))["Docks"] == {}
    set_feeding(troupe, feeding="book", territories=False)
    assert {tuple(f) for f in feeds(read(troupe.storyteller, city)).values()} == {()}


def territory_by(troupe: Troupe, city: str, person: Person) -> Any:
    return draw(
        troupe,
        city,
        by=person,
        kind="territory",
        new_territory={"name": "Players' ground", "size": "small"},
    )


def test_staff_choose_the_colours_of_clan_territories(troupe: Troupe) -> None:
    url = f"/troupes/{troupe.id}/clan-colours"
    member_character(troupe, troupe.player, "Agnes")
    colours = troupe.player.client.get(url).json()
    assert colours["can_edit"] is False
    toreador = next(c for c in colours["clans"] if c["clan"] == "Toreador")
    assert toreador == {
        "clan": "Toreador",
        "colour": "#e72b99",
        "default": "#e72b99",
        "changed": False,
    }
    assert all(":" not in c["clan"] for c in colours["clans"])
    assert troupe.stranger.client.get(url).status_code == 404

    body = {"clan": "Toreador", "colour": "#3366CC"}
    assert troupe.player.client.put(url, json=body).status_code == 403
    changed = troupe.storyteller.client.put(url, json=body)
    assert changed.status_code == 200, changed.text
    toreador = next(c for c in changed.json()["clans"] if c["clan"] == "Toreador")
    assert (toreador["colour"], toreador["changed"]) == ("#3366cc", True)
    assert (
        troupe.storyteller.client.put(
            url, json={"clan": "Pirates", "colour": "#000000"}
        ).status_code
        == 422
    )
    assert (
        troupe.storyteller.client.put(url, json={"clan": "Toreador", "colour": "red"}).status_code
        == 422
    )
    setup = troupe.storyteller.client.get(f"/troupes/{troupe.id}/setup").json()
    assert "clan_colours" in setup["changed"]

    back = troupe.storyteller.client.put(url, json={"clan": "Toreador", "colour": None})
    toreador = next(c for c in back.json()["clans"] if c["clan"] == "Toreador")
    assert (toreador["colour"], toreador["changed"]) == ("#e72b99", False)


def sect_colour(colours: dict[str, Any], sect: str) -> tuple[str, bool]:
    return next((c["colour"], c["changed"]) for c in colours["sects"] if c["sect"] == sect)


def test_staff_choose_the_colours_of_sects_domains(troupe: Troupe) -> None:
    """#1628: as the clans', and in the troupe's log."""
    url = f"/troupes/{troupe.id}/sect-colours"
    member_character(troupe, troupe.player, "Agnes")
    colours = troupe.player.client.get(url).json()
    assert colours["can_edit"] is False
    assert sect_colour(colours, "Camarilla") == ("#0578ff", False)
    assert troupe.stranger.client.get(url).status_code == 404

    city = made_map(troupe)["id"]
    drawn(troupe, city, kind="claim", claimant="sect", claimant_name="Camarilla")
    body = {"sect": "Camarilla", "colour": "#3366CC"}
    assert troupe.player.client.put(url, json=body).status_code == 403
    changed = troupe.assistant.client.put(url, json=body)
    assert changed.status_code == 200, changed.text
    assert sect_colour(changed.json(), "Camarilla") == ("#3366cc", True)
    [claim] = read(troupe.player, city)["areas"]
    assert (claim["claimant"]["sect"], claim["claimant"]["colour"]) == ("Camarilla", "#3366cc")
    for refused in ({"sect": "Pirates", "colour": "#000000"}, {"sect": "Sabbat", "colour": "red"}):
        assert troupe.storyteller.client.put(url, json=refused).status_code == 422
    setup = troupe.storyteller.client.get(f"/troupes/{troupe.id}/setup").json()
    assert "sect_colours" in setup["changed"]
    messages = [e["message"] for e in troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()]
    assert any(
        m.endswith("changed the colour of Camarilla domains on the troupe's maps to #3366cc.")
        for m in messages
    ), messages

    back = troupe.storyteller.client.put(url, json={"sect": "Camarilla", "colour": None})
    assert sect_colour(back.json(), "Camarilla") == ("#0578ff", False)


def test_a_claim_by_a_character_or_someone_named_is_given_a_sect(troupe: Troupe) -> None:
    """#1628: staff say the sect; the claim is grey until they do."""
    city = made_map(troupe)["id"]
    agnes = member_character(troupe, troupe.player, "Agnes")
    seen = drawn(troupe, city, kind="claim", claimant="named", claimant_name="The Wharf Rats")
    [claim] = seen["areas"]
    assert (claim["claimant"]["sect"], claim["claimant"]["colour"]) == (None, "#7f7f7f")

    def change(**body: Any) -> tuple[str | None, str]:
        changed = troupe.assistant.client.patch(f"/maps/{city}/areas/{claim['id']}", json=body)
        assert changed.status_code == 200, changed.text
        [now] = changed.json()["areas"]
        return now["claimant"]["sect"], now["claimant"]["colour"]

    assert change(claimant_sect=" Anarch ") == ("Anarch", "#558c41")
    assert change(claimant="character", claimant_id=agnes) == ("Anarch", "#558c41")
    # Any other change leaves it; a sect of the troupe's own has a colour too.
    assert change(name="The Docks") == ("Anarch", "#558c41")
    assert change(claimant_sect="Court of Ash") == ("Court of Ash", "#eb2d7d")
    messages = [e["message"] for e in troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()]
    assert any("The Docks, claimed by Agnes (Court of Ash)" in m for m in messages), messages
    assert change(claimant_sect="") == (None, "#7f7f7f")
    # Land declared unclaimed is no sect's, and a sect's claim is that sect's.
    assert change(claimant="unclaimed", claimant_id=None, claimant_sect="Anarch") == (
        None,
        "#7f7f7f",
    )
    assert change(claimant="sect", claimant_name="Sabbat", claimant_sect="Anarch") == (
        "Sabbat",
        "#fa1900",
    )


def test_pins_are_placed_for_locations_or_labelled(troupe: Troupe, session: Session) -> None:
    city = made_map(troupe)["id"]
    world = made_map(troupe, "World", kind="world", view={"lat": 0, "lon": 0, "zoom": 2})["id"]
    bank = location(troupe, "The Bank")

    assert pin(troupe, city).status_code == 422  # neither a location nor a label
    assert pin(troupe, city, label="X", x=1.2).status_code == 422
    assert pin(troupe, world, label="Bristol", x=-2.59, y=51.45).status_code == 201
    assert pin(troupe, world, label="Nowhere", x=-200, y=51).status_code == 422

    seen = pinned(troupe, city, location_id=bank, label="ignored", public=True)
    [placed] = seen["pins"]
    assert (placed["name"], placed["layer"], placed["public"]) == ("The Bank", "locations", False)
    assert placed["movable"] is True and placed["auto"] is False
    assert pin(troupe, city, location_id=bank).status_code == 409

    # Another troupe's location can't be pinned.
    other = troupe.custodian.client.post(
        "/troupes", json={"name": "Court of Ash", "lead_handle": troupe.lead.handle}
    ).json()["id"]
    theirs = troupe.lead.client.post(
        f"/troupes/{other}/locations", json={"name": "Elsewhere", "rating": 1}
    ).json()["id"]
    assert pin(troupe, city, location_id=theirs).status_code == 422

    # Moving a pin placed from an address makes it a hand-placed one (#1523).
    row = session.get_one(MapPin, uuid.UUID(placed["id"]))
    row.auto, row.placed_from = True, "1 Corn Street"
    session.flush()
    url = f"/maps/{city}/pins/{placed['id']}"
    moved = troupe.assistant.client.patch(url, json={"x": 0.25, "y": 0.75}).json()["pins"][0]
    assert (moved["x"], moved["y"], moved["auto"], moved["placed_from"]) == (0.25, 0.75, False, "")
    locked = troupe.assistant.client.patch(url, json={"locked": True}).json()["pins"][0]
    assert locked["locked"] is True and locked["x"] == 0.25

    # A location's pin goes with the location.
    assert troupe.storyteller.client.delete(f"/locations/{bank}").status_code == 204
    assert read(troupe.assistant, city)["pins"] == []


def pin_named(seen: dict[str, Any], name: str) -> dict[str, Any]:
    return next(p for p in seen["pins"] if p["name"] == name)


def pin_picture(troupe: Troupe, map_id: str, pin_id: str) -> Any:
    return troupe.assistant.client.post(
        f"/maps/{map_id}/pins/{pin_id}/picture",
        files={"file": ("station.jpg", photo((1600, 900)), "image/jpeg")},
    )


def test_a_labelled_pin_has_a_description_and_a_picture(troupe: Troupe, kept: Path) -> None:
    """#1549: staff describe a labelled pin and give it a picture, which players see
    with the pin; its files go with the picture, the pin and the map."""
    member_character(troupe, troupe.player, "Agnes")
    city = made_map(troupe)["id"]
    seen = pinned(troupe, city, label="Central Station", public=True, description="  Trains.  ")
    station = pin_named(seen, "Central Station")
    assert (station["description"], station["picture"]) == ("Trains.", None)
    url = f"/maps/{city}/pins/{station['id']}"

    up = pin_picture(troupe, city, station["id"])
    assert up.status_code == 200, up.text
    picture = pin_named(up.json(), "Central Station")["picture"]
    assert picture.startswith(f"/api{url}/pictures/")
    for name, width in (("1200.webp", 1200), ("600.webp", 600)):
        got = troupe.player.client.get(f"{picture.removeprefix('/api')}/{name}")
        assert got.status_code == 200, got.text
        assert Image.open(BytesIO(got.content)).width == width
    assert troupe.player.client.get(f"{picture.removeprefix('/api')}/full.webp").status_code == 404
    assert troupe.stranger.client.get(f"{picture.removeprefix('/api')}/600.webp").status_code == 404

    # Players see it with the pin; staff's notes stay theirs.
    changed = troupe.assistant.client.patch(
        url, json={"description": "**Trains**", "notes": "Ours"}
    )
    assert changed.status_code == 200, changed.text
    theirs = pin_named(read(troupe.player, city), "Central Station")
    assert (theirs["description"], theirs["picture"], theirs["notes"]) == (
        "**Trains**",
        picture,
        "",
    )
    # Only staff describe it or give it a picture.
    assert troupe.player.client.patch(url, json={"description": "Mine"}).status_code == 403
    assert pin_picture(troupe, city, station["id"]).status_code == 200
    refused = troupe.player.client.post(
        f"{url}/picture", files={"file": ("x.jpg", photo(), "image/jpeg")}
    )
    assert refused.status_code == 403
    assert troupe.player.client.delete(f"{url}/picture").status_code == 403

    # A new picture replaces the one before, whose files go.
    again = pin_named(read(troupe.assistant, city), "Central Station")["picture"]
    assert again != picture
    gone = troupe.assistant.client.get(f"{picture.removeprefix('/api')}/600.webp")
    assert gone.status_code == 404
    assert len(list(kept.rglob("600.webp"))) == 1
    removed = troupe.assistant.client.delete(f"{url}/picture")
    assert pin_named(removed.json(), "Central Station")["picture"] is None
    assert not list(kept.rglob("*.webp"))

    # A location's pin shows its location's, and has none of its own.
    bank = location(troupe, "The Bank")
    seen = pinned(troupe, city, location_id=bank, description="Ignored")
    vault = pin_named(seen, "The Bank")
    assert (vault["description"], vault["picture"]) == ("", None)
    assert pin_picture(troupe, city, vault["id"]).status_code == 409
    # Made a location's pin, a labelled one loses its own, files and all.
    pin_picture(troupe, city, station["id"])
    elsewhere = location(troupe, "The Station")
    made = troupe.assistant.client.patch(url, json={"location_id": elsewhere})
    assert made.status_code == 200, made.text
    now = pin_named(made.json(), "The Station")
    assert (now["description"], now["picture"]) == ("", None)
    assert not list(kept.rglob("*.webp"))

    # Taking the pin off, or deleting the map, takes its picture with it.
    lair = pin_named(pinned(troupe, city, label="The Lair"), "The Lair")
    pin_picture(troupe, city, lair["id"])
    assert troupe.assistant.client.delete(f"/maps/{city}/pins/{lair['id']}").status_code == 200
    assert not list(kept.rglob("*.webp"))
    lair = pin_named(pinned(troupe, city, label="The Lair"), "The Lair")
    pin_picture(troupe, city, lair["id"])
    assert troupe.assistant.client.delete(f"/maps/{city}").status_code == 204
    assert not list(kept.rglob("*.webp"))


def test_a_private_pins_description_and_picture_never_reach_a_player(
    troupe: Troupe, kept: Path
) -> None:
    member_character(troupe, troupe.player, "Agnes")
    city = made_map(troupe)["id"]
    lair = pin_named(
        pinned(troupe, city, label="The Secret Lair", description="Under the bridge"),
        "The Secret Lair",
    )
    picture = pin_named(pin_picture(troupe, city, lair["id"]).json(), "The Secret Lair")["picture"]
    address = f"{picture.removeprefix('/api')}/600.webp"
    assert troupe.assistant.client.get(address).status_code == 200
    for person in (troupe.player, troupe.narrator, troupe.stranger):
        seen = person.client.get(f"/maps/{city}")
        assert "Under the bridge" not in seen.text and picture not in seen.text, person.email
        assert person.client.get(address).status_code == 404, person.email
    # Made public, players see it; made private again, they don't.
    url = f"/maps/{city}/pins/{lair['id']}"
    troupe.assistant.client.patch(url, json={"public": True})
    assert troupe.player.client.get(address).status_code == 200
    troupe.assistant.client.patch(url, json={"public": False})
    assert troupe.player.client.get(address).status_code == 404


# --- who sees what ------------------------------------------------------------------------


class Domain:
    """A map with one of everything on it, and a player and another player each with a
    character at home in the troupe."""

    def __init__(self, troupe: Troupe, session: Session) -> None:
        record = session.get_one(TroupeRecord, uuid.UUID(troupe.id))
        record.feeding, record.feeding_territories = "book", True
        session.flush()
        self.troupe = troupe
        self.other = sign_up(troupe.client_for, "otherplayer")
        self.agnes = member_character(troupe, troupe.player, "Agnes")
        self.bella = member_character(troupe, self.other, "Bella")
        self.map = made_map(troupe)["id"]

        museum = location(troupe, "The Museum", elysium_since=1990)
        warehouse = location(troupe, "The Warehouse")
        hall = location(troupe, "The Old Hall")
        self.game(session, warehouse, ends=timedelta(hours=3))
        self.game(session, hall, ends=-timedelta(days=3))
        havens = [with_haven(troupe, self.agnes), with_haven(troupe, self.bella)]
        docks = location(troupe, "The Docks", control="character", controller_id=self.agnes)
        club = location(
            troupe,
            "The Club",
            control="named",
            controller_name="Victor",
            joint_id=self.agnes,
        )
        bank = location(troupe, "The Bank")
        for each in (museum, warehouse, hall, *havens, docks, club, bank):
            pinned(troupe, self.map, location_id=each)
        pinned(troupe, self.map, label="Central Station", public=True)
        pinned(troupe, self.map, label="The Secret Lair", notes="Staff only")

        drawn(troupe, self.map, kind="district", name="Old Town")
        claim = {"kind": "claim", "claimant": "sect", "claimant_name": "Camarilla"}
        drawn(troupe, self.map, **claim, name="Prince's domain", notes="Weak at the edges")
        drawn(troupe, self.map, **claim, name="Secret claim", public=False)
        day = today(troupe)
        drawn(troupe, self.map, **claim, name="Old claim", ends_on=day.isoformat())
        drawn(
            troupe,
            self.map,
            **claim,
            name="Coming claim",
            starts_on=(day + timedelta(days=30)).isoformat(),
        )
        made = troupe.storyteller.client.post(
            f"/troupes/{troupe.id}/feeding-territories", json={"name": "Docklands", "size": "small"}
        )
        drawn(troupe, self.map, kind="territory", territory_id=made.json()["id"])
        lost = troupe.storyteller.client.post(
            f"/troupes/{troupe.id}/feeding-territories",
            json={"name": "Lost ground", "size": "small"},
        ).json()["id"]
        drawn(troupe, self.map, kind="territory", territory_id=lost)
        archived = troupe.storyteller.client.delete(
            f"/troupes/{troupe.id}/feeding-territories/{lost}"
        )
        assert archived.status_code == 204, archived.text

    def game(self, session: Session, location_id: str, ends: timedelta) -> None:
        end = datetime.now(UTC) + ends
        session.add(
            ScheduledGame(
                troupe_id=uuid.UUID(self.troupe.id),
                starts_at=end - timedelta(hours=5),
                ends_at=end,
                location_id=uuid.UUID(location_id),
            )
        )
        session.flush()


EVERY_AREA = {
    "Old Town",
    "Prince's domain",
    "Secret claim",
    "Old claim",
    "Coming claim",
    "Docklands",
    "Lost ground",
}
EVERY_PIN = {
    "The Museum",
    "The Warehouse",
    "The Old Hall",
    "Agnes's Haven",
    "Bella's Haven",
    "The Docks",
    "The Club",
    "The Bank",
    "Central Station",
    "The Secret Lair",
}
# What everyone in the troupe sees: the districts, the current public claims, the
# territories on the list, the Elysiums, the venue of a game not yet over, and plain
# pins staff make public.
PUBLIC_AREAS = {"Old Town", "Prince's domain", "Docklands"}
PUBLIC_PINS = {"The Museum", "The Warehouse", "Central Station"}


@pytest.fixture
def domain(troupe: Troupe, session: Session) -> Domain:
    return Domain(troupe, session)


def test_running_staff_and_the_custodian_see_everything(domain: Domain) -> None:
    troupe = domain.troupe
    for person in (troupe.lead, troupe.storyteller, troupe.assistant, troupe.custodian):
        seen = read(person, domain.map)
        assert names(seen) == (EVERY_AREA, EVERY_PIN), person.email
        assert seen["can_edit"] is True
    seen = read(troupe.assistant, domain.map)
    notes = {a["name"]: a["notes"] for a in seen["areas"]}
    assert notes["Prince's domain"] == "Weak at the edges"
    lost = next(a for a in seen["areas"] if a["name"] == "Lost ground")
    assert lost["territory_archived"] is True
    layers = {p["name"]: p["layer"] for p in seen["pins"]}
    assert layers["The Museum"] == layers["The Warehouse"] == "elysiums"
    assert layers["Agnes's Haven"] == "havens"
    assert layers["The Bank"] == layers["The Old Hall"] == "locations"
    assert layers["Central Station"] == "labels"
    assert {p["name"] for p in seen["pins"] if p["venue"]} == {"The Warehouse"}


def test_a_player_sees_the_public_layers_and_their_own_places(domain: Domain) -> None:
    """A controller's player seeing where their character's locations are is new with
    #1518: until now they learnt only the names."""
    troupe = domain.troupe
    seen = read(troupe.player, domain.map)
    assert names(seen) == (
        PUBLIC_AREAS,
        PUBLIC_PINS | {"Agnes's Haven", "The Docks", "The Club"},
    )
    assert seen["can_edit"] is False
    mine = {p["name"] for p in seen["pins"] if p["mine"]}
    assert mine == {"Agnes's Haven", "The Docks", "The Club"}
    # Staff's notes aren't theirs. On a picture map they move only their own Haven's
    # pin (#1523): staff place the rest.
    assert all(a["notes"] == "" for a in seen["areas"])
    assert all(p["notes"] == "" for p in seen["pins"])
    assert {p["name"] for p in seen["pins"] if p["movable"]} == {"Agnes's Haven"}

    other = read(domain.other, domain.map)
    assert names(other) == (PUBLIC_AREAS, PUBLIC_PINS | {"Bella's Haven"})


def test_a_narrator_sees_what_a_player_does(domain: Domain) -> None:
    assert names(read(domain.troupe.narrator, domain.map)) == (PUBLIC_AREAS, PUBLIC_PINS)


def test_players_never_reach_what_they_cant_see(domain: Domain) -> None:
    troupe = domain.troupe
    staff = read(troupe.assistant, domain.map)
    hidden = next(p for p in staff["pins"] if p["name"] == "The Bank")
    controlled = next(p for p in staff["pins"] if p["name"] == "The Docks")
    for which in (hidden, controlled):
        moved = troupe.player.client.patch(
            f"/maps/{domain.map}/pins/{which['id']}", json={"x": 0.9, "y": 0.9}
        )
        # Not seen: not there. A location they control, on a picture: staff's to place
        # (#1523, tests/test_map_placement.py).
        assert moved.status_code == (404 if which is hidden else 403), moved.text


def test_staff_can_hide_claims_from_players(domain: Domain) -> None:
    troupe = domain.troupe
    hidden = troupe.storyteller.client.patch(f"/maps/{domain.map}", json={"claims_shown": False})
    assert hidden.json()["claims_shown"] is False
    areas, _ = names(read(troupe.player, domain.map))
    assert areas == {"Old Town", "Docklands"}
    assert names(read(troupe.assistant, domain.map))[0] == EVERY_AREA


def test_territories_are_seen_only_while_the_troupe_plays_them(
    domain: Domain, session: Session
) -> None:
    session.get_one(TroupeRecord, uuid.UUID(domain.troupe.id)).feeding_territories = False
    session.flush()
    areas, _ = names(read(domain.troupe.player, domain.map))
    assert areas == {"Old Town", "Prince's domain"}


def test_a_venue_is_seen_only_until_its_game_is_over(domain: Domain, session: Session) -> None:
    for game in session.scalars(select(ScheduledGame)):
        game.ends_at = datetime.now(UTC) - timedelta(minutes=1)
        game.starts_at = game.ends_at - timedelta(hours=5)
    session.flush()
    _, pins = names(read(domain.troupe.player, domain.map))
    assert "The Warehouse" not in pins


def test_a_player_whose_only_character_retired_no_longer_sees_the_map(
    domain: Domain, session: Session
) -> None:
    session.get_one(Character, uuid.UUID(domain.bella)).status = "retired"
    session.flush()
    assert domain.other.client.get(f"/maps/{domain.map}").status_code == 404


def test_changes_are_logged_for_claims_only(domain: Domain, session: Session) -> None:
    actions = set(
        session.scalars(
            select(AuditEvent.action).where(AuditEvent.troupe_id == uuid.UUID(domain.troupe.id))
        )
    )
    assert {"map.added", "map.claim_added"} <= actions
    assert not any(a.startswith("map.pin") or a.startswith("map.district") for a in actions)


def test_a_claim_is_current_from_its_start_until_its_end(domain: Domain) -> None:
    seen = read(domain.troupe.assistant, domain.map)
    claims = {a["name"]: a["current"] for a in seen["areas"] if a["kind"] == "claim"}
    assert claims == {
        "Prince's domain": True,
        "Secret claim": True,
        "Old claim": False,
        "Coming claim": False,
    }
