"""Locations' pictures on the map, and types of pin (#1608): a location's picture and
type of pin, whether players who see it on the map see its description and picture,
and a labelled pin's type.

Revision ID: 0357
Revises: 0356
Create Date: 2026-12-22 22:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0357"
down_revision: str | None = "0356"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PIN_TYPES = (
    "bar",
    "restaurant",
    "shop",
    "office",
    "hotel",
    "house",
    "church",
    "graveyard",
    "hospital",
    "police",
    "school",
    "museum",
    "theatre",
    "park",
    "industrial",
    "docks",
    "station",
    "landmark",
)


def upgrade() -> None:
    known = ", ".join(f"'{t}'" for t in PIN_TYPES)
    op.add_column("locations", sa.Column("pin_type", sa.String(), nullable=True))
    op.add_column("locations", sa.Column("picture_id", sa.Uuid(), nullable=True))
    op.add_column(
        "locations",
        sa.Column("details_shown", sa.Boolean(), server_default="false", nullable=False),
    )
    op.create_check_constraint(
        op.f("ck_locations_pin_type"), "locations", f"pin_type is null or pin_type in ({known})"
    )
    op.add_column("map_pins", sa.Column("pin_type", sa.String(), nullable=True))
    op.create_check_constraint(
        op.f("ck_map_pins_pin_type"), "map_pins", f"pin_type is null or pin_type in ({known})"
    )
    op.drop_constraint(op.f("ck_map_pins_labelled_details"), "map_pins", type_="check")
    op.create_check_constraint(
        op.f("ck_map_pins_labelled_details"),
        "map_pins",
        "location_id is null or (description = '' and picture_id is null and pin_type is null)",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_map_pins_labelled_details"), "map_pins", type_="check")
    op.create_check_constraint(
        op.f("ck_map_pins_labelled_details"),
        "map_pins",
        "location_id is null or (description = '' and picture_id is null)",
    )
    op.drop_constraint(op.f("ck_map_pins_pin_type"), "map_pins", type_="check")
    op.drop_column("map_pins", "pin_type")
    op.drop_constraint(op.f("ck_locations_pin_type"), "locations", type_="check")
    op.drop_column("locations", "details_shown")
    op.drop_column("locations", "picture_id")
    op.drop_column("locations", "pin_type")
