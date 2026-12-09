"""background_changes for any background staff lower for a while (#1373): its
specialisation, how its dots come back, why, and when staff gave them back early.

Revision ID: 0303
Revises: 0302
Create Date: 2026-12-08 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0303"
down_revision: str | None = "0302"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "background_changes",
        sa.Column("detail", sa.String(), server_default="", nullable=False),
    )
    op.add_column("background_changes", sa.Column("recovery", sa.String(), nullable=True))
    op.add_column(
        "background_changes",
        sa.Column("reason", sa.String(), server_default="", nullable=False),
    )
    op.add_column(
        "background_changes",
        sa.Column("reason_shown", sa.Boolean(), server_default="false", nullable=False),
    )
    op.add_column(
        "background_changes",
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column("background_changes", sa.Column("ended_by", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_background_changes_ended_by_users"),
        "background_changes",
        "users",
        ["ended_by"],
        ["id"],
    )
    op.drop_constraint("source", "background_changes", type_="check")
    op.create_check_constraint(
        "source",
        "background_changes",
        "source in ('crafts', 'performance', 'overtaxed', 'lowered')",
    )
    op.create_check_constraint(
        "recovery",
        "background_changes",
        "(source = 'lowered') = (recovery is not null) and recovery in ('book', 'date', 'staff')",
    )


def downgrade() -> None:
    op.execute("delete from background_changes where source = 'lowered'")
    op.drop_constraint("recovery", "background_changes", type_="check")
    op.drop_constraint("source", "background_changes", type_="check")
    op.create_check_constraint(
        "source", "background_changes", "source in ('crafts', 'performance', 'overtaxed')"
    )
    op.drop_constraint(
        op.f("fk_background_changes_ended_by_users"), "background_changes", type_="foreignkey"
    )
    for column in ("ended_by", "ended_at", "reason_shown", "reason", "recovery", "detail"):
        op.drop_column("background_changes", column)
