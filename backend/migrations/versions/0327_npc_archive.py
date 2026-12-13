"""An NPC's troupe staff archive it (#1457): put away outside the story, out of the
troupe's lists, search and pickers until it is unarchived. When, and by whom.

Revision ID: 0327
Revises: 0326
Create Date: 2026-12-13 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0327"
down_revision: str | None = "0326"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("characters", sa.Column("archived_at", sa.DateTime(timezone=True)))
    op.add_column("characters", sa.Column("archived_by", sa.Uuid()))
    op.create_foreign_key(
        op.f("fk_characters_archived_by_users"), "characters", "users", ["archived_by"], ["id"]
    )
    op.create_check_constraint(
        op.f("ck_characters_archived_npc"), "characters", "archived_at is null or kind = 'npc'"
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_characters_archived_npc"), "characters", type_="check")
    op.drop_constraint(op.f("fk_characters_archived_by_users"), "characters", type_="foreignkey")
    op.drop_column("characters", "archived_by")
    op.drop_column("characters", "archived_at")
