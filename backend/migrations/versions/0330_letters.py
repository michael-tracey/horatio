"""letters, letter_recipients and letter_grants: letters characters write to each other
in Horatio (#1473), who each is to, and the extra letters staff give a character.
Troupes get their settings Between characters: the letters' (with when they were last
turned on), and the private conversations' rules and the players stopped from asking,
moved here from the troupe's Discord connector settings so they hold without Discord.

Revision ID: 0330
Revises: 0329
Create Date: 2026-12-16 12:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0330"
down_revision: str | None = "0329"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The conversation settings that move from the connector to the troupe.
RULES = ("mode", "most_characters", "most_open", "idle_days")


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


def jsonb(name: str) -> sa.Column[Any]:
    return sa.Column(
        name, postgresql.JSONB(astext_type=sa.Text()), server_default="{}", nullable=False
    )


def upgrade() -> None:
    op.add_column("troupes", jsonb("conversation_rules"))
    op.add_column("troupes", jsonb("letters"))
    op.add_column("troupes", sa.Column("letters_since", sa.DateTime(timezone=True), nullable=True))
    op.add_column("troupes", jsonb("contact_stopped"))
    pairs = ", ".join(f"'{key}', c.settings->'conversations'->'{key}'" for key in RULES)
    dropped = " - ".join(f"'{key}'" for key in (*RULES, "stopped"))
    op.execute(
        f"""
        update troupes t set
            conversation_rules = jsonb_strip_nulls(jsonb_build_object({pairs})),
            contact_stopped = coalesce(c.settings->'conversations'->'stopped', '{{}}'::jsonb)
        from troupe_connectors c
        where c.troupe_id = t.id and c.kind = 'discord'
            and jsonb_typeof(c.settings->'conversations') = 'object'
        """
    )
    op.execute(
        f"""
        update troupe_connectors set settings = jsonb_set(
            settings, '{{conversations}}', (settings->'conversations') - {dropped})
        where kind = 'discord' and jsonb_typeof(settings->'conversations') = 'object'
        """
    )

    op.create_table(
        "letters",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("sender_id", sa.Uuid(), nullable=True),
        sa.Column("sender_name", sa.String(), nullable=False),
        sa.Column("written_by_id", sa.Uuid(), nullable=False),
        sa.Column("on_behalf", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("subject", sa.String(), server_default="", nullable=False),
        sa.Column("body", sa.String(), server_default="", nullable=False),
        sa.Column("state", sa.String(), nullable=False),
        sa.Column("reply_to_id", sa.Uuid(), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("queued_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("delivered_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("counts", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("decided_by_id", sa.Uuid(), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("held_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("held_by_id", sa.Uuid(), nullable=True),
        sa.Column("note", sa.String(), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_by_id", sa.Uuid(), nullable=True),
        *record_columns(),
        sa.CheckConstraint(
            "state in ('draft', 'waiting', 'refused', 'queued', 'delivered', 'stopped',"
            " 'returned')",
            name=op.f("ck_letters_state"),
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_letters_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["sender_id"],
            ["characters.id"],
            name=op.f("fk_letters_sender_id_characters"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["written_by_id"], ["users.id"], name=op.f("fk_letters_written_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["reply_to_id"],
            ["letters.id"],
            name=op.f("fk_letters_reply_to_id_letters"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["decided_by_id"], ["users.id"], name=op.f("fk_letters_decided_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["held_by_id"], ["users.id"], name=op.f("fk_letters_held_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["ended_by_id"], ["users.id"], name=op.f("fk_letters_ended_by_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_letters")),
    )
    op.create_index(op.f("ix_letters_troupe_id"), "letters", ["troupe_id"])
    op.create_index(op.f("ix_letters_sender_id"), "letters", ["sender_id"])
    op.create_index(op.f("ix_letters_written_by_id"), "letters", ["written_by_id"])
    op.create_index(op.f("ix_letters_reply_to_id"), "letters", ["reply_to_id"])

    op.create_table(
        "letter_recipients",
        sa.Column("letter_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=True),
        sa.Column("character_name", sa.String(), nullable=False),
        sa.Column("delivered_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("returned_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("returned_why", sa.String(), nullable=True),
        *record_columns(),
        sa.CheckConstraint(
            "returned_why in ('final_death', 'retired')",
            name=op.f("ck_letter_recipients_returned_why"),
        ),
        sa.ForeignKeyConstraint(
            ["letter_id"],
            ["letters.id"],
            name=op.f("fk_letter_recipients_letter_id_letters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_letter_recipients_character_id_characters"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_letter_recipients")),
        sa.UniqueConstraint(
            "letter_id", "character_id", name=op.f("uq_letter_recipients_letter_id")
        ),
    )
    op.create_index(op.f("ix_letter_recipients_letter_id"), "letter_recipients", ["letter_id"])
    op.create_index(
        op.f("ix_letter_recipients_character_id"), "letter_recipients", ["character_id"]
    )

    op.create_table(
        "letter_grants",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("period_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.Column("reason", sa.String(), nullable=False),
        sa.Column("granted_by_id", sa.Uuid(), nullable=False),
        *record_columns(),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_letter_grants_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_letter_grants_character_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["granted_by_id"], ["users.id"], name=op.f("fk_letter_grants_granted_by_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_letter_grants")),
    )
    op.create_index(op.f("ix_letter_grants_troupe_id"), "letter_grants", ["troupe_id"])
    op.create_index(op.f("ix_letter_grants_character_id"), "letter_grants", ["character_id"])


def downgrade() -> None:
    op.drop_table("letter_grants")
    op.drop_table("letter_recipients")
    op.drop_table("letters")
    # The conversations' rules and the players stopped go back to the connector, where
    # the troupe has one.
    op.execute(
        """
        update troupe_connectors c set settings = jsonb_set(
            c.settings, '{conversations}',
            coalesce(c.settings->'conversations', '{}'::jsonb) || t.conversation_rules
                || case when t.contact_stopped = '{}'::jsonb then '{}'::jsonb
                   else jsonb_build_object('stopped', t.contact_stopped) end)
        from troupes t
        where c.troupe_id = t.id and c.kind = 'discord'
            and (t.conversation_rules <> '{}'::jsonb or t.contact_stopped <> '{}'::jsonb)
        """
    )
    op.drop_column("troupes", "contact_stopped")
    op.drop_column("troupes", "letters_since")
    op.drop_column("troupes", "letters")
    op.drop_column("troupes", "conversation_rules")
