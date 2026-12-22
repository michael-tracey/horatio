"""World maps' tiles, style, fonts and icons, all served by Horatio (#1520): a city's
tiles taken once from Protomaps' build of the world, then read a piece at a time. The
pmtiles program and Protomaps' list of builds are stood in for: no test reaches them."""

import json
import os
import re
import subprocess
import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Connection, Engine, select, text
from sqlalchemy.orm import Session

from horatio import fetching, map_tile_upkeep, map_tiles
from horatio.config import Settings, get_settings
from horatio.models import MapTileArea
from tests.api_helpers import Troupe

TORONTO = {"west": -79.5, "south": 43.6, "east": -79.2, "north": 43.8}
BUILDS = [
    {"key": "20250101.pmtiles", "version": "4.1.0"},
    {"key": "20261220.pmtiles", "version": "4.15.2"},
    {"key": "20261221.pmtiles", "version": "5.0.0"},
    {"key": "notes.txt", "version": "4.15.2"},
]
TILES = b"PMTiles\x03" + bytes(range(256)) * 4


class Pmtiles:
    """A stand-in for the pmtiles program: what it was asked, and a file of tiles."""

    def __init__(self) -> None:
        self.asked: list[list[str]] = []
        self.fails = False

    def __call__(self, args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        self.asked.append(args)
        if self.fails:
            return subprocess.CompletedProcess(
                args, 1, "", "fetching dirs\nfailed: 403 Forbidden\n"
            )
        Path(args[3]).write_bytes(TILES)
        return subprocess.CompletedProcess(args, 0, "", "")


class Protomaps:
    """A stand-in for Protomaps' list of builds."""

    def __init__(self) -> None:
        self.builds: Any = BUILDS
        self.asked: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(request)
        if str(request.url) == map_tiles.BUILDS:
            return httpx.Response(200, json=self.builds)
        return httpx.Response(404)


@pytest.fixture
def files(tmp_path: Path) -> Path:
    """The map files, as deploy/map-files.sh leaves them."""
    root = tmp_path / "map-files"
    (root / "bin").mkdir(parents=True)
    (root / "bin" / "pmtiles").write_text("#!/bin/sh\n")
    (root / "fonts" / "Noto Sans Regular").mkdir(parents=True)
    (root / "fonts" / "Noto Sans Regular" / "0-255.pbf").write_bytes(b"glyphs")
    (root / "sprites").mkdir()
    (root / "sprites" / "light.json").write_text('{"arrow": {}}')
    (root / "sprites" / "light@2x.png").write_bytes(b"\x89PNG")
    (root / "licences").mkdir()
    (root / "licences" / "fonts-OFL.txt").write_text("OFL")
    return root


@pytest.fixture
def world(
    files: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, connection: Connection
) -> Iterator[tuple[Pmtiles, Protomaps]]:
    """World maps switched on, with the stand-ins, and each job run straight away in a
    session of its own inside the test's."""
    settings = get_settings()
    monkeypatch.setattr(settings, "world_maps", True)
    monkeypatch.setattr(settings, "map_files_dir", str(files))
    monkeypatch.setattr(settings, "map_tiles_dir", str(tmp_path / "tiles"))
    pmtiles, protomaps = Pmtiles(), Protomaps()
    monkeypatch.setattr(map_tiles, "run", pmtiles)
    monkeypatch.setattr(map_tiles, "_running", False)
    for name, value in (("_running", False), ("_wanted", False), ("_clear_wanted", False)):
        monkeypatch.setattr(map_tile_upkeep, name, value)
    monkeypatch.setattr(fetching, "transport", httpx.MockTransport(protomaps))
    monkeypatch.setattr(fetching, "launch", lambda work: work())
    monkeypatch.setattr(
        fetching,
        "open_session",
        lambda: Session(bind=connection, join_transaction_mode="create_savepoint"),
    )
    yield pmtiles, protomaps


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    found = Troupe(client_for, session)
    session.commit()
    return found


def ask(troupe: Troupe, box: dict[str, float] = TORONTO, who: str = "storyteller") -> Any:
    return getattr(troupe, who).client.post(f"/troupes/{troupe.id}/world-maps/areas", json=box)


def test_world_maps_are_on_unless_switched_off(monkeypatch: pytest.MonkeyPatch) -> None:
    # On by default (#1534); the tests' own settings (conftest) have them off.
    assert Settings.model_fields["world_maps"].default is True
    monkeypatch.setenv("HORATIO_WORLD_MAPS", "false")
    assert not Settings().world_maps


def test_off_until_switched_on_and_always_credits_openstreetmap(troupe: Troupe) -> None:
    about = troupe.player.client.get("/world-maps").json()
    assert (about["available"], about["address_lookup"]) == (False, False)
    assert [c["text"] for c in about["credits"]] == ["Protomaps", "© OpenStreetMap contributors"]
    assert about["credits"][1]["url"] == "https://www.openstreetmap.org/copyright"

    refused = ask(troupe)
    assert (refused.status_code, refused.json()["detail"]) == (
        409,
        "World maps aren't set up on this server.",
    )


def test_a_citys_tiles_are_taken_once_from_the_newest_build_and_served_by_horatio(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe, tmp_path: Path
) -> None:
    pmtiles, protomaps = world
    assert troupe.player.client.get("/world-maps").json()["available"] is True

    made = ask(troupe)
    assert made.status_code == 202, made.text
    area = made.json()
    assert area["state"] == "ready", area
    assert (area["build"], area["size"], area["max_zoom"]) == ("20261220.pmtiles", len(TILES), 15)
    # With when they were taken, as a refresh writes the same file anew (#1536).
    assert re.fullmatch(rf"/api/map-files/tiles/{area['id']}\.pmtiles\?v=\d{{13}}", area["tiles"])
    assert (area["data_from"], area["refreshing"], area["ask_again_at"]) == (
        "2026-12-20",
        False,
        None,
    )
    assert area["style"] == f"/api/world-maps/areas/{area['id']}/style.json"

    # The newest build whose tiles the style suits (version 4), its zoom, and the box
    # asked for with the region around it (#1604).
    assert len(pmtiles.asked) == 1
    program, verb, source, out, *flags = pmtiles.asked[0]
    assert (verb, source) == ("extract", "https://build.protomaps.com/20261220.pmtiles")
    assert program.endswith("bin/pmtiles")
    assert "--bbox=-79.847550,43.340288,-78.852450,44.059712" in flags
    assert "--maxzoom=15" in flags
    assert [str(r.url) for r in protomaps.asked] == [map_tiles.BUILDS]
    assert "Horatio" in protomaps.asked[0].headers["User-Agent"]
    # Only the finished file is left, where nginx serves it from.
    assert sorted(p.name for p in (tmp_path / "tiles").iterdir()) == [f"{area['id']}.pmtiles"]

    # Read a piece at a time, by anyone, as nginx would serve it.
    anyone = troupe.client_for()
    piece = anyone.get(area["tiles"].removeprefix("/api"), headers={"Range": "bytes=0-7"})
    assert piece.status_code == 206
    assert piece.content == b"PMTiles\x03"
    assert piece.headers["content-range"] == f"bytes 0-7/{len(TILES)}"
    assert "immutable" in piece.headers["cache-control"]
    assert anyone.get(area["tiles"].removeprefix("/api")).content == TILES


def test_an_area_that_covers_the_box_and_the_region_around_it_is_used_again(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe, session: Session
) -> None:
    pmtiles, _ = world
    # One from before areas were as wide (#1604) covers the box, but not the region.
    narrow = MapTileArea(**TORONTO, max_zoom=15, state="ready")
    session.add(narrow)
    session.commit()
    first = ask(troupe).json()
    assert first["id"] != str(narrow.id)
    again = ask(troupe, {"west": -79.4, "south": 43.65, "east": -79.3, "north": 43.75}).json()
    assert again["id"] == first["id"]
    elsewhere = ask(troupe, {"west": -79.6, "south": 43.6, "east": -79.2, "north": 43.8}).json()
    assert elsewhere["id"] != first["id"]
    assert len(pmtiles.asked) == 2


@pytest.mark.parametrize(
    ("box", "degrees"),
    [
        # Toronto, Nairobi, and Tromsø, where 80 km is more than a degree.
        ((-79.58, 43.55, -79.18, 43.75), (0.9944, 0.7194)),
        ((36.62, -1.39, 37.02, -1.19), (0.7196, 0.7194)),
        ((18.76, 69.55, 19.16, 69.75), (1.0, 0.7194)),
        # Where the world ends, it is moved along, not cut short.
        ((179.7, -16.9, 180.0, -16.7), (0.7519, 0.7194)),
        ((10.0, 84.9, 10.4, 85.05), (1.0, 0.7194)),
        # One already wider one way stays as wide that way.
        ((2.0, 48.0, 2.5, 49.0), (1.0, 1.0)),
    ],
)
def test_a_box_is_widened_to_the_region_around_it(
    box: tuple[float, float, float, float], degrees: tuple[float, float]
) -> None:
    asked = map_tiles.Box(*box)
    wide = map_tiles.widened(asked)
    assert (wide.east - wide.west, wide.north - wide.south) == pytest.approx(degrees, abs=1e-3)
    assert wide.west <= asked.west < asked.east <= wide.east
    assert wide.south <= asked.south < asked.north <= wide.north
    assert -180 <= wide.west < wide.east <= 180
    assert -map_tiles.LATITUDE <= wide.south < wide.north <= map_tiles.LATITUDE
    # Once is enough: it isn't widened again and again.
    assert map_tiles.widened(wide) == wide


def test_an_area_whose_file_has_gone_is_taken_again_as_itself(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe, tmp_path: Path
) -> None:
    pmtiles, _ = world
    first = ask(troupe).json()
    (tmp_path / "tiles" / f"{first['id']}.pmtiles").unlink()
    again = ask(troupe).json()
    assert (again["id"], again["state"]) == (first["id"], "ready")
    assert len(pmtiles.asked) == 2
    assert (tmp_path / "tiles" / f"{first['id']}.pmtiles").is_file()


def test_the_style_names_horatios_own_tiles_fonts_and_icons(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe
) -> None:
    area = ask(troupe).json()
    style = troupe.player.client.get(area["style"].removeprefix("/api"))
    assert style.status_code == 200, style.text
    found = style.json()
    site = "http://testserver"
    assert found["glyphs"] == f"{site}/api/map-files/fonts/{{fontstack}}/{{range}}.pbf"
    assert found["sprite"] == f"{site}/api/map-files/sprites/light"
    source = found["sources"]["protomaps"]
    assert source["url"] == f"pmtiles://{site}{area['tiles']}"
    assert "OpenStreetMap" in source["attribution"] and "Protomaps" in source["attribution"]
    assert len(found["layers"]) > 50
    # Every address in it is Horatio's own: none of a third party's.
    addresses = [found["glyphs"], found["sprite"], source["url"]]
    assert all(a.startswith((site, f"pmtiles://{site}")) for a in addresses)
    assert "http" not in json.dumps(found["layers"])

    dark = troupe.player.client.get(area["style"].removeprefix("/api") + "?flavor=dark").json()
    assert dark["sprite"].endswith("/sprites/dark")
    assert dark["layers"] != found["layers"]
    assert troupe.client_for().get(area["style"].removeprefix("/api")).status_code == 401


def test_every_font_and_icon_the_style_names_is_in_the_map_files() -> None:
    """The fonts the layers name are those deploy/map-files.sh fetches, and the icons
    are in its sprites."""
    for flavor in map_tiles.FLAVORS:
        layers = json.loads((map_tiles.STYLES / f"{flavor}.json").read_text())
        named = {
            name
            for layer in layers
            for name in re.findall(r'"(Noto [^"]+)"', json.dumps(layer.get("layout", {})))
        }
        assert named and named <= set(map_tiles.FONTS), named
    script = (Path(__file__).parents[2] / "deploy" / "map-files.sh").read_text()
    assert all(f'"{font}"' in script for font in map_tiles.FONTS)


def test_fonts_and_icons_are_served_to_anyone(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe
) -> None:
    anyone = troupe.client_for()
    glyphs = anyone.get("/map-files/fonts/Noto Sans Regular/0-255.pbf")
    assert (glyphs.status_code, glyphs.content) == (200, b"glyphs")
    assert glyphs.headers["content-type"] == "application/x-protobuf"
    # Several fonts asked at once: the first that is here.
    assert anyone.get("/map-files/fonts/Noto Sans Medium,Noto Sans Regular/0-255.pbf").content == (
        b"glyphs"
    )
    assert anyone.get("/map-files/sprites/light.json").json() == {"arrow": {}}
    assert anyone.get("/map-files/sprites/light@2x.png").headers["content-type"] == "image/png"
    for path in (
        "/map-files/fonts/Noto Sans Regular/256-511.pbf",
        "/map-files/fonts/Comic Sans/0-255.pbf",
        "/map-files/fonts/..%2F..%2Flicences/fonts-OFL.txt",
        "/map-files/sprites/..%2Flicences%2Ffonts-OFL.txt",
        "/map-files/sprites/purple.json",
        f"/map-files/tiles/{uuid.uuid4()}.pmtiles",
        "/map-files/tiles/..%2Fmap-files%2Fbin%2Fpmtiles",
    ):
        assert anyone.get(path).status_code == 404, path


def test_only_running_staff_ask_for_an_area(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe
) -> None:
    for who in ("narrator", "player", "stranger"):
        assert ask(troupe, who=who).status_code == 403, who
    for who in ("lead", "assistant"):
        assert ask(troupe, who=who).status_code == 202, who


@pytest.mark.parametrize(
    ("box", "says"),
    [
        ({"west": -79.2, "south": 43.6, "east": -79.5, "north": 43.8}, "West must be west"),
        ({"west": -79.5, "south": 43.8, "east": -79.2, "north": 43.6}, "South must be south"),
        ({"west": -80.5, "south": 43.6, "east": -79.2, "north": 43.8}, "at most 1° across"),
        ({"west": -79.5, "south": 86.0, "east": -79.2, "north": 86.5}, "South must be south"),
    ],
)
def test_a_box_must_be_about_a_city(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe, box: dict[str, float], says: str
) -> None:
    refused = ask(troupe, box)
    assert refused.status_code == 422
    assert says in refused.json()["detail"]


def test_a_failure_says_why_and_leaves_no_file(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe, tmp_path: Path
) -> None:
    pmtiles, _ = world
    pmtiles.fails = True
    area = ask(troupe).json()
    assert area["state"] == "failed"
    assert area["error"] == "The tiles couldn't be taken: failed: 403 Forbidden"
    assert (area["tiles"], area["style"]) == (None, None)
    assert list((tmp_path / "tiles").iterdir()) == []
    assert troupe.player.client.get(f"/world-maps/areas/{area['id']}/style.json").status_code == 404
    # A failed area isn't used again: asking again tries again.
    pmtiles.fails = False
    assert ask(troupe).json()["state"] == "ready"


def test_without_a_build_it_can_use_it_says_so(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe
) -> None:
    pmtiles, protomaps = world
    protomaps.builds = [{"key": "20261221.pmtiles", "version": "5.0.0"}]
    area = ask(troupe).json()
    assert area["state"] == "failed"
    assert area["error"] == "Protomaps lists no build of the world's tiles that Horatio can use."
    assert pmtiles.asked == []


def test_a_source_of_its_own_is_used_without_asking_protomaps(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe, monkeypatch: pytest.MonkeyPatch
) -> None:
    pmtiles, protomaps = world
    monkeypatch.setattr(get_settings(), "map_tiles_source", "/srv/planet/world.pmtiles")
    area = ask(troupe).json()
    assert (area["state"], area["build"]) == ("ready", "world.pmtiles")
    assert pmtiles.asked[0][2] == "/srv/planet/world.pmtiles"
    assert protomaps.asked == []


def test_areas_a_restart_left_are_taken_up_again(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe, session: Session
) -> None:
    pmtiles, _ = world
    left = MapTileArea(west=-1.0, south=51.0, east=0.0, north=52.0, max_zoom=15, state="extracting")
    waiting = MapTileArea(west=2.0, south=48.0, east=2.5, north=49.0, max_zoom=15)
    # Restored with the database onto a new server, without its file.
    gone = MapTileArea(west=12.0, south=41.5, east=12.8, north=42.2, max_zoom=15, state="ready")
    session.add_all([left, waiting, gone])
    session.commit()

    map_tiles.resume()

    session.expire_all()
    states = session.execute(
        select(MapTileArea.id, MapTileArea.state).where(
            MapTileArea.id.in_([left.id, waiting.id, gone.id])
        )
    ).all()
    assert [state for _, state in states] == ["ready"] * 3
    assert len(pmtiles.asked) == 3
    assert troupe.player.client.get(f"/world-maps/areas/{left.id}").json()["state"] == "ready"
    assert troupe.player.client.get(f"/world-maps/areas/{uuid.uuid4()}").status_code == 404


# --- keeping the tiles (#1536) -------------------------------------------------------------


def world_map(troupe: Troupe, area_id: str, name: str = "The city") -> str:
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/maps",
        json={
            "name": name,
            "kind": "world",
            "view": {"lat": 43.65, "lon": -79.38, "zoom": 12},
            "tile_area_id": area_id,
        },
    )
    assert made.status_code == 201, made.text
    return made.json()["id"]


def later(monkeypatch: pytest.MonkeyPatch, **by: float) -> datetime:
    """The upkeep's clock, moved on."""
    at = datetime.now(UTC) + timedelta(**by)
    monkeypatch.setattr(map_tile_upkeep, "now", lambda: at)
    return at


def area_row(session: Session, area_id: str) -> MapTileArea | None:
    session.expire_all()
    return session.get(MapTileArea, uuid.UUID(area_id))


def test_an_unused_area_is_removed_only_after_its_grace_period(
    world: tuple[Pmtiles, Protomaps],
    troupe: Troupe,
    session: Session,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    area = ask(troupe).json()
    tiles = tmp_path / "tiles" / f"{area['id']}.pmtiles"
    city = world_map(troupe, area["id"])

    # A map shows it: never removed, however long the clock runs.
    later(monkeypatch, days=400)
    assert map_tile_upkeep.once()
    found = area_row(session, area["id"])
    assert found is not None and found.unused_since is None
    assert tiles.is_file()

    # Its map deleted, it is unused from then; kept through the grace period, so a map
    # set up again by mistake doesn't fetch it again.
    assert troupe.storyteller.client.delete(f"/maps/{city}").status_code == 204
    found = area_row(session, area["id"])
    assert found is not None and found.unused_since is not None
    later(monkeypatch, days=29)
    assert map_tile_upkeep.once()
    assert area_row(session, area["id"]) is not None and tiles.is_file()

    # Taken up again by another map: its clock starts again.
    other = world_map(troupe, area["id"], "Again")
    found = area_row(session, area["id"])
    assert found is not None and found.unused_since is None
    later(monkeypatch, days=60)
    map_tile_upkeep.once()
    assert area_row(session, area["id"]) is not None

    # Moved to another area with "Use this view": unused, and after 30 days, gone.
    elsewhere = ask(troupe, {"west": 2.2, "south": 48.8, "east": 2.4, "north": 48.9}).json()
    moved = troupe.storyteller.client.patch(
        f"/maps/{other}", json={"tile_area_id": elsewhere["id"]}
    )
    assert moved.status_code == 200, moved.text
    later(monkeypatch, days=31)
    assert map_tile_upkeep.once()
    assert area_row(session, area["id"]) is None
    assert not tiles.exists()
    assert area_row(session, elsewhere["id"]) is not None
    assert (tmp_path / "tiles" / f"{elsewhere['id']}.pmtiles").is_file()


def test_the_upkeep_finds_areas_left_unused_by_any_path_and_never_touches_one_in_use(
    world: tuple[Pmtiles, Protomaps],
    troupe: Troupe,
    session: Session,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    area = ask(troupe).json()
    # Asked for, but no map saved with it: the upkeep starts its clock.
    map_tile_upkeep.once()
    found = area_row(session, area["id"])
    assert found is not None and found.unused_since is not None
    # A map points at it, though its clock was left running long ago (as by a path
    # that doesn't stop it): still never removed, and its clock is stopped.
    world_map(troupe, area["id"])
    found = area_row(session, area["id"])
    assert found is not None
    found.unused_since = datetime.now(UTC) - timedelta(days=400)
    session.commit()
    later(monkeypatch, days=1)
    map_tile_upkeep.once()
    found = area_row(session, area["id"])
    assert found is not None and found.unused_since is None
    assert (tmp_path / "tiles" / f"{area['id']}.pmtiles").is_file()


def test_an_area_being_fetched_is_never_removed(
    world: tuple[Pmtiles, Protomaps], session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    long_ago = datetime.now(UTC) - timedelta(days=400)
    waiting = MapTileArea(
        west=-1.0, south=51.0, east=0.0, north=52.0, max_zoom=15, unused_since=long_ago
    )
    taking = MapTileArea(
        west=2.0,
        south=48.0,
        east=2.5,
        north=49.0,
        max_zoom=15,
        state="extracting",
        unused_since=long_ago,
    )
    session.add_all([waiting, taking])
    session.commit()
    later(monkeypatch, days=1)
    assert map_tile_upkeep.once()
    assert area_row(session, str(waiting.id)) is not None
    assert area_row(session, str(taking.id)) is not None


def test_failed_areas_go_after_a_day_unless_a_map_shows_them(
    world: tuple[Pmtiles, Protomaps],
    troupe: Troupe,
    session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pmtiles, _ = world
    pmtiles.fails = True
    failed = ask(troupe).json()
    shown = ask(troupe, {"west": 2.2, "south": 48.8, "east": 2.4, "north": 48.9}).json()
    assert (failed["state"], shown["state"]) == ("failed", "failed")
    world_map(troupe, shown["id"])

    later(monkeypatch, hours=12)
    map_tile_upkeep.once()
    assert area_row(session, failed["id"]) is not None
    later(monkeypatch, hours=25)
    map_tile_upkeep.once()
    assert area_row(session, failed["id"]) is None
    assert area_row(session, shown["id"]) is not None


def test_stray_and_half_written_files_go_and_nothing_else_does(
    world: tuple[Pmtiles, Protomaps],
    troupe: Troupe,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    area = ask(troupe).json()
    folder = tmp_path / "tiles"
    unknown = folder / f"{uuid.uuid4()}.pmtiles"
    unknown.write_bytes(TILES)
    old_part = folder / f".{uuid.uuid4()}.part"
    old_part.write_bytes(b"half")
    old_refresh = folder / f".{area['id']}.refresh"
    old_refresh.write_bytes(b"half")
    two_days_ago = (datetime.now(UTC) - timedelta(days=2)).timestamp()
    for path in (old_part, old_refresh):
        os.utime(path, (two_days_ago, two_days_ago))
    # Being written now, by a taking or a refresh.
    writing = folder / f".{uuid.uuid4()}.part"
    writing.write_bytes(b"half")
    # Not named as Horatio names its files: never touched.
    notes = folder / "notes.txt"
    notes.write_text("mine")
    (folder / "keep").mkdir()

    assert map_tile_upkeep.once()
    assert sorted(p.name for p in folder.iterdir()) == sorted(
        [f"{area['id']}.pmtiles", writing.name, "notes.txt", "keep"]
    )


def test_a_refresh_keeps_the_area_and_swaps_its_file_in_only_once_whole(
    world: tuple[Pmtiles, Protomaps],
    troupe: Troupe,
    session: Session,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pmtiles, protomaps = world
    area = ask(troupe).json()
    world_map(troupe, area["id"])
    tiles = tmp_path / "tiles" / f"{area['id']}.pmtiles"
    newer = b"PMTiles\x03" + b"newer" * 100
    protomaps.builds = [*BUILDS, {"key": "20270701.pmtiles", "version": "4.16.0"}]
    seen: list[bytes] = []

    def taking(args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        pmtiles.asked.append(args)
        # Written beside the old file, out of nginx's sight; the old one is whole meanwhile.
        assert Path(args[3]).name == f".{area['id']}.refresh"
        Path(args[3]).write_bytes(newer[:10])
        seen.append(tiles.read_bytes())
        Path(args[3]).write_bytes(newer)
        return subprocess.CompletedProcess(args, 0, "", "")

    monkeypatch.setattr(map_tiles, "run", taking)
    # Not due yet: 5 months old.
    found = area_row(session, area["id"])
    assert found is not None and found.finished_at is not None
    found.finished_at -= timedelta(days=150)
    session.commit()
    assert map_tile_upkeep.once()
    assert seen == []

    # Over 6 months old: taken again from the newest build, as the same area.
    later(monkeypatch, days=40)
    assert map_tile_upkeep.once()
    assert seen == [TILES]
    assert tiles.read_bytes() == newer
    assert sorted(p.name for p in tiles.parent.iterdir()) == [tiles.name]
    again = troupe.player.client.get(f"/world-maps/areas/{area['id']}").json()
    assert (again["id"], again["state"], again["build"]) == (
        area["id"],
        "ready",
        "20270701.pmtiles",
    )
    assert (again["size"], again["data_from"]) == (len(newer), "2027-07-01")
    # The same file, under a new version, so no browser mixes old pieces with new.
    assert again["tiles"].split("?")[0] == area["tiles"].split("?")[0]
    assert again["tiles"] != area["tiles"]
    # Done for now: not again on the next day's run.
    assert map_tile_upkeep.once()
    assert len(seen) == 1


def test_a_refresh_that_fails_leaves_the_map_as_it_was(
    world: tuple[Pmtiles, Protomaps],
    troupe: Troupe,
    session: Session,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pmtiles, _ = world
    area = ask(troupe).json()
    world_map(troupe, area["id"])
    found = area_row(session, area["id"])
    assert found is not None and found.finished_at is not None
    found.finished_at -= timedelta(days=200)
    session.commit()
    before = troupe.player.client.get(f"/world-maps/areas/{area['id']}").json()
    pmtiles.fails = True
    assert map_tile_upkeep.once()
    assert len(pmtiles.asked) == 2
    after = troupe.player.client.get(f"/world-maps/areas/{area['id']}").json()
    assert after == before
    assert sorted(p.name for p in (tmp_path / "tiles").iterdir()) == [f"{area['id']}.pmtiles"]
    # Tried again the next day, not over and over.
    assert map_tile_upkeep.once()
    assert len(pmtiles.asked) == 2
    later(monkeypatch, days=1, hours=1)
    assert map_tile_upkeep.once()
    assert len(pmtiles.asked) == 3


def test_staff_ask_for_newer_data_once_a_day(
    world: tuple[Pmtiles, Protomaps],
    troupe: Troupe,
    connection: Connection,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pmtiles, _ = world
    area = ask(troupe).json()
    url = f"/troupes/{troupe.id}/world-maps/areas/{area['id']}/refresh"
    # Only for an area one of the troupe's maps shows.
    assert troupe.storyteller.client.post(url).status_code == 404
    world_map(troupe, area["id"])
    for who in ("narrator", "player", "stranger"):
        assert getattr(troupe, who).client.post(url).status_code == 403, who

    # While its tiles are being taken again, it shows as being refreshed, so the card
    # keeps asking till the new ones are there. (Read straight from the connection.)
    during: list[bool] = []

    def taking(args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        asked_at, tried_at = connection.execute(
            select(MapTileArea.refresh_asked_at, MapTileArea.refresh_tried_at).where(
                MapTileArea.id == uuid.UUID(area["id"])
            )
        ).one()
        during.append(asked_at is not None and (tried_at is None or asked_at > tried_at))
        return pmtiles(args, **kwargs)

    monkeypatch.setattr(map_tiles, "run", taking)
    asked = troupe.assistant.client.post(url)
    assert asked.status_code == 202, asked.text
    # Taken again straight away here (in the background on a server).
    assert len(pmtiles.asked) == 2
    assert during == [True]
    done = asked.json()
    assert (done["id"], done["state"], done["refreshing"]) == (area["id"], "ready", False)
    assert done["ask_again_at"] is not None
    assert done["tiles"] != area["tiles"]

    # Once a day an area: Protomaps makes a build a day, and each is tens of MB.
    again = troupe.storyteller.client.post(url)
    assert again.status_code == 429
    assert "try again tomorrow" in again.json()["detail"]
    assert 0 < int(again.headers["retry-after"]) <= 24 * 3600
    # Another troupe in the same city shares the area, and its limit.
    other = troupe.custodian.client.post(
        "/troupes", json={"name": "Princes of the Dawn", "lead_handle": troupe.lead.handle}
    ).json()["id"]
    made = troupe.lead.client.post(
        f"/troupes/{other}/maps",
        json={"name": "Dawn", "kind": "world", "view": {"lat": 43.6, "lon": -79.4, "zoom": 12}},
    )
    assert made.status_code == 201, made.text
    shared = troupe.lead.client.patch(
        f"/maps/{made.json()['id']}", json={"tile_area_id": area["id"]}
    )
    assert shared.status_code == 200, shared.text
    refused = troupe.lead.client.post(f"/troupes/{other}/world-maps/areas/{area['id']}/refresh")
    assert refused.status_code == 429
    assert len(pmtiles.asked) == 2

    later(monkeypatch, days=1, minutes=1)
    assert troupe.storyteller.client.post(url).status_code == 202
    assert len(pmtiles.asked) == 3


def test_an_ask_waits_its_turn_while_a_run_is_under_way(
    world: tuple[Pmtiles, Protomaps],
    troupe: Troupe,
    session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pmtiles, _ = world
    area = ask(troupe).json()
    world_map(troupe, area["id"])
    launched: list[Callable[[], None]] = []
    monkeypatch.setattr(fetching, "launch", launched.append)
    url = f"/troupes/{troupe.id}/world-maps/areas/{area['id']}/refresh"
    asked = troupe.storyteller.client.post(url).json()
    assert asked["refreshing"] is True
    # A second start, as the daily run comes round meanwhile, launches nothing more.
    map_tile_upkeep.start()
    assert len(launched) == 1
    launched[0]()
    assert len(pmtiles.asked) == 2
    session.expire_all()
    assert troupe.player.client.get(f"/world-maps/areas/{area['id']}").json()["refreshing"] is False
    # Finished, it starts again when asked.
    map_tile_upkeep.start()
    assert len(launched) == 2


def test_only_one_upkeep_runs_at_a_time(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe, session: Session, engine: Engine
) -> None:
    area = ask(troupe).json()
    # Unused long enough (set here: a run of this test's own would hold the lock till
    # the test ends, and the other connection would wait for it).
    found = area_row(session, area["id"])
    assert found is not None
    found.unused_since = datetime.now(UTC) - timedelta(days=31)
    session.commit()
    # Another process's run holds the lock: this one does nothing.
    with engine.connect() as other:
        other.execute(
            text("select pg_advisory_lock(hashtext(:key))"), {"key": map_tile_upkeep.LOCK}
        )
        try:
            assert map_tile_upkeep.once() is False
            assert area_row(session, area["id"]) is not None
        finally:
            other.execute(
                text("select pg_advisory_unlock(hashtext(:key))"), {"key": map_tile_upkeep.LOCK}
            )
    assert map_tile_upkeep.once() is True
    assert area_row(session, area["id"]) is None


def test_switched_off_the_upkeep_leaves_everything(
    world: tuple[Pmtiles, Protomaps],
    troupe: Troupe,
    session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    area = ask(troupe).json()
    monkeypatch.setattr(get_settings(), "map_tiles_upkeep", False)
    later(monkeypatch, days=400)
    assert map_tile_upkeep.once() is False
    assert area_row(session, area["id"]) is not None
    defaults = Settings.model_fields
    assert (
        defaults["map_tiles_upkeep"].default,
        defaults["map_tiles_unused_days"].default,
        defaults["map_tiles_failed_days"].default,
        defaults["map_tiles_refresh_months"].default,
    ) == (True, 30, 1, 6)


def test_data_from_a_source_of_its_own_is_the_day_it_was_taken(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "map_tiles_source", "/srv/planet/world.pmtiles")
    area = ask(troupe).json()
    assert area["data_from"] == datetime.now(UTC).date().isoformat()


# --- widening areas from before they were as wide (#1604) -----------------------------------


@pytest.fixture
def narrow(world: tuple[Pmtiles, Protomaps], session: Session, tmp_path: Path) -> MapTileArea:
    """An area as they were taken before #1604, with its file."""
    found = MapTileArea(
        **TORONTO,
        max_zoom=15,
        state="ready",
        build="20261220.pmtiles",
        size=6,
        finished_at=datetime.now(UTC),
    )
    session.add(found)
    session.commit()
    (tmp_path / "tiles").mkdir()
    (tmp_path / "tiles" / f"{found.id}.pmtiles").write_bytes(b"narrow")
    return found


def test_a_narrow_area_maps_show_is_widened_with_all_that_is_on_them_kept(
    world: tuple[Pmtiles, Protomaps],
    narrow: MapTileArea,
    troupe: Troupe,
    session: Session,
    tmp_path: Path,
) -> None:
    pmtiles, _ = world
    staff = troupe.storyteller.client
    area_id = str(narrow.id)
    # Two maps share it, one with a view box of its own.
    city = world_map(troupe, area_id)
    downtown = world_map(troupe, area_id, "Downtown")
    bounds = [-79.45, 43.62, -79.3, 43.7]
    assert staff.patch(f"/maps/{downtown}", json={"bounds": bounds}).status_code == 200
    drawn = staff.post(
        f"/maps/{city}/areas",
        json={
            "kind": "district",
            "name": "Old Town",
            "points": [[-79.4, 43.6], [-79.3, 43.6], [-79.3, 43.7]],
        },
    )
    assert drawn.status_code == 201, drawn.text
    label = {"x": -79.38, "y": 43.65, "label": "The gate"}
    assert staff.post(f"/maps/{city}/pins", json=label).status_code == 201
    # One no map shows is left to be cleared out.
    unused = MapTileArea(west=2.2, south=48.8, east=2.4, north=48.9, max_zoom=15, state="ready")
    session.add(unused)
    session.commit()
    before = {m: staff.get(f"/maps/{m}").json() for m in (city, downtown)}
    assert before[city]["tile_area"]["west"] == TORONTO["west"]

    assert map_tile_upkeep.once()
    assert len(pmtiles.asked) == 1
    assert "--bbox=-79.847550,43.340288,-78.852450,44.059712" in pmtiles.asked[0]
    session.expire_all()
    for each, was in before.items():
        now = staff.get(f"/maps/{each}").json()
        tiles, had = now.pop("tile_area"), was.pop("tile_area")
        assert now == was
        # The same area, wider, its file under a new version.
        assert (tiles["id"], tiles["state"], tiles["size"]) == (area_id, "ready", len(TILES))
        assert tiles["tiles"] != had["tiles"]
        assert (tiles["west"], tiles["south"]) == (-79.84755, 43.340288)
        assert (tiles["east"], tiles["north"]) == (-78.85245, 44.059712)
    # The old tiles are gone with it: one file for the one area.
    assert [p.name for p in (tmp_path / "tiles").iterdir()] == [f"{area_id}.pmtiles"]
    # A new map there shows the same, and it isn't widened again.
    assert ask(troupe).json()["id"] == area_id
    assert map_tile_upkeep.once()
    assert len(pmtiles.asked) == 1


def test_a_widening_that_fails_leaves_the_map_as_it_was_and_is_tried_the_next_day(
    world: tuple[Pmtiles, Protomaps],
    narrow: MapTileArea,
    troupe: Troupe,
    session: Session,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pmtiles, _ = world
    city = world_map(troupe, str(narrow.id))
    before = troupe.storyteller.client.get(f"/maps/{city}").json()
    pmtiles.fails = True
    assert map_tile_upkeep.once()
    assert len(pmtiles.asked) == 1
    session.expire_all()
    assert troupe.storyteller.client.get(f"/maps/{city}").json() == before
    assert (tmp_path / "tiles" / f"{narrow.id}.pmtiles").read_bytes() == b"narrow"
    # Not over and over the same day.
    assert map_tile_upkeep.once()
    assert len(pmtiles.asked) == 1

    pmtiles.fails = False
    later(monkeypatch, hours=24)
    assert map_tile_upkeep.once()
    assert len(pmtiles.asked) == 2
    session.expire_all()
    after = troupe.storyteller.client.get(f"/maps/{city}").json()["tile_area"]
    assert (after["west"], after["north"]) == (-79.84755, 44.059712)
