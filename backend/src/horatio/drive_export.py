"""Saving a downtime cycle's archive to the troupe's Google Drive (#1430,
horatio.google_drive): one Google Doc per cycle, in the troupe's folder.

The first export makes the doc and Horatio remembers its id; each export after rewrites
that same doc, and Drive keeps the old copies in its version history. If the doc has
been deleted, put in the bin or moved out of Horatio's reach, the export makes a new
one and says so; likewise the folder, which Horatio makes again under its old name. A
cycle exported after a storyteller changed the troupe's folder gets a new doc in the
new folder.

Exporting reads the cycle and writes only to Drive and to these records: nothing about
the cycle's responses, delivery or completion changes. Two exports of one troupe's
cycles at once are refused, the second being asked to try again (horatio.alone), so a cycle
never gets two docs.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import cycle_archive as archives
from horatio import google_drive as google
from horatio.db import waiting
from horatio.google_drive import GoogleError
from horatio.models import CycleDriveDoc, DowntimeCycle, Troupe, TroupeDrive, User

NOT_CONNECTED = (
    "No Google Drive is connected for this troupe. A storyteller connects one under Connectors."
)
UNREADABLE = (
    "The Google connection can't be used on this server any more: a storyteller needs to"
    " connect it again."
)
NEW_DOC = (
    "The doc from the last export was deleted or out of Horatio's reach, so this is a new one."
)
NEW_FOLDER = (
    "The troupe's Drive folder was deleted or out of Horatio's reach, so Horatio made a new one."
)
MOVED = (
    "The troupe's Drive folder has changed since this cycle was last exported, so this is a"
    " new doc in it."
)
CHANGED = "The troupe's Google Drive connection has just been changed. Try again."


def folder_name(troupe: Troupe) -> str:
    return f"Horatio – {troupe.name}"


def doc_name(archive: archives.Archive) -> str:
    return f"{archive.troupe} – {archive.cycle} downtime"


def connection(db: Session, troupe: Troupe, *, lock: bool = False) -> TroupeDrive | None:
    query = select(TroupeDrive).where(TroupeDrive.troupe_id == troupe.id)
    return db.scalar(query.with_for_update() if lock else query)


def connected(drive: TroupeDrive | None) -> bool:
    return drive is not None and drive.refresh_token is not None and drive.folder_id is not None


def access_for(drive: TroupeDrive) -> str:
    """An access token for the troupe's connection. Raises GoogleError."""
    assert drive.refresh_token is not None
    refresh = google.unseal(drive.troupe_id, drive.refresh_token)
    if refresh is None:
        raise GoogleError(UNREADABLE, revoked=True)
    return google.access_token(refresh)


@dataclass(frozen=True)
class Exported:
    url: str
    # A new doc, rather than the one from the last export rewritten.
    created: bool
    # Why it is a new doc when there was one before, or a new folder; or None.
    notes: list[str]
    exported_at: datetime


def export(
    db: Session,
    user: User,
    cycle: DowntimeCycle,
    troupe: Troupe,
    archive: archives.Archive,
    zone: ZoneInfo,
    again: Callable[[], object] = lambda: None,
) -> Exported:
    """The archive in the troupe's Drive folder, as the cycle's Google Doc. Raises
    GoogleError, with words to show staff, when it can't be. Holds no connection or lock
    while Google is asked (horatio.db.waiting), so one at a time for a troupe
    (horatio.alone); `again` raises if the person may no longer do this after a wait."""
    drive = connection(db, troupe)
    if drive is None or not connected(drive):
        raise GoogleError(NOT_CONNECTED)
    if google.unavailable() is not None:
        raise GoogleError(google.NOT_SET_UP)
    connected_with = drive.refresh_token
    cycle_id = cycle.id

    def still(drive_now: TroupeDrive | None) -> TroupeDrive:
        """The connection asked with, as it is now and locked."""
        if drive_now is None or drive_now.refresh_token != connected_with:
            raise GoogleError(CHANGED)
        return drive_now

    notes: list[str] = []
    assert drive.folder_id is not None
    folder: google.File | None = None
    named = drive.folder_name or folder_name(troupe)
    with waiting(db):
        access = access_for(drive)
        if google.reachable(access, drive.folder_id) is None:
            folder = google.make_folder(access, named)
    again()
    drive = still(connection(db, troupe, lock=True))
    if folder is not None:
        drive.folder_id, drive.folder_name, drive.folder_url = folder.id, folder.name, folder.url
        notes.append(NEW_FOLDER)
    page = archives.html(archive, zone)
    name = doc_name(archive)
    row = db.scalar(select(CycleDriveDoc).where(CycleDriveDoc.cycle_id == cycle_id))
    doc: google.File | None = None
    folder_id = drive.folder_id
    assert folder_id is not None
    same_folder = row is not None and row.folder_id == folder_id
    if row is not None and not same_folder and not notes:
        notes.append(MOVED)
    with waiting(db):
        if row is not None and same_folder:
            if google.reachable(access, row.file_id) is not None:
                doc = google.rewrite_doc(access, row.file_id, name, page)
            else:
                notes.append(NEW_DOC)
        created = doc is None
        if doc is None:
            doc = google.make_doc(access, folder_id, name, page)
    # The doc is written, so it is kept, whoever may export now; but not without its cycle.
    still(connection(db, troupe, lock=True))
    if db.get(DowntimeCycle, cycle_id) is None:
        raise GoogleError("That cycle has just been deleted.")
    row = db.scalar(select(CycleDriveDoc).where(CycleDriveDoc.cycle_id == cycle_id))
    now = datetime.now(UTC)
    if row is None:
        row = CycleDriveDoc(
            cycle_id=cycle_id,
            file_id=doc.id,
            folder_id=folder_id,
            url=doc.url,
            exported_by=user.id,
            exported_at=now,
        )
        db.add(row)
    else:
        row.file_id, row.folder_id, row.url = doc.id, folder_id, doc.url
        row.exported_by, row.exported_at = user.id, now
    db.flush()
    return Exported(url=doc.url, created=created, notes=notes, exported_at=now)
