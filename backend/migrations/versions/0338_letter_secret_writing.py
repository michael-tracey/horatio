"""Secret writing on letters (#1496): a part in cipher or invisible ink beneath what
anyone can read, written with a letter award, and how it is hidden; and the recipients
who read it, given the key by its writer or let read by staff.

Revision ID: 0338
Revises: 0335
Create Date: 2026-12-17 23:45:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0338"
down_revision: str | None = "0335"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("letters", sa.Column("secret", sa.String(), nullable=True))
    op.add_column("letters", sa.Column("secret_method", sa.String(), nullable=True))

    op.create_table(
        "letter_secret_readers",
        sa.Column("letter_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("named", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("how", sa.String(), nullable=True),
        sa.Column("allowed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("allowed_by_id", sa.Uuid(), nullable=True),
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
        sa.CheckConstraint(
            "how is null or how in ('key', 'found', 'broke')",
            name=op.f("ck_letter_secret_readers_how"),
        ),
        sa.CheckConstraint(
            "(allowed_at is null) = (how is null)",
            name=op.f("ck_letter_secret_readers_allowed"),
        ),
        sa.ForeignKeyConstraint(
            ["letter_id"],
            ["letters.id"],
            name=op.f("fk_letter_secret_readers_letter_id_letters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_letter_secret_readers_character_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["allowed_by_id"],
            ["users.id"],
            name=op.f("fk_letter_secret_readers_allowed_by_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_letter_secret_readers")),
        sa.UniqueConstraint(
            "letter_id", "character_id", name=op.f("uq_letter_secret_readers_letter_id")
        ),
    )
    for column in ("letter_id", "character_id"):
        op.create_index(
            op.f(f"ix_letter_secret_readers_{column}"), "letter_secret_readers", [column]
        )


def downgrade() -> None:
    op.drop_table("letter_secret_readers")
    op.drop_column("letters", "secret_method")
    op.drop_column("letters", "secret")
