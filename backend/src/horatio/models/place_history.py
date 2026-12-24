import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class PlacePeriod(Record):
    """Who held a location or a feeding territory, or what a domain claim's border was,
    from one day to another (CONTEXT.md: Period, #1638; horatio.place_history, which
    alone writes it). A period with no end is how it is now, and each has one at most.
    A thing nobody holds has none: a gap."""

    __tablename__ = "place_periods"
    __table_args__ = (
        CheckConstraint("num_nonnulls(location_id, territory_id, area_id) = 1", name="of_one"),
        CheckConstraint("kind in ('people', 'clan', 'rack', 'border')", name="kind"),
        CheckConstraint("(kind = 'border') = (area_id is not null)", name="border_area"),
        CheckConstraint("(kind = 'border') = (points is not null)", name="border_points"),
        CheckConstraint("(kind = 'clan') = (clan <> '')", name="clan"),
        CheckConstraint(
            "claimant is null or claimant in ('sect', 'character', 'named', 'unclaimed')",
            name="claimant",
        ),
        CheckConstraint("(kind = 'border') = (claimant is not null)", name="border_claimant"),
        CheckConstraint("(kind = 'border') = (public is not null)", name="border_public"),
        CheckConstraint(
            "starts_on is null or ends_on is null or ends_on > starts_on", name="ends_after_start"
        ),
        *(
            Index(
                f"uq_place_periods_open_{thing}",
                f"{thing}_id",
                unique=True,
                postgresql_where=text("ends_on is null"),
            )
            for thing in ("location", "territory", "area")
        ),
    )

    location_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("locations.id", ondelete="CASCADE"), index=True
    )
    territory_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("feeding_territories.id", ondelete="CASCADE"), index=True
    )
    area_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("map_areas.id", ondelete="CASCADE"), index=True
    )
    # Days on the troupe's clock. It begins on `starts_on`, None for not known, and is
    # over on `ends_on`, as a claim is; None for how it is now.
    starts_on: Mapped[date | None]
    ends_on: Mapped[date | None]
    # Who held it: people, a clan, or the Rack; or a claim's border.
    kind: Mapped[str]
    # Each {"id", "name"}: a character, or None and a name in words; a location's
    # controller first, then whoever shares it. The name is kept for when the character
    # is gone. No foreign key: the player deleting a character is told what links to it,
    # and who held a location is staff's (horatio.deletion).
    people: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list, server_default="[]")
    # A clan, without its bloodline.
    clan: Mapped[str] = mapped_column(default="", server_default="")
    # A border's points, in its map's coordinates (MapArea.points).
    points: Mapped[list[list[float]] | None] = mapped_column(JSONB(none_as_null=True))
    # A claim's as it was then (#1640), as MapArea has it now: what kind of claimant, who
    # is in `people` (a character, or a sect or someone by name; empty for land declared
    # unclaimed), the title, the sect it was for, and whether it was public. None and empty
    # for a location or a territory.
    claimant: Mapped[str | None]
    claimant_title: Mapped[str] = mapped_column(default="", server_default="")
    claimant_sect: Mapped[str] = mapped_column(default="", server_default="")
    public: Mapped[bool | None]
    # When Horatio began or ended it on a change, to know an Undo by; None for one
    # staff added, or kept from before there were any.
    recorded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
