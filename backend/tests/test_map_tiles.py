"""World maps' tiles, style, fonts and icons, all served by Horatio (#1520): a city's
tiles taken once from Protomaps' build of the world, then read a piece at a time. The
pmtiles program and Protomaps' list of builds are stood in for: no test reaches them."""

import json
import re
import subprocess
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Connection, select
from sqlalchemy.orm import Session

from horatio import fetching, map_tiles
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
    assert area["tiles"] == f"/api/map-files/tiles/{area['id']}.pmtiles"
    assert area["style"] == f"/api/world-maps/areas/{area['id']}/style.json"

    # The newest build whose tiles the style suits (version 4), its box and zoom.
    assert len(pmtiles.asked) == 1
    program, verb, source, out, *flags = pmtiles.asked[0]
    assert (verb, source) == ("extract", "https://build.protomaps.com/20261220.pmtiles")
    assert program.endswith("bin/pmtiles")
    assert "--bbox=-79.500000,43.600000,-79.200000,43.800000" in flags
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


def test_an_area_that_covers_the_box_is_used_again(
    world: tuple[Pmtiles, Protomaps], troupe: Troupe
) -> None:
    pmtiles, _ = world
    first = ask(troupe).json()
    inside = ask(troupe, {"west": -79.4, "south": 43.65, "east": -79.3, "north": 43.7}).json()
    assert inside["id"] == first["id"]
    wider = ask(troupe, {"west": -79.6, "south": 43.6, "east": -79.2, "north": 43.8}).json()
    assert wider["id"] != first["id"]
    assert len(pmtiles.asked) == 2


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
    assert source["url"] == f"pmtiles://{site}/api/map-files/tiles/{area['id']}.pmtiles"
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
