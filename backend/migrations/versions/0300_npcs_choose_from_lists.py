"""troupes.npcs_choose_from_lists: the troupe's NPCs choose specialisations from its own
lists, as its player characters do (#1360). Off unless switched on.

Revision ID: 0300
Revises: 0298
Create Date: 2026-12-07 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0300"
down_revision: str | None = "0298"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "troupes",
        sa.Column("npcs_choose_from_lists", sa.Boolean(), server_default="false", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("troupes", "npcs_choose_from_lists")
