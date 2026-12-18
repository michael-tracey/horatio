"""letter_recipients.burned_at and burned_by_id: a letter burned by a character it came
to (#1498), where the troupe lets characters destroy letters. Gone for that character,
kept for staff with when and by whom.

Revision ID: 0336
Revises: 0334
Create Date: 2026-12-17 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0336"
down_revision: str | None = "0334"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "letter_recipients", sa.Column("burned_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column("letter_recipients", sa.Column("burned_by_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_letter_recipients_burned_by_id_users"),
        "letter_recipients",
        "users",
        ["burned_by_id"],
        ["id"],
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("fk_letter_recipients_burned_by_id_users"), "letter_recipients", type_="foreignkey"
    )
    op.drop_column("letter_recipients", "burned_by_id")
    op.drop_column("letter_recipients", "burned_at")
