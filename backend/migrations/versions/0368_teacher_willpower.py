"""A teacher's Willpower for an out-of-clan discipline, as the book has it (#1713): the
troupe's setting for it, months to wait as well as games, one point back at a time, and
teaching that staff record by hand or end early

Revision ID: 0368
Revises: 0366
Create Date: 2026-12-29 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0368"
down_revision: str | None = "0366"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

STATUSES = "'not_needed', 'asked', 'spent', 'refused', 'given_back'"


def upgrade() -> None:
    op.add_column(
        "troupes",
        sa.Column("discipline_teachers", sa.Boolean(), server_default="true", nullable=False),
    )
    op.add_column(
        "troupes",
        sa.Column("discipline_teacher_games", sa.Integer(), server_default="2", nullable=False),
    )
    op.add_column(
        "troupes",
        sa.Column("discipline_teacher_months", sa.Integer(), server_default="1", nullable=False),
    )
    op.add_column(
        "teacher_rules", sa.Column("months", sa.Integer(), server_default="0", nullable=False)
    )
    # Willpower out already comes back as it was going to: all together, after its games.
    op.add_column(
        "teachings", sa.Column("months", sa.Integer(), server_default="0", nullable=False)
    )
    op.add_column(
        "teachings", sa.Column("one_by_one", sa.Boolean(), server_default="false", nullable=False)
    )
    op.add_column(
        "teachings", sa.Column("student_name", sa.String(), server_default="", nullable=False)
    )
    op.add_column("teachings", sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True))
    op.alter_column("teachings", "character_id", nullable=True)
    op.drop_constraint(op.f("ck_teachings_status"), "teachings", type_="check")
    op.create_check_constraint(
        op.f("ck_teachings_status"), "teachings", f"status in ({STATUSES}, 'ended')"
    )


def downgrade() -> None:
    op.execute("DELETE FROM teachings WHERE character_id IS NULL")
    op.execute("UPDATE teachings SET status = 'given_back' WHERE status = 'ended'")
    op.drop_constraint(op.f("ck_teachings_status"), "teachings", type_="check")
    op.create_check_constraint(op.f("ck_teachings_status"), "teachings", f"status in ({STATUSES})")
    op.alter_column("teachings", "character_id", nullable=False)
    op.drop_column("teachings", "ended_at")
    op.drop_column("teachings", "student_name")
    op.drop_column("teachings", "one_by_one")
    op.drop_column("teachings", "months")
    op.drop_column("teacher_rules", "months")
    op.drop_column("troupes", "discipline_teacher_months")
    op.drop_column("troupes", "discipline_teacher_games")
    op.drop_column("troupes", "discipline_teachers")
