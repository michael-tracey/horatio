import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class NewsAgency(Record):
    """One of a troupe's in-world news agencies, such as a newspaper or a rumour
    sheet, whose stories its storytellers write (horatio.posts)."""

    __tablename__ = "news_agencies"
    __table_args__ = (
        UniqueConstraint("troupe_id", "name"),
        CheckConstraint("colour ~ '^#[0-9a-f]{6}$'", name="colour"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    description: Mapped[str] = mapped_column(default="", server_default="")
    # The masthead: its colour, always, and a picture to show in place of the name.
    colour: Mapped[str] = mapped_column(default="#8b1e1e", server_default="#8b1e1e")
    picture_id: Mapped[uuid.UUID | None]
    # Its portrait (#883): a square picture, cut like a character's, that its stories
    # show on Discord as their sender's; the crop is as fractions, as a troupe's is.
    portrait_id: Mapped[uuid.UUID | None]
    portrait_crop: Mapped[dict[str, float] | None] = mapped_column(JSONB)
    # Its own Discord channel; None posts to the troupe's news channel.
    discord_channel: Mapped[str | None]
    # A retired agency takes no new stories; its old ones stay.
    retired_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Post(Record):
    """A troupe's news story, or an announcement from its staff (horatio.posts):
    written, perhaps scheduled, then published to every member in the app and to
    Discord. The two kinds never mix."""

    __tablename__ = "posts"
    __table_args__ = (
        CheckConstraint("kind in ('news', 'announcement')", name="kind"),
        CheckConstraint(
            "status in ('draft', 'proposed', 'scheduled', 'published', 'declined')",
            name="status",
        ),
        CheckConstraint("kind <> 'news' or agency_id is not null", name="agency"),
        CheckConstraint("status <> 'scheduled' or publish_at is not null", name="scheduled"),
        CheckConstraint("status <> 'published' or published_at is not null", name="published"),
        Index("ix_posts_published", "troupe_id", "kind", "published_at"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    kind: Mapped[str]
    status: Mapped[str] = mapped_column(default="draft", server_default="draft")
    agency_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("news_agencies.id"))
    # A story's headline, an announcement's title.
    title: Mapped[str]
    # Markdown, from the rich text editor.
    body: Mapped[str] = mapped_column(default="", server_default="")
    # An in-world date or place shown above a story, as written.
    dateline: Mapped[str] = mapped_column(default="", server_default="")
    picture_id: Mapped[uuid.UUID | None]
    author_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    # The narrator who proposed it, kept once it is accepted, to tell them how it went.
    proposed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # A storyteller's note to the narrator, when declining or publishing their proposal.
    note: Mapped[str] = mapped_column(default="", server_default="")
    # When a scheduled post goes out; the delivery worker publishes it then.
    publish_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    published_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # An announcement's byline, set as it is published so it reads the same later:
    # its writer and their role, "Mara Quinn, Lead storyteller".
    byline: Mapped[str] = mapped_column(default="", server_default="")
    # An announcement pinned to the troupe's front page and the top of its list
    # until then; it unpins itself after.
    pinned_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # An important announcement emails everyone, even those who turned off
    # announcement emails.
    important: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Where it is on Discord while published: {"channel": id, "message_ids": [...]}.
    discord: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")


class NewsPlace(Record):
    """Where a news story happened (#1639; horatio.map_news): a point on one of its
    troupe's maps, at most one a story. It goes with the story, or with the map."""

    __tablename__ = "news_places"
    __table_args__ = (
        UniqueConstraint("post_id"),
        CheckConstraint(
            "fade_days is null or (fades and fade_days between 1 and 3650)", name="fade"
        ),
    )

    post_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("posts.id", ondelete="CASCADE"))
    map_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("maps.id", ondelete="CASCADE"), index=True)
    # As a pin's: fractions of a picture, or longitude and latitude.
    x: Mapped[float]
    y: Mapped[float]
    # The address it was found from; empty when it was tapped.
    address: Mapped[str] = mapped_column(default="", server_default="")
    # The day it counts from on the map, for something of another time; None: the day
    # the story is published.
    counts_from: Mapped[date | None]
    # Whether it fades from the map, and over how many days; None: as many as the
    # troupe's stories do (Troupe.map_news_days).
    fades: Mapped[bool] = mapped_column(default=True, server_default="true")
    fade_days: Mapped[int | None]


class PostRead(Record):
    """Someone has read a published post: it has no unread dot for them."""

    __tablename__ = "post_reads"
    __table_args__ = (UniqueConstraint("post_id", "user_id"),)

    post_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("posts.id", ondelete="CASCADE"))
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )


class PostDismissal(Record):
    """Someone has dismissed a pinned announcement's banner, for themselves."""

    __tablename__ = "post_dismissals"
    __table_args__ = (UniqueConstraint("post_id", "user_id"),)

    post_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("posts.id", ondelete="CASCADE"))
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
