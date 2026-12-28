"""Players' profiles: who someone is, for anyone signed in. The player edits their
own, and changes their handle; those who pick people (the custodian, and a
troupe's storytellers for its staff) list them by handle, and the custodian finds
anyone, and makes (or cancels) a reset link for someone locked out."""

import re
import uuid
from datetime import UTC, datetime
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import aliased

from horatio import account_merges, handles, pictures, pronouns, quick_npcs, social_age, suspensions
from horatio.api.auth import Me, me
from horatio.api.email_changes import PendingEmail, pending
from horatio.api.lines_veils import LinesVeils, lines_veils_of
from horatio.api.roster import LogEntry, log_entries
from horatio.api.routing import APIRouter
from horatio.audit import record
from horatio.auth import two_step
from horatio.auth.deps import CurrentUser, DbSession
from horatio.auth.resets import cancel_reset, email_reset, issue_reset, live_reset, reset_url
from horatio.connectors import email
from horatio.links import web_address
from horatio.models import Approval, AuditEvent, Character, EmailChange, PasswordReset, Troupe, User
from horatio.permissions import (
    Role,
    TroupeAction,
    acting_as_custodian,
    can_see_lines_veils,
    can_view_character,
    custodian_upkeep,
    require_custodian_upkeep,
    require_troupe_action,
)
from horatio.rules.npc_kinds import kind_name

router = APIRouter(tags=["players"])

MAX_LINKS = 6
MAX_BIO = 2000
# Discord's usernames: 2 to 32 of a-z, 0-9, _ and ., never two full stops together.
DISCORD_HANDLE = re.compile(r"(?!.*\.\.)[a-z0-9_.]{2,32}")


class Link(BaseModel):
    label: str
    url: str


class PlayerCharacter(BaseModel):
    id: uuid.UUID
    name: str
    home_troupe: str | None
    retired: bool
    # active | retired, and why a retired one left (horatio.leaving): final_death,
    # off_field or inactive; None while active, or if retired without one.
    status: str
    left_reason: str | None = None
    # False while its player is still placing its creation picks.
    creation_complete: bool = True
    # The troupe it has asked to make its home, while that troupe's staff decide.
    asking_troupe: str | None = None
    kind: str = "pc"  # pc | npc
    splat: str = "vampire"
    # An NPC's kind's name, its form (sheeted or stock), and the troupe it belongs
    # to. All None for a PC.
    npc_kind_name: str | None = None
    npc_form: str | None = None
    owner_troupe_id: uuid.UUID | None = None
    owner_troupe: str | None = None
    # Where its picture is (add "/128.webp" and so on; see horatio.pictures), or None.
    picture: str | None = None
    # For the placeholder shown without a picture: initials on the clan's colour.
    clan: str | None = None


class DeletedCharacter(BaseModel):
    name: str
    deleted_at: datetime


class PlayerOut(BaseModel):
    id: uuid.UUID
    display_name: str
    handle: str
    # When they joined: the account's creation, carried over from Yorick if imported.
    member_since: datetime
    # Such as "they/them"; None for none given.
    pronouns: str | None
    bio: str | None
    links: list[Link]
    discord_handle: str | None
    # Whether that username is their Discord account as Discord confirmed it (#857),
    # rather than only what they typed.
    discord_linked: bool = False
    is_custodian: bool
    # Only for the player themself and the custodian.
    email: str | None
    # Their characters that the viewer may see.
    characters: list[PlayerCharacter]
    # Never public: only for themself, the custodian, the staff of the troupes they
    # play in, and other players there if they share them (horatio.lines_veils).
    lines_veils: LinesVeils | None
    # When their live reset link expires, if they have one. Only for the custodian.
    reset_expires_at: datetime | None
    # A change of email waiting to be confirmed. Only for the player themself and the custodian.
    email_change: PendingEmail | None = None
    # The PCs they deleted, newest first, from the audit log. Only for the custodian.
    deleted_characters: list[DeletedCharacter] = []


class PlayerSummary(BaseModel):
    id: uuid.UUID
    display_name: str
    handle: str
    email: str
    member_since: datetime
    # When their live reset link expires, if they have one.
    reset_expires_at: datetime | None
    # A custodian, whom no one views as (horatio.auth.viewing).
    is_custodian: bool = False
    # The address a change of email waiting would change it to.
    email_change_to: str | None = None
    # Their account is suspended now (horatio.suspensions).
    suspended: bool = False
    # They have two-step sign-in (horatio.auth.two_step), which the custodian can reset.
    two_step: bool = False


class ProfileIn(BaseModel):
    display_name: str = Field(min_length=1, max_length=100)
    # Empty for none; None leaves them as they are.
    pronouns: str | None = None
    bio: str | None = None
    links: list[Link] = []
    discord_handle: str | None = None


class Someone(BaseModel):
    """A person as others find them: never their email."""

    id: uuid.UUID
    handle: str
    display_name: str
    # Picking for a troupe: whether they have a character there, and their role
    # on its staff if they are on it.
    plays_here: bool = False
    staff_role: Role | None = None


class People(BaseModel):
    people: list[Someone]
    # Where the next page starts; None after the last.
    next_offset: int | None


class HandleIn(BaseModel):
    handle: str


class ResetIn(BaseModel):
    # Email the link to the player's address too.
    email: bool = False


class ResetLink(BaseModel):
    url: str
    expires_at: datetime
    # Where it was emailed, or why it could not be.
    emailed_to: str | None = None
    email_error: str | None = None


class LiveReset(BaseModel):
    user_id: uuid.UUID
    display_name: str
    email: str
    expires_at: datetime
    # Who made it: the custodian's name, or the player's own if they asked for it.
    made_by: str
    asked_themselves: bool


class PasswordResets(BaseModel):
    live: list[LiveReset]
    # Links made, emailed, asked for, cancelled and used, and passwords changed, newest first.
    log: list[LogEntry]


# What the password resets log shows.
ACCOUNT_ACTIONS = (
    "account.reset_link",
    "account.reset_sent",
    "account.reset_email_failed",
    "account.reset_requested",
    "account.reset_cancelled",
    "account.password_reset",
    "account.password_changed",
)


def player(db: DbSession, user_id: uuid.UUID) -> User:
    """An account still open: a merged one is no one now."""
    found = db.get(User, user_id)
    if found is None or found.merged_into_id is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such player.")
    return found


def player_characters(db: DbSession, viewer: User, user: User) -> list[PlayerCharacter]:
    """Every character of theirs the viewer may see, whatever its standing: its PCs,
    in creation and retired too, and the NPCs they made. Active ones first, then
    retired, newest first within each."""
    home = aliased(Troupe)
    owner = aliased(Troupe)
    found = [
        (c, home_name, owner_name)
        for c, home_name, owner_name in db.execute(
            select(Character, home.name, owner.name)
            .outerjoin(home, Character.home_troupe_id == home.id)
            .outerjoin(owner, Character.owner_troupe_id == owner.id)
            .where(Character.player_id == user.id, quick_npcs.listed())
            .order_by(Character.status, Character.created_at.desc(), Character.id.desc())
        )
        if can_view_character(db, viewer, c)
    ]
    ids = [c.id for c, _, _ in found]
    asking = dict(
        db.execute(
            select(Approval.character_id, Troupe.name)
            .join(Troupe, Approval.troupe_id == Troupe.id)
            .where(
                Approval.character_id.in_(ids),
                Approval.kind == "home_troupe_change",
                Approval.status == "pending",
            )
        ).all()
    )
    standing = social_age.standings(db, ids) if ids else {}
    return [
        PlayerCharacter(
            id=c.id,
            name=c.name,
            home_troupe=home_name,
            retired=c.status == "retired",
            status=c.status,
            left_reason=c.left_reason,
            creation_complete=c.creation_completed_at is not None,
            asking_troupe=asking.get(c.id),
            kind=c.kind,
            splat=c.splat,
            npc_kind_name=kind_name(c.npc_kind, c.npc_custom_kind),
            npc_form=c.npc_form,
            owner_troupe_id=c.owner_troupe_id,
            owner_troupe=owner_name,
            picture=pictures.picture_url(c.id, c.picture_id),
            clan=standing[c.id].clan,
        )
        for c, home_name, owner_name in found
    ]


def deleted_characters(db: DbSession, user: User) -> list[DeletedCharacter]:
    """One for each PC `user` deleted, though one that was in troupes has an entry in
    each: those of one deletion are made at once, under its name."""
    name = AuditEvent.data["character_name"].astext
    return [
        DeletedCharacter(name=n, deleted_at=at)
        for n, at in db.execute(
            select(name, AuditEvent.created_at)
            .where(AuditEvent.action == "character.deleted", AuditEvent.actor_id == user.id)
            .distinct()
            .order_by(AuditEvent.created_at.desc(), name)
        )
    ]


def profile(db: DbSession, viewer: User, user: User) -> PlayerOut:
    return PlayerOut(
        id=user.id,
        display_name=user.display_name,
        handle=user.handle,
        member_since=user.created_at,
        pronouns=user.pronouns,
        bio=user.bio,
        links=[Link(**link) for link in user.links],
        discord_handle=user.discord_handle,
        discord_linked=user.discord_user_id is not None,
        is_custodian=user.is_custodian,
        email=user.email if viewer.id == user.id or custodian_upkeep(viewer) else None,
        characters=player_characters(db, viewer, user),
        reset_expires_at=reset_expiry(db, user) if custodian_upkeep(viewer) else None,
        lines_veils=lines_veils_of(user) if can_see_lines_veils(db, viewer, user) else None,
        email_change=pending(db, user)
        if viewer.id == user.id or custodian_upkeep(viewer)
        else None,
        deleted_characters=deleted_characters(db, user) if acting_as_custodian(viewer) else [],
    )


def reset_expiry(db: DbSession, user: User) -> datetime | None:
    live = live_reset(db, user)
    return live.expires_at if live else None


def clean_link(link: Link) -> Link:
    url = web_address(link.url)
    host = urlsplit(url).netloc.removeprefix("www.")
    return Link(label=link.label.strip()[:40] or host, url=url)


def clean_handle(handle: str | None) -> str | None:
    handle = (handle or "").strip().removeprefix("@").lower()
    if handle and not DISCORD_HANDLE.fullmatch(handle):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "A Discord username is 2 to 32 letters, numbers, underscores and full stops.",
        )
    return handle or None


@router.get("/players")
def find_players(
    db: DbSession, user: CurrentUser, q: str = "", troupe_id: uuid.UUID | None = None
) -> list[PlayerSummary]:
    """Every account whose name, handle or email has `q` in it, or who holds it as a
    former handle, for the custodian. With `troupe_id`, only those with an active PC
    whose home troupe is that troupe. Never a merged account."""
    require_custodian_upkeep(user)
    query = (
        select(User)
        .where(User.merged_into_id.is_(None))
        .order_by(func.lower(User.display_name))
        .limit(50)
    )
    if q.strip():
        like = f"%{q.strip().removeprefix('@')}%"
        query = query.where(
            or_(
                User.display_name.ilike(like),
                User.handle.ilike(like),
                User.email.ilike(like),
                handles.held(q),
            )
        )
    if troupe_id is not None:
        query = query.where(
            select(Character.id)
            .where(
                Character.player_id == User.id,
                Character.kind == "pc",
                Character.status == "active",
                Character.home_troupe_id == troupe_id,
            )
            .exists()
        )
    found = list(db.scalars(query))
    expiries = {
        user_id: expires_at
        for user_id, expires_at in db.execute(
            select(PasswordReset.user_id, PasswordReset.expires_at).where(
                PasswordReset.user_id.in_([u.id for u in found]),
                PasswordReset.expires_at > datetime.now(UTC),
            )
        )
    }
    changing = {
        user_id: new_email
        for user_id, new_email in db.execute(
            select(EmailChange.user_id, EmailChange.new_email).where(
                EmailChange.user_id.in_([u.id for u in found]),
                EmailChange.expires_at > datetime.now(UTC),
            )
        )
    }
    suspended = suspensions.suspended_ids(db, [u.id for u in found])
    two_steps = two_step.with_second_step(db, [u.id for u in found])
    return [
        PlayerSummary(
            id=u.id,
            display_name=u.display_name,
            handle=u.handle,
            email=u.email,
            member_since=u.created_at,
            reset_expires_at=expiries.get(u.id),
            is_custodian=u.is_custodian,
            email_change_to=changing.get(u.id),
            suspended=u.id in suspended,
            two_step=u.id in two_steps,
        )
        for u in found
    ]


@router.get("/handles")
def find_handles(
    db: DbSession,
    user: CurrentUser,
    q: str = "",
    troupe_id: uuid.UUID | None = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> People:
    """People to pick from, a page at a time: everyone, or with `q` those whose
    handle starts with it, then those whose name has it in it. Only for those who
    pick people: the custodian, and for a troupe, those who manage its staff, who
    see its players first and who is on its staff already."""
    troupe = None
    if troupe_id is None:
        require_custodian_upkeep(user)
    else:
        troupe = db.get(Troupe, troupe_id)
        if troupe is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_STAFF)
    found = handles.find(db, q, troupe=troupe, offset=offset, limit=limit + 1)
    return People(
        people=[
            Someone(
                id=f.user.id,
                handle=f.user.handle,
                display_name=f.user.display_name,
                plays_here=f.plays_here,
                staff_role=Role(f.staff_role) if f.staff_role else None,
            )
            for f in found[:limit]
        ],
        next_offset=offset + limit if len(found) > limit else None,
    )


@router.put("/handle")
def change_handle(body: HandleIn, db: DbSession, user: CurrentUser) -> Me:
    """Change the signed-in person's handle: at most once in 30 days, and to one no
    one has or has held in the last 90."""
    handles.change(db, user, body.handle)
    db.commit()
    return me(user)


@router.get("/players/{user_id}")
def view_player(user_id: uuid.UUID, db: DbSession, user: CurrentUser) -> PlayerOut:
    """A player's profile. Anyone signed in may see it; it never shows their email
    to anyone but themself and the custodian. A merged account's is the profile of
    the account it was merged into."""
    found = db.get(User, user_id)
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such player.")
    return profile(db, user, account_merges.staying(db, found))


@router.put("/profile")
def edit_profile(body: ProfileIn, db: DbSession, user: CurrentUser) -> PlayerOut:
    """The signed-in player's own profile."""
    name = body.display_name.strip()
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Give a display name.")
    said = user.pronouns if body.pronouns is None else pronouns.clean(body.pronouns)
    bio = (body.bio or "").strip()
    if len(bio) > MAX_BIO:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, f"Keep the bio to {MAX_BIO} characters."
        )
    links = [link for link in body.links if link.url.strip()]
    if len(links) > MAX_LINKS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, f"Give at most {MAX_LINKS} links."
        )
    user.display_name = name
    user.pronouns = said
    user.bio = bio or None
    user.links = [clean_link(link).model_dump() for link in links]
    # A linked Discord account keeps the username Discord gave it (#857).
    if user.discord_user_id is None:
        user.discord_handle = clean_handle(body.discord_handle)
    db.commit()
    return profile(db, user, user)


@router.post("/players/{user_id}/password-reset", status_code=status.HTTP_201_CREATED)
def reset_password(
    user_id: uuid.UUID, db: DbSession, user: CurrentUser, body: ResetIn | None = None
) -> ResetLink:
    """A one-time link, good for a day, that lets the player set a new password.
    The custodian passes it on, or has Horatio email it to the player's address;
    it replaces any earlier link."""
    require_custodian_upkeep(user)
    target = player(db, user_id)
    send = body is not None and body.email
    if send and not email.configured():
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Email is not set up on this server, so copy the link and send it yourself.",
        )
    token, expires_at = issue_reset(db, target, user)
    record(db, user, "account.reset_link", member=target.display_name, user_id=target.id)
    link = ResetLink(url=reset_url(token), expires_at=expires_at)
    if send:
        to = target.email
        link.email_error = email_reset(db, target, link.url, by=user)
        link.emailed_to = None if link.email_error else to
    db.commit()
    return link


@router.delete("/players/{user_id}/password-reset", status_code=status.HTTP_204_NO_CONTENT)
def cancel_password_reset(user_id: uuid.UUID, db: DbSession, user: CurrentUser) -> None:
    """Cancel the player's live reset link, so it no longer works."""
    require_custodian_upkeep(user)
    target = player(db, user_id)
    if not cancel_reset(db, target):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "There is no live reset link to cancel.")
    record(db, user, "account.reset_cancelled", member=target.display_name, user_id=target.id)
    db.commit()


@router.get("/password-resets")
def password_resets(db: DbSession, user: CurrentUser, limit: int = 50) -> PasswordResets:
    """For the custodian: the reset links live now, and who has made, asked for and
    used them."""
    require_custodian_upkeep(user)
    maker = aliased(User)
    live = db.execute(
        select(PasswordReset, User, maker.display_name)
        .join(User, PasswordReset.user_id == User.id)
        .join(maker, PasswordReset.created_by_id == maker.id)
        .where(PasswordReset.expires_at > datetime.now(UTC))
        .order_by(PasswordReset.expires_at)
    )
    query = (
        select(AuditEvent, User.display_name)
        .outerjoin(User, AuditEvent.actor_id == User.id)
        .where(AuditEvent.action.in_(ACCOUNT_ACTIONS))
        .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc())
        .limit(min(max(limit, 1), 500))
    )
    return PasswordResets(
        live=[
            LiveReset(
                user_id=u.id,
                display_name=u.display_name,
                email=u.email,
                expires_at=reset.expires_at,
                made_by=made_by,
                asked_themselves=reset.created_by_id == u.id,
            )
            for reset, u, made_by in live
        ],
        log=log_entries(db, query),
    )
