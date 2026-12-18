"""Forged letters (#1495): a letter forged, with a letter award, as another character
of the troupe, with that character's name kept and how it was forged; and
letter_examinations, what staff found when a character examined a letter it holds
as a downtime action.

Revision ID: 0337
Revises: 0335
Create Date: 2026-12-17 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0337"
down_revision: str | None = "0335"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("letters", sa.Column("forged_as_id", sa.Uuid(), nullable=True))
    op.add_column("letters", sa.Column("forged_as_name", sa.String(), nullable=True))
    op.add_column("letters", sa.Column("forged_how", sa.String(), nullable=True))
    op.create_foreign_key(
        op.f("fk_letters_forged_as_id_characters"),
        "letters",
        "characters",
        ["forged_as_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(op.f("ix_letters_forged_as_id"), "letters", ["forged_as_id"])

    op.create_table(
        "letter_examinations",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("letter_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("response_id", sa.Uuid(), nullable=False),
        sa.Column("finding", sa.String(), nullable=False),
        sa.Column("writer_name", sa.String(), nullable=True),
        sa.Column("found_by_id", sa.Uuid(), nullable=False),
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
            "finding in ('nothing', 'forgery', 'writer')",
            name=op.f("ck_letter_examinations_finding"),
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_letter_examinations_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["letter_id"],
            ["letters.id"],
            name=op.f("fk_letter_examinations_letter_id_letters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_letter_examinations_character_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["response_id"],
            ["responses.id"],
            name=op.f("fk_letter_examinations_response_id_responses"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["found_by_id"], ["users.id"], name=op.f("fk_letter_examinations_found_by_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_letter_examinations")),
        sa.UniqueConstraint("response_id", name=op.f("uq_letter_examinations_response_id")),
    )
    for column in ("troupe_id", "letter_id", "character_id"):
        op.create_index(op.f(f"ix_letter_examinations_{column}"), "letter_examinations", [column])


def downgrade() -> None:
    op.drop_table("letter_examinations")
    op.drop_index(op.f("ix_letters_forged_as_id"), table_name="letters")
    op.drop_constraint(op.f("fk_letters_forged_as_id_characters"), "letters", type_="foreignkey")
    for column in ("forged_how", "forged_as_name", "forged_as_id"):
        op.drop_column("letters", column)
