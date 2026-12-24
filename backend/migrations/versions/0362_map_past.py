"""A troupe's maps through time (#1640): each period of a domain claim keeps its claimant
and whether it was public, beside its border, and a troupe can let its players look back.
What is recorded now is what is known for the periods there are. Off for every troupe.

Revision ID: 0362
Revises: 0361
Create Date: 2026-12-24 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0362"
down_revision: str | None = "0361"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CHECKS = {
    "claimant": "claimant is null or claimant in ('sect', 'character', 'named', 'unclaimed')",
    "border_claimant": "(kind = 'border') = (claimant is not null)",
    "border_public": "(kind = 'border') = (public is not null)",
}


def upgrade() -> None:
    op.add_column(
        "troupes", sa.Column("map_past", sa.Boolean(), server_default="false", nullable=False)
    )
    op.add_column("place_periods", sa.Column("claimant", sa.String(), nullable=True))
    for column in ("claimant_title", "claimant_sect"):
        op.add_column(
            "place_periods", sa.Column(column, sa.String(), server_default="", nullable=False)
        )
    op.add_column("place_periods", sa.Column("public", sa.Boolean(), nullable=True))
    op.execute(
        """
        update place_periods p
        set claimant = a.claimant, claimant_title = a.claimant_title,
            claimant_sect = a.claimant_sect, public = a.public,
            people = case when a.claimant = 'unclaimed' then '[]'::jsonb
                else jsonb_build_array(jsonb_build_object(
                    'id', a.claimant_id,
                    'name', coalesce(
                        (select c.name from characters c where c.id = a.claimant_id),
                        a.claimant_name
                    )
                )) end
        from map_areas a
        where a.id = p.area_id
        """
    )
    for name, check in CHECKS.items():
        op.create_check_constraint(op.f(f"ck_place_periods_{name}"), "place_periods", check)


def downgrade() -> None:
    for name in CHECKS:
        op.drop_constraint(op.f(f"ck_place_periods_{name}"), "place_periods", type_="check")
    op.execute("update place_periods set people = '[]'::jsonb where kind = 'border'")
    for column in ("public", "claimant_sect", "claimant_title", "claimant"):
        op.drop_column("place_periods", column)
    op.drop_column("troupes", "map_past")
