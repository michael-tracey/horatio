"""Who plays a character's downtime (#1361): fills in its form, is reminded of it and
hears when its results come.

A player character's is its player's. A sheeted NPC takes part in a cycle while it is
assigned to someone (horatio.npc_assignments): the person or people it is assigned to
play its downtime, its whole form, as a player plays their own. Its `player_id` is the
staff member who made it, who is never told as its player. One assigned to no one when
its cycle is under way (the assignment ended) keeps what it submitted, and no one is
reminded or told.
"""

import uuid
from collections.abc import Sequence

from sqlalchemy import ColumnElement, and_, exists, or_, select
from sqlalchemy.orm import Session

from horatio.models import Character, CycleParticipant, NpcAssignment, User
from horatio.permissions import plays_npc


def assigned() -> ColumnElement[bool]:
    """The characters assigned to someone, NPCs only (horatio.npc_assignments)."""
    return exists().where(NpcAssignment.character_id == Character.id)


def taking_part() -> ColumnElement[bool]:
    """The characters a downtime cycle takes, of those whose home troupe runs it: player
    characters, and sheeted NPCs while they are assigned to someone. A Stock NPC has no
    sheet to take actions from."""
    return or_(
        Character.kind == "pc",
        and_(Character.kind == "npc", Character.npc_form == "sheeted", assigned()),
    )


def takes_part(db: Session, character: Character) -> bool:
    """`taking_part`, for one character."""
    if character.kind == "pc":
        return True
    return character.npc_form == "sheeted" and bool(players_of(db, [character])[character.id])


def players_of(db: Session, characters: Sequence[Character]) -> dict[uuid.UUID, list[User]]:
    """For each character, who plays its downtime: a PC's player; an NPC's the people it
    is assigned to now, by name, or none."""
    found: dict[uuid.UUID, list[User]] = {c.id: [] for c in characters}
    pcs = {c.player_id for c in characters if c.kind == "pc"}
    users = {u.id: u for u in db.scalars(select(User).where(User.id.in_(pcs)))} if pcs else {}
    for c in characters:
        if c.kind == "pc":
            found[c.id].append(users[c.player_id])
    npcs = {c.id: c for c in characters if c.kind == "npc"}
    if npcs:
        rows = db.execute(
            select(NpcAssignment.character_id, User)
            .join(User, NpcAssignment.user_id == User.id)
            .where(NpcAssignment.character_id.in_(list(npcs)))
            .order_by(User.display_name, User.handle)
        )
        for character_id, user in rows:
            # As the access check does: one who stopped being what it was assigned to
            # them as is passed over, though the assignment ends with that anyway.
            if plays_npc(db, user, npcs[character_id]):
                found[character_id].append(user)
    return found


def played_by(
    db: Session, cycle_id: uuid.UUID, character_id: uuid.UUID | None = None
) -> dict[uuid.UUID, User]:
    """Who played the downtimes of a cycle whose characters have since become NPCs
    (horatio.npc_moves), by character id: their player then. With `character_id`, only
    that one's."""
    query = (
        select(CycleParticipant.character_id, User)
        .join(User, CycleParticipant.played_by_id == User.id)
        .where(CycleParticipant.cycle_id == cycle_id)
    )
    if character_id is not None:
        query = query.where(CycleParticipant.character_id == character_id)
    return {found: user for found, user in db.execute(query)}


def player_ids(db: Session, character: Character) -> list[uuid.UUID]:
    """`players_of`, for one character, as ids: whom to tell about its downtime."""
    return [u.id for u in players_of(db, [character])[character.id]]
