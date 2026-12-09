"""A scheduled game's content warnings (#1380): what staff warn its players of, in
the words players' lines and veils use, so they can step out of a scene.

Revision ID: 0309
Revises: 0305
Create Date: 2026-12-09 01:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0309"
down_revision: str | None = "0305"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "scheduled_games",
        sa.Column(
            "content_warnings",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="[]",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("scheduled_games", "content_warnings")
