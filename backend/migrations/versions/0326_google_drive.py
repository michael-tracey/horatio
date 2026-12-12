"""google_drive: a troupe's Google Drive connection, and the Google Doc each downtime
cycle's archive went to (#1430).

Revision ID: 0326
Revises: 0325
Create Date: 2026-12-11 12:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

revision: str = "0326"
down_revision: str | None = "0325"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def record_columns() -> list[sa.Column[Any]]:
    return [
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "troupe_drives",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("account_email", sa.String(), nullable=True),
        sa.Column("refresh_token", sa.LargeBinary(), nullable=True),
        sa.Column("folder_id", sa.String(), nullable=True),
        sa.Column("folder_name", sa.String(), nullable=True),
        sa.Column("folder_url", sa.String(), nullable=True),
        sa.Column("connected_by", sa.Uuid(), nullable=True),
        sa.Column("connected_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("pending_state", sa.String(length=64), nullable=True),
        sa.Column("pending_by", sa.Uuid(), nullable=True),
        sa.Column("pending_until", sa.DateTime(timezone=True), nullable=True),
        *record_columns(),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_troupe_drives_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["connected_by"], ["users.id"], name=op.f("fk_troupe_drives_connected_by_users")
        ),
        sa.ForeignKeyConstraint(
            ["pending_by"], ["users.id"], name=op.f("fk_troupe_drives_pending_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_troupe_drives")),
        sa.UniqueConstraint("troupe_id", name=op.f("uq_troupe_drives_troupe_id")),
    )
    op.create_table(
        "cycle_drive_docs",
        sa.Column("cycle_id", sa.Uuid(), nullable=False),
        sa.Column("file_id", sa.String(), nullable=False),
        sa.Column("folder_id", sa.String(), nullable=False),
        sa.Column("url", sa.String(), nullable=False),
        sa.Column("exported_by", sa.Uuid(), nullable=False),
        sa.Column("exported_at", sa.DateTime(timezone=True), nullable=False),
        *record_columns(),
        sa.ForeignKeyConstraint(
            ["cycle_id"],
            ["downtime_cycles.id"],
            name=op.f("fk_cycle_drive_docs_cycle_id_downtime_cycles"),
        ),
        sa.ForeignKeyConstraint(
            ["exported_by"], ["users.id"], name=op.f("fk_cycle_drive_docs_exported_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_cycle_drive_docs")),
        sa.UniqueConstraint("cycle_id", name=op.f("uq_cycle_drive_docs_cycle_id")),
    )


def downgrade() -> None:
    op.drop_table("cycle_drive_docs")
    op.drop_table("troupe_drives")
