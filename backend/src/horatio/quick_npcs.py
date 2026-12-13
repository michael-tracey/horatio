"""Quick NPCs (#1299): Stock NPCs a troupe's staff make straight from a scene, such as
"Bouncer" or "Thug" × 3, without building them on the troupe's NPCs first.

One is an ordinary Stock NPC (horatio.npcs), with its own page and Play View, marked
as made for a scene (`Character.quick_npc`) and tied to that scene
(`Character.quick_scene_id`). The mark keeps it out of the troupe's lists of NPCs:
the roster and its search and print, the Who's Who, the pickers (titles, gifts,
equipment, boons, bonds and Vaulderies, influence, locations, quests, shared
backgrounds, sires), the story bible, the chronicle, exports and search. Each of those
asks for `listed`. Staff still find them under Quick NPCs on the roster's NPCs.

- **Keep** clears the mark: it becomes one of the troupe's NPCs like any other.
- When its scene is removed, alone or with the troupe's old scenes, it goes on with
  another scene it is pinned in, if any, the one used most lately; otherwise it is
  retired, not deleted, so whatever names it (logs, boons, items) keeps working.
  One kept is no longer tied to a scene, and stays as it is.
"""

import uuid
from collections.abc import Collection

from sqlalchemy import ColumnElement, and_, select
from sqlalchemy.orm import Session

from horatio import audit, npc_archive
from horatio.models import Character, Scene, SceneCharacter, User


def listed(archived: bool = False) -> ColumnElement[bool]:
    """The characters the troupe's lists show: all but its Quick NPCs, and its archived
    NPCs unless `archived` asks for them too (horatio.npc_archive)."""
    return and_(Character.quick_npc.is_(False), npc_archive.shown(archived))


def mark(npc: Character, scene: Scene) -> None:
    npc.quick_npc = True
    npc.quick_scene_id = scene.id


def keep(db: Session, user: User, npc: Character) -> None:
    """Make a Quick NPC one of the troupe's NPCs, in its lists from now on."""
    npc.quick_npc = False
    npc.quick_scene_id = None
    audit.record(db, user, "npc.kept", troupe_id=npc.owner_troupe_id, character_id=npc.id)


def scenes_removing(db: Session, user: User, scenes: Collection[Scene]) -> None:
    """Before these scenes are removed: each Quick NPC that goes with one of them goes
    on with another scene it is pinned in, or is retired if there is none."""
    ids = [s.id for s in scenes]
    if not ids:
        return
    from horatio import leaving  # its imports reach modules that ask for `listed`

    names = {s.id: s.name for s in scenes}
    for npc in db.scalars(
        select(Character)
        .where(Character.quick_npc.is_(True), Character.quick_scene_id.in_(ids))
        .order_by(Character.name, Character.id)
    ):
        removed = names[npc.quick_scene_id] if npc.quick_scene_id else ""
        other = db.scalar(
            select(Scene.id)
            .join(SceneCharacter, SceneCharacter.scene_id == Scene.id)
            .where(SceneCharacter.character_id == npc.id, Scene.id.not_in(ids))
            .order_by(Scene.last_used_at.desc(), Scene.id.desc())
            .limit(1)
        )
        if other is not None:
            npc.quick_scene_id = other
        else:
            npc.quick_scene_id = None
            if npc.status == "active":
                leaving.retire(
                    db, user, npc, None, f"Its scene, {removed}, was removed.", listed=False
                )
    db.flush()


def of_troupe(db: Session, troupe_id: uuid.UUID) -> list[Character]:
    """The troupe's Quick NPCs, those still in play first, then by name."""
    return list(
        db.scalars(
            select(Character)
            .where(
                Character.kind == "npc",
                Character.owner_troupe_id == troupe_id,
                Character.quick_npc.is_(True),
            )
            .order_by(Character.status, Character.name, Character.id)
        )
    )
