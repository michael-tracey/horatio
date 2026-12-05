"""troupes.catch_up_*: catch-up XP, extra XP on each award for a character well below the
troupe's XP ceiling (#1235); game_xp_awards.catch_up: what a game's award gave of it.

Revision ID: 0291
Revises: 0289
Create Date: 2026-12-04 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0291"
down_revision: str | None = "0289"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "troupes", sa.Column("catch_up_xp", sa.Boolean(), server_default="false", nullable=False)
    )
    op.add_column(
        "troupes", sa.Column("catch_up_gap", sa.Integer(), server_default="30", nullable=False)
    )
    op.add_column(
        "troupes", sa.Column("catch_up_extra", sa.String(), server_default="plus", nullable=False)
    )
    op.add_column(
        "troupes", sa.Column("catch_up_plus", sa.Integer(), server_default="2", nullable=False)
    )
    op.create_check_constraint("catch_up_extra", "troupes", "catch_up_extra in ('plus', 'double')")
    op.add_column(
        "game_xp_awards",
        sa.Column("catch_up", sa.Integer(), server_default="0", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("game_xp_awards", "catch_up")
    op.drop_constraint("catch_up_extra", "troupes", type_="check")
    op.drop_column("troupes", "catch_up_plus")
    op.drop_column("troupes", "catch_up_extra")
    op.drop_column("troupes", "catch_up_gap")
    op.drop_column("troupes", "catch_up_xp")
