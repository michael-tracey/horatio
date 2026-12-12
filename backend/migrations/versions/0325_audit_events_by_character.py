"""An index on audit_events by character, newest first: a character's timeline reads
its history a page at a time, back to its creation (#1358).

Revision ID: 0325
Revises: 0320
Create Date: 2026-12-11 12:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0325"
down_revision: str | None = "0320"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index(
        "ix_audit_events_character_id_created_at_id",
        "audit_events",
        ["character_id", "created_at", "id"],
    )


def downgrade() -> None:
    op.drop_index("ix_audit_events_character_id_created_at_id", table_name="audit_events")
