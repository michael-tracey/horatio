"""characters.incentive_troupe_id: the troupe whose New Character Incentive gave a character
its starting XP (#1263), kept rather than read from its starting XP entry's reason.

Filled in from those reasons as they stand: a character whose last starting entry names
the Incentive of the troupe it is built for. Best effort: a troupe renamed since then
isn't matched.

Revision ID: 0294
Revises: 0293
Create Date: 2026-12-05 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0294"
down_revision: str | None = "0293"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("characters", sa.Column("incentive_troupe_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_characters_incentive_troupe_id_troupes"),
        "characters",
        "troupes",
        ["incentive_troupe_id"],
        ["id"],
    )
    # As horatio.xp_range.started_at_incentive read it before (#1261): the last starting
    # entry is "Starting experience: <troupe>'s New Character Incentive", alone or
    # followed by ", built for it now: ...".
    op.execute(
        """
        update characters c set incentive_troupe_id = t.id
        from troupes t
        where t.id = c.building_troupe_id
        and starts_with(
            (
                select e.reason || ', ' from xp_entries e
                where e.character_id = c.id and starts_with(e.reason, 'Starting experience')
                order by e.id desc limit 1
            ),
            'Starting experience: ' || t.name || '''s New Character Incentive, '
        )
        """
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("fk_characters_incentive_troupe_id_troupes"), "characters", type_="foreignkey"
    )
    op.drop_column("characters", "incentive_troupe_id")
