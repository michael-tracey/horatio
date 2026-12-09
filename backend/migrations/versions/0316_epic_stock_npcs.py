"""Epic Stock NPCs, giant monsters and Volume 2's hunters (#1382):
troupes.stock_epic, troupes.vol2_npc_kinds and stock_npcs.size.

Revision ID: 0316
Revises: 0315
Create Date: 2026-12-09 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0316"
down_revision: str | None = "0315"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "troupes",
        sa.Column("stock_epic", sa.Boolean(), server_default="false", nullable=False),
    )
    op.add_column(
        "troupes",
        sa.Column(
            "vol2_npc_kinds",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="[]",
            nullable=False,
        ),
    )
    op.add_column("stock_npcs", sa.Column("size", sa.String(), nullable=True))
    op.create_check_constraint("size", "stock_npcs", "size in ('alpha', 'beta', 'delta', 'omega')")


def downgrade() -> None:
    # Epic Stock NPCs keep their ratings: a Blood Brothers' gestalt is above 5 too.
    op.drop_constraint("size", "stock_npcs", type_="check")
    op.drop_column("stock_npcs", "size")
    op.drop_column("troupes", "vol2_npc_kinds")
    op.drop_column("troupes", "stock_epic")
