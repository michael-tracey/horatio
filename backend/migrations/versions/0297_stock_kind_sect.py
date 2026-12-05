"""A Stock NPC changed between ghoul and vampire kept its sect from the old kind's rule
set (#1291), and choosing a sect afterwards gave it a second one. Each character's sect
from a rule set not its own goes to its own rule set's sect of that name, where it holds
no sect there; otherwise it goes.

Revision ID: 0297
Revises: 0295
Create Date: 2026-12-05 18:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0297"
down_revision: str | None = "0295"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# A character's sect rows whose rule set isn't the character's.
STALE = """
    select ct.id, ct.character_id, d.name
    from character_traits ct
    join characters c on c.id = ct.character_id
    join trait_definitions d on d.id = ct.trait_definition_id
    join trait_categories k on k.id = d.category_id
    join rule_sets r on r.id = k.rule_set_id
    where k.key = 'sect' and r.splat <> c.splat
"""


def upgrade() -> None:
    # Re-pointed to the same-named sect of its own rule set, where it holds none there.
    op.execute(
        f"""
        update character_traits ct set trait_definition_id = own.id
        from ({STALE}) stale
        join characters c on c.id = stale.character_id
        join rule_sets r on r.splat = c.splat
        join trait_categories k on k.rule_set_id = r.id and k.key = 'sect'
        join trait_definitions own
            on own.category_id = k.id and own.name = stale.name and own.troupe_id is null
        where ct.id = stale.id
        and not exists (
            select 1 from character_traits held
            join trait_definitions hd on hd.id = held.trait_definition_id
            where held.character_id = c.id and hd.category_id = k.id
        )
        """
    )
    # Any left: a second sect, or one its rule set doesn't have.
    op.execute(f"delete from character_traits where id in (select id from ({STALE}) stale)")


def downgrade() -> None:
    pass
