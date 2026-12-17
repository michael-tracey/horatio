import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Imported, Record


class User(Imported, Record):
    """A person who signs in: a player, staff member or custodian."""

    __tablename__ = "users"
    __table_args__ = (
        # Emails are unique regardless of case, among accounts not merged into
        # another: a merged account keeps its email for the record, freed for use.
        Index(
            "uq_users_email_lower",
            text("lower(email)"),
            unique=True,
            postgresql_where=text("merged_into_id is null"),
        ),
        # So are handles. A merged account's handle is held for good by the account
        # it was merged into, as a former handle (horatio.account_merges).
        Index(
            "uq_users_handle_lower",
            text("lower(handle)"),
            unique=True,
            postgresql_where=text("merged_into_id is null"),
        ),
    )

    email: Mapped[str]
    display_name: Mapped[str]
    # How others find and see them, instead of their email (horatio.handles),
    # kept as they typed it.
    handle: Mapped[str]
    # When they last changed their handle, which they can do once in 30 days.
    handle_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Null for people who only sign in through Discord or Google.
    password_hash: Mapped[str | None]
    is_custodian: Mapped[bool] = mapped_column(default=False, server_default="false")
    discord_user_id: Mapped[str | None] = mapped_column(unique=True)
    # The player's profile, which anyone signed in can see (CONTEXT.md: Profile).
    bio: Mapped[str | None] = mapped_column(Text)
    # Social media: [{"label": "Bluesky", "url": "https://bsky.app/profile/..."}].
    links: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list, server_default="[]")
    # The Discord username the player gives, such as "mrcarbuncle". Not checked
    # against Discord; `discord_user_id` is the account they sign in with.
    discord_handle: Mapped[str | None]
    # Their lines and veils (horatio.lines_veils): what must not happen in play around
    # them, and what may happen only off-screen, each in their own words. Never
    # public: staff of the troupes they play in see them, and other players there
    # only if they share them.
    lines: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    veils: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    share_lines_veils: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Their pronouns, shown beside their name to other players (horatio.pronouns).
    pronouns: Mapped[str | None]
    # Their settings (horatio.preferences): only those they have changed, so a
    # default can change later for everyone who kept it.
    preferences: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    # Signs the unsubscribe links in their notification emails
    # (horatio.notification_emails). A new key cancels every link sent so far.
    unsubscribe_key: Mapped[uuid.UUID] = mapped_column(server_default=text("gen_random_uuid()"))
    # The account this one was merged into by the custodian, the same person signed
    # up twice (horatio.account_merges): closed, kept only as the record of what
    # it did.
    merged_into_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    merged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Why Discord last refused a message from Horatio's bot to them (#1484,
    # horatio.discord_dms), told once in the bell; cleared once one goes.
    discord_refused: Mapped[str | None]


class FormerHandle(Record):
    """A handle someone changed from, held for them for a while: no one else can
    take it, and finding people by it still finds them (horatio.handles)."""

    __tablename__ = "former_handles"
    __table_args__ = (Index("ix_former_handles_handle_lower", text("lower(handle)")),)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    handle: Mapped[str]
    held_until: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AuthIdentity(Record):
    """A sign-in provider account linked to a user."""

    __tablename__ = "auth_identities"
    __table_args__ = (
        UniqueConstraint("provider", "subject"),
        CheckConstraint("provider in ('discord', 'google')", name="provider"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    provider: Mapped[str]
    subject: Mapped[str]


class DiscordSignIn(Record):
    """A sign-in with Discord (#1128), waiting on Discord's callback: its `state`,
    kept here and in a cookie, so only the browser that started it can finish it.
    Taken by the callback, and good for 10 minutes.

    With `discord_user_id`, Discord has said who they are and Horatio has no account
    for them: it waits on them choosing their name and handle, as sign-up asks, with
    the email Discord verified. A cookie names it too, and it is good for 30 minutes.

    With `session_id`, it is someone signed in with no password confirming it's them
    with Discord instead (#1140), from that sign-in only: good for 10 minutes too."""

    __tablename__ = "discord_sign_ins"

    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    # Where it was started from (horatio.auth.attempts.source), so one place can't
    # keep too many waiting.
    ip_address: Mapped[str | None] = mapped_column(String(64), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    # Where to go once signed in: a path on this site (horatio.auth.resets.same_site_path).
    next: Mapped[str | None]
    discord_user_id: Mapped[str | None]
    email: Mapped[str | None]
    # Discord's username, and the name they show there, to start the sign-up form with.
    discord_username: Mapped[str | None]
    discord_name: Mapped[str | None]
    # The sign-in confirming it's them with Discord (#1140); None for signing in or up.
    session_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("sessions.id", ondelete="CASCADE"), index=True
    )


class Session(Record):
    """A server-side sign-in session; the cookie holds the token, the table its hash."""

    __tablename__ = "sessions"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    token_hash: Mapped[str] = mapped_column(unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The challenge a passkey being added from this sign-in must sign (#1057), until
    # it is added.
    passkey_challenge: Mapped[bytes | None] = mapped_column(LargeBinary)
    # Until when someone with no password has confirmed it's them with Discord, from
    # this sign-in (#1140): it stands in for the password once, for a few minutes.
    confirmed_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The browser it was started from, as its User-Agent said (#1193), to tell the
    # person where they're signed in.
    user_agent: Mapped[str | None] = mapped_column(String(512))
    # Where it was started from: kept only while the custodian records addresses with
    # sign-in events (horatio.audit.sign_in_ip), and shown only while they still do.
    ip_address: Mapped[str | None] = mapped_column(String(64))
    # When it was last used, to within horatio.auth.sessions.ACTIVE_EVERY.
    last_active_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PasswordReset(Record):
    """A one-time link the custodian makes for someone locked out. The link holds
    the token, the table its hash. Used or replaced, the row is deleted."""

    __tablename__ = "password_resets"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    token_hash: Mapped[str] = mapped_column(unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))


class Suspension(Record):
    """The custodian suspending someone's account (horatio.suspensions): signed out
    and kept out until it is lifted, by hand or when `ends_at` passes. Kept once
    lifted, so every suspension stays on record."""

    __tablename__ = "suspensions"
    __table_args__ = (
        # At most one not yet lifted for each person.
        Index(
            "uq_suspensions_live_user_id",
            "user_id",
            unique=True,
            postgresql_where=text("lifted_at is null"),
        ),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    # Why, for the custodian only: never shown to the person.
    reason: Mapped[str] = mapped_column(Text)
    # When it ends by itself; None until it is lifted by hand.
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    suspended_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    # When it was lifted: by hand (with who and why), or at `ends_at` with neither.
    lifted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    lifted_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    lift_reason: Mapped[str | None] = mapped_column(Text)
