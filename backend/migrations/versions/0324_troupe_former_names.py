"""troupe_former_names: the names a troupe went by before it was renamed (#1405),
each with when, so a search for an old name still finds it. Filled from the renames
the audit log still holds: each name a later rename replaced.

Revision ID: 0324
Revises: 0316
Create Date: 2026-12-10 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0324"
down_revision: str | None = "0316"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "troupe_former_names",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column(
            "renamed_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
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
            ["troupe_id"], ["troupes.id"], name=op.f("fk_troupe_former_names_troupe_id_troupes")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_troupe_former_names")),
    )
    op.create_index(op.f("ix_troupe_former_names_troupe_id"), "troupe_former_names", ["troupe_id"])
    # Each rename's event names the name it gave; the one before it, the name it
    # replaced. A save of the same name, as the profile's Name and description did with
    # every description, replaced nothing. The name a troupe began with is not known.
    op.execute(
        """
        insert into troupe_former_names (troupe_id, name, renamed_at)
        select troupe_id, before, created_at
        from (
            select e.troupe_id, e.created_at, e.data ->> 'name' as name,
                lag(e.data ->> 'name') over (
                    partition by e.troupe_id order by e.created_at, e.id
                ) as before
            from audit_events e
            join troupes t on t.id = e.troupe_id
            where e.action = 'troupe.renamed'
        ) renames
        where before is not null and before <> name
        """
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_troupe_former_names_troupe_id"), table_name="troupe_former_names")
    op.drop_table("troupe_former_names")
