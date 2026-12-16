"""In-world touches for letters (#1474): written in a language, signed as an
Alternate Identity or unsigned, sealed and sent by a Retainer, and what staff do to
them as story: break the seal, or waylay the courier, losing the letter or making it
late. A reply to a letter under an alias names the alias it was written to
(`letter_recipients.shown_as`), so the same character can be one of a letter's
recipients twice: by its name and by an alias.

Revision ID: 0331
Revises: 0330
Create Date: 2026-12-16 21:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0331"
down_revision: str | None = "0330"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

STATES = "'draft', 'waiting', 'refused', 'queued', 'delivered', 'stopped', 'returned'"


def upgrade() -> None:
    op.add_column("letters", sa.Column("language", sa.String(), nullable=True))
    op.add_column(
        "letters",
        sa.Column("signature", sa.String(), server_default="character", nullable=False),
    )
    op.add_column("letters", sa.Column("alias", sa.String(), nullable=True))
    op.add_column(
        "letters", sa.Column("sealed", sa.Boolean(), server_default="false", nullable=False)
    )
    op.add_column("letters", sa.Column("seal_description", sa.String(), nullable=True))
    op.add_column("letters", sa.Column("courier_id", sa.Uuid(), nullable=True))
    op.add_column("letters", sa.Column("courier_name", sa.String(), nullable=True))
    op.add_column("letters", sa.Column("seal_broken_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("letters", sa.Column("seal_broken_by_id", sa.Uuid(), nullable=True))
    op.add_column("letters", sa.Column("seal_note", sa.String(), nullable=True))
    op.add_column("letters", sa.Column("waylaid", sa.String(), nullable=True))
    op.add_column("letters", sa.Column("waylaid_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("letters", sa.Column("waylaid_by_id", sa.Uuid(), nullable=True))
    op.add_column("letters", sa.Column("waylaid_message", sa.String(), nullable=True))
    op.add_column("letters", sa.Column("late_until", sa.DateTime(timezone=True), nullable=True))
    op.create_foreign_key(
        op.f("fk_letters_courier_id_retainers"),
        "letters",
        "retainers",
        ["courier_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_foreign_key(
        op.f("fk_letters_seal_broken_by_id_users"),
        "letters",
        "users",
        ["seal_broken_by_id"],
        ["id"],
    )
    op.create_foreign_key(
        op.f("fk_letters_waylaid_by_id_users"), "letters", "users", ["waylaid_by_id"], ["id"]
    )
    op.create_check_constraint(
        op.f("ck_letters_signature"), "letters", "signature in ('character', 'alias', 'unsigned')"
    )
    op.create_check_constraint(
        op.f("ck_letters_waylaid"), "letters", "waylaid is null or waylaid in ('lost', 'late')"
    )
    op.drop_constraint(op.f("ck_letters_state"), "letters", type_="check")
    op.create_check_constraint(op.f("ck_letters_state"), "letters", f"state in ({STATES}, 'lost')")

    op.add_column("letter_recipients", sa.Column("shown_as", sa.String(), nullable=True))
    op.drop_constraint(op.f("uq_letter_recipients_letter_id"), "letter_recipients", type_="unique")
    op.create_index(
        "uq_letter_recipients_letter_id",
        "letter_recipients",
        ["letter_id", "character_id", sa.text("coalesce(shown_as, '')")],
        unique=True,
    )


def downgrade() -> None:
    # A lost letter goes back as stopped; a recipient written to twice keeps one row.
    op.execute("update letters set state = 'stopped' where state = 'lost'")
    op.execute("delete from letter_recipients where shown_as is not null")
    op.drop_index("uq_letter_recipients_letter_id", table_name="letter_recipients")
    op.create_unique_constraint(
        op.f("uq_letter_recipients_letter_id"), "letter_recipients", ["letter_id", "character_id"]
    )
    op.drop_column("letter_recipients", "shown_as")
    op.drop_constraint(op.f("ck_letters_state"), "letters", type_="check")
    op.create_check_constraint(op.f("ck_letters_state"), "letters", f"state in ({STATES})")
    op.drop_constraint(op.f("ck_letters_waylaid"), "letters", type_="check")
    op.drop_constraint(op.f("ck_letters_signature"), "letters", type_="check")
    op.drop_constraint(op.f("fk_letters_waylaid_by_id_users"), "letters", type_="foreignkey")
    op.drop_constraint(op.f("fk_letters_seal_broken_by_id_users"), "letters", type_="foreignkey")
    op.drop_constraint(op.f("fk_letters_courier_id_retainers"), "letters", type_="foreignkey")
    for column in (
        "late_until",
        "waylaid_message",
        "waylaid_by_id",
        "waylaid_at",
        "waylaid",
        "seal_note",
        "seal_broken_by_id",
        "seal_broken_at",
        "courier_name",
        "courier_id",
        "seal_description",
        "sealed",
        "alias",
        "signature",
        "language",
    ):
        op.drop_column("letters", column)
