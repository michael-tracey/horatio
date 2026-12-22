"""World maps' tiles, style, fonts and icons, all served by Horatio (#1520, part of
#1518's domain maps). No one's browser reaches a third party to show a world map.

**Tiles.** A world map shows a part of the world: a box of longitude and latitude
(`MapTileArea`). When staff ask for one, the server takes that box's vector tiles
from Protomaps' build of the whole world, once, with the `pmtiles` program
(`pmtiles extract`, which reads only the pieces of the ~140 GB build it needs, over
HTTP range requests), into a PMTiles file of its own. The box
is never less than about ACROSS_KM each way (`widened`, #1604), so staff can scroll the
region around a city: 100 to 200 MB for a big one. The browser reads it a piece at a
time with range requests (MapLibre with the `pmtiles` protocol), always from Horatio's
own address, under /api/map-files/tiles/. An area that already covers the box asked for, with the
region around it, is used again, so two troupes in one city share one file. Areas no
map shows are cleared out in time, and those a map shows are taken again for newer
data, as themselves (horatio.map_tile_upkeep, #1536): the address the style gives
carries when the file was taken (`tiles_path`), so a browser never mixes the old
file's pieces with the new one's.

**Where they are kept.**

- **In the maps bucket** (HORATIO_MAPS_BUCKET, #1607), under tiles/ and nowhere else in
  it (horatio.map_storage), as <id>-<version>.pmtiles, the version being when they were
  taken (`version`). So a file never changes: newer tiles have a new name, and the row
  names them only once they are in the bucket and checked. `pmtiles` writes to
  HORATIO_MAP_TILES_DIR, and that file goes as soon as it is in the bucket. The API
  reads the piece asked for from the bucket (horatio.api.world_maps), and in production
  nginx keeps recent pieces (deploy/nginx-horatio.conf.j2).
- **In the folder**, HORATIO_MAP_TILES_DIR, without that setting, as <id>.pmtiles: in
  production nginx serves them straight from it, and elsewhere the API does.

When the bucket is first set, each city's file in the folder is moved to it
(`into_bucket`), and is served from the folder until it is there. Nothing here waits
for the bucket with a database connection in hand.

Taking tiles runs in the background, one area at a time, in a thread of the API
process (as horatio.fetching's jobs do); each area's state is in the database, so a
restart takes up again the ones it left (`resume`).

**Style.** The map's look is Protomaps' basemap style (@protomaps/basemaps, BSD-3-Clause),
its layers kept in map_styles/ (generate.mjs there makes them), light or dark. `style`
puts them with the area's tiles and Horatio's own fonts and icons
(HORATIO_MAP_FILES_DIR, from deploy/map-files.sh): Noto Sans (SIL Open Font License)
and Protomaps' sprites (from the MIT-licensed tangrams/icons).

**Attribution.** The tiles are OpenStreetMap's data, under the Open Database License,
made into tiles by Protomaps: wherever a world map is shown it says so (`CREDITS`),
and the style carries it for MapLibre's attribution control.
"""

import json
import logging
import math
import re
import subprocess
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from functools import cache
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import exists, func, select, update
from sqlalchemy.orm import Session

from horatio import buckets, fetching, map_storage
from horatio.config import get_settings
from horatio.models import Map, MapTileArea, User

log = logging.getLogger(__name__)

# Protomaps' daily builds of the world, and the list of them. Builds are kept a week.
SOURCE = fetching.Source("Protomaps", ("build-metadata.protomaps.dev", "build.protomaps.com"))
BUILDS = "https://build-metadata.protomaps.dev/builds.json"
BUILD = "https://build.protomaps.com/"
# The tiles' major version that the style suits: @protomaps/basemaps 5 draws version 4.
TILES_VERSION = "4."
BASEMAPS_VERSION = "5.7.2"
# Protomaps' builds go to zoom 15, a street or two across a phone; the map draws
# closer from those.
MAX_ZOOM = 15
# The widest box, in degrees each way: about 110 by 80 km at 45° north.
WIDEST = 1.0
# An area is at least this far across each way, in kilometres, or WIDEST where that is
# less (#1604): a city and the region around it.
ACROSS_KM = 80.0
KM_A_DEGREE = 111.2
# Mercator stops short of the poles.
LATITUDE = 85.05
# How long taking one area's tiles may run.
EXTRACT_SECONDS = 30 * 60

STYLES = Path(__file__).parent / "map_styles"
FLAVORS = ("light", "dark")
FONTS = (
    "Noto Sans Regular",
    "Noto Sans Medium",
    "Noto Sans Italic",
    "Noto Sans Devanagari Regular v1",
)
AREA = r"([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})"
TILE_FILE = re.compile(AREA + r"\.pmtiles")
# A file being written, out of nginx's sight until it is whole: the first taking of an
# area's tiles (.part), or a newer taking of them (.refresh, horatio.map_tile_upkeep).
# On its way to the bucket, each writing has a name of its own (`_writing`).
PART_FILE = re.compile(r"\." + AREA + r"(?:\.[0-9a-f]{8})?\.(part|refresh)")
# A file in the bucket: the area, and when it was taken (`version`).
BUCKET_FILE = re.compile(AREA + r"-([0-9]{1,15})\.pmtiles")
# Protomaps names each build for the day it was made.
BUILD_DAY = re.compile(r"(\d{4})(\d{2})(\d{2})\.pmtiles")
FONT_RANGE = re.compile(r"\d{1,5}-\d{1,5}\.pbf")
SPRITE = re.compile(r"(light|dark)(@2x)?\.(json|png)")

# Tests swap this for a stand-in for the pmtiles program.
run = subprocess.run


@dataclass(frozen=True)
class Credit:
    text: str
    url: str


CREDITS = (
    Credit("Protomaps", "https://protomaps.com"),
    Credit("© OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"),
)
CREDITS_HTML = " ".join(f'<a href="{c.url}">{c.text}</a>' for c in CREDITS)


class Refused(Exception):
    """Why a box can't be a world map's area, in words for staff."""


# --- where things are -------------------------------------------------------------------


def tiles_dir() -> Path | None:
    found = get_settings().map_tiles_dir
    return Path(found) if found else None


def files_dir() -> Path | None:
    found = get_settings().map_files_dir
    return Path(found) if found else None


def program() -> Path | None:
    """The pmtiles program, if it is here."""
    root = files_dir()
    found = root / "bin" / "pmtiles" if root is not None else None
    return found if found is not None and found.is_file() else None


def available() -> bool:
    """Whether world maps can be made here: switched on, with a folder for tiles and
    the map files."""
    return get_settings().world_maps and tiles_dir() is not None and program() is not None


def version(taken: datetime | None) -> int:
    """Which taking of an area's tiles, by when it was: milliseconds since 1970."""
    return int(taken.timestamp() * 1000) if taken is not None else 0


def bucket_file(area_id: uuid.UUID, taken: datetime | None) -> str:
    """The name in the bucket of the tiles taken for an area then."""
    return f"{area_id}-{version(taken)}.pmtiles"


def tiles_path(area: MapTileArea) -> str:
    """Where the browser reads an area's tiles: with when they were taken, as tiles are
    kept for a year in the browser's cache. In the bucket that is in the file's name. In
    the folder a refresh writes the same file anew (horatio.map_tile_upkeep), and nginx
    and the API both ignore it."""
    if map_storage.tiles() is not None:
        return f"/api/map-files/tiles/{bucket_file(area.id, area.finished_at)}"
    taken = f"?v={version(area.finished_at)}" if area.finished_at is not None else ""
    return f"/api/map-files/tiles/{area.id}.pmtiles{taken}"


def style_path(area_id: uuid.UUID) -> str:
    """Where the browser gets an area's map style; add ?flavor=dark for the dark one."""
    return f"/api/world-maps/areas/{area_id}/style.json"


def tile_file(name: str) -> Path | None:
    """An area's tiles, by the file's name (<id>.pmtiles), if they are here."""
    root = tiles_dir()
    if root is None or not TILE_FILE.fullmatch(name):
        return None
    path = root / name
    return path if path.is_file() else None


def moved_to(name: str, asked: str | None) -> str | None:
    """The address now of tiles asked for by the one they had before they were in the
    bucket (<id>.pmtiles, with `?v=`), which a map left open through the change still
    has. None if it isn't one."""
    old = TILE_FILE.fullmatch(name)
    if old is not None and asked is not None and re.fullmatch(r"[0-9]{1,15}", asked):
        return f"/api/map-files/tiles/{old.group(1)}-{asked}.pmtiles"
    return None


def still_here(bucket_name: str) -> Path | None:
    """The file in the folder for one that hasn't been moved to the bucket yet."""
    found = BUCKET_FILE.fullmatch(bucket_name)
    return tile_file(f"{found.group(1)}.pmtiles") if found is not None else None


def font_file(fontstack: str, name: str) -> Path | None:
    """One range of a font's glyphs. MapLibre asks for several fonts at once, joined by
    commas, when a layer names more than one: the first that is here answers."""
    root = files_dir()
    if root is None or not FONT_RANGE.fullmatch(name):
        return None
    for font in fontstack.split(","):
        if font.strip() in FONTS:
            path = root / "fonts" / font.strip() / name
            if path.is_file():
                return path
    return None


def sprite_file(name: str) -> Path | None:
    """The map's icons: light or dark, at 1x or 2x, the picture or its index."""
    root = files_dir()
    if root is None or not SPRITE.fullmatch(name):
        return None
    path = root / "sprites" / name
    return path if path.is_file() else None


# --- areas -------------------------------------------------------------------------------


@dataclass(frozen=True)
class Box:
    west: float
    south: float
    east: float
    north: float


def checked(box: Box) -> Box:
    """The box, rounded to six places (about 10 cm), if it can be an area."""
    box = Box(*(round(value, 6) for value in (box.west, box.south, box.east, box.north)))
    if not (-180 <= box.west < box.east <= 180):
        raise Refused("West must be west of east, both between -180 and 180.")
    if not (-LATITUDE <= box.south < box.north <= LATITUDE):
        raise Refused(f"South must be south of north, both between -{LATITUDE} and {LATITUDE}.")
    if box.east - box.west > WIDEST or box.north - box.south > WIDEST:
        raise Refused(f"An area can be at most {WIDEST:g}° across each way: about a city.")
    return box


def _span(middle: float, across: float, most: float) -> tuple[float, float]:
    """`across` about the middle, moved along to stay between -`most` and `most`."""
    least = min(max(middle - across / 2, -most), most - across)
    return round(least, 6), round(least + across, 6)


def widened(box: Box) -> Box:
    """The box made at least ACROSS_KM each way about its middle, moved along where the
    world ends; the box itself if it is that already. It always holds the whole box."""
    latitude = (box.south + box.north) / 2
    high = min(ACROSS_KM / KM_A_DEGREE, WIDEST)
    wide = min(ACROSS_KM / (KM_A_DEGREE * math.cos(math.radians(latitude))), WIDEST)
    # A metre or so short is rounding.
    if box.north - box.south > high - 1e-5 and box.east - box.west > wide - 1e-5:
        return box
    west, east = _span((box.west + box.east) / 2, max(wide, box.east - box.west), 180)
    south, north = _span(latitude, max(high, box.north - box.south), LATITUDE)
    return Box(west, south, east, north)


def box_of(area: MapTileArea) -> Box:
    return Box(area.west, area.south, area.east, area.north)


def request(db: Session, user: User | None, box: Box) -> MapTileArea:
    """The area whose tiles a world map of `box` shows, with the region around it
    (`widened`): one already made, or being made, that covers all of that, or a new one
    waiting to be taken (call `start` once it is committed)."""
    box = widened(checked(box))
    # Locked, and no longer unused, so the upkeep can't remove it before its map is
    # saved; one it is removing as this asks is passed over.
    area = db.scalars(
        select(MapTileArea)
        .where(
            MapTileArea.west <= box.west,
            MapTileArea.south <= box.south,
            MapTileArea.east >= box.east,
            MapTileArea.north >= box.north,
            MapTileArea.max_zoom == MAX_ZOOM,
            MapTileArea.state.in_(("waiting", "extracting", "ready")),
        )
        .order_by(MapTileArea.created_at.desc(), MapTileArea.id.desc())
        .limit(1)
        .with_for_update()
    ).first()
    if area is not None:
        area.unused_since = None
        # One gone from the bucket is found by `check_bucket`: not here, as the area
        # is locked, and the bucket may take its time.
        if (
            area.state == "ready"
            and map_storage.tiles() is None
            and tile_file(f"{area.id}.pmtiles") is None
        ):
            _again(area)
        db.flush()
        return area
    area = MapTileArea(
        west=box.west,
        south=box.south,
        east=box.east,
        north=box.north,
        max_zoom=MAX_ZOOM,
        state="waiting",
        requested_by_id=user.id if user is not None else None,
    )
    db.add(area)
    db.flush()
    return area


def data_from(area: MapTileArea) -> date | None:
    """The day an area's map data is from: its Protomaps build's, or else (a source of
    the server's own) the day it was taken."""
    found = BUILD_DAY.fullmatch(area.build or "")
    if found is not None and area.state == "ready":
        try:
            return date(*(int(part) for part in found.groups()))
        except ValueError:
            pass
    if area.state == "ready" and area.finished_at is not None:
        return area.finished_at.date()
    return None


def taken_up(db: Session, area_id: uuid.UUID) -> bool:
    """A map shows the area now: no longer unused (#1536). Locked till the map is
    saved, so the upkeep can't remove it meanwhile. False if there is no such area."""
    area = db.scalars(
        select(MapTileArea).where(MapTileArea.id == area_id).with_for_update()
    ).first()
    if area is None:
        return False
    area.unused_since = None
    return True


def left(db: Session, area_id: uuid.UUID | None) -> None:
    """A map no longer shows the area: if no other map does, it is unused from now, and
    removed once it has been for long enough (horatio.map_tile_upkeep)."""
    if area_id is None:
        return
    db.flush()
    db.execute(
        update(MapTileArea)
        .where(
            MapTileArea.id == area_id,
            MapTileArea.unused_since.is_(None),
            ~exists().where(Map.tile_area_id == area_id),
        )
        .values(unused_since=datetime.now(UTC))
    )


def _again(area: MapTileArea) -> None:
    """Take an area's tiles again, its file having gone (a database restored on a new
    server, say): as the same area, so the maps that show it carry on."""
    area.state, area.size, area.error, area.finished_at = "waiting", None, None, None


# --- taking tiles ------------------------------------------------------------------------

_runner = threading.Lock()
_running = False


def start() -> None:
    """Take the waiting areas' tiles, in the background, unless that is under way."""
    global _running
    with _runner:
        if _running:
            return
        _running = True
    try:
        fetching.launch(_take_waiting)
    except BaseException:
        with _runner:
            _running = False
        raise


def resume() -> None:
    """When the API starts: take up again the areas a stop left being taken, and any
    left waiting; and take again those whose files have gone, as when the database is
    restored on a new server. With the bucket, what is in the folder is moved to it, and
    the files looked for there, in the background, as either may take a while."""
    if not available():
        return
    in_bucket = map_storage.tiles() is not None
    with fetching.open_session() as db:
        db.execute(
            update(MapTileArea).where(MapTileArea.state == "extracting").values(state="waiting")
        )
        for area in db.scalars(select(MapTileArea).where(MapTileArea.state == "ready")):
            if not in_bucket and tile_file(f"{area.id}.pmtiles") is None:
                _again(area)
        waiting = db.scalar(
            select(func.count()).select_from(MapTileArea).where(MapTileArea.state == "waiting")
        )
        db.commit()
    if waiting:
        start()
    if in_bucket:
        fetching.launch(into_bucket)


# --- the bucket --------------------------------------------------------------------------

# One move at a time: another waits for it, then finds nothing left to do.
_moving = threading.Lock()


def into_bucket() -> None:
    """Move to the bucket the tiles still in the folder, from before it was set, then take
    again any whose file is in neither. When the API starts and before each daily upkeep;
    stopped at any point, the next carries on. If the bucket can't be reached, everything
    stays as it is till then."""
    store = map_storage.tiles()
    if store is None or not available():
        return
    with _moving:
        try:
            _move(store)
            check_bucket(store)
        except (buckets.StorageError, OSError) as error:
            log.warning("Map tiles: moving to the maps bucket stopped: %s", error)


def _move(store: buckets.Within) -> None:
    root = tiles_dir()
    if root is None or not root.is_dir():
        return
    for path in sorted(root.iterdir()):
        named = TILE_FILE.fullmatch(path.name)
        if named is None or not path.is_file():
            continue
        with fetching.open_session() as db:
            area = db.get(MapTileArea, uuid.UUID(named.group(1)))
        # No area's, or one's to be taken again: the upkeep or the taking removes it.
        if area is None or area.state != "ready":
            continue
        put_in_bucket(store, bucket_file(area.id, area.finished_at), path)
        # Only now that the bucket has the same file, byte for byte.
        path.unlink(missing_ok=True)
        log.info("Map tiles: moved area %s to the maps bucket", area.id)


def put_in_bucket(store: buckets.Within, name: str, path: Path) -> None:
    """Put a file in the bucket and check it is there whole, unless it is already, as
    when a stop came between that and removing it from the folder. Raises StorageError."""
    here = buckets.Stored(path.stat().st_size, buckets.md5_of(path))
    if store.stat(name) != here:
        buckets.put_checked(store, name, path, "application/octet-stream")


def check_bucket(store: buckets.Within) -> None:
    """Take again the ready areas whose file is in neither the bucket nor the folder, as
    when an older backup of the database is restored. Raises StorageError, having changed
    nothing, if the bucket can't say."""
    with fetching.open_session() as db:
        ready = {
            area.id: area.finished_at
            for area in db.scalars(select(MapTileArea).where(MapTileArea.state == "ready"))
        }
    if not ready:
        return
    kept = set(store.keys(""))
    gone = [
        area_id
        for area_id, taken in ready.items()
        if bucket_file(area_id, taken) not in kept and tile_file(f"{area_id}.pmtiles") is None
    ]
    again = 0
    for area_id in gone:
        with fetching.open_session() as db:
            area = db.scalars(
                select(MapTileArea).where(MapTileArea.id == area_id).with_for_update()
            ).first()
            # Unless it was taken anew meanwhile.
            if area is None or area.state != "ready" or area.finished_at != ready[area_id]:
                continue
            _again(area)
            db.commit()
            again += 1
    if again:
        log.warning("Map tiles: %d area(s) had no file, and are taken again", again)
        start()


def _take_waiting() -> None:
    global _running
    try:
        while True:
            # Under the lock, so an area asked for as this finds none is not missed:
            # `start` waits, then sees this has stopped, and starts again.
            with _runner:
                with fetching.open_session() as db:
                    area = db.scalars(
                        select(MapTileArea)
                        .where(MapTileArea.state == "waiting")
                        .order_by(MapTileArea.created_at, MapTileArea.id)
                        .limit(1)
                        .with_for_update(skip_locked=True)
                    ).first()
                    if area is not None:
                        area.state = "extracting"
                        db.commit()
                    area_id = area.id if area is not None else None
                if area_id is None:
                    _running = False
                    return
            _take(area_id)
    except BaseException:
        with _runner:
            _running = False
        raise


def _take(area_id: uuid.UUID) -> None:
    taken: Taken | None = None
    trouble: str | None = None
    try:
        if not available():
            raise fetching.Failed("World maps aren't set up on this server.")
        address, build = source()
        with fetching.open_session() as db:
            area = db.get_one(MapTileArea, area_id)
            area.build = build
            db.commit()
            db.refresh(area)
        # Without a database connection, as this may take minutes.
        taken = extract(area, address)
    except Exception as error:
        if not isinstance(error, fetching.Failed):
            log.exception("Taking map tiles for %s", area_id)
        trouble = fetching.message(error)
    with fetching.open_session() as db:
        area = db.get_one(MapTileArea, area_id)
        if taken is not None:
            area.state, area.error, area.size = "ready", None, taken.size
            area.finished_at = taken.at
        else:
            area.state, area.error = "failed", trouble
            area.finished_at = _now()
        db.commit()


def source() -> tuple[str, str]:
    """The archive to take tiles from, and its name: HORATIO_MAP_TILES_SOURCE, or the
    newest of Protomaps' builds whose tiles the style suits."""
    configured = get_settings().map_tiles_source
    if configured:
        return configured, Path(urlsplit(configured).path).name or configured
    with fetching.client(SOURCE) as http:
        listed = fetching.get(http, BUILDS, cap=4 * 1024 * 1024)
    try:
        builds = json.loads(listed)
    except ValueError as error:
        raise fetching.Failed("Protomaps' list of builds couldn't be read.") from error
    names = [
        str(build.get("key"))
        for build in (builds if isinstance(builds, list) else [])
        if isinstance(build, dict)
        and str(build.get("version", "")).startswith(TILES_VERSION)
        and re.fullmatch(r"\d{8}\.pmtiles", str(build.get("key", "")))
    ]
    if not names:
        raise fetching.Failed("Protomaps lists no build of the world's tiles that Horatio can use.")
    newest = max(names)
    return BUILD + newest, newest


def _now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True)
class Taken:
    """An area's tiles, taken: their size, and when, which names them in the bucket and
    so must be the row's `finished_at`."""

    size: int
    at: datetime


def _writing(area_id: uuid.UUID, writing: str) -> str:
    """The name of a file being written. On its way to the bucket each has its own, so
    two processes taking one area at once never write to one file."""
    if map_storage.tiles() is None:
        return f".{area_id}.{writing}"
    return f".{area_id}.{uuid.uuid4().hex[:8]}.{writing}"


def extract(
    area: MapTileArea,
    address: str,
    writing: str = "part",
    box: Box | None = None,
    now: Callable[[], datetime] = _now,
) -> Taken:
    """Take the area's tiles, or those of a wider `box` it is to have, from the archive
    at `address`. The file is written under another name (see PART_FILE), then put in
    place whole, in one step: in the folder, so nginx never serves half of it, or in the
    bucket, under a name of its own that nobody is given until the row has it."""
    root, pmtiles = tiles_dir(), program()
    if root is None or pmtiles is None:
        raise fetching.Failed("World maps aren't set up on this server.")
    root.mkdir(parents=True, exist_ok=True)
    final = root / f"{area.id}.pmtiles"
    store = map_storage.tiles()
    # Out of nginx's sight until it is whole.
    part = root / _writing(area.id, writing)
    part.unlink(missing_ok=True)
    taking = box or box_of(area)
    corners = (taking.west, taking.south, taking.east, taking.north)
    try:
        try:
            done = run(
                [
                    str(pmtiles),
                    "extract",
                    address,
                    str(part),
                    "--bbox=" + ",".join(f"{v:.6f}" for v in corners),
                    f"--maxzoom={area.max_zoom}",
                    "--download-threads=4",
                ],
                capture_output=True,
                text=True,
                timeout=EXTRACT_SECONDS,
                check=False,
            )
        except subprocess.TimeoutExpired as error:
            raise fetching.Failed("Taking the tiles took too long, and was stopped.") from error
        if done.returncode != 0 or not part.is_file():
            said = [line for line in (done.stderr or "").strip().splitlines() if line.strip()]
            log.warning("pmtiles extract failed for %s: %s", area.id, done.stderr)
            raise fetching.Failed(
                "The tiles couldn't be taken" + (f": {said[-1][-300:]}" if said else ".")
            )
        size = part.stat().st_size
        if store is None:
            part.replace(final)
            return Taken(size, now())
        at = now()
        try:
            put_in_bucket(store, bucket_file(area.id, at), part)
        except buckets.StorageError as error:
            log.warning("Map tiles: putting area %s in the maps bucket: %s", area.id, error)
            raise fetching.Failed(
                "The tiles were taken, but couldn't be put in Horatio's storage."
            ) from error
        # One left in the folder from before the bucket is older than these.
        final.unlink(missing_ok=True)
        return Taken(size, at)
    finally:
        part.unlink(missing_ok=True)


# --- the style ---------------------------------------------------------------------------


@cache
def _layers(flavor: str) -> list[dict[str, Any]]:
    return json.loads((STYLES / f"{flavor}.json").read_text())


def style(area: MapTileArea, flavor: str, site: str) -> dict[str, Any]:
    """The area's map style for MapLibre, light or dark: its tiles, and the fonts and
    icons, all at `site` (the address the browser reached Horatio at). MapLibre needs
    the `pmtiles` protocol added to read the tiles."""
    site = site.rstrip("/")
    return {
        "version": 8,
        "name": f"Horatio {flavor}",
        "metadata": {"basemaps": BASEMAPS_VERSION},
        "glyphs": f"{site}/api/map-files/fonts/{{fontstack}}/{{range}}.pbf",
        "sprite": f"{site}/api/map-files/sprites/{flavor}",
        "sources": {
            "protomaps": {
                "type": "vector",
                "url": f"pmtiles://{site}{tiles_path(area)}",
                "attribution": CREDITS_HTML,
            }
        },
        "layers": _layers(flavor),
    }
