"""Clearing out and refreshing world maps' tiles (#1536): since when no map has shown
an area, and when staff last asked for newer data for it and it was last tried.

Revision ID: 0352
Revises: 0351
Create Date: 2026-12-21 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0352"
down_revision: str | None = "0351"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COLUMNS = ("unused_since", "refresh_asked_at", "refresh_tried_at")


def upgrade() -> None:
    for name in COLUMNS:
        op.add_column("map_tile_areas", sa.Column(name, sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    for name in reversed(COLUMNS):
        op.drop_column("map_tile_areas", name)
