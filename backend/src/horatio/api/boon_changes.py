"""Changing a troupe's boon ledger (horatio.boons), for its running staff and its Harpy:
registering boons (several at once), editing, trading, passing on, settling, voiding
and reopening them, each with its own log."""

import uuid
from datetime import UTC, date, datetime

from fastapi import HTTPException, status
from pydantic import BaseModel, Field

from horatio import boon_reviews, boons
from horatio.api.boon_access import (
    BoonPartyIn,
    Text,
    ledger_troupe,
    no_staff_note,
    side,
    troupe_boon,
)
from horatio.api.boon_records import (
    BoonOut,
    Kind,
    SettledHow,
    Side,
    boon_out,
    characters_of,
    full_out,
    standing_disgraced,
    users_of,
)
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Boon, ScheduledGame

router = APIRouter(tags=["boons"])


class NewBoonIn(BaseModel):
    debtor: BoonPartyIn
    creditor: BoonPartyIn
    kind: Kind
    # The in-game night it was made.
    made_on: date
    reason: str = Text
    conditions: str = Text
    notify_on_trade: bool = False
    staff_note: str = Text
    # How many alike: "1 of 3", "2 of 3"... entered once.
    count: int = Field(default=1, ge=1, le=boons.MOST_AT_ONCE)


class RegisterBoonsIn(BaseModel):
    """One boon, or a whole game's at once."""

    boons: list[NewBoonIn] = Field(min_length=1, max_length=boons.MOST_ROWS)
    # Why or where they come from, for each boon's log: "Elysium, 3 October".
    note: str = Text
    # The troupe's game they were registered at, if any (#702): one of its games
    # already started.
    game_id: uuid.UUID | None = None


class BoonEditIn(BaseModel):
    """What to correct; anything left out stays as it is. The note is required."""

    debtor: BoonPartyIn | None = None
    creditor: BoonPartyIn | None = None
    kind: Kind | None = None
    made_on: date | None = None
    reason: str | None = Field(default=None, max_length=boons.LONGEST_TEXT)
    conditions: str | None = Field(default=None, max_length=boons.LONGEST_TEXT)
    notify_on_trade: bool | None = None
    staff_note: str | None = Field(default=None, max_length=boons.LONGEST_TEXT)
    note: str = Field(max_length=boons.LONGEST_TEXT)


class BoonTradeIn(BaseModel):
    # Who holds it now.
    creditor: BoonPartyIn
    note: str = Text


class BoonPassOnIn(BaseModel):
    side: Side
    to: BoonPartyIn
    note: str = Text


class BoonSettleIn(BaseModel):
    how: SettledHow
    note: str = Text


class BoonNoteIn(BaseModel):
    note: str = Field(max_length=boons.LONGEST_TEXT)


@router.post("/troupes/{troupe_id}/boons", status_code=status.HTTP_201_CREATED)
def register(
    troupe_id: uuid.UUID, body: RegisterBoonsIn, db: DbSession, user: CurrentUser
) -> list[BoonOut]:
    """Register boons in the ledger: one, or a whole game's at once, each row as many
    times as its count. All or none: a row that can't be registered stops them all. A
    Harpy (#688) registers them as their character, with no staff note."""
    troupe, keeper = ledger_troupe(db, user, troupe_id, "add")
    if body.game_id is not None:
        game = db.get(ScheduledGame, body.game_id)
        if game is None or game.troupe_id != troupe.id or game.starts_at > datetime.now(UTC):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "Choose one of the troupe's past games."
            )
    rows: list[tuple[boons.Party, boons.Party, boons.Terms, int]] = []
    # Every row is checked before any is written.
    for number, given in enumerate(body.boons, start=1):
        try:
            no_staff_note(keeper, given.staff_note.strip())
            debtor = side(db, troupe, given.debtor, "debtor", keeper)
            creditor = side(db, troupe, given.creditor, "creditor", keeper)
            terms = boons.check_new(
                debtor,
                creditor,
                boons.Terms(
                    kind=given.kind,
                    made_on=given.made_on,
                    reason=given.reason,
                    conditions=given.conditions,
                    notify_on_trade=given.notify_on_trade,
                    staff_note=given.staff_note,
                ),
                given.count,
            )
        except HTTPException as error:
            if len(body.boons) > 1:
                error.detail = f"Row {number}: {error.detail}"
            raise
        rows.append((debtor, creditor, terms, given.count))
    made: list[Boon] = []
    for debtor, creditor, terms, count in rows:
        made += boons.register(
            db,
            user,
            troupe,
            debtor,
            creditor,
            terms,
            count,
            body.note,
            as_character=keeper.character,
            game_id=body.game_id,
        )
    boon_reviews.flag_new(db, troupe, made)
    db.commit()
    characters = characters_of(db, made)
    users = users_of(db, [user.id])
    disgraced = standing_disgraced(db, made)
    return [boon_out(b, characters, users, disgraced, keeper=keeper) for b in made]


@router.patch("/troupes/{troupe_id}/boons/{boon_id}")
def edit(
    troupe_id: uuid.UUID, boon_id: uuid.UUID, body: BoonEditIn, db: DbSession, user: CurrentUser
) -> BoonOut:
    """Correct what a boon says, with a note. Its log keeps each field before and
    after, which only the troupe's storytellers and assistant storytellers see. A Harpy
    (#688) edits as their character, and never the staff note."""
    troupe, keeper = ledger_troupe(db, user, troupe_id, "edit")
    boon = troupe_boon(db, troupe, boon_id)
    # A Harpy never sees the staff note, so sends none; one they send is refused.
    no_staff_note(keeper, (body.staff_note or "").strip())
    terms = body.model_dump(
        exclude_none=True,
        include={"kind", "made_on", "reason", "conditions", "notify_on_trade", "staff_note"},
    )
    boons.edit(
        db,
        user,
        boon,
        body.note,
        debtor=side(db, troupe, body.debtor, "debtor", keeper) if body.debtor else None,
        creditor=side(db, troupe, body.creditor, "creditor", keeper) if body.creditor else None,
        terms=terms if keeper.staff else {k: v for k, v in terms.items() if k != "staff_note"},
        as_character=keeper.character,
    )
    db.commit()
    return full_out(db, user, troupe, boon, keeper)


@router.post("/troupes/{troupe_id}/boons/{boon_id}/trade")
def trade(
    troupe_id: uuid.UUID, boon_id: uuid.UUID, body: BoonTradeIn, db: DbSession, user: CurrentUser
) -> BoonOut:
    """Its creditor traded it: another holds it now. If its conditions ask, its
    debtor's player is told."""
    troupe, keeper = ledger_troupe(db, user, troupe_id, "settle")
    boon = troupe_boon(db, troupe, boon_id)
    to = side(db, troupe, body.creditor, "creditor", keeper)
    boons.trade(db, user, boon, to, body.note, keeper.character)
    db.commit()
    return full_out(db, user, troupe, boon, keeper)


@router.post("/troupes/{troupe_id}/boons/{boon_id}/pass-on")
def pass_on(
    troupe_id: uuid.UUID, boon_id: uuid.UUID, body: BoonPassOnIn, db: DbSession, user: CurrentUser
) -> BoonOut:
    """Move the debtor's or the creditor's side of a standing boon to another, such
    as a broodmate after a death."""
    troupe, keeper = ledger_troupe(db, user, troupe_id, "settle")
    boon = troupe_boon(db, troupe, boon_id)
    to = side(db, troupe, body.to, body.side, keeper)
    boons.pass_on(db, user, boon, body.side, to, body.note, keeper.character)
    db.commit()
    return full_out(db, user, troupe, boon, keeper)


@router.post("/troupes/{troupe_id}/boons/{boon_id}/settle")
def settle(
    troupe_id: uuid.UUID, boon_id: uuid.UUID, body: BoonSettleIn, db: DbSession, user: CurrentUser
) -> BoonOut:
    """The boon is settled: called in, forgiven, or formally ignored (p. 397)."""
    troupe, keeper = ledger_troupe(db, user, troupe_id, "settle")
    boon = troupe_boon(db, troupe, boon_id)
    boons.settle(db, user, boon, body.how, body.note, as_character=keeper.character)
    db.commit()
    return full_out(db, user, troupe, boon, keeper)


@router.post("/troupes/{troupe_id}/boons/{boon_id}/void")
def void(
    troupe_id: uuid.UUID, boon_id: uuid.UUID, body: BoonNoteIn, db: DbSession, user: CurrentUser
) -> BoonOut:
    """The boon never stood, or no longer counts, with a note: entered by mistake, say."""
    troupe, keeper = ledger_troupe(db, user, troupe_id, "settle")
    boon = troupe_boon(db, troupe, boon_id)
    boons.void(db, user, boon, body.note, keeper.character)
    db.commit()
    return full_out(db, user, troupe, boon, keeper)


@router.post("/troupes/{troupe_id}/boons/{boon_id}/reopen")
def reopen(
    troupe_id: uuid.UUID, boon_id: uuid.UUID, body: BoonNoteIn, db: DbSession, user: CurrentUser
) -> BoonOut:
    """A settled or void boon stands again, with a note."""
    troupe, keeper = ledger_troupe(db, user, troupe_id, "settle")
    boon = troupe_boon(db, troupe, boon_id)
    boons.reopen(db, user, boon, body.note, keeper.character)
    db.commit()
    return full_out(db, user, troupe, boon, keeper)
