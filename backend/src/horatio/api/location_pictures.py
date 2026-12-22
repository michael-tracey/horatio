"""Locations' pictures (horatio.location_pictures, #1608): staff who keep the locations
give one its picture, and a Haven's player theirs; each is handed only to someone who may
see it (horatio.maps.sees_picture), asked anew for every request.

Every route here gives back its database connection, and its turn (horatio.db.Turn),
before it waits for the bucket."""

import logging
import uuid
from collections.abc import Callable
from typing import Annotated

import anyio
import anyio.to_thread
from fastapi import Depends, File, HTTPException, Request, Response, UploadFile, status
from fastapi.concurrency import run_in_threadpool

from horatio import location_pictures, locations, maps, pictures
from horatio.api.havens import HavenOut, haven_out, own_character
from horatio.api.locations import LocationOut, location_out, managed_location
from horatio.api.routing import APIRouter
from horatio.api.troupe_profiles import read_upload
from horatio.auth.deps import CurrentUser, DbSession
from horatio.buckets import StorageError
from horatio.db import Turn, turn
from horatio.models import Location, User

log = logging.getLogger(__name__)

router = APIRouter(tags=["locations"])

Upload = Annotated[UploadFile, File(description="JPEG, PNG, WebP or HEIC, up to 10 MB.")]
ThisTurn = Annotated[Turn, Depends(turn)]

# How many pictures are read and written at once: each holds a thread, and a whole
# photograph in memory, for as long as the bucket takes. The rest wait with neither.
WRITING_AT_ONCE = 3
writing = anyio.CapacityLimiter(WRITING_AT_ONCE)

# No shared cache may keep one, nor nginx, and a browser asks again each time it shows
# one it has: who may see it can change at any moment.
PRIVATE = {"Cache-Control": "private, no-cache"}
TROUBLE = "Horatio couldn't reach where pictures are kept. Try again in a few minutes."


async def give_picture(
    db: DbSession, user: User, mine: Turn, file: UploadFile, find: Callable[[], Location]
) -> Location:
    """The upload made the picture of the location `find` returns, which says, by
    raising, that the person may not change it."""

    def ready() -> uuid.UUID:
        find()
        if not location_pictures.available():
            raise HTTPException(status.HTTP_409_CONFLICT, "Pictures are not set up here.")
        new = location_pictures.new_id(db)
        # Gives the connection back.
        db.commit()
        return new

    def name() -> Location:
        # Asked again, as the location was a moment ago: it, or their part in the troupe,
        # may have gone meanwhile.
        db.expire_all()
        try:
            location = find()
            db.refresh(location, with_for_update=True)
            old = locations.set_picture(db, user, location, new)
            db.flush()
        except BaseException:
            location_pictures.drop(new)
            raise
        # If this fails it may have been saved all the same, so the files stay: the
        # tidying takes them if it wasn't.
        db.commit()
        location_pictures.drop(old)
        return location

    new = await run_in_threadpool(ready)
    async with mine.set_aside():
        try:
            await anyio.to_thread.run_sync(
                lambda: location_pictures.keep(new, read_upload(file)), limiter=writing
            )
        except StorageError as error:
            log.warning("A location's picture couldn't be kept: %s", error)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, TROUBLE) from error
    return await run_in_threadpool(name)


def take_picture(db: DbSession, user: User, location: Location) -> None:
    db.refresh(location, with_for_update=True)
    old = locations.set_picture(db, user, location, None)
    db.commit()
    location_pictures.drop(old)


# --- staff's --------------------------------------------------------------------------------


@router.post("/locations/{location_id}/picture")
async def upload_picture(
    location_id: uuid.UUID, file: Upload, db: DbSession, user: CurrentUser, mine: ThisTurn
) -> LocationOut:
    """A location's picture, new or replacing the one before, whose files go once this is
    saved. Kept as a post's is, 1200 and 600 px wide."""

    def find() -> Location:
        return managed_location(db, user, location_id)[0]

    location = await give_picture(db, user, mine, file, find)
    return await run_in_threadpool(staff_out, db, user, location)


@router.delete("/locations/{location_id}/picture")
def remove_picture(location_id: uuid.UUID, db: DbSession, user: CurrentUser) -> LocationOut:
    """Take a location's picture away, its files with it."""
    location, _ = managed_location(db, user, location_id)
    take_picture(db, user, location)
    return staff_out(db, user, location)


def staff_out(db: DbSession, user: User, location: Location) -> LocationOut:
    _, troupe = managed_location(db, user, location.id)
    return location_out(db, locations.rules_for(db, troupe), location)


# --- a Haven's, by its player ---------------------------------------------------------------


def kept_haven(db: DbSession, user: User, character_id: uuid.UUID) -> Location:
    """The character's Haven, for its player to change."""
    character = own_character(db, user, character_id)
    location = locations.own_haven(db, character)
    if location is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"{character.name} has no Haven yet.")
    if reason := locations.read_only(db, character, location):
        raise HTTPException(status.HTTP_409_CONFLICT, reason)
    return location


@router.post("/characters/{character_id}/haven/picture")
async def upload_haven_picture(
    character_id: uuid.UUID, file: Upload, db: DbSession, user: CurrentUser, mine: ThisTurn
) -> HavenOut:
    """The picture of the character's Haven, as its player gives it."""
    await give_picture(db, user, mine, file, lambda: kept_haven(db, user, character_id))
    return await run_in_threadpool(lambda: haven_out(db, own_character(db, user, character_id)))


@router.delete("/characters/{character_id}/haven/picture")
def remove_haven_picture(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> HavenOut:
    take_picture(db, user, kept_haven(db, user, character_id))
    return haven_out(db, own_character(db, user, character_id))


# --- showing one ----------------------------------------------------------------------------


def allowed(
    location_id: uuid.UUID, picture_id: uuid.UUID, name: str, db: DbSession, user: CurrentUser
) -> None:
    """Lets on whoever may see the picture, while it is the location's; to anyone else
    there is no such picture, whether or not there is. Then gives the connection back."""
    location = db.get(Location, location_id)
    if (
        name not in pictures.POST_FILES
        or location is None
        or location.picture_id != picture_id
        or not maps.sees_picture(db, user, location)
    ):
        raise missing()
    db.commit()


def missing() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, "No such picture.", headers=PRIVATE)


@router.get(
    "/locations/{location_id}/pictures/{picture_id}/{name}",
    response_class=Response,
    dependencies=[Depends(allowed)],
)
async def picture_file(
    picture_id: uuid.UUID, name: str, request: Request, mine: ThisTurn
) -> Response:
    """One of a location's picture's files, for whoever may see it."""
    mine.give_up()
    etag = f'"{picture_id}-{name.removesuffix(".webp")}"'
    headers = {**PRIVATE, "ETag": etag}
    # A picture never changes under its id. Still asked for each time, so only someone who
    # may see it now is told the one they have will do.
    if etag in request.headers.get("If-None-Match", ""):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    try:
        found = await location_pictures.read(picture_id, name)
    except FileNotFoundError:
        log.warning("A location's picture has no file: %s/%s", picture_id, name)
        raise missing() from None
    except StorageError as error:
        log.warning("A location's picture couldn't be read: %s", error)
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, TROUBLE, headers=PRIVATE
        ) from error
    return Response(found, media_type="image/webp", headers=headers)
