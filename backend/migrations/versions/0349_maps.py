"""Domain maps (#1519): a troupe's maps (`maps`, an uploaded picture or a real-world
map showing one of #1520's tile areas, one of them its main map), the shapes on them (`map_areas`: districts, domain
claims with their claimant and dates, and feeding territories' shapes) and their pins
(`map_pins`: a location's, or a plain labelled point).

Revision ID: 0349
Revises: 0348
Create Date: 2026-12-20 12:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0349"
down_revision: str | None = "0348"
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
        "maps",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("main", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("position", sa.Integer(), server_default="0", nullable=False),
        sa.Column("image_id", sa.Uuid(), nullable=True),
        sa.Column("image_width", sa.Integer(), nullable=True),
        sa.Column("image_height", sa.Integer(), nullable=True),
        sa.Column("centre_lat", sa.Float(), nullable=True),
        sa.Column("centre_lon", sa.Float(), nullable=True),
        sa.Column("zoom", sa.Float(), nullable=True),
        sa.Column("bounds", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("tile_area_id", sa.Uuid(), nullable=True),
        sa.Column("claims_shown", sa.Boolean(), server_default="true", nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        *record_columns(),
        sa.CheckConstraint("kind in ('image', 'world')", name=op.f("ck_maps_kind")),
        sa.CheckConstraint(
            "(kind = 'world') = (centre_lat is not null and centre_lon is not null "
            "and zoom is not null)",
            name=op.f("ck_maps_world_centre"),
        ),
        sa.CheckConstraint("(kind = 'image') or image_id is null", name=op.f("ck_maps_image_only")),
        sa.CheckConstraint(
            "(kind = 'world') or tile_area_id is null", name=op.f("ck_maps_tiles_world_only")
        ),
        sa.ForeignKeyConstraint(
            ["tile_area_id"],
            ["map_tile_areas.id"],
            name=op.f("fk_maps_tile_area_id_map_tile_areas"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_maps_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_maps_created_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_maps")),
        sa.UniqueConstraint("troupe_id", "name", name="uq_maps_name"),
    )
    op.create_index(op.f("ix_maps_troupe_id"), "maps", ["troupe_id"])
    op.create_index(op.f("ix_maps_tile_area_id"), "maps", ["tile_area_id"])
    op.create_index(
        "uq_maps_main", "maps", ["troupe_id"], unique=True, postgresql_where=sa.text("main")
    )

    op.create_table(
        "map_areas",
        sa.Column("map_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("name", sa.String(), server_default="", nullable=False),
        sa.Column("points", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("claimant", sa.String(), nullable=True),
        sa.Column("claimant_id", sa.Uuid(), nullable=True),
        sa.Column("claimant_name", sa.String(), server_default="", nullable=False),
        sa.Column("claimant_title", sa.String(), server_default="", nullable=False),
        sa.Column("public", sa.Boolean(), server_default="true", nullable=False),
        sa.Column("starts_on", sa.Date(), nullable=True),
        sa.Column("ends_on", sa.Date(), nullable=True),
        sa.Column("territory_id", sa.Uuid(), nullable=True),
        sa.Column("notes", sa.String(), server_default="", nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        *record_columns(),
        sa.CheckConstraint(
            "kind in ('district', 'claim', 'territory')", name=op.f("ck_map_areas_kind")
        ),
        sa.CheckConstraint(
            "claimant is null or claimant in ('sect', 'character', 'named', 'unclaimed')",
            name=op.f("ck_map_areas_claimant"),
        ),
        sa.CheckConstraint(
            "(kind = 'claim') = (claimant is not null)",
            name=op.f("ck_map_areas_claim_has_claimant"),
        ),
        sa.CheckConstraint(
            "(claimant = 'character') = (claimant_id is not null)",
            name=op.f("ck_map_areas_claimant_id"),
        ),
        sa.CheckConstraint(
            "(kind = 'territory') = (territory_id is not null)",
            name=op.f("ck_map_areas_territory"),
        ),
        sa.CheckConstraint(
            "starts_on is null or ends_on is null or ends_on >= starts_on",
            name=op.f("ck_map_areas_ends_after_start"),
        ),
        sa.ForeignKeyConstraint(
            ["map_id"], ["maps.id"], name=op.f("fk_map_areas_map_id_maps"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["claimant_id"], ["characters.id"], name=op.f("fk_map_areas_claimant_id_characters")
        ),
        sa.ForeignKeyConstraint(
            ["territory_id"],
            ["feeding_territories.id"],
            name=op.f("fk_map_areas_territory_id_feeding_territories"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_map_areas_created_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_map_areas")),
        sa.UniqueConstraint("map_id", "territory_id", name="uq_map_areas_territory"),
    )
    for column in ("map_id", "claimant_id", "territory_id"):
        op.create_index(op.f(f"ix_map_areas_{column}"), "map_areas", [column])

    op.create_table(
        "map_pins",
        sa.Column("map_id", sa.Uuid(), nullable=False),
        sa.Column("location_id", sa.Uuid(), nullable=True),
        sa.Column("label", sa.String(), server_default="", nullable=False),
        sa.Column("x", sa.Float(), nullable=False),
        sa.Column("y", sa.Float(), nullable=False),
        sa.Column("public", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("placed_by", sa.Uuid(), nullable=True),
        sa.Column("auto", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("placed_from", sa.String(), server_default="", nullable=False),
        sa.Column("locked", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("notes", sa.String(), server_default="", nullable=False),
        *record_columns(),
        sa.CheckConstraint(
            "location_id is not null or label <> ''", name=op.f("ck_map_pins_labelled")
        ),
        sa.ForeignKeyConstraint(
            ["map_id"], ["maps.id"], name=op.f("fk_map_pins_map_id_maps"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["location_id"],
            ["locations.id"],
            name=op.f("fk_map_pins_location_id_locations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["placed_by"], ["users.id"], name=op.f("fk_map_pins_placed_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_map_pins")),
        sa.UniqueConstraint("map_id", "location_id", name="uq_map_pins_location"),
    )
    for column in ("map_id", "location_id"):
        op.create_index(op.f(f"ix_map_pins_{column}"), "map_pins", [column])


def downgrade() -> None:
    op.drop_table("map_pins")
    op.drop_table("map_areas")
    op.drop_table("maps")
