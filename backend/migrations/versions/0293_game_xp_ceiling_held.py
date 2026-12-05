"""game_xp_awards.ceiling_held: what the troupe's XP ceiling held back of a game's award at
check-in (#1258), beside what the monthly cap held back.

Revision ID: 0293
Revises: 0291
Create Date: 2026-12-04 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0293"
down_revision: str | None = "0291"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "game_xp_awards",
        sa.Column("ceiling_held", sa.Integer(), server_default="0", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("game_xp_awards", "ceiling_held")
