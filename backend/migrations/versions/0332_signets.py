"""characters.signet: the seal a character presses into its letters' wax (#1475), its
initial, style and wax colour, kept only where its player or staff chose one; empty
for the default, from its name.

Revision ID: 0332
Revises: 0331
Create Date: 2026-12-16 21:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0332"
down_revision: str | None = "0331"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "characters",
        sa.Column(
            "signet",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="{}",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("characters", "signet")
