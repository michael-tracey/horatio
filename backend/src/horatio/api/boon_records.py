"""A boon as the API gives it to those who keep the ledger (horatio.boons): its two
sides, its log and its flags, each as its keeper may see them (horatio.boon_harpy). For
every module that answers with one; what a boon's own players see is
horatio.api.play_boons."""

import uuid
from collections.abc import Collection, Iterable, Mapping
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel
from sqlalchemy import select

from horatio import (
    boon_gallant,
    boon_harpy,
    boon_reviews,
    boon_status,
    boonbreakers,
    boons,
    court_knows,
)
from horatio.auth.deps import DbSession
from horatio.boon_harpy import Keeper
from horatio.models import Boon, BoonEvent, BoonFlag, Character, Troupe, User

Kind = Literal["trivial", "minor", "major", "blood", "life"]
State = Literal["pending", "registered", "settled", "void"]
SettledHow = Literal["called_in", "forgiven", "ignored"]
StatusLoss = Literal["due", "taken", "waived"]
Standing = Literal["active", "final_death", "off_field", "inactive", "retired"]
EventKind = Literal[
    "registered",
    "edited",
    "traded",
    "passed_on",
    "settled",
    "voided",
    "reopened",
    "submitted",
    "accepted",
    "rejected",
    "flagged",
    "flag_cleared",
    "linked",
    "gallant_given",
    "gallant_declined",
]
FlagKind = Literal["unmatched", "duplicate", "hand"]
Side = Literal["debtor", "creditor"]
Left = Literal["dead", "off_field"]
# What the ledger shows beside a name for how it left play (#975), from its standing.
LEFT: dict[str, Left] = {"final_death": "dead", "off_field": "off_field"}


class BoonPartyOut(BaseModel):
    # The character, or None for a name only.
    character_id: uuid.UUID | None
    name: str
    # pc | npc, or None for a name only; and for a Harpy, as the Who's Who doesn't say
    # which characters are NPCs.
    kind: str | None
    # From Horatio: active, or why it retired; None for a name only.
    standing: Standing | None
    # Marked a Boonbreaker in this ledger now (#717): public at court.
    boonbreaker: bool = False
    # Gone from play with a reason the ledger shows beside the name (#975), as the
    # sheet's Debtor and Creditor Status columns do: dead (Final Death) or off-field.
    # For a Harpy, only as the court knows it; None for anyone else, a name only too.
    left: Left | None = None
    # An NPC its staff archived (horatio.npc_archive), for staff; never for a Harpy.
    archived: bool = False


class BoonChangeOut(BaseModel):
    field: str
    before: str
    after: str


class BoonEventOut(BaseModel):
    id: uuid.UUID
    kind: EventKind
    note: str
    at: datetime
    by: str | None
    # The character it was done as (a Harpy, #688); None for staff.
    as_character: str | None
    # What it changed, field by field. Only the troupe's storytellers and assistant
    # storytellers get these (#979); anyone else gets None, and sees only what was done.
    changes: list[BoonChangeOut] | None


class GallantOut(BaseModel):
    """Gallant offered for a repaid boon's debtor (horatio.boon_gallant, #693), which
    the caller may give or decline."""

    debtor: str
    creditor: str
    # Why: "nobility" (its creditor has Social Nobility, p. 405), "great" (a great
    # boon repaid to someone of significance, p. 402), or both.
    reasons: list[Literal["nobility", "great"]]


class BoonFlagOut(BaseModel):
    """A flag raised on a boon for review (horatio.boon_reviews, #687)."""

    id: uuid.UUID
    kind: FlagKind
    # For an unmatched name: the side it names.
    side: Side | None
    # What Horatio found.
    detail: str
    # Why it was flagged by hand.
    note: str
    # For a likely duplicate: the boon it looks like.
    other_boon_id: uuid.UUID | None
    raised_by: str | None
    raised_at: datetime


class BoonOut(BaseModel):
    id: uuid.UUID
    debtor: BoonPartyOut
    creditor: BoonPartyOut
    kind: Kind
    made_on: date
    reason: str
    conditions: str
    notify_on_trade: bool
    state: State
    settled_how: SettledHow | None
    closed_at: datetime | None
    closed_note: str
    staff_note: str
    # Standing, but someone on it is dead or off-field.
    departed: bool
    # Standing, and its creditor holds Disgraced: it need not be repaid while they do
    # (p. 316, horatio.boon_status).
    creditor_disgraced: bool = False
    submitted_by: str | None
    submitted_at: datetime
    # Its log, oldest first: only on a single boon, not in the ledger's list.
    events: list[BoonEventOut] | None = None
    # Its flags still raised for review (#687): only on a single boon and in the
    # review queue, not in the ledger's list.
    flags: list[BoonFlagOut] | None = None
    # A flag is still raised on it (#975): in the ledger's list and on a single boon.
    flagged: bool = False
    # A great boon its debtor formally ignored costs them status (#717, p. 395): due
    # until staff or the Harpy say they took it, or won't.
    status_loss: StatusLoss | None = None
    # Gallant offered for its debtor, for the caller to answer (#693): only on a single
    # boon, for staff or a Harpy with the full ledger.
    gallant: GallantOut | None = None
    # The character a player reported it as, in the Play View (#993): only in the
    # review queue.
    reported_as: str | None = None


def characters_of(db: DbSession, found: Iterable[Boon]) -> dict[uuid.UUID, Character]:
    ids = {c for b in found for c in (b.debtor_id, b.creditor_id) if c is not None}
    if not ids:
        return {}
    return {c.id: c for c in db.scalars(select(Character).where(Character.id.in_(ids)))}


def users_of(db: DbSession, ids: Iterable[uuid.UUID | None]) -> dict[uuid.UUID, str]:
    wanted = {i for i in ids if i is not None}
    if not wanted:
        return {}
    return {u.id: u.display_name for u in db.scalars(select(User).where(User.id.in_(wanted)))}


def party_out(
    character: Character | None, name: str, court: Collection[uuid.UUID] | None = None
) -> BoonPartyOut:
    """One side of a boon. With `court`, for a Harpy (#688), as the court knows it
    (horatio.court_knows, #749): gone only if the Who's Who lists it, and why only
    when that says something in game."""
    if character is None:
        return BoonPartyOut(character_id=None, name=name, kind=None, standing=None)
    found = boons.standing(character) if court is None else court_knows.standing(character, court)
    return BoonPartyOut(
        character_id=character.id,
        name=character.name,
        kind=character.kind if court is None else None,
        standing=found,  # type: ignore[arg-type]  # one of boons.STANDINGS
        left=LEFT.get(found or ""),
        archived=court is None and character.archived_at is not None,
    )


def boon_out(
    boon: Boon,
    characters: Mapping[uuid.UUID, Character],
    users: Mapping[uuid.UUID, str],
    disgraced: Collection[uuid.UUID] = frozenset(),
    keeper: Keeper | None = None,
    marked: Collection[uuid.UUID] = (),
) -> BoonOut:
    """The boon as `keeper` sees it: staff (the default) see everything; a Harpy (#688)
    never its staff note, who entered it, or why a character on it retired, and who
    has left only as the court knows it (#749)."""
    harpy = keeper is not None and not keeper.staff
    court = keeper.court if keeper is not None and harpy else None
    debtor = characters.get(boon.debtor_id) if boon.debtor_id else None
    creditor = characters.get(boon.creditor_id) if boon.creditor_id else None
    debtor_out = party_out(debtor, boon.debtor_name, court)
    creditor_out = party_out(creditor, boon.creditor_name, court)
    debtor_out.boonbreaker = boon.debtor_id in marked
    creditor_out.boonbreaker = boon.creditor_id in marked
    return BoonOut(
        id=boon.id,
        debtor=debtor_out,
        creditor=creditor_out,
        kind=boon.kind,  # type: ignore[arg-type]  # checked by the database
        made_on=boon.made_on,
        reason=boon.reason,
        conditions=boon.conditions,
        notify_on_trade=boon.notify_on_trade,
        state=boon.state,  # type: ignore[arg-type]  # checked by the database
        settled_how=boon.settled_how,  # type: ignore[arg-type]  # checked by the database
        closed_at=boon.closed_at,
        closed_note=boon.closed_note,
        staff_note="" if harpy else boon.staff_note,
        departed=boon.state == "registered"
        and (boons.departed(debtor, court) or boons.departed(creditor, court)),
        creditor_disgraced=boon.state == "registered" and boon.creditor_id in disgraced,
        submitted_by=users.get(boon.submitted_by) if boon.submitted_by and not harpy else None,
        submitted_at=boon.created_at,
        status_loss=boon.status_loss,  # type: ignore[arg-type]  # checked by the database
    )


def event_out(
    line: BoonEvent,
    users: Mapping[uuid.UUID, str],
    names: Mapping[uuid.UUID, str],
    diffs: bool,
    harpy: bool = False,
    named: bool = True,
) -> BoonEventOut:
    """A line of the boon's log. Only those who see what lines changed get its changes,
    whatever it was (#979); a Harpy (#688) sees the character a line was done as, never who did it
    out of game. Not `named`, a line outside a Harpy's sight shown all the same (#992,
    horatio.boon_harpy.log_for) says neither who did it nor its note."""
    return BoonEventOut(
        id=line.id,
        kind=line.kind,  # type: ignore[arg-type]  # checked by the database
        note=line.note if named else "",
        at=line.created_at,
        by=users.get(line.actor_id) if line.actor_id and not harpy else None,
        as_character=names.get(line.as_character_id) if line.as_character_id and named else None,
        changes=[BoonChangeOut(field=f, before=b, after=a) for f, (b, a) in line.changes.items()]
        if diffs
        else None,
    )


def flag_out(f: BoonFlag, users: Mapping[uuid.UUID, str]) -> BoonFlagOut:
    return BoonFlagOut(
        id=f.id,
        kind=f.kind,  # type: ignore[arg-type]  # checked by the database
        side=f.side,  # type: ignore[arg-type]  # checked by the database
        detail=f.detail,
        note=f.note,
        other_boon_id=f.other_boon_id,
        raised_by=users.get(f.raised_by) if f.raised_by else None,
        raised_at=f.created_at,
    )


def full_out(
    db: DbSession, user: User, troupe: Troupe, boon: Boon, keeper: Keeper | None = None
) -> BoonOut:
    """The boon with its log and its flags, its changes shown as far as `user` may see
    them, as `keeper` sees it (staff by default): a Harpy or a Lesser Harpy reads only
    the lines in their sight (#992), and never who raised a flag."""
    harpy = keeper is not None and not keeper.staff
    lines = boons.events_of(db, boon)
    shown = boon_harpy.log_for(keeper, lines) if keeper is not None else [(e, True) for e in lines]
    flags = boon_reviews.raised(db, [boon.id])
    users = users_of(
        db, [boon.submitted_by, *(e.actor_id for e in lines), *(f.raised_by for f in flags)]
    )
    acting = {e.as_character_id for e in lines} - {None}
    names = (
        {c.id: c.name for c in db.scalars(select(Character).where(Character.id.in_(acting)))}
        if acting
        else {}
    )
    out = boon_out(
        boon,
        characters_of(db, [boon]),
        users,
        standing_disgraced(db, [boon]),
        keeper=keeper,
        marked=boonbreakers.marked(db, troupe.id),
    )
    diffs = boons.sees_changes(db, user, troupe)
    out.events = [event_out(e, users, names, diffs, harpy, named) for e, named in shown]
    out.flags = [flag_out(f, {} if harpy else users) for f in flags]
    out.flagged = bool(flags)
    found = boon_gallant.offer(db, boon)
    if found is not None and boon_gallant.keeper_answers(keeper):
        out.gallant = gallant_out(found)
    return out


def gallant_out(found: boon_gallant.Offer) -> GallantOut:
    return GallantOut(
        debtor=found.debtor.name,
        creditor=found.creditor.name,
        reasons=list(found.reasons),  # type: ignore[arg-type]  # nobility or great
    )


def standing_disgraced(db: DbSession, found: Iterable[Boon]) -> set[uuid.UUID]:
    """The creditors of these boons still standing who hold Disgraced (p. 316)."""
    return boon_status.disgraced(db, (b.creditor_id for b in found if b.state == "registered"))
