"""NPCs assigned to narrators and players to view and play (issue #1341).

A troupe's running staff (the lead, its storytellers and assistant storytellers, and the
custodian) assign any of
its NPCs, of any kind and form, to one of its narrators, or, with a warning, one of
its players. It stays the troupe's NPC: this is not giving it to a player
(horatio.npc_gifts), which makes it theirs for good. An NPC can be assigned to several
people, and a person can hold several.

The person sees its sheet as a player sees their own, without staff's notes, and plays
it on the Play View; they never change, retire or delete it. `permissions.plays_npc`
is the one place that lets them in. A sheeted one also takes part in its troupe's
downtime cycles while it is assigned, played by the person (#1361;
horatio.downtime_players), and one assigned while a cycle is open joins it then.

**When it ends.** An assignment is made to a narrator (`as_role` "narrator") or a
player ("player"), and lasts while they are that: a narrator in the troupe, or a
member of it (`permissions.still_assignable`). Whatever ends that deletes it at once,
in the same transaction: a role removed or changed, the lead appointed over them,
their last active character leaving or retiring, their character moved to someone
else, their account suspended or merged, the troupe archived. So does the NPC being
retired, deleted or given to a player. Getting the role back restores nothing: a
storyteller assigns it again. Each path calls `settle` (or ends the NPC's or the
person's assignments outright), and the access check asks again as a backstop.

Every assignment and every removal, whatever its cause, is written to the NPC's log
and the troupe's (one audit event with both), and the person is told in the bell.
"""

import uuid
from collections.abc import Iterable
from dataclasses import dataclass

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, suspensions
from horatio.models import Character, NpcAssignment, Troupe, TroupeMembership, TroupeStaff, User
from horatio.notifications import notify
from horatio.permissions import (
    AS_NARRATOR,
    AS_PLAYER,
    Role,
    still_assignable,
    troupe_role,
)

# Why an assignment ended, as the log's `kind` and the person's message say it.
TAKEN_BACK = "taken_back"
WHY: dict[str, str] = {
    TAKEN_BACK: "a storyteller took it back",
    "role": "you are no longer a narrator there",
    "member": "you are no longer a member of the troupe",
    "suspended": "your account is suspended",
    "merged": "your account was merged into another",
    "retired": "it was retired",
    "deleted": "it was deleted",
    "given": "it was given to a player",
    "archived": "the troupe was archived",
}


@dataclass(frozen=True)
class Assignable:
    """Those of a troupe's people an NPC can be assigned to: its narrators, then its
    players (with an active character in it, home or visiting, and no staff role)."""

    narrators: list[User]
    players: list[User]


def assignable(db: Session, troupe: Troupe) -> Assignable:
    """The troupe's narrators and players, each by name, leaving out merged and
    suspended accounts. Running staff see every NPC already, so aren't among them."""
    staffed = {
        user_id: role
        for user_id, role in db.execute(
            select(TroupeStaff.user_id, TroupeStaff.role).where(TroupeStaff.troupe_id == troupe.id)
        )
    }
    playing = set(
        db.scalars(
            select(Character.player_id)
            .join(TroupeMembership, TroupeMembership.character_id == Character.id)
            .where(
                TroupeMembership.troupe_id == troupe.id,
                TroupeMembership.left_at.is_(None),
                Character.kind == "pc",
                Character.status == "active",
            )
        )
    )
    narrator_ids = {u for u, role in staffed.items() if role == Role.NARRATOR.value}
    player_ids = playing - set(staffed) - {troupe.lead_user_id}
    wanted = narrator_ids | player_ids
    suspended = suspensions.suspended_ids(db, wanted)
    people = [
        u
        for u in db.scalars(select(User).where(User.id.in_(wanted), User.merged_into_id.is_(None)))
        if u.id not in suspended
    ]
    people.sort(key=lambda u: (u.display_name.lower(), u.handle))
    return Assignable(
        narrators=[u for u in people if u.id in narrator_ids],
        players=[u for u in people if u.id in player_ids],
    )


def as_role_of(db: Session, troupe: Troupe, person: User) -> str | None:
    """What an NPC of the troupe would be assigned to `person` as: a narrator, a player,
    or None for someone it can't be (running staff, who see it anyway, or an outsider)."""
    found = assignable(db, troupe)
    if any(u.id == person.id for u in found.narrators):
        return AS_NARRATOR
    if any(u.id == person.id for u in found.players):
        return AS_PLAYER
    return None


def troupe_of(db: Session, npc: Character) -> Troupe:
    if npc.kind != "npc" or npc.owner_troupe_id is None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{npc.name} isn't an NPC.")
    return db.get_one(Troupe, npc.owner_troupe_id)


def assign(db: Session, actor: User, npc: Character, person: User) -> NpcAssignment:
    """Assign the NPC to `person`, as `actor`, logged and told. Callers check that
    `actor` may (TroupeAction.ASSIGN_NPCS)."""
    troupe = troupe_of(db, npc)
    if troupe.archived_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{troupe.name} is archived.")
    if npc.status == "retired":
        raise HTTPException(status.HTTP_409_CONFLICT, f"{npc.name} is retired.")
    if npc.archived_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{npc.name} is archived.")
    if troupe_role(db, person, troupe) in (
        Role.LEAD_STORYTELLER,
        Role.STORYTELLER,
        Role.ASSISTANT_STORYTELLER,
    ):
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"@{person.handle} already sees every NPC here."
        )
    as_role = as_role_of(db, troupe, person)
    if as_role is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"@{person.handle} isn't a narrator or a player in {troupe.name}.",
        )
    held = db.scalar(
        select(NpcAssignment).where(
            NpcAssignment.character_id == npc.id, NpcAssignment.user_id == person.id
        )
    )
    if held is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"{npc.name} is already assigned to @{person.handle}."
        )
    row = NpcAssignment(
        troupe_id=troupe.id,
        character_id=npc.id,
        user_id=person.id,
        as_role=as_role,
        assigned_by_id=actor.id,
    )
    db.add(row)
    db.flush()
    audit.record(
        db,
        actor,
        "npc.assigned",
        troupe_id=troupe.id,
        character_id=npc.id,
        kind=as_role,
        handle=person.handle,
        member=person.display_name,
    )
    notify(
        db,
        [person.id],
        "npc.assigned",
        f"{actor.display_name} assigned you {npc.name} in {troupe.name}, to view and play.",
        f"/characters/{npc.id}",
        troupe_id=troupe.id,
        character_id=npc.id,
    )
    # With a cycle open, a sheeted one joins it, to play its downtime (#1361).
    from horatio import downtimes  # imports horatio.notifications

    downtimes.join_on_assignment(db, actor, npc)
    # Its private conversations on Discord let them in (#1465).
    from horatio import conversations

    conversations.changed(db, npc)
    return row


def end(
    db: Session,
    actor: User | None,
    row: NpcAssignment,
    why: str,
    *,
    tell: uuid.UUID | None = None,
) -> None:
    """Delete the assignment, for `why` (a key of `WHY`), in the NPC's and the troupe's
    logs, and tell the person who loses it (or `tell`, the account a merged one went
    into)."""
    npc = db.get_one(Character, row.character_id)
    troupe = db.get_one(Troupe, row.troupe_id)
    person = db.get_one(User, row.user_id)
    db.delete(row)
    db.flush()
    # Its private conversations on Discord let them out (#1465).
    from horatio import conversations

    conversations.changed(db, npc)
    audit.record(
        db,
        actor,
        "npc.unassigned",
        troupe_id=troupe.id,
        character_id=npc.id,
        kind=why,
        handle=person.handle,
        member=person.display_name,
    )
    if why == TAKEN_BACK and actor is not None:
        summary = (
            f"{actor.display_name} took back {npc.name} in {troupe.name}. You can no longer"
            " see or play it."
        )
    else:
        summary = (
            f"{npc.name} in {troupe.name} is no longer assigned to you, as {WHY[why]}. You"
            " can no longer see or play it."
        )
    notify(db, [tell or person.id], "npc.unassigned", summary, "/characters", troupe_id=troupe.id)


def rows(
    db: Session,
    *,
    troupe_id: uuid.UUID | None = None,
    character_id: uuid.UUID | None = None,
    user_ids: Iterable[uuid.UUID] | None = None,
) -> list[NpcAssignment]:
    query = select(NpcAssignment).order_by(NpcAssignment.created_at, NpcAssignment.id)
    if troupe_id is not None:
        query = query.where(NpcAssignment.troupe_id == troupe_id)
    if character_id is not None:
        query = query.where(NpcAssignment.character_id == character_id)
    if user_ids is not None:
        query = query.where(NpcAssignment.user_id.in_(list(user_ids)))
    return list(db.scalars(query))


def take_back(db: Session, actor: User, troupe: Troupe, ids: Iterable[uuid.UUID]) -> int:
    """A storyteller takes back the troupe's assignments `ids`, one or several at once.
    404 if any isn't the troupe's, so none is taken back."""
    wanted = set(ids)
    found = [r for r in rows(db, troupe_id=troupe.id) if r.id in wanted]
    if len(found) != len(wanted):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such assignment.")
    for row in found:
        end(db, actor, row, TAKEN_BACK)
    return len(found)


def settle(
    db: Session,
    actor: User | None,
    user_ids: Iterable[uuid.UUID],
    troupe_ids: Iterable[uuid.UUID] | None = None,
) -> None:
    """End the assignments of `user_ids` (in `troupe_ids`, or anywhere) whose holders
    are no longer what they were assigned as: called by every change that can end a
    role or a membership, in its transaction, after the change."""
    db.flush()
    wanted = set(troupe_ids) if troupe_ids is not None else None
    for row in rows(db, user_ids=user_ids):
        if wanted is not None and row.troupe_id not in wanted:
            continue
        troupe = db.get_one(Troupe, row.troupe_id)
        person = db.get_one(User, row.user_id)
        if still_assignable(db, person, troupe, row.as_role):
            continue
        if troupe.archived_at is not None:
            why = "archived"
        else:
            why = "role" if row.as_role == AS_NARRATOR else "member"
        end(db, actor, row, why)


def end_for_npc(db: Session, actor: User | None, npc: Character, why: str) -> None:
    """End every assignment of the NPC: retired, deleted or given to a player."""
    for row in rows(db, character_id=npc.id):
        end(db, actor, row, why)


def end_for_person(
    db: Session, actor: User | None, person: User, why: str, *, tell: uuid.UUID | None = None
) -> None:
    """End every assignment `person` holds, anywhere: suspended or merged."""
    for row in rows(db, user_ids=[person.id]):
        end(db, actor, row, why, tell=tell)


def end_in_troupe(db: Session, actor: User | None, troupe: Troupe, why: str) -> None:
    """End every assignment in the troupe: archived."""
    for row in rows(db, troupe_id=troupe.id):
        end(db, actor, row, why)


def character_retired(db: Session, actor: User | None, character: Character) -> None:
    """A retired NPC's assignments end; a retired PC's player may no longer be a member
    of the troupes it was in."""
    if character.kind == "npc":
        end_for_npc(db, actor, character, "retired")
    else:
        settle(db, actor, [character.player_id])


def held_by(db: Session, user: User) -> list[tuple[Character, Troupe]]:
    """The NPCs assigned to `user` that they still hold, by troupe then name: for their
    Characters page (horatio.api.npc_assignments)."""
    found: list[tuple[Character, Troupe]] = []
    for row, npc, troupe in db.execute(
        select(NpcAssignment, Character, Troupe)
        .join(Character, Character.id == NpcAssignment.character_id)
        .join(Troupe, Troupe.id == NpcAssignment.troupe_id)
        .where(NpcAssignment.user_id == user.id, Character.status == "active")
        .order_by(Troupe.name, Character.name)
    ):
        if still_assignable(db, user, troupe, row.as_role):
            found.append((npc, troupe))
    return found


def held_in(db: Session, user: User, troupe: Troupe) -> set[uuid.UUID]:
    """The ids of the troupe's NPCs assigned to `user` that they still hold."""
    found = rows(db, troupe_id=troupe.id, user_ids=[user.id])
    still = {a: still_assignable(db, user, troupe, a) for a in {r.as_role for r in found}}
    return {r.character_id for r in found if still[r.as_role]}
