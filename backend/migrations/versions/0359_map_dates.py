"""When something is on the map (#1637): the days a location, and a labelled pin, begin and
end, as a claim's shape already has them, and the days before its end over which each of
them fades. All are empty for what is there now, which changes nothing about it.

Revision ID: 0359
Revises: 0358
Create Date: 2026-12-24 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0359"
down_revision: str | None = "0358"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ENDS_AFTER_START = "starts_on is null or ends_on is null or ends_on >= starts_on"
FADE = "fade_days is null or (fade_days > 0 and ends_on is not null)"
LOCATION_DATES = (
    "location_id is null or (starts_on is null and ends_on is null and fade_days is null)"
)


def upgrade() -> None:
    for table in ("locations", "map_pins"):
        op.add_column(table, sa.Column("starts_on", sa.Date(), nullable=True))
        op.add_column(table, sa.Column("ends_on", sa.Date(), nullable=True))
        op.create_check_constraint(op.f(f"ck_{table}_ends_after_start"), table, ENDS_AFTER_START)
    for table in ("locations", "map_pins", "map_areas"):
        op.add_column(table, sa.Column("fade_days", sa.Integer(), nullable=True))
        op.create_check_constraint(op.f(f"ck_{table}_fade"), table, FADE)
    op.create_check_constraint(op.f("ck_map_pins_location_dates"), "map_pins", LOCATION_DATES)


def downgrade() -> None:
    op.drop_constraint(op.f("ck_map_pins_location_dates"), "map_pins", type_="check")
    for table in ("map_areas", "map_pins", "locations"):
        op.drop_constraint(op.f(f"ck_{table}_fade"), table, type_="check")
        op.drop_column(table, "fade_days")
    for table in ("map_pins", "locations"):
        op.drop_constraint(op.f(f"ck_{table}_ends_after_start"), table, type_="check")
        op.drop_column(table, "ends_on")
        op.drop_column(table, "starts_on")
