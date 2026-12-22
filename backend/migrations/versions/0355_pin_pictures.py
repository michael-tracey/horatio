"""Pictures and descriptions on labelled map pins (#1549): a description players see,
apart from staff's notes, and a picture, for a labelled pin only.

Revision ID: 0355
Revises: 0354
Create Date: 2026-12-21 22:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0355"
down_revision: str | None = "0354"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "map_pins", sa.Column("description", sa.String(), server_default="", nullable=False)
    )
    op.add_column("map_pins", sa.Column("picture_id", sa.Uuid(), nullable=True))
    op.create_check_constraint(
        op.f("ck_map_pins_labelled_details"),
        "map_pins",
        "location_id is null or (description = '' and picture_id is null)",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_map_pins_labelled_details"), "map_pins", type_="check")
    op.drop_column("map_pins", "picture_id")
    op.drop_column("map_pins", "description")
