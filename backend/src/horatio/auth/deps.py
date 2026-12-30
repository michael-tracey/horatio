"""FastAPI dependencies for the signed-in user."""

from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from horatio.auth import custodian_access
from horatio.auth.sessions import user_for_token
from horatio.auth.viewing import viewing_for
from horatio.config import get_settings
from horatio.db import get_session
from horatio.models import User

DbSession = Annotated[Session, Depends(get_session)]
# Whose work a request sends, by their id: what a page kept for them and sends by itself.
FOR_HEADER = "X-Horatio-For"


def optional_user(request: Request, db: DbSession) -> User | None:
    """Who is signed in, as `signed_in` has it. A request that says whose work it sends
    (`FOR_HEADER`) is refused when that is anyone else: a page left open can't tell that
    someone else has signed in on the same browser since (#1785). A 401, as for a session
    that has ended: what it sent waits for whoever made it to sign in again."""
    user = signed_in(request, db)
    whose = request.headers.get(FOR_HEADER)
    if whose is not None and (user is None or whose != str(user.id)):
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, "Whoever made this isn't signed in here any more."
        )
    return user


def signed_in(request: Request, db: Session) -> User | None:
    """Who is signed in; or, while the custodian views as someone, that person
    (horatio.auth.viewing). Whether the custodian has custodian access on goes with
    them for the request (horatio.auth.custodian_access)."""
    viewing = viewing_for(request, db)
    if viewing is not None:
        person = db.get_one(User, viewing.user_id)
        custodian_access.for_request(request, db, person, viewed=True)
        return person
    token = request.cookies.get(get_settings().session_cookie_name)
    # Marks the sign-in as used now, now and then, for Account › Sign-in (#1193).
    user = user_for_token(db, token, touch=True) if token else None
    custodian_access.for_request(request, db, user)
    return user


def current_user(user: Annotated[User | None, Depends(optional_user)]) -> User:
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in first.")
    return user


CurrentUser = Annotated[User, Depends(current_user)]
# Whoever is signed in, or None: for the few pages anyone may see.
MaybeUser = Annotated[User | None, Depends(optional_user)]
