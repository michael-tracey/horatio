"""yorick_imports.source: what was uploaded for a troupe's import from Yorick, its
Print Characters page or a bundle exported from Yorick's database (#1386).

Revision ID: 0319
Revises: 0301
Create Date: 2026-12-09 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0319"
down_revision: str | None = "0301"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "yorick_imports",
        sa.Column("source", sa.String(), nullable=False, server_default="page"),
    )
    op.create_check_constraint("source", "yorick_imports", "source in ('page', 'bundle')")


def downgrade() -> None:
    # A bundle kept for import can't be read as a page: it goes, as deleting it would.
    op.execute(
        "update yorick_imports set page_name = null, page_at = null, page_by = null,"
        " report = null, report_text = null, report_kind = null, report_at = null"
        " where source = 'bundle'"
    )
    op.drop_constraint("source", "yorick_imports", type_="check")
    op.drop_column("yorick_imports", "source")
