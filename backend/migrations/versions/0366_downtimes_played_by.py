"""Who played a downtime whose character has since become its troupe's NPC (#1711).

Revision ID: 0366
Revises: 0365
Create Date: 2026-12-29 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0366"
down_revision: str | None = "0365"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("cycle_participants", sa.Column("played_by_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_cycle_participants_played_by_id_users"),
        "cycle_participants",
        "users",
        ["played_by_id"],
        ["id"],
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("fk_cycle_participants_played_by_id_users"), "cycle_participants", type_="foreignkey"
    )
    op.drop_column("cycle_participants", "played_by_id")
