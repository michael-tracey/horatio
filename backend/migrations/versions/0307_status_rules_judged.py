"""Status rules that judge themselves (#1381): a character's sect dates, which time
the bans on joining and on a former sect (MET: VTM pp. 403, 484); a held status's own
end date, for the Disgraced a breach of Elysium gives (p. 386); and breaches of
Elysium, each barring its site from being an Elysium again.

Revision ID: 0307
Revises: 0301
Create Date: 2026-12-08 22:40:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0307"
down_revision: str | None = "0301"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("characters", sa.Column("sect_joined_on", sa.Date(), nullable=True))
    op.add_column("characters", sa.Column("former_sect", sa.String(), nullable=True))
    op.add_column("characters", sa.Column("former_sect_left_on", sa.Date(), nullable=True))
    op.add_column("held_statuses", sa.Column("ends_on", sa.Date(), nullable=True))
    op.create_table(
        "elysium_breaches",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("location_id", sa.Uuid(), nullable=False),
        sa.Column("violator_id", sa.Uuid(), nullable=True),
        sa.Column("violator_name", sa.String(), server_default="", nullable=False),
        sa.Column("happened_on", sa.Date(), nullable=False),
        sa.Column("public", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("story", sa.String(), server_default="", nullable=False),
        sa.Column("held_status_id", sa.Uuid(), nullable=True),
        sa.Column("outcome", sa.String(), nullable=True),
        sa.Column("closed_on", sa.Date(), nullable=True),
        sa.Column("residents_months", sa.Integer(), nullable=True),
        sa.Column("recorded_by", sa.Uuid(), nullable=True),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "outcome in ('punished', 'residents_disgraced', 'residents_spared')",
            name=op.f("ck_elysium_breaches_outcome"),
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_elysium_breaches_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["location_id"],
            ["locations.id"],
            name=op.f("fk_elysium_breaches_location_id_locations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["violator_id"],
            ["characters.id"],
            name=op.f("fk_elysium_breaches_violator_id_characters"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["held_status_id"],
            ["held_statuses.id"],
            name=op.f("fk_elysium_breaches_held_status_id_held_statuses"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["recorded_by"], ["users.id"], name=op.f("fk_elysium_breaches_recorded_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_elysium_breaches")),
    )
    op.create_index(
        op.f("ix_elysium_breaches_troupe_id"), "elysium_breaches", ["troupe_id"], unique=False
    )
    op.create_index(
        op.f("ix_elysium_breaches_location_id"), "elysium_breaches", ["location_id"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_elysium_breaches_location_id"), table_name="elysium_breaches")
    op.drop_index(op.f("ix_elysium_breaches_troupe_id"), table_name="elysium_breaches")
    op.drop_table("elysium_breaches")
    op.drop_column("held_statuses", "ends_on")
    op.drop_column("characters", "former_sect_left_on")
    op.drop_column("characters", "former_sect")
    op.drop_column("characters", "sect_joined_on")
