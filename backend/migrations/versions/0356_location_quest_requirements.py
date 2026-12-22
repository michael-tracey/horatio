"""locations.quest_requirements (#1550): what a quest for a location asks, in words, as
a troupe's spreadsheet of locations keeps it ("Streetwise 3, Fame 1"). A location
quest offers it beside what its qualities suggest.

Revision ID: 0356
Revises: 0355
Create Date: 2026-12-21 22:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0356"
down_revision: str | None = "0355"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "locations",
        sa.Column("quest_requirements", sa.String(), server_default="", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("locations", "quest_requirements")
