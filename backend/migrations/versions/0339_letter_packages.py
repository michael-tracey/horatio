"""Packages (#1497): letter_enclosures, what a letter encloses (an item, or a letter
its sender holds), moved to its recipient once the letter is delivered; and on
letter_recipients, the package a letter passed on came in (`via_letter_id`), and when
a character passed it on (`passed_at`). A character can then hold a letter twice, by
its own row and by one it was passed, so the unique index counts the package too.

Revision ID: 0339
Revises: 0335
Create Date: 2026-12-18 09:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0339"
down_revision: str | None = "0335"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

NO_PACKAGE = "'00000000-0000-0000-0000-000000000000'::uuid"


def upgrade() -> None:
    op.add_column("letter_recipients", sa.Column("via_letter_id", sa.Uuid(), nullable=True))
    op.add_column(
        "letter_recipients", sa.Column("passed_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_foreign_key(
        op.f("fk_letter_recipients_via_letter_id_letters"),
        "letter_recipients",
        "letters",
        ["via_letter_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        op.f("ix_letter_recipients_via_letter_id"), "letter_recipients", ["via_letter_id"]
    )
    op.drop_index("uq_letter_recipients_letter_id", table_name="letter_recipients")
    op.create_index(
        "uq_letter_recipients_letter_id",
        "letter_recipients",
        [
            "letter_id",
            "character_id",
            sa.text("coalesce(shown_as, '')"),
            sa.text(f"coalesce(via_letter_id, {NO_PACKAGE})"),
        ],
        unique=True,
    )

    op.create_table(
        "letter_enclosures",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("letter_id", sa.Uuid(), nullable=True),
        sa.Column("response_id", sa.Uuid(), nullable=True),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("from_character_id", sa.Uuid(), nullable=True),
        sa.Column("from_name", sa.String(), nullable=False),
        sa.Column("item_id", sa.Uuid(), nullable=True),
        sa.Column("enclosed_letter_id", sa.Uuid(), nullable=True),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("state", sa.String(), server_default="waiting", nullable=False),
        sa.Column("settled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("settled_by_id", sa.Uuid(), nullable=True),
        sa.Column("to_character_id", sa.Uuid(), nullable=True),
        sa.Column("to_name", sa.String(), nullable=True),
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
        sa.CheckConstraint("kind in ('item', 'letter')", name=op.f("ck_letter_enclosures_kind")),
        sa.CheckConstraint(
            "state in ('waiting', 'arrived', 'stayed', 'taken', 'gone', 'refused')",
            name=op.f("ck_letter_enclosures_state"),
        ),
        sa.CheckConstraint(
            "kind = 'item' or item_id is null", name=op.f("ck_letter_enclosures_item")
        ),
        sa.CheckConstraint(
            "kind = 'letter' or enclosed_letter_id is null",
            name=op.f("ck_letter_enclosures_enclosed_letter"),
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_letter_enclosures_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["letter_id"],
            ["letters.id"],
            name=op.f("fk_letter_enclosures_letter_id_letters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["response_id"],
            ["responses.id"],
            name=op.f("fk_letter_enclosures_response_id_responses"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["from_character_id"],
            ["characters.id"],
            name=op.f("fk_letter_enclosures_from_character_id_characters"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["item_id"],
            ["equipment_items.id"],
            name=op.f("fk_letter_enclosures_item_id_equipment_items"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["enclosed_letter_id"],
            ["letters.id"],
            name=op.f("fk_letter_enclosures_enclosed_letter_id_letters"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["settled_by_id"], ["users.id"], name=op.f("fk_letter_enclosures_settled_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["to_character_id"],
            ["characters.id"],
            name=op.f("fk_letter_enclosures_to_character_id_characters"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_letter_enclosures")),
        sa.UniqueConstraint("letter_id", name=op.f("uq_letter_enclosures_letter_id")),
        sa.UniqueConstraint("response_id", name=op.f("uq_letter_enclosures_response_id")),
    )
    for column in ("troupe_id", "from_character_id", "item_id", "enclosed_letter_id"):
        op.create_index(op.f(f"ix_letter_enclosures_{column}"), "letter_enclosures", [column])


def downgrade() -> None:
    op.drop_table("letter_enclosures")
    # A letter passed on goes back to the one who passed it.
    op.execute("delete from letter_recipients where via_letter_id is not null")
    op.execute("update letter_recipients set passed_at = null")
    op.drop_index("uq_letter_recipients_letter_id", table_name="letter_recipients")
    op.create_index(
        "uq_letter_recipients_letter_id",
        "letter_recipients",
        ["letter_id", "character_id", sa.text("coalesce(shown_as, '')")],
        unique=True,
    )
    op.drop_index(op.f("ix_letter_recipients_via_letter_id"), table_name="letter_recipients")
    op.drop_constraint(
        op.f("fk_letter_recipients_via_letter_id_letters"), "letter_recipients", type_="foreignkey"
    )
    op.drop_column("letter_recipients", "passed_at")
    op.drop_column("letter_recipients", "via_letter_id")
