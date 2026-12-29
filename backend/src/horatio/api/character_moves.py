"""The custodian moves a character from one player to another (horatio.character_moves),
or to its home troupe as an NPC (horatio.npc_moves): first a preview of what will happen,
then the move itself, with a reason."""

import uuid

from fastapi import HTTPException, status
from pydantic import BaseModel

from horatio import character_moves, npc_moves
from horatio.api.players import Someone
from horatio.api.routing import APIRouter
from horatio.api.troupes import existing_user
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Character, Troupe, User
from horatio.permissions import Role, require_custodian

router = APIRouter(prefix="/characters/{character_id}", tags=["custodian"])


class MoveTroupe(BaseModel):
    id: uuid.UUID
    name: str


class OpenRequest(BaseModel):
    # What it asks, as the troupe's staff see it in their bell.
    summary: str
    troupe: MoveTroupe


class StaffRole(BaseModel):
    troupe: MoveTroupe
    role: Role


class MovePreview(BaseModel):
    character_id: uuid.UUID
    character_name: str
    retired: bool
    from_player: Someone
    to_player: Someone
    home_troupe: MoveTroupe | None
    visiting: list[MoveTroupe]
    # Its requests still waiting, which stay open for the new player.
    open_requests: list[OpenRequest]
    # The new player's roles on the staff of the character's troupes.
    staff_roles: list[StaffRole]
    # Why it can't be moved now, if it can't.
    refusal: str | None


class MoveIn(BaseModel):
    # The new player's handle.
    handle: str
    reason: str


def custodians_character(db: DbSession, user: User, character_id: uuid.UUID) -> Character:
    require_custodian(user)
    character = db.get(Character, character_id)
    if character is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character.")
    return character


def someone(user: User) -> Someone:
    return Someone(id=user.id, handle=user.handle, display_name=user.display_name)


def troupe_out(troupe: Troupe) -> MoveTroupe:
    return MoveTroupe(id=troupe.id, name=troupe.name)


@router.get("/move")
def preview_move(
    character_id: uuid.UUID, handle: str, db: DbSession, user: CurrentUser
) -> MovePreview:
    """What moving the character to whoever has `handle` would do, for the custodian
    to confirm."""
    character = custodians_character(db, user, character_id)
    found = character_moves.preview(db, character, existing_user(db, handle))
    return MovePreview(
        character_id=character.id,
        character_name=character.name,
        retired=character.status == "retired",
        from_player=someone(found.from_player),
        to_player=someone(found.to_player),
        home_troupe=troupe_out(found.home) if found.home else None,
        visiting=[troupe_out(t) for t in found.visiting],
        open_requests=[
            OpenRequest(summary=summary, troupe=troupe_out(t)) for summary, t in found.open_requests
        ],
        staff_roles=[StaffRole(troupe=troupe_out(t), role=role) for t, role in found.staff_roles],
        refusal=found.refusal,
    )


@router.post("/move", status_code=status.HTTP_204_NO_CONTENT)
def move_character(character_id: uuid.UUID, body: MoveIn, db: DbSession, user: CurrentUser) -> None:
    """Give the character to whoever has the handle. Only the custodian can, and
    only with a reason."""
    character = custodians_character(db, user, character_id)
    character_moves.move(db, user, character, existing_user(db, body.handle), body.reason)
    db.commit()


class EndingVisit(BaseModel):
    troupe: MoveTroupe
    # The titles it holds there, which it gives up.
    titles: list[str]


class MoveDowntime(BaseModel):
    # The cycle's name, and whether the character's downtime was sent.
    cycle: str
    sent: bool


class NpcMovePreview(BaseModel):
    character_id: uuid.UUID
    character_name: str
    retired: bool
    from_player: Someone
    # The home troupe it goes to; none, and it can't be moved.
    home_troupe: MoveTroupe | None
    visits: list[EndingVisit]
    # What its player asked for or hadn't sent, which is withdrawn, in words.
    withdrawn: list[str]
    downtimes: list[MoveDowntime]
    # How many private conversations it stays in, its player let out.
    conversations: int
    free_changes_open: bool
    # Why it can't be moved now, if it can't.
    refusal: str | None


class NpcMoveIn(BaseModel):
    reason: str


@router.get("/move-to-troupe")
def preview_move_to_troupe(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> NpcMovePreview:
    """What making the character an NPC of its home troupe would do, for the custodian to
    confirm."""
    found = npc_moves.preview(db, custodians_character(db, user, character_id))
    return NpcMovePreview(
        character_id=found.character.id,
        character_name=found.character.name,
        retired=found.character.status == "retired",
        from_player=someone(found.from_player),
        home_troupe=troupe_out(found.home) if found.home else None,
        visits=[EndingVisit(troupe=troupe_out(t), titles=held) for t, held in found.visits],
        withdrawn=found.withdrawn,
        downtimes=[MoveDowntime(cycle=d.cycle, sent=d.sent) for d in found.downtimes],
        conversations=found.conversations,
        free_changes_open=found.free_changes_open,
        refusal=found.refusal,
    )


@router.post("/move-to-troupe", status_code=status.HTTP_204_NO_CONTENT)
def move_to_troupe(
    character_id: uuid.UUID, body: NpcMoveIn, db: DbSession, user: CurrentUser
) -> None:
    """Make the character an NPC of its home troupe, with everything it has: its player
    keeps nothing. Only the custodian can, and only with a reason."""
    npc_moves.move(db, user, custodians_character(db, user, character_id), body.reason)
    db.commit()
