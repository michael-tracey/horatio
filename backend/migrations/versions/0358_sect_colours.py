"""Sects' colours on the map (#1628): a troupe's own colours for the sects, and the sect a
character's domain claim, or one by someone named in words, is for. Claims already drawn
have none until staff say it.

Revision ID: 0358
Revises: 0357
Create Date: 2026-12-23 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0358"
down_revision: str | None = "0357"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "troupes",
        sa.Column(
            "sect_colours",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="{}",
            nullable=False,
        ),
    )
    op.add_column(
        "map_areas", sa.Column("claimant_sect", sa.String(), server_default="", nullable=False)
    )
    op.create_check_constraint(
        op.f("ck_map_areas_claimant_sect"),
        "map_areas",
        "claimant_sect = '' or coalesce(claimant, '') in ('character', 'named')",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_map_areas_claimant_sect"), "map_areas", type_="check")
    op.drop_column("map_areas", "claimant_sect")
    op.drop_column("troupes", "sect_colours")
