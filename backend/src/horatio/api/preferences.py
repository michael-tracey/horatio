"""The signed-in person's own settings (horatio.preferences), and light mode's sunrise
(#1340), which is never kept as one."""

from typing import Any

from fastapi import HTTPException, status
from pydantic import BaseModel

from horatio import audit, discord_dms, notification_emails, preferences, web_push
from horatio.api.routing import APIRouter
from horatio.api.throw_images import may_choose
from horatio.auth import attempts
from horatio.auth.deps import CurrentUser, DbSession
from horatio.connectors import email
from horatio.preferences import Preferences

router = APIRouter(prefix="/preferences", tags=["preferences"])


class EmailHelp(BaseModel):
    # Whether this server can send email, so notifications can come by email too.
    available: bool


@router.get("")
def read_preferences(user: CurrentUser) -> Preferences:
    return preferences.read(user)


@router.patch("")
def change_preferences(changes: dict[str, Any], db: DbSession, user: CurrentUser) -> Preferences:
    """Change some settings; the rest stay as they are."""
    kept = preferences.change(user, changes)
    # Only the whole set of a troupe the person plays in (#671).
    chosen = kept.throw_images if "throw_images" in changes else None
    if chosen is not None and not may_choose(db, user, chosen):
        db.rollback()
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "You can choose only the throw pictures of a troupe you play in.",
        )
    # What waits for a digest or for the end of quiet hours goes as they now say (#1196).
    if notification_emails.DIGEST_SETTINGS & changes.keys():
        notification_emails.retime(db, user)
    if web_push.QUIET_SETTINGS & changes.keys():
        web_push.retime(db, user)
        discord_dms.retime(db, user)
    db.commit()
    return kept


@router.get("/email")
def email_help(user: CurrentUser) -> EmailHelp:
    """Whether notifications can come by email here (horatio.notification_emails)."""
    return EmailHelp(available=email.configured())


@router.post("/sunrise", status_code=status.HTTP_204_NO_CONTENT)
def met_the_sun(db: DbSession, user: CurrentUser) -> None:
    """Choosing light mode: the sun rises, and they turn to ash, signed out
    (components/Sunrise.tsx). Logged at info, at most once a minute at an account."""
    if attempts.sunrise_held_back(db, user.id):
        db.rollback()
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "The sun rose on you a moment ago.")
    name = user.display_name.strip() or f"@{user.handle}"
    audit.record(db, user, "account.met_the_sun", member=name, user_id=user.id)
    db.commit()
