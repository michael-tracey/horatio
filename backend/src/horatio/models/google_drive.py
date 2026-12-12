import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, LargeBinary, String
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class TroupeDrive(Record):
    """A troupe's one Google Drive connection (#1430, horatio.google_drive): the Google
    account its storytellers connected and the Drive folder Horatio made there, where
    each downtime cycle's archive goes as a Google Doc. Only its storytellers connect,
    change or disconnect it; its assistant storytellers export into the folder.

    The refresh token is sealed with the server's HORATIO_GOOGLE_TOKEN_KEY, bound to
    the troupe, and never leaves the server. With no token, nothing is connected.

    While a storyteller is connecting it, `pending_state` is the `state` sent to Google,
    good until `pending_until`, and only for `pending_by`."""

    __tablename__ = "troupe_drives"

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), unique=True)
    account_email: Mapped[str | None]
    refresh_token: Mapped[bytes | None] = mapped_column(LargeBinary)
    folder_id: Mapped[str | None]
    folder_name: Mapped[str | None]
    folder_url: Mapped[str | None]
    connected_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    connected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    pending_state: Mapped[str | None] = mapped_column(String(64))
    pending_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    pending_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CycleDriveDoc(Record):
    """The Google Doc a downtime cycle's archive went to (#1430): exporting it again
    rewrites this doc in place, and Drive keeps the old versions. In the folder it was
    made in; a cycle exported after the troupe's folder changed gets a new doc there."""

    __tablename__ = "cycle_drive_docs"

    cycle_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("downtime_cycles.id"), unique=True)
    file_id: Mapped[str]
    folder_id: Mapped[str]
    url: Mapped[str]
    exported_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    exported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
