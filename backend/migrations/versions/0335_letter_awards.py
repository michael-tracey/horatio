"""letter_awards, and hidden letters (#1494): a power over letters a storyteller
awards a character from its downtime, good for one letter until the troupe's next
cycle opens; the first is to hide a letter away. A hidden letter is delivered on a
date or when staff say, with how it is hidden; staff can end one (state `ended`).

Revision ID: 0335
Revises: 0334
Create Date: 2026-12-17 15:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0335"
down_revision: str | None = "0334"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

STATES = "'draft', 'waiting', 'refused', 'queued', 'delivered', 'stopped', 'returned', 'lost'"


def upgrade() -> None:
    op.add_column("letters", sa.Column("hidden_trigger", sa.String(), nullable=True))
    op.add_column("letters", sa.Column("hidden_until", sa.DateTime(timezone=True), nullable=True))
    op.add_column("letters", sa.Column("hidden_how", sa.String(), nullable=True))
    op.create_check_constraint(
        op.f("ck_letters_hidden"),
        "letters",
        "hidden_trigger is null or hidden_trigger = 'staff'"
        " or (hidden_trigger = 'date' and hidden_until is not null)",
    )
    op.drop_constraint(op.f("ck_letters_state"), "letters", type_="check")
    op.create_check_constraint(op.f("ck_letters_state"), "letters", f"state in ({STATES}, 'ended')")

    op.create_table(
        "letter_awards",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("response_id", sa.Uuid(), nullable=True),
        sa.Column("awarded_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("awarded_by_id", sa.Uuid(), nullable=False),
        sa.Column("letter_id", sa.Uuid(), nullable=True),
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
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_letter_awards_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_letter_awards_character_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["response_id"],
            ["responses.id"],
            name=op.f("fk_letter_awards_response_id_responses"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["awarded_by_id"], ["users.id"], name=op.f("fk_letter_awards_awarded_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["letter_id"],
            ["letters.id"],
            name=op.f("fk_letter_awards_letter_id_letters"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_letter_awards")),
    )
    for column in ("troupe_id", "character_id", "response_id", "letter_id"):
        op.create_index(op.f(f"ix_letter_awards_{column}"), "letter_awards", [column])


def downgrade() -> None:
    op.drop_table("letter_awards")
    # An ended letter goes back as stopped.
    op.execute("update letters set state = 'stopped' where state = 'ended'")
    op.drop_constraint(op.f("ck_letters_state"), "letters", type_="check")
    op.create_check_constraint(op.f("ck_letters_state"), "letters", f"state in ({STATES})")
    op.drop_constraint(op.f("ck_letters_hidden"), "letters", type_="check")
    for column in ("hidden_how", "hidden_until", "hidden_trigger"):
        op.drop_column("letters", column)
