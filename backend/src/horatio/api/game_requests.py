"""Asking the storytellers at a game (#1371, horatio.game_requests): the player's side
on the Play View, and the staff's list of requests under Game night."""

import uuid
from datetime import datetime
from typing import Literal, Self

from fastapi import HTTPException, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import game_requests
from horatio.api.routing import APIRouter
from horatio.api.troupe_profiles import ProfilePerson, someone
from horatio.auth.deps import CurrentUser, DbSession
from horatio.game_requests import Kind
from horatio.models import Character, GameRequest, ScheduledGame, Troupe, User
from horatio.permissions import (
    Role,
    TroupeAction,
    may,
    require_troupe_action,
    troupe_role,
)

router = APIRouter(tags=["requests"])

Status = Literal["waiting", "claimed", "answered", "closed", "withdrawn", "unanswered"]


class RequestOut(BaseModel):
    id: uuid.UUID
    game_id: uuid.UUID
    character_id: uuid.UUID
    character_name: str
    # Who asked: the character's player.
    asked_by: ProfilePerson
    asked_at: datetime
    kind: Kind
    text: str
    # A Contacts or Allies ask: what it asked through ("Contacts: Finance").
    trait_label: str
    # Its use came back when it was withdrawn unclaimed.
    use_returned: bool
    # waiting, claimed, answered, closed (with no answer), withdrawn, or unanswered:
    # still open when its game ended.
    status: Status
    claimed_by: ProfilePerson | None
    # The lead who handed it on, when it was.
    handed_by: ProfilePerson | None
    answer: str
    closed_at: datetime | None


class AskOptionOut(BaseModel):
    key: str
    label: str
    kind: Kind
    left: int


class RequestGameOut(BaseModel):
    id: uuid.UUID
    troupe_id: uuid.UUID
    troupe_name: str
    starts_at: datetime
    ends_at: datetime


class AskState(BaseModel):
    """What the Play View shows of asking the storytellers. `on` is false, with nothing
    else, while none of the character's troupes takes requests at its games."""

    on: bool
    # The game the character is checked in to now, if its troupe takes requests;
    # None while it isn't checked in to one.
    game: RequestGameOut | None = None
    # Its Contacts and Allies, with the uses left this game.
    options: list[AskOptionOut] = []
    # Its requests at the game, oldest first.
    requests: list[RequestOut] = []


class AskIn(BaseModel):
    kind: Kind
    text: str = Field(default="", max_length=500)
    # A Contacts or Allies ask: which of them, by its Play View key.
    trait_key: str = Field(default="", max_length=200)

    @model_validator(mode="after")
    def says_what(self) -> Self:
        if self.kind in game_requests.SPENDS and not self.trait_key:
            raise ValueError(f"Choose which {game_requests.SPENDS[self.kind]} you're asking.")
        return self


class StaffPersonOut(BaseModel):
    person: ProfilePerson
    role: Role


class GameRequestsOut(BaseModel):
    game: RequestGameOut
    over: bool
    requests: list[RequestOut]


class RequestsBoard(BaseModel):
    """The troupe's latest games with requests, newest first."""

    games: list[GameRequestsOut]
    # Whether the caller can hand a request on, and to whom.
    can_hand_on: bool
    staff: list[StaffPersonOut]
    # Whether the caller runs the troupe: they close a request someone else claimed,
    # and look a Contacts ask up in the influence log.
    running: bool
    # The caller, to tell the requests they have claimed.
    me: uuid.UUID


class HandIn(BaseModel):
    to: uuid.UUID


class CloseIn(BaseModel):
    answer: str = Field(default="", max_length=2000)


def request_game_out(troupe: Troupe, game: ScheduledGame) -> RequestGameOut:
    return RequestGameOut(
        id=game.id,
        troupe_id=troupe.id,
        troupe_name=troupe.name,
        starts_at=game.starts_at,
        ends_at=game.ends_at,
    )


def requests_out(
    db: Session, requests: list[GameRequest], games: dict[uuid.UUID, ScheduledGame]
) -> list[RequestOut]:
    people = game_requests.users(db, requests)
    ids = {r.character_id for r in requests}
    names = (
        {c.id: c.name for c in db.scalars(select(Character).where(Character.id.in_(ids)))}
        if ids
        else {}
    )

    def person(user_id: uuid.UUID | None) -> ProfilePerson | None:
        return someone(people[user_id]) if user_id is not None and user_id in people else None

    return [
        RequestOut(
            id=r.id,
            game_id=r.game_id,
            character_id=r.character_id,
            character_name=names.get(r.character_id, ""),
            asked_by=someone(people[r.asked_by_id]),
            asked_at=r.created_at,
            kind=r.kind,  # type: ignore[arg-type]  # checked by the database
            text=r.text,
            trait_label=r.trait_label,
            use_returned=r.use_returned,
            status=game_requests.shown_status(r, games[r.game_id]),  # type: ignore[arg-type]
            claimed_by=person(r.claimed_by_id),
            handed_by=person(r.handed_by_id),
            answer=r.answer,
            closed_at=r.closed_at,
        )
        for r in requests
    ]


def own_character(db: Session, user: User, character_id: uuid.UUID) -> Character:
    """The caller's own active player character: only its player asks for it."""
    character = db.get(Character, character_id)
    if (
        character is None
        or character.kind != "pc"
        or character.player_id != user.id
        or character.status != "active"
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character.")
    return character


def ask_state(db: Session, character: Character) -> AskState:
    found = game_requests.game_now(db, character)
    if found is None or not game_requests.is_on(found[0]):
        return AskState(on=game_requests.any_troupe_on(db, character))
    troupe, game = found
    return AskState(
        on=True,
        game=request_game_out(troupe, game),
        options=[
            AskOptionOut(key=o.key, label=o.label, kind=o.kind, left=o.left)  # type: ignore[arg-type]
            for o in game_requests.options(db, character)
        ],
        requests=requests_out(db, game_requests.mine(db, character, game), {game.id: game}),
    )


@router.get("/characters/{character_id}/requests")
def read_asks(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> AskState:
    """What the character's player can ask the storytellers now, and what they asked."""
    return ask_state(db, own_character(db, user, character_id))


@router.post("/characters/{character_id}/requests", status_code=status.HTTP_201_CREATED)
def ask(character_id: uuid.UUID, body: AskIn, db: DbSession, user: CurrentUser) -> AskState:
    """Ask the storytellers at the game the character is checked in to."""
    character = own_character(db, user, character_id)
    game_requests.ask(db, user, character, body.kind, body.text, body.trait_key)
    db.commit()
    return ask_state(db, character)


@router.post("/requests/{request_id}/withdraw")
def withdraw(request_id: uuid.UUID, db: DbSession, user: CurrentUser) -> AskState:
    """Its player takes a request back."""
    request = db.get(GameRequest, request_id)
    if request is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such request.")
    character = own_character(db, user, request.character_id)
    game_requests.refuse_off(db.get_one(Troupe, request.troupe_id))
    game_requests.withdraw(db, user, request)
    db.commit()
    return ask_state(db, character)


def board_out(db: Session, user: User, troupe: Troupe) -> RequestsBoard:
    found = game_requests.board(db, troupe)
    games = {g.id: g for g, _ in found}
    can_hand_on = may(user, troupe_role(db, user, troupe), TroupeAction.HAND_ON_REQUESTS, troupe)
    return RequestsBoard(
        games=[
            GameRequestsOut(
                game=request_game_out(troupe, g),
                over=game_requests.is_over(g),
                requests=requests_out(db, rs, games),
            )
            for g, rs in found
        ],
        can_hand_on=can_hand_on,
        staff=[
            StaffPersonOut(person=someone(u), role=r) for u, r in game_requests.staff_of(db, troupe)
        ]
        if can_hand_on
        else [],
        running=may(user, troupe_role(db, user, troupe), TroupeAction.RUN_CHECKIN, troupe),
        me=user.id,
    )


@router.get("/troupes/{troupe_id}/requests")
def read_board(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> RequestsBoard:
    """What players asked at the troupe's latest games, for its staff."""
    troupe = db.get(Troupe, troupe_id)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    require_troupe_action(db, user, troupe, TroupeAction.ANSWER_REQUESTS)
    game_requests.refuse_off(troupe)
    return board_out(db, user, troupe)


@router.post("/requests/{request_id}/claim")
def claim(request_id: uuid.UUID, db: DbSession, user: CurrentUser) -> RequestsBoard:
    troupe, request = game_requests.staff_request(db, user, request_id)
    game_requests.claim(db, user, request)
    db.commit()
    return board_out(db, user, troupe)


@router.post("/requests/{request_id}/hand")
def hand_on(request_id: uuid.UUID, body: HandIn, db: DbSession, user: CurrentUser) -> RequestsBoard:
    troupe, request = game_requests.staff_request(db, user, request_id)
    game_requests.hand_on(db, user, troupe, request, body.to)
    db.commit()
    return board_out(db, user, troupe)


@router.post("/requests/{request_id}/close")
def close(request_id: uuid.UUID, body: CloseIn, db: DbSession, user: CurrentUser) -> RequestsBoard:
    troupe, request = game_requests.staff_request(db, user, request_id)
    game_requests.close(db, user, troupe, request, body.answer)
    db.commit()
    return board_out(db, user, troupe)
