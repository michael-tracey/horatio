"""Reading boons (horatio.boons): the troupe's boon ledger, for its running staff and its
Harpy, in pages, by character or name, and one boon with its log; and a character's
boon summary, for staff. Changing them is horatio.api.boon_changes, and the Play View's
Boons tab horatio.api.play_boons."""

import uuid
from collections.abc import Iterable, Mapping
from datetime import date
from typing import Annotated, Literal

from fastapi import HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import func, or_, select

from horatio import boon_harpy, boon_ledger, boon_reviews, boon_standings, boonbreakers, boons
from horatio.api.boon_access import choices_for, ledger_troupe, troupe_boon
from horatio.api.boon_records import (
    BoonOut,
    BoonPartyOut,
    Kind,
    Side,
    boon_out,
    characters_of,
    full_out,
    party_out,
    standing_disgraced,
    users_of,
)
from horatio.api.influence_log import CharacterChoice
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Boon, Character, Troupe
from horatio.permissions import can_view_character, visible_character

router = APIRouter(tags=["boons"])

View = Literal["open", "departed", "settled", "void", "pending", "all"]
Sort = Literal["date", "debtor", "creditor", "kind"]
Order = Literal["asc", "desc"]


class BoonKindCount(BaseModel):
    kind: Kind
    count: int


class BoonTotalsOut(BaseModel):
    """The whole ledger at a glance (#977), whatever the filters: for a Harpy or a
    Lesser Harpy, with who has left as the court knows it."""

    # How many boons are in each view.
    views: dict[str, int]
    # How many open boons there are of each kind: every kind, lightest first.
    open_by_kind: list[BoonKindCount]


class TroupeBoonsOut(BaseModel):
    # One page of the boons in the view asked for, in the order asked for (#978).
    boons: list[BoonOut]
    # How many boons are in that view with the filters, on every page.
    total: int
    # How many boons are in each view with the filters, for its tabs.
    counts: dict[str, int]
    # The same for the whole ledger, and its open boons by kind (#977).
    totals: BoonTotalsOut
    # What each kind weighs in the troupe (horatio.boon_standings), to weigh each group
    # of the table grouped (#981).
    weights: dict[str, float]


class BoonOwingOut(BaseModel):
    """Standing boons on one side of a party (#980): how many, and what they weigh by
    the troupe's weights (horatio.boon_standings)."""

    count: int
    weight: float


class BoonPartyLedgerOut(BaseModel):
    """A character's or a name's own page of the ledger (#980), as its keeper sees it:
    who they are, and what they owe and are owed, as the Standings tab counts them.
    `owes` and `owed` are the boons with everyone on them in play (the Standings'
    "active", the ledger's Open view); the `_everyone` pair counts those naming
    someone who has left too (the Standings' "everyone")."""

    party: BoonPartyOut
    owes: BoonOwingOut
    owed: BoonOwingOut
    owes_everyone: BoonOwingOut
    owed_everyone: BoonOwingOut
    # The caller may audit this character's boons (#690): never a name only.
    can_audit: bool
    # The caller is the troupe's staff and may open the character's sheet.
    sheet: bool


class TroupeBoonSummaryOut(BaseModel):
    troupe_id: uuid.UUID
    troupe_name: str
    # The boons still standing it owes, and is owed, by kind, lightest first.
    owes: list[BoonKindCount]
    owed: list[BoonKindCount]


class CharacterBoonsOut(BaseModel):
    # One for each troupe keeping a ledger whose running staff the caller is.
    troupes: list[TroupeBoonSummaryOut]


# --- the ledger ---------------------------------------------------------------------------


@router.get("/troupes/{troupe_id}/boons")
def troupe_boons(
    troupe_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    view: View = "open",
    character_id: uuid.UUID | None = None,
    name: str = "",
    side: Side | None = None,
    q: Annotated[str, Query(max_length=boons.LONGEST_NAME)] = "",
    kind: Annotated[list[Kind] | None, Query()] = None,
    made_from: date | None = None,
    made_to: date | None = None,
    flagged: bool = False,
    game_id: uuid.UUID | None = None,
    sort: Sort = "date",
    direction: Order | None = None,
    limit: Annotated[int, Query(ge=1, le=boon_ledger.LONGEST_PAGE)] = boon_ledger.PAGE,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> TroupeBoonsOut:
    """A page of the troupe's boons in one view of its ledger: open (standing, both
    parties in play), departed (standing, but someone on it is dead or off-field),
    settled, void, pending, or all. Narrowed to those a character (`character_id`) or
    a name only (`name`, the whole name) is on, either side or one (`side`: as the
    debtor, what they owe, or as the creditor, what they are owed, #980); holding `q`
    in either side's name, the reason or the conditions; of any `kind` given (several
    at once); made between two nights; still `flagged` for review; or registered at a
    game (`game_id`). Sorted by
    `sort` (date, debtor, creditor or kind, by weight) in `direction` (asc or desc;
    newest first for the date, A to Z or trivial to life otherwise), ties newest
    first, then by id. `limit` boons from `offset` (#978). With them, `totals`: the
    whole ledger's views counted, whatever the filters, and its open boons by kind
    (#977); and the troupe's `weights` for each kind (#981)."""
    troupe, keeper = ledger_troupe(db, user, troupe_id)
    filters = boon_ledger.Filters(
        character_id=character_id,
        name=name,
        side=side,
        q=q,
        kinds=kind or (),
        made_from=made_from,
        made_to=made_to,
        flagged=flagged,
        game_id=game_id,
    )
    where = boon_ledger.narrowing(troupe.id, filters)
    left = boon_ledger.gone(db, troupe.id, keeper.court)
    counts = boon_ledger.counts(db, where, left)
    whole = boon_ledger.totals(db, troupe.id, left)
    order = direction or ("desc" if sort == "date" else "asc")
    shown = boon_ledger.page(
        db, [*where, boon_ledger.in_view(view, left)], sort, order, limit, offset
    )
    characters = characters_of(db, shown)
    users = users_of(db, (b.submitted_by for b in shown))
    disgraced = standing_disgraced(db, shown)
    marks = boonbreakers.marked(db, troupe.id)
    flags = {f.boon_id for f in boon_reviews.raised(db, (b.id for b in shown))}
    out = [boon_out(b, characters, users, disgraced, keeper=keeper, marked=marks) for b in shown]
    for row in out:
        row.flagged = row.id in flags
    return TroupeBoonsOut(
        boons=out,
        total=counts[view],
        counts=counts,
        totals=BoonTotalsOut(
            views=whole.views,
            open_by_kind=[
                BoonKindCount(kind=k, count=n)  # type: ignore[arg-type]  # one of boons.KINDS
                for k, n in whole.open_by_kind.items()
            ],
        ),
        weights=boon_standings.weights_of(troupe),
    )


@router.get("/troupes/{troupe_id}/boon-characters")
def boon_characters(
    troupe_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[CharacterChoice]:
    """The characters the caller may name on either side of a boon in the troupe's
    ledger, retired ones too: read once, apart from the ledger's pages (#978)."""
    troupe, keeper = ledger_troupe(db, user, troupe_id)
    return choices_for(db, troupe, keeper)


def owing_out(counts: Mapping[str, int], weights: Mapping[str, float]) -> BoonOwingOut:
    return BoonOwingOut(
        count=sum(counts.values()),
        weight=boon_standings.rounded(sum(weights[k] * n for k, n in counts.items())),
    )


@router.get("/troupes/{troupe_id}/boon-party")
def boon_party(
    troupe_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    character_id: uuid.UUID | None = None,
    name: Annotated[str, Query(max_length=boons.LONGEST_TEXT)] = "",
) -> BoonPartyLedgerOut:
    """A character (`character_id`) or a name only (`name`, the whole name, ignoring
    case) in the troupe's ledger (#980): who they are, whether they have left as the
    caller may know it (a Harpy as the court knows it), and the boons standing that
    they owe and are owed, counted and weighed as the Standings tab does. A character
    must be on the ledger or one the caller may name on a boon."""
    troupe, keeper = ledger_troupe(db, user, troupe_id)
    named = name.strip()
    if (character_id is None) == (not named):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Give a character or a name, not both."
        )
    character = None
    if character_id is not None:
        character = db.get(Character, character_id)
        on_ledger = db.scalar(
            select(Boon.id)
            .where(
                Boon.troupe_id == troupe.id,
                or_(Boon.debtor_id == character_id, Boon.creditor_id == character_id),
            )
            .limit(1)
        )
        named_by = {c.id for c in choices_for(db, troupe, keeper)} if on_ledger is None else set()
        if character is None or (on_ledger is None and character_id not in named_by):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character in this ledger.")
    else:
        # As the ledger writes it, if it does.
        written = db.scalar(
            select(Boon.debtor_name)
            .where(Boon.troupe_id == troupe.id, func.lower(Boon.debtor_name) == named.lower())
            .union(
                select(Boon.creditor_name).where(
                    Boon.troupe_id == troupe.id, func.lower(Boon.creditor_name) == named.lower()
                )
            )
            .limit(1)
        )
        named = written or named
    left = boon_ledger.gone(db, troupe.id, keeper.court)
    weights = boon_standings.weights_of(troupe)
    sides = {}
    for side in ("debtor", "creditor"):
        filters = boon_ledger.Filters(character_id=character_id, name=named, side=side)
        sides[side] = boon_ledger.standing_by_kind(
            db, boon_ledger.narrowing(troupe.id, filters), left
        )

    def everyone(side: str) -> dict[str, int]:
        open_, departed = sides[side]
        return {k: n + departed[k] for k, n in open_.items()}

    party = party_out(character, named, keeper.court)
    party.boonbreaker = character_id in boonbreakers.marked(db, troupe.id)
    audits = boon_harpy.keeper(db, user, troupe, "audit")
    return BoonPartyLedgerOut(
        party=party,
        owes=owing_out(sides["debtor"][0], weights),
        owed=owing_out(sides["creditor"][0], weights),
        owes_everyone=owing_out(everyone("debtor"), weights),
        owed_everyone=owing_out(everyone("creditor"), weights),
        can_audit=character is not None
        and audits is not None
        and character.id in {c.id for c in choices_for(db, troupe, audits) if c.in_troupe},
        sheet=character is not None and keeper.staff and can_view_character(db, user, character),
    )


@router.get("/troupes/{troupe_id}/boons/{boon_id}")
def one_boon(troupe_id: uuid.UUID, boon_id: uuid.UUID, db: DbSession, user: CurrentUser) -> BoonOut:
    """A boon with its log. A Harpy given only the review queue (#688) opens only the
    boons in it; a Lesser Harpy (#689) any boon."""
    troupe, keeper = ledger_troupe(db, user, troupe_id, "view", "submissions")
    boon = troupe_boon(db, troupe, boon_id)
    queue_only = "view" not in keeper.can
    if queue_only and boon.id not in {b.id for b in boon_reviews.queue(db, troupe)}:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such boon.")
    return full_out(db, user, troupe, boon, keeper)


# --- on the sheet -------------------------------------------------------------------------


def by_kind(found: Iterable[Boon]) -> list[BoonKindCount]:
    tally: dict[str, int] = {}
    for b in found:
        tally[b.kind] = tally.get(b.kind, 0) + 1
    return [BoonKindCount(kind=k, count=tally[k]) for k in boons.KINDS if k in tally]  # type: ignore[arg-type]


@router.get("/characters/{character_id}/boons")
def character_boons(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> CharacterBoonsOut:
    """The boons still standing the character owes and is owed, by kind, in each
    troupe whose ledger the caller keeps: for the staff view of the sheet. Players
    see nothing here (what they may see comes with #686)."""
    character = visible_character(db, user, character_id)
    found = list(
        db.scalars(
            select(Boon).where(
                or_(Boon.debtor_id == character.id, Boon.creditor_id == character.id),
                Boon.state == "registered",
            )
        )
    )
    troupe_ids = {b.troupe_id for b in found}
    home = character.home_troupe_id or character.owner_troupe_id
    if home is not None:
        troupe_ids.add(home)
    summaries: list[TroupeBoonSummaryOut] = []
    for troupe in db.scalars(select(Troupe).where(Troupe.id.in_(troupe_ids)).order_by(Troupe.name)):
        if not (boons.tracked(troupe) and boons.can_manage(db, user, troupe)):
            continue
        mine = [b for b in found if b.troupe_id == troupe.id]
        summaries.append(
            TroupeBoonSummaryOut(
                troupe_id=troupe.id,
                troupe_name=troupe.name,
                owes=by_kind(b for b in mine if b.debtor_id == character.id),
                owed=by_kind(b for b in mine if b.creditor_id == character.id),
            )
        )
    return CharacterBoonsOut(troupes=summaries)
