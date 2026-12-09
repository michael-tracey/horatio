"""flaws that cost an action every cycle (#1375): how each flaw's upkeep is paid on a
downtime, the flaws staff waived for a participant, and the flaws a character left
unpaid when its last downtime closed (horatio.flaw_upkeep)

Revision ID: 0310
Revises: 0306
Create Date: 2026-12-09 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0310"
down_revision: str | None = "0306"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "submissions",
        sa.Column(
            "upkeep",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="{}",
            nullable=False,
        ),
    )
    op.add_column(
        "cycle_participants",
        sa.Column(
            "upkeep_waived",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="[]",
            nullable=False,
        ),
    )
    op.add_column(
        "characters",
        sa.Column(
            "unpaid_upkeep",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="[]",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("characters", "unpaid_upkeep")
    op.drop_column("cycle_participants", "upkeep_waived")
    op.drop_column("submissions", "upkeep")
