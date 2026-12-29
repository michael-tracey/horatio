"""Who plays a character's downtime (#1361): fills in its form, is reminded of it and
hears when its results come.

A player character's is its player's. A sheeted NPC takes part in a cycle while it is
assigned to someone (horatio.npc_assignments): the person or people it is assigned to
play its downtime, its whole form, as a player plays their own. Its `player_id` is the
staff member who made it, who is never told as its player. One assigned to no one when
its cycle is under way (the assignment ended) keeps what it submitted, and no one is
reminded or told.

A downtime stays its player's when the character passes to another player
(horatio.character_moves) or becomes an NPC (horatio.npc_moves): `keep_who_played` names
them on it, for staff. Only its name for staff: the character's player now is the one who
opens it.
"""

import uuid
from collections.abc import Sequence

from sqlalchemy import ColumnElement, and_, exists, func, or_, select, update
from sqlalchemy.orm import Session

from horatio.models import (
    AuditEvent,
    Character,
    CycleParticipant,
    DowntimeCycle,
    NpcAssignment,
    Submission,
    User,
)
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
    """Who played the downtimes of a cycle whose characters have since passed to another
    player or become NPCs, by character id: their player then. With `character_id`, only
    that one's."""
    query = (
        select(CycleParticipant.character_id, User)
        .join(User, CycleParticipant.played_by_id == User.id)
        .where(CycleParticipant.cycle_id == cycle_id)
    )
    if character_id is not None:
        query = query.where(CycleParticipant.character_id == character_id)
    return {found: user for found, user in db.execute(query)}


def keep_who_played(db: Session, character: Character, player: User) -> None:
    """Name `player`, whom the character is leaving, on the downtimes they played as it:
    those sent, and those never sent of cycles over, since it became theirs. Call it
    before the move is logged."""
    since = db.scalar(
        select(func.max(AuditEvent.created_at)).where(
            AuditEvent.character_id == character.id,
            AuditEvent.action.in_(("npc.given", "npc.claimed", "character.moved")),
            # Merging their two accounts didn't change who plays it.
            ~AuditEvent.data.has_key("merging"),
        )
    )
    ever_sent = select(Submission.participant_id).where(Submission.status == "submitted")
    sent = ever_sent
    over = select(DowntimeCycle.id).where(DowntimeCycle.status.in_(("closed", "complete")))
    if since is not None:
        # By when each was sent or closed: a cycle can be under way as a character passes
        # from one player to the next.
        sent = ever_sent.where(Submission.submitted_at > since)
        over = over.where(DowntimeCycle.closed_at > since)
    db.execute(
        update(CycleParticipant)
        .where(
            CycleParticipant.character_id == character.id,
            CycleParticipant.played_by_id.is_(None),
            or_(
                CycleParticipant.id.in_(sent),
                and_(CycleParticipant.cycle_id.in_(over), CycleParticipant.id.not_in(ever_sent)),
            ),
        )
        .values(played_by_id=player.id)
    )


def player_ids(db: Session, character: Character) -> list[uuid.UUID]:
    """`players_of`, for one character, as ids: whom to tell about its downtime."""
    return [u.id for u in players_of(db, [character])[character.id]]
