"""Domains on the map (#1543): who a feeding territory is assigned to (a clan, a
character as a personal domain, the Rack, someone named in words, or no one yet), the
domain claim whose border holds each territory's shape, and a troupe's own colours for
the clans.

Revision ID: 0353
Revises: 0352
Create Date: 2026-12-21 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0353"
down_revision: str | None = "0352"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "troupes",
        sa.Column(
            "clan_colours",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="{}",
            nullable=False,
        ),
    )
    op.add_column(
        "feeding_territories",
        sa.Column("holder_kind", sa.String(), server_default="unassigned", nullable=False),
    )
    op.add_column(
        "feeding_territories",
        sa.Column("holder_clan", sa.String(), server_default="", nullable=False),
    )
    # A territory already proclaimed for someone keeps the words and characters it has.
    op.execute(
        "update feeding_territories set holder_kind = 'named' "
        "where held_by <> '' or holder_ids <> '[]'::jsonb"
    )
    op.create_check_constraint(
        "holder_kind",
        "feeding_territories",
        "holder_kind in ('unassigned', 'clan', 'character', 'rack', 'named')",
    )
    op.create_check_constraint(
        "holder_clan", "feeding_territories", "(holder_kind = 'clan') = (holder_clan <> '')"
    )
    op.add_column("map_areas", sa.Column("domain_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_map_areas_domain_id_map_areas"),
        "map_areas",
        "map_areas",
        ["domain_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(op.f("ix_map_areas_domain_id"), "map_areas", ["domain_id"])
    op.create_check_constraint(
        "domain_territory", "map_areas", "domain_id is null or kind = 'territory'"
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_map_areas_domain_territory"), "map_areas", type_="check")
    op.drop_index(op.f("ix_map_areas_domain_id"), table_name="map_areas")
    op.drop_constraint(op.f("fk_map_areas_domain_id_map_areas"), "map_areas", type_="foreignkey")
    op.drop_column("map_areas", "domain_id")
    op.drop_constraint(op.f("ck_feeding_territories_holder_clan"), "feeding_territories", "check")
    op.drop_constraint(op.f("ck_feeding_territories_holder_kind"), "feeding_territories", "check")
    op.drop_column("feeding_territories", "holder_clan")
    op.drop_column("feeding_territories", "holder_kind")
    op.drop_column("troupes", "clan_colours")
