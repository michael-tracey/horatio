"""identity_investigations and identity_tests: downtime actions staff count toward
investigating a character's Alternate Identity, and the Storyteller's secret tests
of them, which use the actions up (#1376).

Revision ID: 0317
Revises: 0319
Create Date: 2026-12-09 15:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0317"
down_revision: str | None = "0319"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _record_columns() -> list[sa.Column]:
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
        "identity_tests",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("investigator_id", sa.Uuid(), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("identity", sa.String(), nullable=True),
        sa.Column("result", sa.String(), nullable=False),
        sa.Column("actions", sa.Integer(), nullable=False),
        sa.Column("dots", sa.Integer(), nullable=True),
        sa.Column("response_id", sa.Uuid(), nullable=True),
        sa.Column("cycle_id", sa.Uuid(), nullable=True),
        sa.Column("tested_by", sa.Uuid(), nullable=True),
        *_record_columns(),
        sa.CheckConstraint("result in ('holds', 'broken')", name=op.f("ck_identity_tests_result")),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_identity_tests_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["investigator_id"],
            ["characters.id"],
            name=op.f("fk_identity_tests_investigator_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["target_id"],
            ["characters.id"],
            name=op.f("fk_identity_tests_target_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["response_id"],
            ["responses.id"],
            name=op.f("fk_identity_tests_response_id_responses"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["cycle_id"],
            ["downtime_cycles.id"],
            name=op.f("fk_identity_tests_cycle_id_downtime_cycles"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["tested_by"],
            ["users.id"],
            name=op.f("fk_identity_tests_tested_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_identity_tests")),
    )
    for column in ("troupe_id", "investigator_id", "target_id"):
        op.create_index(
            op.f(f"ix_identity_tests_{column}"), "identity_tests", [column], unique=False
        )
    op.create_table(
        "identity_investigations",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("response_id", sa.Uuid(), nullable=False),
        sa.Column("cycle_id", sa.Uuid(), nullable=False),
        sa.Column("investigator_id", sa.Uuid(), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("identity", sa.String(), nullable=True),
        sa.Column("actions", sa.Integer(), nullable=False),
        sa.Column("test_id", sa.Uuid(), nullable=True),
        sa.Column("counted_by", sa.Uuid(), nullable=True),
        *_record_columns(),
        sa.CheckConstraint("actions > 0", name=op.f("ck_identity_investigations_actions")),
        sa.ForeignKeyConstraint(
            ["troupe_id"],
            ["troupes.id"],
            name=op.f("fk_identity_investigations_troupe_id_troupes"),
        ),
        sa.ForeignKeyConstraint(
            ["response_id"],
            ["responses.id"],
            name=op.f("fk_identity_investigations_response_id_responses"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["cycle_id"],
            ["downtime_cycles.id"],
            name=op.f("fk_identity_investigations_cycle_id_downtime_cycles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["investigator_id"],
            ["characters.id"],
            name=op.f("fk_identity_investigations_investigator_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["target_id"],
            ["characters.id"],
            name=op.f("fk_identity_investigations_target_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["test_id"],
            ["identity_tests.id"],
            name=op.f("fk_identity_investigations_test_id_identity_tests"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["counted_by"],
            ["users.id"],
            name=op.f("fk_identity_investigations_counted_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_identity_investigations")),
        sa.UniqueConstraint("response_id", name=op.f("uq_identity_investigations_response_id")),
    )
    for column in ("troupe_id", "cycle_id", "investigator_id", "target_id", "test_id"):
        op.create_index(
            op.f(f"ix_identity_investigations_{column}"),
            "identity_investigations",
            [column],
            unique=False,
        )


def downgrade() -> None:
    op.drop_table("identity_investigations")
    op.drop_table("identity_tests")
