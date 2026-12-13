"""The bell in the menu bar: tasks and messages for the signed-in person."""

import uuid
from datetime import datetime

from fastapi import status
from pydantic import BaseModel

from horatio import notifications
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.auth.two_step import allowed_first

router = APIRouter(prefix="/notifications", tags=["notifications"])


class NotificationOut(BaseModel):
    id: str
    kind: str
    # Work waiting on you: it goes when done, and cannot be marked read.
    task: bool
    troupe_id: uuid.UUID | None
    troupe_name: str | None
    summary: str
    link: str
    at: datetime
    read: bool
    # The picture of the character it is about, if any (horatio.pictures).
    picture: str | None
    # The player the summary names in parentheses, if any, whose name links to their
    # profile (#1131).
    player_id: uuid.UUID | None
    player_name: str | None


class NotificationsOut(BaseModel):
    items: list[NotificationOut]
    # Tasks plus unread messages: the number on the bell.
    count: int


class ReadIds(BaseModel):
    # Message ids; leave out to mark every message read.
    ids: list[uuid.UUID] | None = None


# Someone who must set up two-step sign-in first may still read their bell, and mark it
# read (#1111): it's where they're told their troupe asks it of them. Nothing else here.
@router.get("")
@allowed_first
def list_notifications(db: DbSession, user: CurrentUser) -> NotificationsOut:
    items = notifications.for_user(db, user)
    return NotificationsOut(
        items=[NotificationOut(**vars(i)) for i in items],
        count=sum(1 for i in items if i.task or not i.read),
    )


@router.post("/read", status_code=status.HTTP_204_NO_CONTENT)
@allowed_first
def mark_read(body: ReadIds, db: DbSession, user: CurrentUser) -> None:
    notifications.mark_read(db, user, body.ids)
    db.commit()
