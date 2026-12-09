"""retainers.animal_benefits and retainers.followers_lost: an animal Retainer's
benefits, and Species Alpha's followers lost (#1383).

Revision ID: 0315
Revises: 0301
Create Date: 2026-12-09 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0315"
down_revision: str | None = "0301"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "retainers",
        sa.Column(
            "animal_benefits",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="[]",
            nullable=False,
        ),
    )
    op.add_column(
        "retainers",
        sa.Column(
            "followers_lost",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="[]",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("retainers", "followers_lost")
    op.drop_column("retainers", "animal_benefits")
