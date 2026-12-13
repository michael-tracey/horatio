"""Awarding a game's XP to a troupe's characters at once (issue #55): everyone gets
a set amount, raised or lowered per character, with one note as the reason. No
character's award takes it past the troupe's XP ceiling (issue #1236), and one well
below it gets catch-up XP too, where the troupe gives it (issue #1235)."""

import uuid

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from horatio import catch_up_xp, sheets, xp_range
from horatio.api.downtimes import staff_troupe
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Character, User
from horatio.permissions import TroupeAction

router = APIRouter(prefix="/troupes/{troupe_id}/xp-awards", tags=["xp awards"])


class AwardableCharacter(BaseModel):
    character_id: uuid.UUID
    character_name: str
    player_name: str
    # The XP it has been given, as the ceiling counts it (horatio.xp_range.given_xp).
    given: int


class AwardsOut(BaseModel):
    # What the set amount starts at: the troupe's usual XP for a session.
    session_xp: int
    characters: list[AwardableCharacter]
    # The troupe's XP ceiling now, before any game XP the award adds to it; None when
    # the troupe has set none, so nothing is capped.
    ceiling: int | None
    # The troupe's catch-up XP (horatio.catch_up_xp), when it gives it; None when off.
    catch_up: catch_up_xp.CatchUp | None = None


class CharacterAward(BaseModel):
    character_id: uuid.UUID
    # 0 gives this character nothing, such as someone who missed the game.
    amount: int = Field(ge=0, le=1000)


class BulkAward(BaseModel):
    # The reason every character's entry gets, such as "Game, 18 October".
    reason: str = Field(min_length=1, max_length=500)
    awards: list[CharacterAward]
    # The game's XP, as everyone got it before any was raised or lowered: added to
    # the troupe's XP floor and ceiling, before awards are capped at the ceiling. None
    # leaves them as they are.
    game_xp: int | None = Field(default=None, ge=0, le=1000)


class HeldBack(BaseModel):
    character_id: uuid.UUID
    character_name: str
    # What staff gave it, and what the ceiling held back of that.
    asked: int
    held_back: int


class CaughtUp(BaseModel):
    character_id: uuid.UUID
    character_name: str
    # The catch-up XP it got, an entry of its own.
    amount: int


class BulkAwarded(BaseModel):
    characters: int
    total: int
    # The ceiling the awards were capped at (with the award's game XP); None with none.
    ceiling: int | None
    held_back: int
    # Each character the ceiling held something back from.
    held: list[HeldBack]
    # Each character that got catch-up XP, and the catch-up XP in all (not in `total`).
    caught_up: list[CaughtUp] = []
    catch_up: int = 0


def awardable(db: DbSession, troupe_id: uuid.UUID) -> list[tuple[Character, User]]:
    """Active player characters whose home this troupe is: the ones it awards XP.
    Visitors are awarded by their own home troupes; NPCs earn none."""
    rows = db.execute(
        select(Character, User)
        .join(User, Character.player_id == User.id)
        .where(
            Character.home_troupe_id == troupe_id,
            Character.kind == "pc",
            Character.status == "active",
        )
    )
    return sorted(((c, u) for c, u in rows), key=lambda r: r[0].name.lower())


@router.get("")
def characters_to_award(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> AwardsOut:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.AWARD_XP)
    found = awardable(db, troupe_id)
    given = xp_range.given_of(db, [c.id for c, _ in found])
    return AwardsOut(
        session_xp=troupe.session_xp,
        characters=[
            AwardableCharacter(
                character_id=c.id,
                character_name=c.name,
                player_name=u.display_name,
                given=given[c.id],
            )
            for c, u in found
        ],
        ceiling=xp_range.award_ceiling(db, troupe),
        catch_up=catch_up_xp.setting(troupe) if troupe.catch_up_xp else None,
    )


@router.post("", status_code=status.HTTP_201_CREATED)
def award_all(
    troupe_id: uuid.UUID, body: BulkAward, db: DbSession, user: CurrentUser
) -> BulkAwarded:
    """Each character an ordinary award entry, all together or none at all, each held
    to the ceiling; then any catch-up XP, its own entry, which stops at the gap below
    the ceiling, so the cap still holds."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.AWARD_XP)
    xp_range.hold_awards(db, troupe)
    reason = body.reason.strip()
    if not reason:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Give a note for the award.")
    ids = [a.character_id for a in body.awards]
    if len(set(ids)) != len(ids):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "A character is listed more than once."
        )
    characters = {c.id: c for c, _ in awardable(db, troupe_id)}
    strangers = [i for i in ids if i not in characters]
    if strangers:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Only active player characters whose home is this troupe can be awarded here.",
        )
    asked = [a for a in body.awards if a.amount > 0]
    if not asked:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Nobody would get any XP.")
    # The game's XP raises the ceiling first, so the awards are capped against the new one.
    game_xp = body.game_xp or 0
    ceiling = xp_range.award_ceiling(db, troupe, game_xp)
    given = xp_range.given_of(db, [a.character_id for a in asked])
    capped = [
        (characters[a.character_id], xp_range.cap_award(given[a.character_id], a.amount, ceiling))
        for a in asked
    ]
    if not game_xp and all(c.amount == 0 for _, c in capped):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Everyone is at the XP ceiling of {ceiling}, so nobody would get any XP.",
        )
    catching_up = catch_up_xp.setting(troupe)
    caught_up: list[CaughtUp] = []
    for character, c in capped:
        if c.amount > 0:
            sheets.award_xp(
                db, user, character, c.amount, xp_range.capped_reason(reason, c, ceiling)
            )
        extra = catch_up_xp.extra(catching_up, given[character.id], c.amount, ceiling)
        if catch_up_xp.give(db, user, character, extra, reason):
            caught_up.append(
                CaughtUp(character_id=character.id, character_name=character.name, amount=extra)
            )
    # Only the floor and ceiling: this award isn't tied to a game, so Out of Code
    # doesn't count one (horatio.location_quests counts a scheduled game's award).
    if game_xp:
        xp_range.add_game(db, user, troupe, game_xp, reason)
    db.commit()
    held = [
        HeldBack(
            character_id=character.id,
            character_name=character.name,
            asked=c.asked,
            held_back=c.held_back,
        )
        for character, c in capped
        if c.held_back
    ]
    return BulkAwarded(
        characters=sum(1 for _, c in capped if c.amount > 0),
        total=sum(c.amount for _, c in capped),
        ceiling=ceiling,
        held_back=sum(h.held_back for h in held),
        held=held,
        caught_up=caught_up,
        catch_up=sum(c.amount for c in caught_up),
    )
