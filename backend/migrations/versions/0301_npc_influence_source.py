"""influence_entries.source 'npc': NPCs' spends staff enter for a cycle on its NPC
influence tab (#1363).

Revision ID: 0301
Revises: 0298
Create Date: 2026-12-07 12:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0301"
down_revision: str | None = "0298"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint("source", "influence_entries", type_="check")
    op.create_check_constraint(
        "source",
        "influence_entries",
        "source in ('downtime', 'game', 'hand', 'import', 'quest', 'npc')",
    )


def downgrade() -> None:
    # They were entered by hand, so they stay as hand entries.
    op.execute("update influence_entries set source = 'hand' where source = 'npc'")
    op.drop_constraint("source", "influence_entries", type_="check")
    op.create_check_constraint(
        "source",
        "influence_entries",
        "source in ('downtime', 'game', 'hand', 'import', 'quest')",
    )
