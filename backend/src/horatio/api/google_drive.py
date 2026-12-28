"""A troupe's Google Drive connection, and saving a downtime cycle's archive there as a
Google Doc (#1430, horatio.google_drive, horatio.drive_export).

Only the troupe's storytellers connect a Google account, change it, start a new folder
or disconnect it (MANAGE_CONNECTORS). Its assistant storytellers see what is connected
and export into the folder, as storytellers do (ASSIGN_RESPONSES, as for reading every
response). The refresh token is never sent anywhere.
"""

import secrets
import uuid
from datetime import UTC, datetime, timedelta
from urllib.parse import urlencode

from fastapi import HTTPException, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from horatio import audit, drive_export
from horatio import google_drive as google
from horatio.alone import Busy, alone
from horatio.api.boon_export import zone_of
from horatio.api.cycle_archive import archive_of, logged
from horatio.api.downtimes import staff_cycle, staff_troupe
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession, MaybeUser, current_user
from horatio.db import waiting
from horatio.google_drive import GoogleError
from horatio.models import CycleDriveDoc, Troupe, TroupeDrive, User
from horatio.permissions import TroupeAction, acting_as_custodian, may, troupe_role

router = APIRouter(tags=["google drive"])

# How long a storyteller has to agree on Google's page.
CONNECTING_FOR = timedelta(minutes=15)


class DriveOut(BaseModel):
    # Why this server can't connect Google Drive, or None.
    unavailable: str | None
    # The server settings it still needs, named only to the custodian.
    needs: list[str]
    connected: bool
    account_email: str | None
    folder_name: str | None
    folder_url: str | None
    connected_by: str | None
    connected_at: datetime | None
    # Whether the reader may connect, change or disconnect it: storytellers only.
    can_manage: bool


class ConnectOut(BaseModel):
    url: str


class FolderIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)


def drive_out(db: DbSession, user: User, troupe: Troupe) -> DriveOut:
    drive = drive_export.connection(db, troupe)
    unavailable = google.unavailable()
    connected = drive_export.connected(drive)
    by = db.get(User, drive.connected_by) if drive and drive.connected_by else None
    return DriveOut(
        unavailable=unavailable,
        needs=list(google.NEEDS) if unavailable and acting_as_custodian(user) else [],
        connected=connected,
        account_email=drive.account_email if drive and connected else None,
        folder_name=drive.folder_name if drive and connected else None,
        folder_url=drive.folder_url if drive and connected else None,
        connected_by=by.display_name if by and connected else None,
        connected_at=drive.connected_at if drive and connected else None,
        can_manage=may(user, troupe_role(db, user, troupe), TroupeAction.MANAGE_CONNECTORS, troupe),
    )


def available() -> None:
    if (reason := google.unavailable()) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, reason)


# What to fix in Horatio, or try again, rather than Google's failure.
CONFLICTS = (drive_export.NOT_CONNECTED, drive_export.CHANGED, google.NOT_SET_UP)


def refused(error: GoogleError) -> HTTPException:
    """Google's refusal as the API says it: a connection that no longer works or isn't
    there is a conflict to fix in Horatio; anything else, Google's failure."""
    code = (
        status.HTTP_409_CONFLICT
        if error.revoked or error.reason in CONFLICTS
        else status.HTTP_502_BAD_GATEWAY
    )
    return HTTPException(code, error.reason)


@router.get("/troupes/{troupe_id}/google-drive")
def read_drive(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> DriveOut:
    """Which Google account and Drive folder the troupe's archives go to, if any."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.ASSIGN_RESPONSES)
    return drive_out(db, user, troupe)


@router.post("/troupes/{troupe_id}/google-drive/connect")
def connect_drive(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> ConnectOut:
    """Google's page for a storyteller to connect a Google account, or another one in
    place of the one connected. Google sends them back to `/api/google/callback`."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
    available()
    drive = drive_export.connection(db, troupe)
    if drive is None:
        drive = TroupeDrive(troupe_id=troupe.id)
        db.add(drive)
    token = secrets.token_urlsafe(24)
    drive.pending_state = token
    drive.pending_by = user.id
    drive.pending_until = datetime.now(UTC) + CONNECTING_FOR
    db.commit()
    return ConnectOut(url=google.consent_url(f"{troupe.id}.{token}"))


@router.get("/google/callback", include_in_schema=False)
def google_callback(
    db: DbSession,
    signed_in: MaybeUser,
    state: str = "",
    code: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    """Where Google sends a storyteller after they agree to connect (or don't). The
    folder is made in the account straight away, so the troupe's archives have
    somewhere to go."""
    user = current_user(signed_in)
    troupe_part, _, token = state.partition(".")
    try:
        troupe_id = uuid.UUID(troupe_part)
    except ValueError:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That link is not from Horatio.") from None
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
    drive = drive_export.connection(db, troupe, lock=True)
    expected = (drive.pending_state if drive else None) or ""
    if (
        drive is None
        or not token
        or not secrets.compare_digest(token, expected)
        or drive.pending_by != user.id
        or drive.pending_until is None
        or drive.pending_until < datetime.now(UTC)
    ):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That link has expired; try again.")
    # Used up, and committed, before Google is asked: it works once either way.
    drive.pending_state = drive.pending_by = drive.pending_until = None
    db.commit()

    def back(outcome: str) -> RedirectResponse:
        query = urlencode({"google": outcome})
        return RedirectResponse(
            f"/troupes/{troupe_id}/setup/troupe/connectors?{query}", status_code=303
        )

    if error or not code:
        return back("cancelled")
    name = drive_export.folder_name(troupe)
    try:
        available()
        with waiting(db):
            grant = google.exchange_code(code)
            email = google.account_email(grant.access_token)
            folder = google.make_folder(grant.access_token, name)
            sealed = google.seal(troupe_id, grant.refresh_token)
    except GoogleError as failure:
        return back(failure.reason)
    except HTTPException as failure:
        return back(str(failure.detail))
    try:
        # Asked again: they may not run the troupe any more, or it was disconnected.
        troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
        drive = drive_export.connection(db, troupe, lock=True)
        if drive is None:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "That link has expired; try again.")
    except HTTPException:
        with waiting(db):
            google.revoke(grant.refresh_token)
        raise
    old = google.unseal(troupe.id, drive.refresh_token) if drive.refresh_token else None
    drive.account_email = email
    drive.refresh_token = sealed
    drive.folder_id, drive.folder_name, drive.folder_url = folder.id, folder.name, folder.url
    drive.connected_by = user.id
    drive.connected_at = datetime.now(UTC)
    audit.record(
        db,
        user,
        "connector.google_connected",
        troupe_id=troupe.id,
        account=email,
        folder=folder.name,
    )
    db.commit()
    if old:
        with waiting(db):
            google.revoke(old)
    return back("connected")


@router.put("/troupes/{troupe_id}/google-drive/folder")
def new_folder(troupe_id: uuid.UUID, body: FolderIn, db: DbSession, user: CurrentUser) -> DriveOut:
    """A new folder, with the name a storyteller gives, in the connected account: the
    troupe's archives go there from now on, each cycle as a new doc. The old folder
    and its docs stay in Drive."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
    available()
    drive = drive_export.connection(db, troupe)
    if drive is None or not drive_export.connected(drive):
        raise HTTPException(status.HTTP_409_CONFLICT, drive_export.NOT_CONNECTED)
    connection = drive.refresh_token
    try:
        with waiting(db):
            folder = google.make_folder(drive_export.access_for(drive), body.name.strip())
    except GoogleError as failure:
        raise refused(failure) from None
    # Asked again: who may do this, or the account connected, may have changed.
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
    drive = drive_export.connection(db, troupe, lock=True)
    if drive is None or drive.refresh_token != connection:
        raise HTTPException(status.HTTP_409_CONFLICT, drive_export.CHANGED)
    drive.folder_id, drive.folder_name, drive.folder_url = folder.id, folder.name, folder.url
    audit.record(db, user, "connector.google_folder", troupe_id=troupe.id, folder=folder.name)
    db.commit()
    return drive_out(db, user, troupe)


@router.delete("/troupes/{troupe_id}/google-drive", status_code=status.HTTP_204_NO_CONTENT)
def disconnect_drive(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> None:
    """Forget the troupe's Google account and folder, and take back Horatio's access.
    The folder and the docs in it stay in that Drive."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
    drive = drive_export.connection(db, troupe, lock=True)
    if drive is None or drive.refresh_token is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No Google Drive is connected.")
    old = google.unseal(troupe.id, drive.refresh_token)
    account = drive.account_email or "a Google account"
    db.delete(drive)
    audit.record(db, user, "connector.google_disconnected", troupe_id=troupe.id, account=account)
    db.commit()
    if old:
        with waiting(db):
            google.revoke(old)


# --- a cycle's doc ------------------------------------------------------------------------------


class DriveDocOut(BaseModel):
    url: str
    exported_at: datetime
    exported_by: str | None


class DriveExportIn(BaseModel):
    include_unanswered: bool = True


class DriveExportOut(BaseModel):
    url: str
    # A new doc, rather than the last export's rewritten in place.
    created: bool
    # Why it is a new doc when there was one before, or a new folder.
    notes: list[str]
    exported_at: datetime


@router.get("/cycles/{cycle_id}/google-doc")
def read_drive_doc(cycle_id: uuid.UUID, db: DbSession, user: CurrentUser) -> DriveDocOut | None:
    """The Google Doc the cycle was last exported to, if it has been."""
    cycle, _ = staff_cycle(db, user, cycle_id, TroupeAction.ASSIGN_RESPONSES)
    row = db.scalar(select(CycleDriveDoc).where(CycleDriveDoc.cycle_id == cycle.id))
    if row is None:
        return None
    by = db.get(User, row.exported_by)
    return DriveDocOut(
        url=row.url, exported_at=row.exported_at, exported_by=by.display_name if by else None
    )


@router.post("/cycles/{cycle_id}/google-doc")
def export_to_drive(
    cycle_id: uuid.UUID, body: DriveExportIn, db: DbSession, user: CurrentUser
) -> DriveExportOut:
    """The cycle's archive in the troupe's Drive folder: the cycle's Google Doc, made
    the first time and rewritten in place after. A doc or folder that's gone is made
    again, and `notes` says so. Goes in the troupe's log."""
    found, cycle, troupe = archive_of(db, user, cycle_id, body.include_unanswered)
    try:
        # One at a time, or two would each make the cycle a doc.
        with alone("google drive", troupe.id):
            done = drive_export.export(
                db,
                user,
                cycle,
                troupe,
                found,
                zone_of(user),
                lambda: staff_cycle(db, user, cycle_id, TroupeAction.ASSIGN_RESPONSES),
            )
            logged(db, user, troupe, found, "a Google Doc")
            db.commit()
    except Busy:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "One of the troupe's cycles is being saved to Google Drive now. Try again in a moment.",
        ) from None
    except GoogleError as failure:
        # A folder made again before the failure is kept, so it isn't made twice.
        db.commit()
        raise refused(failure) from None
    return DriveExportOut(
        url=done.url, created=done.created, notes=done.notes, exported_at=done.exported_at
    )
