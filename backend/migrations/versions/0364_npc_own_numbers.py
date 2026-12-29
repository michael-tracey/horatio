"""An NPC's own numbers, set by staff in place of what Horatio works out: health levels,
Willpower, its resource, extra tracks, how it heals and what it resists (#1691).

Revision ID: 0364
Revises: 0363
Create Date: 2026-12-28 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0364"
down_revision: str | None = "0363"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "characters",
        sa.Column("npc_numbers", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.create_check_constraint(
        op.f("ck_characters_npc_numbers"), "characters", "npc_numbers is null or kind = 'npc'"
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_characters_npc_numbers"), "characters", type_="check")
    op.drop_column("characters", "npc_numbers")
