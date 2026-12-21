"""World maps' services (#1520): the parts of the world whose map tiles Horatio keeps
(`map_tile_areas`, horatio.map_tiles), and what OpenStreetMap's Nominatim said of each
address asked (`address_lookups`, horatio.address_lookups), so none is asked twice.

Revision ID: 0348
Revises: 0343
Create Date: 2026-12-20 12:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

revision: str = "0348"
down_revision: str | None = "0343"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def record_columns() -> list[sa.Column[Any]]:
    return [
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "map_tile_areas",
        sa.Column("west", sa.Float(), nullable=False),
        sa.Column("south", sa.Float(), nullable=False),
        sa.Column("east", sa.Float(), nullable=False),
        sa.Column("north", sa.Float(), nullable=False),
        sa.Column("max_zoom", sa.Integer(), nullable=False),
        sa.Column("state", sa.String(), server_default="waiting", nullable=False),
        sa.Column("build", sa.String(), nullable=True),
        sa.Column("size", sa.BigInteger(), nullable=True),
        sa.Column("error", sa.String(), nullable=True),
        sa.Column("requested_by_id", sa.Uuid(), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        *record_columns(),
        sa.CheckConstraint(
            "state in ('waiting', 'extracting', 'ready', 'failed')",
            name=op.f("ck_map_tile_areas_state"),
        ),
        sa.CheckConstraint("west < east and south < north", name=op.f("ck_map_tile_areas_box")),
        sa.ForeignKeyConstraint(
            ["requested_by_id"],
            ["users.id"],
            name=op.f("fk_map_tile_areas_requested_by_id_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_map_tile_areas")),
    )
    op.create_table(
        "address_lookups",
        sa.Column("address_key", sa.String(), nullable=False),
        sa.Column("address", sa.String(), nullable=False),
        sa.Column("found", sa.Boolean(), nullable=False),
        sa.Column("latitude", sa.Float(), nullable=True),
        sa.Column("longitude", sa.Float(), nullable=True),
        sa.Column("place", sa.String(), nullable=True),
        *record_columns(),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_address_lookups")),
        sa.UniqueConstraint("address_key", name=op.f("uq_address_lookups_address_key")),
    )


def downgrade() -> None:
    op.drop_table("address_lookups")
    op.drop_table("map_tile_areas")
