"""Locations' pictures (#1608): each location's one picture, shown on its page, on its
Haven's sheet and on the card of its pin, on every map.

They are kept as a post's picture is (horatio.pictures), 1200 and 600 px wide, as
`<picture id>/1200.webp` and `/600.webp` in the maps bucket's location-pictures/, or in
that folder of the uploads without a bucket (horatio.map_storage). Who may see one is
horatio.maps.sees_details, asked for every request by horatio.api.location_pictures.

**Never holding the database.** The bucket is slow, or down, now and then: whoever calls
`keep` or `read` gives back their connection first, and their turn (horatio.db.Turn).

**Neither lost nor left behind.** A new picture is written, and checked, under a new id
before its location names it; the one it replaces goes only once that is saved. If the
writing fails, what was written of it is taken away again and the location keeps the
picture it had. Whatever a stop or an outage leaves, `tidy` finds: it runs as the API
starts and then daily, and deletes the files no location has named for a day.

**Moving to the bucket.** Pictures from before the bucket stay in the folder, and are
read from there, until `tidy` moves them: written, checked, and only then deleted here.
"""

import asyncio
import logging
import tempfile
import uuid
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from pathlib import Path

import anyio
import anyio.to_thread
from PIL import Image
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from horatio import fetching, map_storage, pictures
from horatio.buckets import Folder, Storage, StorageError, Within, put_checked
from horatio.models import Location

log = logging.getLogger(__name__)

EVERY = timedelta(days=1)
# How old a file no location names must be before it goes: one still being uploaded has
# yet to be named.
UNNAMED = timedelta(days=1)
WEBP = "image/webp"


def available() -> bool:
    return store() is not None


def store() -> Within | Folder | None:
    """Where new pictures go; None where pictures aren't set up."""
    return map_storage.location_pictures() or map_storage.location_pictures_folder()


def places() -> list[Storage]:
    """Everywhere a picture may be: the bucket, and the folder it may not have left."""
    found = (map_storage.location_pictures(), map_storage.location_pictures_folder())
    return [p for p in found if p is not None]


def new_id(db: Session) -> uuid.UUID:
    """A new picture's id, from the database as every id is: its first part is the time
    it was made, which `tidy` reads."""
    return db.scalars(select(func.uuidv7())).one()


def made_at(picture_id: uuid.UUID) -> datetime:
    return datetime.fromtimestamp((picture_id.int >> 80) / 1000, UTC)


def url(location_id: uuid.UUID, picture_id: uuid.UUID | None) -> str | None:
    """Where the app finds a location's picture: add "/1200.webp" or "/600.webp"."""
    if picture_id is None:
        return None
    return f"/api/locations/{location_id}/pictures/{picture_id}"


def keys(picture_id: uuid.UUID) -> list[str]:
    return [f"{picture_id}/{name}" for name in sorted(pictures.POST_FILES)]


# --- one picture --------------------------------------------------------------------------


def keep(picture_id: uuid.UUID, image: Image.Image) -> None:
    """Write a new picture's files, checked. Raises StorageError, with nothing of it left
    behind."""
    to = store()
    if to is None:
        raise StorageError("Pictures are not set up here.")
    with tempfile.TemporaryDirectory(prefix="location-picture-") as made:
        directory = Path(made) / str(picture_id)
        pictures.write_post_picture(directory, image)
        try:
            for key in keys(picture_id):
                put_checked(to, key, directory / Path(key).name, WEBP)
        except BaseException:
            delete([picture_id])
            raise


def delete(gone: Iterable[uuid.UUID]) -> None:
    """Delete pictures' files, wherever they are. What can't be deleted now is left for
    `tidy`."""
    for picture_id in gone:
        for place in places():
            for key in keys(picture_id):
                try:
                    place.delete(key)
                except (StorageError, OSError) as error:
                    log.warning("A location's picture is left to delete later: %s", error)


def drop(picture_id: uuid.UUID | None) -> None:
    """The same in the background, once no location names it: no one waits for it."""
    if picture_id is not None:
        fetching.launch(lambda: delete([picture_id]))


async def read(picture_id: uuid.UUID, name: str) -> bytes:
    """One of a picture's files, whole: they are small. Takes no thread while it waits
    for the bucket. Raises FileNotFoundError or StorageError."""
    if name not in pictures.POST_FILES:
        raise FileNotFoundError(name)
    key = f"{picture_id}/{name}"
    folder, bucket = map_storage.location_pictures_folder(), map_storage.location_pictures()
    if folder is not None:
        try:
            return await anyio.to_thread.run_sync(folder.path(key).read_bytes)
        except FileNotFoundError:
            if bucket is None:
                raise
    if bucket is None:
        raise FileNotFoundError(key)
    part = await bucket.open_range(key, None)
    try:
        found = b"".join([piece async for piece in part.pieces])
    finally:
        with anyio.CancelScope(shield=True):
            await part.close()
    if part.length is not None and len(found) != part.length:
        raise StorageError(f"Cloud Storage sent only part of {key}.")
    return found


# --- all of them --------------------------------------------------------------------------


def id_of(key: str) -> uuid.UUID | None:
    """The picture a file is of; None for a file not named as Horatio names them, which
    is left alone."""
    first, _, name = key.partition("/")
    if name not in pictures.POST_FILES:
        return None
    try:
        found = uuid.UUID(first)
    except ValueError:
        return None
    return found if found.version == 7 else None


def tidy() -> None:
    """Move to the bucket what is still in the folder, then delete the files that no
    location names and that are over a day old."""
    bucket, folder = map_storage.location_pictures(), map_storage.location_pictures_folder()
    if bucket is not None and folder is not None:
        into_bucket(folder, bucket)
    # The files first, then what the locations name: one named since has its id there.
    found = [(place, key) for place in places() for key in place.keys("")]
    if not found:
        return
    with fetching.open_session() as db:
        named = set(db.scalars(select(Location.picture_id).where(Location.picture_id.is_not(None))))
        db.commit()
    before = datetime.now(UTC) - UNNAMED
    for place, key in found:
        picture_id = id_of(key)
        if picture_id is None or picture_id in named or made_at(picture_id) >= before:
            continue
        try:
            place.delete(key)
            log.info("Deleted a picture no location has: %s", key)
        except (StorageError, OSError) as error:
            log.warning("A picture no location has is left for tomorrow: %s", error)


def into_bucket(folder: Folder, bucket: Within) -> None:
    for key in folder.keys(""):
        if id_of(key) is None:
            continue
        try:
            put_checked(bucket, key, folder.path(key), WEBP)
            folder.delete(key)
        except (StorageError, OSError) as error:
            log.warning("A location's picture stays in the folder for now: %s", error)


async def tidy_forever() -> None:
    """As the API starts, then daily, for as long as it runs."""
    while True:
        try:
            await asyncio.to_thread(tidy)
        except Exception:
            log.exception("Tidying locations' pictures")
        await asyncio.sleep(EVERY.total_seconds())
