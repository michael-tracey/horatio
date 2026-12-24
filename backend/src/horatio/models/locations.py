import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from horatio.map_dates import ENDS_AFTER_START, FADES_TO_ITS_END
from horatio.models.base import Record
from horatio.pin_types import KNOWN as KNOWN_PIN_TYPE


class Location(Record):
    """A Stock Location, or a character's Haven placed on the list (CONTEXT.md:
    Location). The troupe's storytellers and assistant storytellers keep it
    (horatio.locations), which records each change in the audit log. Players never
    see the record, except a Haven's owner, who sees and edits part of their own
    (horatio.locations, "a player's own Haven"), and what a map shows of it
    (horatio.maps)."""

    __tablename__ = "locations"
    __table_args__ = (
        UniqueConstraint("troupe_id", "name", name="uq_locations_name"),
        CheckConstraint("kind in ('standard', 'prestige', 'iconic', 'haven')", name="kind"),
        CheckConstraint("rating between 1 and 5", name="rating"),
        CheckConstraint(
            "control in ('character', 'named', 'none', 'uncontrollable')", name="control"
        ),
        CheckConstraint("(control = 'character') = (controller_id is not null)", name="controller"),
        CheckConstraint("(control = 'named') = (controller_name <> '')", name="controller_name"),
        CheckConstraint("parent_id is null or parent_id <> id", name="not_own_parent"),
        CheckConstraint(
            "influence_type is null or influence_type in ('elite', 'underworld')",
            name="influence_type",
        ),
        CheckConstraint("(kind = 'haven') <= (haven_of_id is not null)", name="haven_has_owner"),
        CheckConstraint(
            "address_lookup in ('', 'waiting', 'found', 'not_found', 'outside', 'failed', 'busy')",
            name="address_lookup",
        ),
        CheckConstraint(KNOWN_PIN_TYPE, name="pin_type"),
        CheckConstraint(ENDS_AFTER_START, name="ends_after_start"),
        CheckConstraint(FADES_TO_ITS_END, name="fade"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    # Its conglomerate (house option): the location it is a subsidiary of.
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("locations.id", ondelete="SET NULL"), index=True
    )
    # standard, prestige or iconic (p. 118); or haven, a Haven background placed here.
    kind: Mapped[str]
    rating: Mapped[int]
    # Each {"name", "detail"}: from the troupe's catalogue (horatio.rules.locations).
    qualities: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, default=list, server_default="[]"
    )
    # Each {"name", "level", "secret", "by"}: a negative quality, ×1 to ×3, kept
    # secret from the controller or not, and who is behind it (p. 127). Out of Code
    # also counts the "games" passed at its level (horatio.location_quests).
    negatives: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, default=list, server_default="[]"
    )
    # The qualities Damaged has switched off, as staff chose them (p. 127).
    damaged_off: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # Who controls it: a character, an NPC known only by name, nobody, or nobody
    # ever (uncontrollable, p. 121).
    control: Mapped[str] = mapped_column(default="none", server_default="none")
    controller_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("characters.id"), index=True)
    controller_name: Mapped[str] = mapped_column(default="", server_default="")
    # Joint control, and an heir or ranking officer to pick it up (p. 121): a
    # character, or a name.
    joint_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("characters.id"), index=True)
    joint_name: Mapped[str] = mapped_column(default="", server_default="")
    heir_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("characters.id"))
    heir_name: Mapped[str] = mapped_column(default="", server_default="")
    # Its influence area: an Elite or Underworld specialisation.
    influence_type: Mapped[str | None]
    influence_area: Mapped[str] = mapped_column(default="", server_default="")
    address: Mapped[str] = mapped_column(default="", server_default="")
    # What looking its address up last said, for a location whose pins follow it on
    # the troupe's real-world maps (horatio.map_placement, #1523): '' for nothing to
    # say, waiting while Horatio looks it up in the background, found, not_found,
    # outside (found, but on none of the maps), failed or busy.
    address_lookup: Mapped[str] = mapped_column(default="", server_default="")
    # What it is like: a Haven's owner writes it; staff see it too.
    description: Mapped[str] = mapped_column(default="", server_default="")
    # Its picture (horatio.location_pictures), a new id for each upload; seen by whoever
    # sees its description.
    picture_id: Mapped[uuid.UUID | None]
    # Players who see it on a map see its description and picture there (#1608;
    # horatio.maps.sees_details).
    details_shown: Mapped[bool] = mapped_column(default=False, server_default="false")
    # What kind of place its pins show it as (horatio.pin_types), or None.
    pin_type: Mapped[str | None]
    # Its first day, the day it ended (burnt down, say), and the days before that over
    # which its pins fade (horatio.map_dates, #1637): None for not known, for still there,
    # and for no fade. Once it has ended it is kept on the list, marked as ended.
    starts_on: Mapped[date | None]
    ends_on: Mapped[date | None]
    fade_days: Mapped[int | None]
    web_address: Mapped[str] = mapped_column(default="", server_default="")
    map_link: Mapped[str] = mapped_column(default="", server_default="")
    feeding_block: Mapped[str] = mapped_column(default="", server_default="")
    # Staff are holding it: no quest may target it.
    locked: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The character whose Haven it is (p. 117), and the Haven's advantages.
    haven_of_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("characters.id"), index=True)
    haven_advantages: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # An Elysium: the year since which it has stood unviolated, which gives it its
    # Elysium qualities (p. 131). None for a location that is not one.
    elysium_since: Mapped[int | None]
    # An Elysium's prohibitions under the domain's courtesies (p. 130), which players
    # see on a game held here (#1379).
    prohibitions: Mapped[str] = mapped_column(default="", server_default="")
    # What a quest for it asks, in words, as staff keep it ("Streetwise 3, Fame 1"):
    # offered beside what its qualities suggest (horatio.location_quests, #1550).
    quest_requirements: Mapped[str] = mapped_column(default="", server_default="")
    notes: Mapped[str] = mapped_column(default="", server_default="")
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class TroupeLocationQuality(Record):
    """A location quality a troupe added to the catalogue, as it adds house merits:
    its text and the suggested requirements of a quest for it."""

    __tablename__ = "troupe_location_qualities"
    __table_args__ = (
        UniqueConstraint("troupe_id", "name", name="uq_troupe_location_qualities_name"),
        CheckConstraint("kind in ('standard', 'iconic', 'supernatural', 'elysium')", name="kind"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    kind: Mapped[str] = mapped_column(default="standard", server_default="standard")
    text: Mapped[str]
    # What an instance can name, such as a specialisation; empty for nothing.
    detail: Mapped[str] = mapped_column(default="", server_default="")
    repeatable: Mapped[bool] = mapped_column(default=False, server_default="false")
    # As the catalogue's `suggested` (horatio.rules.locations.Suggestion).
    suggested: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, default=list, server_default="[]"
    )
    # Archived: no longer offered; locations that have it keep it.
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
