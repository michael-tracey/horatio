"""Asking the storytellers at a game (#1371): a troupe that switches it on
(`Troupe.at_game_requests`, off by default) lets its players ask from the Play View, in
place of the book's Storyteller attention request form (MET: VtM core, p. 331).

A player whose character is checked in to one of the troupe's games, while it lasts,
asks for a scene, a rules question, a Contacts or Allies use, or something else, with a
line of their own. A Contacts ask names the Contacts it asks (one piece of information
about a plot or an influence action, once a game per dot, p. 99), and an Allies ask the
group it calls on (once a game per dot, p. 98): either spends one of those uses on the
Play View, as tapping it there does.

Staff at the game, narrators too, see the troupe's requests oldest first. One of them
claims a request, so the others see it is taken, and closes it with an answer or
without one; the lead can hand one to another member of staff. The player sees where
their request stands, and its answer, which goes in the character's log for the next
downtime. A request is withdrawn by its player; a Contacts or Allies use comes back if
no one had claimed it. A request still open when its game ends reads as unanswered,
and can no longer change; staff can still read it.

With the setting off, nothing of it is offered and every change is refused.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, play, sheets
from horatio.models import (
    Character,
    GameAttendance,
    GameRequest,
    ScheduledGame,
    Troupe,
    TroupeMembership,
    TroupeStaff,
    User,
)
from horatio.permissions import Role, TroupeAction, may, require_troupe_action, troupe_role
from horatio.sheets import conflict, unprocessable

Kind = Literal["scene", "rules", "contacts", "allies", "other"]
# The backgrounds an ask spends a use of, by kind.
SPENDS: dict[str, str] = {"contacts": "Contacts", "allies": "Allies"}
KIND_TEXT: dict[str, str] = {
    "scene": "a scene",
    "rules": "a rules question",
    "contacts": "Contacts",
    "allies": "Allies",
    "other": "something else",
}
OPEN = ("waiting", "claimed")
SETTING_TEXT = {True: "on", False: "off"}


def now() -> datetime:
    return datetime.now(UTC)


def is_on(troupe: Troupe | None) -> bool:
    return troupe is not None and troupe.at_game_requests


def refuse_off(troupe: Troupe) -> None:
    if not is_on(troupe):
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "This troupe doesn't take requests at its games."
        )


def set_on(db: Session, user: User, troupe: Troupe, on: bool) -> None:
    """Switch it on or off. Requests already made are kept, and show again if it comes back."""
    if troupe.at_game_requests == on:
        return
    troupe.at_game_requests = on
    audit.record(db, user, "house.at_game_requests", troupe_id=troupe.id, setting=SETTING_TEXT[on])


def game_now(db: Session, character: Character) -> tuple[Troupe, ScheduledGame] | None:
    """The game the character is checked in to now, and its troupe: one it attended
    (not an absentee game) that hasn't ended. The latest, if somehow there are two."""
    found = db.execute(
        select(Troupe, ScheduledGame)
        .join(ScheduledGame, ScheduledGame.troupe_id == Troupe.id)
        .join(GameAttendance, GameAttendance.game_id == ScheduledGame.id)
        .where(
            GameAttendance.character_id == character.id,
            GameAttendance.kind == "attended",
            ScheduledGame.ends_at > now(),
        )
        .order_by(ScheduledGame.starts_at.desc())
        .limit(1)
    ).first()
    return (found[0], found[1]) if found else None


def any_troupe_on(db: Session, character: Character) -> bool:
    """Whether a troupe the character is in now takes requests at its games."""
    return (
        db.scalar(
            select(Troupe.id)
            .join(TroupeMembership, TroupeMembership.troupe_id == Troupe.id)
            .where(
                TroupeMembership.character_id == character.id,
                TroupeMembership.left_at.is_(None),
                Troupe.at_game_requests.is_(True),
                Troupe.archived_at.is_(None),
            )
            .limit(1)
        )
        is not None
    )


def is_over(game: ScheduledGame) -> bool:
    return game.ends_at <= now()


def shown_status(request: GameRequest, game: ScheduledGame) -> str:
    """Its status as read: one still open when its game ended is unanswered."""
    if request.status in OPEN and is_over(game):
        return "unanswered"
    return request.status


@dataclass(frozen=True)
class Option:
    """A Contacts or Allies the character can ask through: its Play View counter, its
    name as the sheet has it, and the uses left this game."""

    key: str
    label: str
    kind: str
    left: int


def options(db: Session, character: Character) -> list[Option]:
    """The character's Contacts and Allies, each with the uses its Play View has left."""
    game = play.current_game(db, character)
    limits = play.limits(db, character, game)
    uses: dict[str, int] = (game.state or {}).get("uses", {}) if game is not None else {}
    found: list[Option] = []
    for kind, name in SPENDS.items():
        for e in limits.expendables:
            if e.name == name and e.group != "Counters":
                found.append(Option(e.key, e.label, kind, max(0, uses.get(e.key, e.uses))))
    return found


def mine(db: Session, character: Character, game: ScheduledGame) -> list[GameRequest]:
    """The character's requests at the game, oldest first."""
    return list(
        db.scalars(
            select(GameRequest)
            .where(GameRequest.character_id == character.id, GameRequest.game_id == game.id)
            .order_by(GameRequest.created_at, GameRequest.id)
        )
    )


def spend_use(db: Session, character: Character, actor: User, request: GameRequest) -> None:
    """Spend one use of the Contacts or Allies asked through, on the Play View."""
    locked = sheets.lock_character(db, character.id)
    tap = uuid.uuid4()
    play.record(
        db,
        locked,
        actor,
        [
            play.Tap(
                id=tap,
                happened_at=now(),
                kind="change",
                tracker=request.trait_key,
                amount=-1,
                note=f"Asked the storytellers: {request.text}"[:300],
            )
        ],
    )
    request.tap_id = tap


def give_use_back(db: Session, actor: User, request: GameRequest) -> None:
    """Undo the use the request spent, if the game it was spent in is still on."""
    if request.tap_id is None:
        return
    character = sheets.lock_character(db, request.character_id)
    if play.current_game(db, character) is None:
        return
    undo = play.Tap(id=uuid.uuid4(), happened_at=now(), kind="undo", undoes=request.tap_id)
    play.record(db, character, actor, [undo])
    request.use_returned = True


def ask(
    db: Session, user: User, character: Character, kind: Kind, text: str, trait_key: str
) -> GameRequest:
    """The character's player asks the storytellers at the game it is checked in to."""
    found = game_now(db, character)
    if found is None:
        if not any_troupe_on(db, character):
            raise HTTPException(
                status.HTTP_404_NOT_FOUND, "Its troupe doesn't take requests at its games."
            )
        raise conflict("Check in to the game to ask the storytellers.")
    troupe, game = found
    refuse_off(troupe)
    text = text.strip()
    label = ""
    if kind in SPENDS:
        option = next(
            (o for o in options(db, character) if o.key == trait_key and o.kind == kind), None
        )
        if option is None:
            raise conflict(f"Choose one of {character.name}'s {SPENDS[kind]}.")
        if option.left < 1:
            raise conflict(f"{option.label} has no uses left this game.")
        label = option.label
    elif not text:
        raise unprocessable("Say what you're asking.")
    request = GameRequest(
        troupe_id=troupe.id,
        game_id=game.id,
        character_id=character.id,
        asked_by_id=user.id,
        kind=kind,
        text=text,
        trait_key=trait_key if kind in SPENDS else "",
        trait_label=label,
    )
    db.add(request)
    db.flush()
    if kind in SPENDS:
        spend_use(db, character, user, request)
    db.flush()
    return request


def request_game(db: Session, request: GameRequest) -> ScheduledGame:
    return db.get_one(ScheduledGame, request.game_id)


def still_open(db: Session, request: GameRequest) -> ScheduledGame:
    """Refuse a change to a request that is closed, or whose game is over."""
    game = request_game(db, request)
    if request.status not in OPEN:
        raise conflict("That request is closed already.")
    if is_over(game):
        raise conflict("That game is over: its open requests went unanswered.")
    return game


def withdraw(db: Session, user: User, request: GameRequest) -> None:
    """Its player takes it back. A Contacts or Allies use comes back if no one had
    claimed the request yet."""
    still_open(db, request)
    if request.status == "waiting":
        give_use_back(db, user, request)
    request.status = "withdrawn"
    request.closed_by_id = user.id
    request.closed_at = now()
    db.flush()


def staff_request(db: Session, user: User, request_id: uuid.UUID) -> tuple[Troupe, GameRequest]:
    """A request staff may answer: of a troupe that has it on, where they're on staff."""
    request = db.get(GameRequest, request_id)
    if request is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such request.")
    troupe = db.get_one(Troupe, request.troupe_id)
    require_troupe_action(db, user, troupe, TroupeAction.ANSWER_REQUESTS)
    refuse_off(troupe)
    return troupe, request


def claim(db: Session, user: User, request: GameRequest) -> None:
    """Take it on, so the others see it is taken."""
    still_open(db, request)
    if request.claimed_by_id is not None and request.claimed_by_id != user.id:
        raise conflict("Someone else has claimed that request.")
    request.status = "claimed"
    request.claimed_by_id = user.id
    request.claimed_at = now()
    request.handed_by_id = None
    db.flush()


def staff_of(db: Session, troupe: Troupe) -> list[tuple[User, Role]]:
    """Everyone on the troupe's staff, the lead first, then by role and name."""
    order = list(Role)
    people: list[tuple[User, Role]] = []
    if troupe.lead_user_id is not None:
        lead = db.get(User, troupe.lead_user_id)
        if lead is not None:
            people.append((lead, Role.LEAD_STORYTELLER))
    rows = db.execute(
        select(User, TroupeStaff.role)
        .join(TroupeStaff, TroupeStaff.user_id == User.id)
        .where(TroupeStaff.troupe_id == troupe.id)
    )
    rest = [(u, Role(r)) for u, r in rows if u.id != troupe.lead_user_id]
    rest.sort(key=lambda p: (order.index(p[1]), p[0].display_name.lower()))
    return people + rest


def hand_on(db: Session, user: User, troupe: Troupe, request: GameRequest, to: uuid.UUID) -> User:
    """The lead hands it to a member of staff, who has it claimed."""
    require_troupe_action(db, user, troupe, TroupeAction.HAND_ON_REQUESTS)
    still_open(db, request)
    person = next((u for u, _ in staff_of(db, troupe) if u.id == to), None)
    if person is None:
        raise unprocessable("Hand it to someone on the troupe's staff.")
    request.status = "claimed"
    request.claimed_by_id = person.id
    request.claimed_at = now()
    request.handed_by_id = user.id
    db.flush()
    return person


def may_close(db: Session, user: User, troupe: Troupe, request: GameRequest) -> bool:
    """Whoever claimed it, or anyone running the troupe; anyone at all while unclaimed."""
    if request.claimed_by_id in (None, user.id):
        return True
    return may(user, troupe_role(db, user, troupe), TroupeAction.RUN_CHECKIN, troupe)


def close(db: Session, user: User, troupe: Troupe, request: GameRequest, answer: str) -> None:
    """Close it, with the answer if there is one, into the character's log."""
    still_open(db, request)
    if not may_close(db, user, troupe, request):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Someone else has claimed that request.")
    answer = answer.strip()
    if request.claimed_by_id is None:
        request.claimed_by_id = user.id
        request.claimed_at = now()
    request.status = "answered" if answer else "closed"
    request.answer = answer
    request.closed_by_id = user.id
    request.closed_at = now()
    character = db.get_one(Character, request.character_id)
    audit.record(
        db,
        user,
        "play.request_answered" if answer else "play.request_closed",
        troupe_id=troupe.id,
        character_id=character.id,
        what=what_asked(request),
        question=request.text or "(no words)",
        answer=answer,
    )
    db.flush()


def what_asked(request: GameRequest) -> str:
    return request.trait_label or KIND_TEXT[request.kind]


def board(
    db: Session, troupe: Troupe, games: int = 3
) -> list[tuple[ScheduledGame, list[GameRequest]]]:
    """The troupe's latest games with requests, newest first, each with its requests
    oldest first: those still open first."""
    recent = list(
        db.scalars(
            select(ScheduledGame)
            .where(
                ScheduledGame.troupe_id == troupe.id,
                ScheduledGame.id.in_(
                    select(GameRequest.game_id).where(GameRequest.troupe_id == troupe.id)
                ),
            )
            .order_by(ScheduledGame.starts_at.desc())
            .limit(games)
        )
    )
    found: dict[uuid.UUID, list[GameRequest]] = {g.id: [] for g in recent}
    for r in db.scalars(
        select(GameRequest)
        .where(GameRequest.game_id.in_(found))
        .order_by(GameRequest.created_at, GameRequest.id)
    ):
        found[r.game_id].append(r)
    return [(g, found[g.id]) for g in recent]


def users(db: Session, requests: Sequence[GameRequest]) -> dict[uuid.UUID, User]:
    ids = {
        i
        for r in requests
        for i in (r.asked_by_id, r.claimed_by_id, r.handed_by_id, r.closed_by_id)
        if i is not None
    }
    return {u.id: u for u in db.scalars(select(User).where(User.id.in_(ids)))} if ids else {}
