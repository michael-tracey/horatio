"""World maps' tiles kept in the maps bucket (#1607): taken, shown, moved from the folder,
refreshed and cleared out there. Google is stood in for (tests.fake_google)."""

import asyncio
import re
import subprocess
import time
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import Connection
from sqlalchemy.orm import Session

from horatio import app, buckets, fetching, map_storage, map_tile_upkeep, map_tiles
from horatio.config import Settings, get_settings
from horatio.models import MapTileArea
from tests.api_helpers import Troupe
from tests.fake_google import FakeGoogle
from tests.test_map_tiles import (
    BUILDS,
    TILES,
    Pmtiles,
    Protomaps,
    area_row,
    ask,
    files,
    later,
    troupe,
    world,
    world_map,
)

__all__ = ["files", "troupe", "world"]

World = tuple[Pmtiles, Protomaps]
# Wider than areas are now taken, so nothing is due to be widened.
WIDE = {"west": -80.0, "south": 43.2, "east": -79.0, "north": 44.2}
PICTURE = "location-pictures/2f/elysium.webp"


@pytest.fixture
def google(world: World, monkeypatch: pytest.MonkeyPatch) -> FakeGoogle:
    """World maps set up with the bucket, which holds a location's picture too."""
    found = FakeGoogle("maps")
    found.objects[PICTURE] = b"a picture"
    monkeypatch.setattr(buckets, "transport", httpx.MockTransport(found.handle))
    monkeypatch.setattr(buckets, "_buckets", {})
    monkeypatch.setattr(get_settings(), "maps_bucket", "maps")
    return found


def tiles_in(google: FakeGoogle) -> list[str]:
    return sorted(k for k in google.objects if k != PICTURE)


def folder(tmp_path: Path) -> list[str]:
    root = tmp_path / "tiles"
    return sorted(p.name for p in root.iterdir()) if root.is_dir() else []


def old_area(session: Session, tmp_path: Path, data: bytes = TILES, **box: float) -> MapTileArea:
    """An area from before the bucket: its file is in the folder."""
    found = MapTileArea(
        **(box or WIDE),
        max_zoom=15,
        state="ready",
        build="20261220.pmtiles",
        size=len(data),
        finished_at=datetime.now(UTC) - timedelta(days=3),
    )
    session.add(found)
    session.commit()
    (tmp_path / "tiles").mkdir(exist_ok=True)
    (tmp_path / "tiles" / f"{found.id}.pmtiles").write_bytes(data)
    return found


def key(area: MapTileArea) -> str:
    return f"tiles/{map_tiles.bucket_file(area.id, area.finished_at)}"


def get(troupe: Troupe, path: str, **headers: str) -> httpx.Response:
    return troupe.client_for().get(path.removeprefix("/api"), headers=headers)  # pyright: ignore[reportReturnType]


def test_there_is_no_bucket_unless_it_is_set() -> None:
    assert Settings.model_fields["maps_bucket"].default is None
    assert map_storage.tiles() is None


def test_tiles_taken_go_to_the_bucket_and_are_shown_from_it_by_horatio(
    world: World, google: FakeGoogle, troupe: Troupe, tmp_path: Path
) -> None:
    area = ask(troupe).json()
    assert (area["state"], area["size"]) == ("ready", len(TILES)), area
    [kept] = tiles_in(google)
    assert google.objects[kept] == TILES
    assert area["tiles"] == f"/api/map-files/{kept}"
    assert kept.startswith(f"tiles/{area['id']}-")
    # Nothing stays on the server's disk.
    assert folder(tmp_path) == []

    # The same as nginx and the folder give: a piece at a time, for a year, to anyone.
    piece = get(troupe, area["tiles"], Range="bytes=0-7")
    assert (piece.status_code, piece.content) == (206, b"PMTiles\x03")
    assert piece.headers["content-range"] == f"bytes 0-7/{len(TILES)}"
    assert piece.headers["content-length"] == "8"
    assert piece.headers["content-type"] == "application/octet-stream"
    assert piece.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert piece.headers["etag"] == f'"{kept[6:-8]}"'
    for name, value in app.SECURITY_HEADERS.items():
        assert piece.headers[name] == value
    whole = get(troupe, area["tiles"])
    assert (whole.status_code, whole.content) == (200, TILES)
    assert whole.headers["accept-ranges"] == "bytes"
    end = get(troupe, area["tiles"], Range="bytes=-4")
    assert (end.status_code, end.content) == (206, TILES[-4:])
    # As nginx asks for its last slice.
    over = get(troupe, area["tiles"], Range="bytes=1024-262143")
    assert (over.status_code, over.content) == (206, TILES[1024:])
    past = get(troupe, area["tiles"], Range="bytes=5000-")
    assert past.status_code == 416
    changed = get(troupe, area["tiles"], Range="bytes=0-7", **{"If-Range": '"another"'})
    assert (changed.status_code, changed.content) == (200, TILES)

    style = troupe.player.client.get(area["style"].removeprefix("/api")).json()
    assert style["sources"]["protomaps"]["url"] == f"pmtiles://http://testserver{area['tiles']}"


def test_nothing_but_tiles_is_handed_out(world: World, google: FakeGoogle, troupe: Troupe) -> None:
    area = ask(troupe).json()
    google.asked.clear()
    for path in (
        "/map-files/tiles/..%2Flocation-pictures%2F2f%2Felysium.webp",
        "/map-files/tiles/elysium.webp",
        f"/map-files/tiles/{area['id']}.pmtiles",
        f"/map-files/tiles/{area['id']}.pmtiles?v=../../x",
    ):
        assert get(troupe, path).status_code == 404, path
    assert google.asked == []
    assert get(troupe, f"/map-files/tiles/{uuid.uuid4()}-1.pmtiles").status_code == 404


def test_the_part_for_tiles_cant_reach_the_rest_of_the_bucket(google: FakeGoogle) -> None:
    store = map_storage.tiles()
    assert store is not None
    assert store.keys("") == []
    for outside in ("../" + PICTURE, "/" + PICTURE, "a/../../" + PICTURE):
        with pytest.raises(buckets.StorageError):
            store.delete(outside)
        with pytest.raises(buckets.StorageError):
            store.keys(outside)
    store.delete(PICTURE)
    assert google.asked == [("LIST", "tiles/"), ("DELETE", f"tiles/{PICTURE}")]
    assert PICTURE in google.objects
    for prefix in ("", "/", "tiles"):
        with pytest.raises(ValueError):
            buckets.Within(buckets.bucket("maps"), prefix)


def test_nginx_keeps_pieces_of_tiles_and_of_nothing_else() -> None:
    """What nginx keeps it hands to anyone who asks, without asking Horatio again."""
    conf = (Path(__file__).parents[2] / "deploy" / "nginx-horatio.conf.j2").read_text()
    kept = [
        re.findall(r"^    location (.+) \{$", conf[: at.start()], re.M)[-1]
        for at in re.finditer(r"proxy_cache horatio_map_tiles;", conf)
    ]
    assert len(kept) == 1 == len(re.findall(r"proxy_cache [a-z]", conf))
    where = re.compile(kept[0].removeprefix('~ "').removesuffix('"'))
    area = uuid.uuid4()
    name = map_tiles.bucket_file(area, datetime.now(UTC))
    assert where.search(f"/api/map-files/tiles/{name}")
    for other in (
        f"/api/map-files/tiles/{area}.pmtiles",
        f"/api/map-files/location-pictures/{name}",
        "/api/map-files/tiles/elysium.webp",
        f"/api/locations/{area}/picture.webp",
    ):
        assert not where.search(other), other


# --- moving what is in the folder ----------------------------------------------------------


def test_starting_with_the_bucket_moves_each_citys_file_and_changes_no_map(
    world: World, google: FakeGoogle, troupe: Troupe, session: Session, tmp_path: Path
) -> None:
    pmtiles, _ = world
    area = old_area(session, tmp_path)
    city = world_map(troupe, str(area.id))
    before = troupe.storyteller.client.get(f"/maps/{city}").json()
    shown = before["tile_area"]["tiles"]

    # Before it is moved it is shown from the folder, under the address it keeps.
    piece = get(troupe, shown, Range="bytes=0-7")
    assert (piece.status_code, piece.content) == (206, b"PMTiles\x03")
    etag = piece.headers["etag"]

    map_tiles.resume()
    assert tiles_in(google) == [key(area)]
    assert google.objects[key(area)] == TILES
    assert folder(tmp_path) == []
    assert pmtiles.asked == []
    assert troupe.storyteller.client.get(f"/maps/{city}").json() == before
    piece = get(troupe, shown, Range="bytes=0-7")
    assert (piece.status_code, piece.content, piece.headers["etag"]) == (
        206,
        b"PMTiles\x03",
        etag,
    )
    # A map open since before the change asks with the address it had.
    old = f"/map-files/tiles/{area.id}.pmtiles?v={map_tiles.version(area.finished_at)}"
    assert get(troupe, old, Range="bytes=0-7").content == b"PMTiles\x03"

    # Again, as at the next start: nothing left to do.
    google.asked.clear()
    map_tiles.resume()
    assert google.asked == [("LIST", "tiles/")]


@pytest.mark.parametrize("trouble", ["down", "cuts_short"])
def test_a_file_stays_in_the_folder_until_the_bucket_has_it_whole(
    world: World,
    google: FakeGoogle,
    troupe: Troupe,
    session: Session,
    tmp_path: Path,
    trouble: str,
) -> None:
    pmtiles, _ = world
    area = old_area(session, tmp_path)
    world_map(troupe, str(area.id))
    setattr(google, trouble, True)
    map_tiles.resume()
    # Nothing is lost, nor thought to be, nor refreshed over it.
    assert folder(tmp_path) == [f"{area.id}.pmtiles"]
    assert map_tile_upkeep.once()
    assert folder(tmp_path) == [f"{area.id}.pmtiles"]
    assert pmtiles.asked == []
    found = area_row(session, str(area.id))
    assert found is not None and found.state == "ready"
    assert get(troupe, map_tiles.tiles_path(area)).content == TILES

    # The next day's upkeep does it.
    setattr(google, trouble, False)
    assert map_tile_upkeep.once()
    assert folder(tmp_path) == []
    assert google.objects[key(area)] == TILES


def test_a_move_stopped_part_way_is_finished_by_the_next(
    world: World, google: FakeGoogle, session: Session, tmp_path: Path
) -> None:
    # Stopped between the bucket having the first and the folder letting go of it.
    done = old_area(session, tmp_path)
    left = old_area(session, tmp_path, b"PMTiles\x03 another", west=2.0, south=48, east=3, north=49)
    google.objects[key(done)] = TILES
    map_tiles.resume()
    assert folder(tmp_path) == []
    assert tiles_in(google) == sorted([key(done), key(left)])
    # The first wasn't sent again.
    assert [k for method, k in google.asked if method == "PUT"] == [key(left)]


def test_an_area_whose_file_is_in_neither_place_is_taken_again(
    world: World, google: FakeGoogle, troupe: Troupe, session: Session, tmp_path: Path
) -> None:
    """As when the database is restored from a backup made before a refresh."""
    pmtiles, _ = world
    area = MapTileArea(**WIDE, max_zoom=15, state="ready", finished_at=datetime.now(UTC))
    session.add(area)
    session.commit()
    before = key(area)

    # Not while the bucket can't say what it has.
    google.down = True
    map_tiles.resume()
    found = area_row(session, str(area.id))
    assert found is not None and found.state == "ready"
    assert pmtiles.asked == []

    google.down = False
    map_tiles.resume()
    found = area_row(session, str(area.id))
    assert found is not None and found.state == "ready"
    assert len(pmtiles.asked) == 1
    assert tiles_in(google) == [key(found)] != [before]


# --- refreshing and clearing out -----------------------------------------------------------


def test_a_refresh_writes_a_new_file_and_the_old_one_goes_a_day_later(
    world: World,
    google: FakeGoogle,
    troupe: Troupe,
    session: Session,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pmtiles, protomaps = world
    area = ask(troupe).json()
    world_map(troupe, area["id"])
    [old] = tiles_in(google)
    newer = b"PMTiles\x03" + b"newer" * 100
    protomaps.builds = [*BUILDS, {"key": "20270701.pmtiles", "version": "4.16.0"}]

    def taking(args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        pmtiles.asked.append(args)
        Path(args[3]).write_bytes(newer)
        return subprocess.CompletedProcess(args, 0, "", "")

    monkeypatch.setattr(map_tiles, "run", taking)
    later(monkeypatch, days=200)
    # The new tiles don't reach the bucket: the map shows the old ones.
    google.cuts_short = True
    assert map_tile_upkeep.once()
    assert len(pmtiles.asked) == 2
    again = troupe.player.client.get(f"/world-maps/areas/{area['id']}").json()
    assert (again["tiles"], again["build"]) == (area["tiles"], area["build"])
    assert folder(tmp_path) == []

    google.cuts_short = False
    later(monkeypatch, days=202)
    assert map_tile_upkeep.once()
    session.expire_all()
    again = troupe.player.client.get(f"/world-maps/areas/{area['id']}").json()
    assert (again["id"], again["build"]) == (area["id"], "20270701.pmtiles")
    new = again["tiles"].removeprefix("/api/map-files/")
    assert new != old
    assert google.objects[new] == newer
    # A map open meanwhile still has all of the old file.
    assert get(troupe, area["tiles"]).content == TILES
    assert get(troupe, again["tiles"]).content == newer

    later(monkeypatch, days=203, hours=1)
    assert map_tile_upkeep.once()
    assert tiles_in(google) == [new]
    assert google.objects[PICTURE] == b"a picture"


def test_clearing_out_leaves_everything_outside_tiles_alone(
    world: World,
    google: FakeGoogle,
    troupe: Troupe,
    session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    shown = ask(troupe).json()
    world_map(troupe, shown["id"])
    unused = ask(troupe, {"west": 2.2, "south": 48.8, "east": 2.4, "north": 48.9}).json()
    kept, gone = (a["tiles"].removeprefix("/api/map-files/") for a in (shown, unused))
    nobodys = f"{uuid.uuid4()}-{map_tiles.version(datetime.now(UTC))}.pmtiles"
    # One just put there, whose row is about to name it.
    arriving = map_tiles.bucket_file(uuid.UUID(shown["id"]), datetime.now(UTC) + timedelta(days=30))
    google.objects[f"tiles/{nobodys}"] = TILES
    google.objects[f"tiles/{arriving}"] = TILES
    # Not named as Horatio names tiles, or not under tiles/: never touched, even one
    # that is named as tiles are.
    others = {
        "tiles/notes.txt": b"mine",
        PICTURE: b"a picture",
        f"location-pictures/{nobodys}": b"a picture",
        nobodys: b"at the top",
    }
    google.objects |= others

    assert map_tile_upkeep.once()
    later(monkeypatch, days=30, hours=1)
    google.asked.clear()
    assert map_tile_upkeep.once()
    assert area_row(session, unused["id"]) is None
    assert set(google.objects) == {kept, f"tiles/{arriving}", *others}
    assert gone not in google.objects
    assert google.asked and all(name.startswith("tiles/") for _, name in google.asked)


def test_clearing_out_with_the_bucket_away_is_finished_later(
    world: World,
    google: FakeGoogle,
    troupe: Troupe,
    session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    unused = ask(troupe).json()
    assert map_tile_upkeep.once()
    later(monkeypatch, days=31)
    google.down = True
    assert map_tile_upkeep.once()
    assert area_row(session, unused["id"]) is None
    assert len(tiles_in(google)) == 1
    google.down = False
    assert map_tile_upkeep.once()
    assert tiles_in(google) == []


# --- the bucket away or slow ---------------------------------------------------------------


def test_tiles_that_cant_be_put_in_the_bucket_say_so(
    world: World, google: FakeGoogle, troupe: Troupe, tmp_path: Path
) -> None:
    google.down = True
    area = ask(troupe).json()
    assert (area["state"], area["error"]) == (
        "failed",
        "The tiles were taken, but couldn't be put in Horatio's storage.",
    )
    assert folder(tmp_path) == []
    google.down = False
    assert ask(troupe).json()["state"] == "ready"


def test_a_bucket_that_cant_be_reached_only_stops_the_tiles(
    world: World, google: FakeGoogle, troupe: Troupe
) -> None:
    area = ask(troupe).json()
    city = world_map(troupe, area["id"])
    google.down = True
    away = get(troupe, area["tiles"], Range="bytes=0-7")
    assert away.status_code == 503
    assert away.json()["detail"].startswith("The map's tiles can't be read just now.")
    assert "cache-control" not in away.headers
    assert troupe.storyteller.client.get(f"/maps/{city}").status_code == 200
    style = troupe.player.client.get(area["style"].removeprefix("/api"))
    assert style.status_code == 200
    google.down = False
    # One failure that passes isn't noticed; a refusal isn't asked again.
    google.errors = [503]
    assert get(troupe, area["tiles"], Range="bytes=0-7").status_code == 206
    google.errors = [403, 200]
    assert get(troupe, area["tiles"], Range="bytes=0-7").status_code == 503
    assert google.errors == [200]
    # A token turned down is replaced.
    google.errors = [401]
    tokens = google.tokens
    assert get(troupe, area["tiles"], Range="bytes=0-7").status_code == 206
    assert google.tokens == tokens + 1


def test_a_slow_bucket_holds_up_no_other_request(
    world: World, google: FakeGoogle, troupe: Troupe, monkeypatch: pytest.MonkeyPatch
) -> None:
    """More tiles are waited for than the server has threads (40) or database connections,
    and another request is answered meanwhile."""
    area = ask(troupe).json()

    async def slow(request: httpx.Request) -> httpx.Response:
        if request.url.host == "storage.googleapis.com":
            await asyncio.sleep(1.5)
        return google.handle(request)

    monkeypatch.setattr(buckets, "_buckets", {})
    monkeypatch.setattr(buckets, "transport", httpx.MockTransport(slow))
    monkeypatch.setattr(buckets, "READS_AT_ONCE", 100)
    # The token is asked for in a thread, by a client that can't wait for `slow`.
    monkeypatch.setattr(
        buckets.Bucket, "token", lambda self: setattr(self, "_token", ("tok", 1e12)) or "tok"
    )
    opened: list[object] = []
    real = fetching.open_session
    monkeypatch.setattr(fetching, "open_session", lambda: opened.append(1) or real())

    async def run() -> tuple[float, list[int], float]:
        transport = httpx.ASGITransport(app=app.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as http:
            began = time.monotonic()
            pieces = [
                asyncio.create_task(http.get(area["tiles"], headers={"Range": "bytes=0-7"}))
                for _ in range(80)
            ]
            await asyncio.sleep(0.2)
            other = await http.get("/api/map-files/fonts/Noto Sans Regular/0-255.pbf")
            assert other.status_code == 200
            answered = time.monotonic() - began
            statuses = [(await piece).status_code for piece in pieces]
            return answered, statuses, time.monotonic() - began

    answered, statuses, all_of_it = asyncio.run(run())
    assert set(statuses) == {206}
    assert answered < 1.4
    assert all_of_it < 6
    assert opened == []


def test_a_piece_half_read_lets_go_of_its_connection(
    google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Whether the browser goes away before it begins or part way, the bucket stops
    sending, or it is read to the end."""
    from horatio.api.world_maps import Passed

    closed: list[str] = []

    async def pieces(fails: bool) -> AsyncIterator[bytes]:
        yield b"x" * 10
        if fails:
            raise buckets.StorageError("Cloud Storage stopped sending.")
        await asyncio.sleep(0)
        yield b"x" * 10

    async def close() -> None:
        await asyncio.sleep(0)
        closed.append("closed")

    async def answer(gone_after: int | None, fails: bool = False) -> None:
        sent = 0

        async def send(message: Any) -> None:
            nonlocal sent
            if gone_after is not None and sent >= gone_after:
                raise OSError("The browser has gone.")
            sent += 1

        async def receive() -> Any:
            await asyncio.sleep(60)

        part = buckets.Ranged(206, 20, "bytes 0-19/100", pieces(fails), close)
        scope = {"type": "http", "asgi": {"spec_version": "2.4"}}
        await Passed(part, {})(scope, receive, send)

    async def run() -> None:
        await answer(None)
        assert len(closed) == 1
        for case in ((0, False), (2, False), (None, True)):
            with pytest.raises(Exception):  # noqa: B017
                await answer(*case)
        assert len(closed) == 4
        task = asyncio.create_task(answer(None))
        await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert len(closed) == 5

    asyncio.run(run())


def test_taking_and_moving_hold_no_database_connection_while_they_wait(
    world: World,
    google: FakeGoogle,
    troupe: Troupe,
    session: Session,
    connection: Connection,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    held: list[int] = []
    open_now = 0

    class Counted(Session):
        def __enter__(self) -> "Counted":
            nonlocal open_now
            open_now += 1
            super().__enter__()
            return self

        def __exit__(self, *how: Any) -> None:
            nonlocal open_now
            open_now -= 1
            super().__exit__(*how)

    def noting(request: httpx.Request) -> httpx.Response:
        held.append(open_now)
        return google.handle(request)

    area = old_area(session, tmp_path)
    world_map(troupe, str(area.id))
    waiting = MapTileArea(west=2.0, south=48.0, east=3.0, north=49.0, max_zoom=15)
    session.add(waiting)
    session.commit()
    monkeypatch.setattr(buckets, "transport", httpx.MockTransport(noting))
    monkeypatch.setattr(
        fetching,
        "open_session",
        lambda: Counted(bind=connection, join_transaction_mode="create_savepoint"),
    )
    map_tiles.resume()
    # Refreshed, and the one no map shows cleared out in time.
    for days in (400, 431):
        later(monkeypatch, days=days)
        assert map_tile_upkeep.once()
    methods = {method for method, _ in google.asked}
    assert methods >= {"PUT", "LIST", "GET", "DELETE"}
    assert held and set(held) == {0}


def test_two_refreshes_of_one_area_leave_one_answer(
    world: World,
    google: FakeGoogle,
    troupe: Troupe,
    session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pmtiles, _ = world
    area = ask(troupe).json()
    world_map(troupe, area["id"])
    first = area_row(session, area["id"])
    assert first is not None
    session.expunge(first)
    names: list[str] = []
    real = pmtiles.__call__

    def taking(args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        names.append(Path(args[3]).name)
        done = real(args, **kwargs)
        if len(names) == 1:
            # Another process refreshes it, start to end, as this one is taking.
            map_tile_upkeep.refresh(first)
        return done

    monkeypatch.setattr(map_tiles, "run", taking)
    ticks = iter(datetime.now(UTC) + timedelta(hours=n) for n in range(1, 20))
    monkeypatch.setattr(map_tile_upkeep, "now", lambda: next(ticks))
    map_tile_upkeep.refresh(first)
    # Each wrote a file of its own, and the row names one that is there.
    assert len(set(names)) == 2
    assert all(map_tiles.PART_FILE.fullmatch(name) for name in names)
    found = area_row(session, area["id"])
    assert found is not None
    assert google.objects[key(found)] == TILES
    assert len(tiles_in(google)) == 3
