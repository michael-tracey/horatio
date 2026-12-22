"""Keeping world maps' tiles (#1536, after #1520's horatio.map_tiles): clearing out the
areas no map shows, and taking those a map shows again for newer OpenStreetMap data.
It runs when the API starts and then daily (`upkeep_forever`), and when staff ask for
newer data (`ask_for_refresh`), in a background thread, as taking tiles does.

**Clearing out.** An area no map has shown for HORATIO_MAP_TILES_UNUSED_DAYS (its
`unused_since`) is removed, its row and its file; so is a failed one no map shows,
after HORATIO_MAP_TILES_FAILED_DAYS, and a half-written file left by a stop, after
the same. A file named as an area's that no area row knows of goes too. Nothing in
the folder that isn't named as Horatio names its files is touched. With the maps bucket
(#1607) the same goes for its tiles/, the only part of it this can reach
(horatio.map_storage): an area's older files go a day after newer ones took their place,
so a map open at the time still finds them.

**Refreshing.** An area a map shows is taken again from the newest build once its
data is HORATIO_MAP_TILES_REFRESH_MONTHS old, or when staff ask (once a day an area):
one at a time, as the same area, into a file of its own that replaces the old one in
one step only once it is whole. The map shows the old data until then. In the bucket
the new file has a name of its own, and the area's row changes over to it.

**Widening** (#1604). An area narrower than areas are now taken (`map_tiles.widened`),
from before they were, is due a refresh at once if a map shows it. Any refresh of one
takes the wider box about the same middle, and the area has it from then: its maps
keep their view, their bounds and all that is on them, and Havens the wider box takes
in are pinned (`map_placement.widened`). Until then, or if it fails, the area is as it
was; a failure is tried again the next day.

**Only once, and never what is in use.**
- One run at a time in the process (`_runner`, as horatio.map_tiles' own), and one on
  the database: a run holds a transaction-level advisory lock throughout, so a second
  API process, or a run begun as another is still going, does nothing. The lock goes
  with the run's connection, so a run a restart cut short leaves none behind; every
  step can be done again, and the next run finishes what it left. With the bucket there
  is no such lock, as it would hold a connection while waiting for it: no two writings
  share a file there, and of two refreshes of one area the second finds the row changed
  and leaves it (`refresh`), so at worst a city is taken once too often.
- An area is removed only in a transaction that has locked its row and, holding that,
  found it still due (ready and unused long enough, or failed long enough) and no map
  pointing at it. A map being saved locks the area's row too (`map_tiles.taken_up`,
  and the foreign key's own lock), as does asking for an area (`map_tiles.request`),
  so whichever comes second sees the other: the map gets the area, or is told there
  is no such area; never a map pointing at nothing.
- An area being taken (waiting or extracting) is never removed, and is never
  refreshed: a refresh is only of a ready area, and leaves its state as it is.
- Files go only after their row's removal is committed; a stop between the two leaves
  a file no row knows of, which the next run removes.
"""

import asyncio
import logging
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import ColumnElement, and_, exists, false, func, or_, select, true, update
from sqlalchemy.orm import Session

from horatio import buckets, fetching, map_placement, map_storage, map_tiles
from horatio.config import get_settings
from horatio.models import Map, MapTileArea

log = logging.getLogger(__name__)

LOCK = "map_tile_upkeep"
EVERY = timedelta(days=1)
# How often staff may ask for newer data for an area: Protomaps makes one build of the
# world a day, so a second refresh the same day could get nothing newer.
ASK_EVERY = timedelta(days=1)
# How soon a refresh that failed is tried again by age.
RETRY = timedelta(days=1)
# And one still to be widened: less than EVERY, so the next daily run tries it.
WIDEN_RETRY = timedelta(hours=12)
# A file being written is never older than this: a taking is stopped after
# map_tiles.EXTRACT_SECONDS.
WRITING = timedelta(seconds=2 * map_tiles.EXTRACT_SECONDS)
MONTH = timedelta(days=365.25 / 12)
# How long an area's older tiles stay in the bucket once newer ones are shown, for the
# maps open at the time.
SUPERSEDED = timedelta(days=1)


class TooSoon(Exception):
    """Newer data was asked for within ASK_EVERY: when it may be asked for again."""

    def __init__(self, again: datetime) -> None:
        super().__init__(again)
        self.again = again


def now() -> datetime:
    """The current time; tests replace this."""
    return datetime.now(UTC)


def on() -> bool:
    return get_settings().map_tiles_upkeep and map_tiles.available()


# --- running it ----------------------------------------------------------------------

_runner = threading.Lock()
_running = False
# Asked for while a run was under way: another follows it. Whether that one clears
# out too, or only refreshes.
_wanted = False
_clear_wanted = False


def start(clear: bool = True) -> None:
    """Keep the tiles in the background: clear out (unless `clear` is False) and
    refresh what is due. Asked for during a run, another follows it."""
    global _running, _wanted, _clear_wanted
    with _runner:
        _wanted = True
        _clear_wanted = _clear_wanted or clear
        if _running:
            return
        _running = True
    try:
        fetching.launch(_work)
    except BaseException:
        with _runner:
            _running = False
        raise


def _work() -> None:
    global _running, _wanted, _clear_wanted
    try:
        while True:
            # Under the lock, so an ask made as this finishes is not missed: `start`
            # either sees it running and leaves it wanted, or starts it again.
            with _runner:
                if not _wanted:
                    _running = False
                    return
                clear, _wanted, _clear_wanted = _clear_wanted, False, False
            once(clear=clear)
    except BaseException:
        with _runner:
            _running = False
        raise


async def upkeep_forever() -> None:
    """When the API starts, then daily, for as long as it runs."""
    while True:
        try:
            await asyncio.to_thread(start)
        except Exception:
            log.exception("Keeping world maps' tiles")
        await asyncio.sleep(EVERY.total_seconds())


def once(clear: bool = True) -> bool:
    """One run: clear out, then refresh what is due. False if world maps or their
    upkeep are off here, or another run holds the lock."""
    if not on():
        return False
    if map_storage.tiles() is not None:
        map_tiles.into_bucket()
        if clear:
            clear_out()
        refresh_due()
        return True
    with fetching.open_session() as guard:
        # Held till this session's transaction ends: as this returns, or as its
        # connection goes with a stopped process.
        if not guard.scalar(select(func.pg_try_advisory_xact_lock(func.hashtext(LOCK)))):
            log.info("Map tiles' upkeep is already running elsewhere")
            return False
        try:
            if clear:
                clear_out()
            refresh_due()
        finally:
            # Ends its transaction, and the lock with it.
            guard.commit()
    return True


# --- clearing out --------------------------------------------------------------------


def _days(setting: float) -> timedelta:
    return timedelta(days=max(setting, 0))


def _removable(at: datetime) -> ColumnElement[bool]:
    """Areas due to be removed, a map pointing at them or not."""
    settings = get_settings()
    return or_(
        and_(
            MapTileArea.state == "ready",
            MapTileArea.unused_since < at - _days(settings.map_tiles_unused_days),
        ),
        and_(
            MapTileArea.state == "failed",
            MapTileArea.finished_at < at - _days(settings.map_tiles_failed_days),
        ),
    )


def _shown(area_id: object) -> ColumnElement[bool]:
    """A map points at the area."""
    return exists().where(Map.tile_area_id == area_id)


def clear_out() -> None:
    at = now()
    root = map_tiles.tiles_dir()
    if root is None:
        return
    # What is on disk first, then the rows: a file's row is always made before it.
    on_disk = [p for p in root.iterdir() if p.is_file()] if root.is_dir() else []
    store = map_storage.tiles()
    in_bucket = _listed(store) if store is not None else []

    with fetching.open_session() as db:
        # Whether each area is shown: the clock starts as the last map leaves one
        # (map_tiles.left), and here for any left otherwise, such as with its troupe.
        db.execute(
            update(MapTileArea)
            .where(MapTileArea.unused_since.is_not(None), _shown(MapTileArea.id))
            .values(unused_since=None)
        )
        db.execute(
            update(MapTileArea)
            .where(MapTileArea.unused_since.is_(None), ~_shown(MapTileArea.id))
            .values(unused_since=at)
        )
        db.commit()
        due = list(
            db.scalars(select(MapTileArea.id).where(_removable(at), ~_shown(MapTileArea.id)))
        )

    removed, freed = 0, 0
    for area_id in due:
        size = _remove(area_id, at)
        if size is not None:
            removed += 1
            freed += size

    strays, stray_bytes = _remove_strays(root, on_disk, at)
    if store is not None:
        more, more_bytes = _remove_bucket_strays(store, in_bucket, at)
        strays, stray_bytes = strays + more, stray_bytes + more_bytes
    if removed or strays:
        log.info(
            "Map tiles: removed %d unused or failed area(s), %s, and %d stray file(s), %s",
            removed,
            fetching.megabytes(freed),
            strays,
            fetching.megabytes(stray_bytes),
        )


def _remove(area_id: uuid.UUID, at: datetime) -> int | None:
    """Remove the area if it is still due and no map points at it, under its row's
    lock; the bytes its files took, or None if it stays."""
    with fetching.open_session() as db:
        area = db.scalars(
            select(MapTileArea)
            .where(MapTileArea.id == area_id, _removable(at))
            .with_for_update(skip_locked=True)
        ).first()
        # Asked again holding the lock: a map saved meanwhile is seen.
        if area is None or db.scalar(select(_shown(area_id))):
            return None
        state, unused_since = area.state, area.unused_since
        db.delete(area)
        db.commit()
    freed = sum(_unlink(path) for path in _files(area_id))
    store = map_storage.tiles()
    if store is not None:
        freed += sum(_delete(store, name) for name in _listed(store, f"{area_id}-"))
    log.info(
        "Map tiles: removed area %s (%s), %s, %s",
        area_id,
        state,
        f"unused since {unused_since:%Y-%m-%d}" if state == "ready" and unused_since else "failed",
        fetching.megabytes(freed),
    )
    return freed


def _files(area_id: uuid.UUID) -> list[Path]:
    root = map_tiles.tiles_dir()
    if root is None:
        return []
    return [root / f"{area_id}.pmtiles", *root.glob(f".{area_id}.*")]


def _listed(store: buckets.Within, prefix: str = "") -> list[str]:
    """The bucket's files of tiles, only those named as Horatio names them. Nothing if
    it can't be reached: the next run finds them."""
    try:
        return [name for name in store.keys(prefix) if map_tiles.BUCKET_FILE.fullmatch(name)]
    except buckets.StorageError as error:
        log.warning("Map tiles: listing the maps bucket: %s", error)
        return []


def _delete(store: buckets.Within, name: str) -> int:
    """Delete one from the bucket; its bytes. If that fails, the next run finds it."""
    try:
        found = store.stat(name)
        store.delete(name)
    except buckets.StorageError as error:
        log.warning("Map tiles: removing %s from the maps bucket: %s", name, error)
        return 0
    return found.size if found is not None else 0


def _unlink(path: Path) -> int:
    try:
        size = path.stat().st_size
        path.unlink()
    except FileNotFoundError:
        return 0
    return size


def _remove_strays(root: Path, on_disk: list[Path], at: datetime) -> tuple[int, int]:
    """Files no area knows of, and half-written ones left long enough; only those named
    as Horatio names its files. How many went, and their bytes."""
    with fetching.open_session() as db:
        known = {str(i) for i in db.scalars(select(MapTileArea.id))}
    left_writing = at - max(_days(get_settings().map_tiles_failed_days), WRITING)
    count, freed = 0, 0
    for path in on_disk:
        tiles = map_tiles.TILE_FILE.fullmatch(path.name)
        part = map_tiles.PART_FILE.fullmatch(path.name)
        if tiles is not None:
            stray = tiles.group(1) not in known
        elif part is not None:
            # Being written by a taking or a refresh, unless older than either lasts.
            try:
                written = datetime.fromtimestamp(path.stat().st_mtime, UTC)
            except FileNotFoundError:
                continue
            stray = written < left_writing
        else:
            continue
        if stray:
            size = _unlink(path)
            log.info("Map tiles: removed stray file %s, %s", path.name, fetching.megabytes(size))
            count += 1
            freed += size
    return count, freed


def _remove_bucket_strays(store: buckets.Within, names: list[str], at: datetime) -> tuple[int, int]:
    """The bucket's files of areas no row knows of, and areas' older files, once newer
    ones have been shown for SUPERSEDED. How many went, and their bytes."""
    with fetching.open_session() as db:
        areas = {a.id: a for a in db.scalars(select(MapTileArea))}
    count, freed = 0, 0
    for name in names:
        named = map_tiles.BUCKET_FILE.fullmatch(name)
        if named is None:
            continue
        area = areas.get(uuid.UUID(named.group(1)))
        if area is not None:
            if area.state == "ready" and name == map_tiles.bucket_file(area.id, area.finished_at):
                continue
            # Or one put there just now, whose row is about to name it.
            since = max(int(named.group(2)), map_tiles.version(area.finished_at))
            if since > map_tiles.version(at - SUPERSEDED):
                continue
        size = _delete(store, name)
        log.info("Map tiles: removed stray file %s, %s", name, fetching.megabytes(size))
        count += 1
        freed += size
    return count, freed


# --- refreshing ----------------------------------------------------------------------


def _asked() -> ColumnElement[bool]:
    """Staff asked for newer data since the last try."""
    return and_(
        MapTileArea.refresh_asked_at.is_not(None),
        or_(
            MapTileArea.refresh_tried_at.is_(None),
            MapTileArea.refresh_asked_at > MapTileArea.refresh_tried_at,
        ),
    )


def refreshing(area: MapTileArea) -> bool:
    """Whether newer data has been asked for and not yet tried."""
    return area.refresh_asked_at is not None and (
        area.refresh_tried_at is None or area.refresh_asked_at > area.refresh_tried_at
    )


def ask_again_at(area: MapTileArea) -> datetime | None:
    """When staff may next ask for newer data for the area; None if they may now."""
    if area.refresh_asked_at is None:
        return None
    again = area.refresh_asked_at + ASK_EVERY
    return again if again > now() else None


def seconds_until(at: datetime) -> int:
    return max(1, int((at - now()).total_seconds()) + 1)


def _narrow(db: Session, at: datetime) -> list[uuid.UUID]:
    """Areas maps show that are still to be widened, but for any tried lately."""
    areas = db.scalars(
        select(MapTileArea).where(
            MapTileArea.state == "ready",
            _shown(MapTileArea.id),
            or_(
                MapTileArea.refresh_tried_at.is_(None),
                MapTileArea.refresh_tried_at < at - WIDEN_RETRY,
            ),
        )
    )
    return [a.id for a in areas if map_tiles.widened(map_tiles.box_of(a)) != map_tiles.box_of(a)]


def _due(at: datetime, narrow: list[uuid.UUID]) -> ColumnElement[bool]:
    months = get_settings().map_tiles_refresh_months
    by_age = (
        and_(
            MapTileArea.finished_at < at - MONTH * months,
            or_(
                MapTileArea.refresh_tried_at.is_(None),
                MapTileArea.refresh_tried_at < at - RETRY,
            ),
        )
        if months > 0
        else false()
    )
    return and_(
        MapTileArea.state == "ready",
        _shown(MapTileArea.id),
        or_(_asked(), by_age, MapTileArea.id.in_(narrow)),
    )


def refresh_due() -> None:
    """Take the areas due again, one at a time, staff's asks first. Each is marked
    tried only once its taking has ended, so it shows as being refreshed till then."""
    tried: set[uuid.UUID] = set()
    while True:
        at = now()
        with fetching.open_session() as db:
            area = db.scalars(
                select(MapTileArea)
                .where(_due(at, _narrow(db, at)), MapTileArea.id.not_in(tried) if tried else true())
                .order_by(_asked().desc(), MapTileArea.finished_at, MapTileArea.id)
                .limit(1)
            ).first()
            if area is None:
                return
            tried.add(area.id)
        refresh(area)


def refresh(area: MapTileArea) -> None:
    """Take the area's tiles again from the newest build, as the same area, and widen it
    if it is narrow. Its file is replaced only once the new one is whole; if taking
    fails, it stays as it was. No database connection is held while they are taken."""
    area_id, was_build, was_size = area.id, area.build, area.size
    was_taken = area.finished_at
    was = map_tiles.box_of(area)
    box = map_tiles.widened(was)
    began = time.monotonic()
    build, taken = None, None
    try:
        if map_storage.tiles() is not None and map_tiles.tile_file(f"{area_id}.pmtiles"):
            # Still shown from the folder, which new tiles would leave behind.
            raise fetching.Failed("Its tiles haven't been moved to the maps bucket yet.")
        address, build = map_tiles.source()
        taken = map_tiles.extract(area, address, writing="refresh", box=box, now=now)
    except Exception as error:
        if isinstance(error, fetching.Failed):
            log.warning("Map tiles: refreshing area %s failed: %s", area_id, error)
        else:
            log.exception("Map tiles: refreshing area %s", area_id)
    # The row as it is now, locked: a stop between the file and this leaves the file
    # newer than the row says, which is harmless (in the bucket, one no row names, which
    # clearing out removes), and the area due again.
    with fetching.open_session() as db:
        found = db.scalars(
            select(MapTileArea).where(MapTileArea.id == area_id).with_for_update()
        ).first()
        if found is not None:
            found.refresh_tried_at = now()
            # Unless another process refreshed it meanwhile.
            if taken is not None and found.state == "ready" and found.finished_at == was_taken:
                found.build, found.size, found.finished_at = build, taken.size, taken.at
                if box != was:
                    found.west, found.south = box.west, box.south
                    found.east, found.north = box.east, box.north
                    db.flush()
                    map_placement.widened(db, area_id, was)
            db.commit()
    if taken is None:
        return
    log.info(
        "Map tiles: %s area %s from %s (was %s), %s (was %s), in %.0f s",
        "refreshed" if box == was else "widened",
        area_id,
        build,
        was_build,
        fetching.megabytes(taken.size),
        fetching.megabytes(was_size or 0),
        time.monotonic() - began,
    )


def ask_for_refresh(db: Session, area_id: uuid.UUID) -> MapTileArea:
    """Staff ask for newer data for the area: marked, and taken in the background.
    Refused if it isn't ready, or TooSoon if asked for within ASK_EVERY. Commits."""
    area = db.scalars(select(MapTileArea).where(MapTileArea.id == area_id).with_for_update()).one()
    if area.state != "ready":
        raise map_tiles.Refused("This part of the world's tiles aren't ready yet.")
    again = ask_again_at(area)
    if again is not None:
        raise TooSoon(again)
    area.refresh_asked_at = now()
    db.commit()
    start(clear=False)
    db.refresh(area)
    return area
