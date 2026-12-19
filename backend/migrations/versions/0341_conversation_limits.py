"""troupe_memberships.conversation_limits (#1509): a character's own limits on
conversations in a troupe, which its storytellers set over the troupe's, by the limit's
name: only those set. The most open conversations now; #1508 adds the most on hold.

Revision ID: 0341
Revises: 0339
Create Date: 2026-12-19 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0341"
down_revision: str | None = "0339"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "troupe_memberships",
        sa.Column(
            "conversation_limits",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="{}",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("troupe_memberships", "conversation_limits")
