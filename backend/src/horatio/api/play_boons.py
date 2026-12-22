"""The Play View's Boons tab (horatio.boons, #686): what a troupe lets its players see of
their characters' boons, the boons they report and settle there, and the ledgers a
character keeps as its troupe's Harpy."""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import or_, select

from horatio import boon_gallant, boon_harpy, boon_reviews, boon_talons, boonbreakers, boons
from horatio.api.boon_access import BoonPartyIn, Text, side, troupe_boon
from horatio.api.boon_records import (
    GallantOut,
    Kind,
    SettledHow,
    characters_of,
    gallant_out,
    standing_disgraced,
)
from horatio.api.boon_settings import PlayersSee
from horatio.api.influence_log import CharacterChoice
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Boon, BoonEvent, Character, Troupe, TroupeMembership, User
from horatio.permissions import playable_character, plays_npc, visible_character

router = APIRouter(tags=["boons"])

Direction = Literal["owes", "owed"]
PlayerSettles = Literal["called_in", "forgiven"]


class PlayBoonIn(BaseModel):
    """A boon a player reports for their character."""

    # The other side: a player character in the troupe, or a name only.
    other: BoonPartyIn
    # The character owes the other side, or is owed by it.
    direction: Direction
    kind: Kind
    # The in-game night it was made.
    made_on: date
    reason: str = Text
    conditions: str = Text
    notify_on_trade: bool = False
    # How many alike.
    count: int = Field(default=1, ge=1, le=boons.MOST_AT_ONCE)


class PlayBoonSettleIn(BaseModel):
    how: PlayerSettles
    note: str = Text


class PlayBoonOut(BaseModel):
    """A boon as its party's player sees it: never its log, staff note or who
    registered it."""

    id: uuid.UUID
    # The other side: a character, or a name only.
    other: str
    other_id: uuid.UUID | None
    kind: Kind
    made_on: date
    reason: str
    conditions: str
    notify_on_trade: bool
    state: Literal["registered", "settled"]
    settled_how: SettledHow | None
    settled_at: datetime | None
    settled_note: str
    # Standing, and its creditor holds Disgraced: it need not be repaid while they do
    # (p. 316).
    creditor_disgraced: bool = False
    # The caller may mark it settled here.
    can_settle: bool
    # The other side is marked a Boonbreaker in this ledger now (#717).
    other_boonbreaker: bool = False
    # Gallant offered for its debtor, for the caller to answer here (#693).
    gallant: GallantOut | None = None


class PlayReportOut(BaseModel):
    """A boon the character's player reported that waits for review, or that wasn't
    accepted lately, with the reason (#687); or, while the troupe holds reports, one
    that went into the ledger lately, accepted or straight in (#993). Shown to its
    player whatever else the troupe lets them see: they reported it."""

    id: uuid.UUID
    # The character owes the other side, or is owed by it.
    direction: Direction
    other: str
    kind: Kind
    made_on: date
    reason: str
    # Waiting for approval, in the ledger, or not accepted.
    state: Literal["pending", "accepted", "rejected"]
    # Why it wasn't accepted, and when.
    rejected_because: str
    rejected_at: datetime | None


class HarpyLedgerOut(BaseModel):
    """A ledger the character keeps as its troupe's Harpy (#688), or as one of its
    Lesser Harpies (#689)."""

    troupe_id: uuid.UUID
    troupe_name: str
    # How far the troupe lets the Harpy reach: the review queue, or the full ledger.
    # A Lesser Harpy sees the full ledger, and does what the Harpy let them.
    access: Literal["submissions", "full"]
    # Boons waiting for review or flagged, where they may review them; else 0.
    to_review: int
    # "harpy", or "talon" for a Lesser Harpy.
    role: Literal["harpy", "talon"] = "harpy"
    # What the troupe calls one of its Lesser Harpies: "Lesser Harpy" or "Talon".
    talon_word: str = "Lesser Harpy"
    can_add: bool = True
    # Correct boons: edit what one says, and link a name to a character.
    can_edit: bool = True
    # Settle and move boons: trade, pass on, settle, void and reopen them (#984).
    can_settle: bool = True
    # Approve reported boons: accept or reject them, in the review queue (#993).
    can_review: bool = True
    can_audit: bool = True
    # Export the ledger as they see it (#987): the troupe lets the Harpy, and a Lesser
    # Harpy only if the Harpy lets them too.
    can_export: bool = False
    # The Harpy may give others access to the ledger now (#689).
    gives_access: bool = False
    # The troupe lets its Harpy, and the Lesser Harpies who see the ledger, read its
    # boon standings and statistics too (#749).
    sees_standings: bool = False


class PlayBoonsOut(BaseModel):
    troupe_id: uuid.UUID
    troupe_name: str
    # What the troupe lets its players see.
    see: PlayersSee
    # The caller may report a boon for the character now: it's in play in the troupe.
    can_report: bool
    # What the character owes, and is owed, standing then settled, newest first; None
    # where the troupe doesn't show that side.
    owes: list[PlayBoonOut] | None
    owed: list[PlayBoonOut] | None
    # The troupe's player characters in play, to name the other side; anyone else is
    # named by name.
    characters: list[CharacterChoice]
    # Its boons reported here that wait for review, or weren't accepted in the last
    # REJECTED_SHOWN days (#687), or, while the troupe holds reports, went into the
    # ledger in that time (#993).
    reports: list[PlayReportOut] = []
    # Who approves what players report, as a player is told (#993): "harpy" where the
    # troupe gives its Harpy the review queue or more, else "staff".
    approver: Literal["harpy", "staff"] = "staff"
    # The ledgers its player keeps as the Harpy (#688), for the character's player.
    harpy: list[HarpyLedgerOut] = []
    # The character itself is marked a Boonbreaker in this ledger now (#717).
    boonbreaker: bool = False


def play_ledger(db: DbSession, user: User, character_id: uuid.UUID) -> tuple[Character, Troupe]:
    """The character and the troupe whose ledger its Play View shows, for its player,
    the troupe's running staff, or the person an NPC is assigned to (#1341). The Boons
    tab shows the character's own boons alone, never the rest of the ledger, and what
    the person does there is done as the character, as a player does for theirs."""
    character = playable_character(db, user, character_id)
    troupe = boons.ledger_of(db, character)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Its troupe doesn't keep a boon ledger.")
    if (
        character.player_id != user.id
        and not boons.can_manage(db, user, troupe)
        and not plays_npc(db, user, character)
    ):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only its player and its troupe's staff see its boons."
        )
    return character, troupe


def player_sees(troupe: Troupe, character: Character) -> str:
    """What is shown for the character: as its troupe lets players see, or, on an NPC
    its staff run, everything."""
    return "owed" if character.kind == "npc" else troupe.boon_players_see


def in_play(db: DbSession, troupe: Troupe, character: Character) -> bool:
    return (
        character.status != "retired"
        and troupe.archived_at is None
        and boons.in_troupe(db, troupe, character)
    )


def play_choices(db: DbSession, troupe: Troupe, character: Character) -> list[CharacterChoice]:
    """The troupe's player characters in play, at home or visiting, but this one."""
    members = select(TroupeMembership.character_id).where(
        TroupeMembership.troupe_id == troupe.id, TroupeMembership.left_at.is_(None)
    )
    found = db.scalars(
        select(Character)
        .where(
            Character.id.in_(members),
            Character.kind == "pc",
            Character.status == "active",
            Character.id != character.id,
        )
        .order_by(Character.name)
    )
    return [CharacterChoice(id=c.id, name=c.name, kind=c.kind, in_troupe=True) for c in found]


# How long a report that wasn't accepted stays in its reporter's Boons tab.
REJECTED_SHOWN = 30


def reports_of(db: DbSession, troupe: Troupe, character: Character) -> list[PlayReportOut]:
    """The boons reported as the character that wait for review, or weren't accepted
    lately; and those it reported for review that went into the ledger lately,
    accepted or straight in (#993). Newest first."""
    reported = select(BoonEvent.boon_id).where(
        BoonEvent.kind.in_(("submitted", "registered")),
        BoonEvent.as_character_id == character.id,
    )
    found = list(
        db.scalars(
            select(Boon)
            .where(Boon.troupe_id == troupe.id, Boon.id.in_(reported))
            .order_by(Boon.created_at.desc(), Boon.id.desc())
        )
    )
    since = datetime.now(UTC) - timedelta(days=REJECTED_SHOWN)
    # What was decided on each: not accepted, or accepted (by someone, or at once).
    decided = {
        (e.boon_id, e.kind): e
        for e in db.scalars(
            select(BoonEvent)
            .where(
                BoonEvent.boon_id.in_([b.id for b in found]),
                BoonEvent.kind.in_(("rejected", "accepted")),
            )
            .order_by(BoonEvent.created_at, BoonEvent.id)
        )
    }
    others = characters_of(db, found)
    out: list[PlayReportOut] = []
    for b in found:
        rejected = decided.get((b.id, "rejected"))
        accepted = decided.get((b.id, "accepted"))
        if b.state == "pending":
            state = "pending"
        elif b.state == "void" and rejected is not None and rejected.created_at >= since:
            state = "rejected"
        elif b.state != "void" and accepted is not None and accepted.created_at >= since:
            state = "accepted"
        else:
            continue
        owes = b.debtor_id == character.id
        other_id, other_name = (
            (b.creditor_id, b.creditor_name) if owes else (b.debtor_id, b.debtor_name)
        )
        other = others.get(other_id) if other_id else None
        out.append(
            PlayReportOut(
                id=b.id,
                direction="owes" if owes else "owed",
                other=other.name if other is not None else other_name,
                kind=b.kind,  # type: ignore[arg-type]  # checked by the database
                made_on=b.made_on,
                reason=b.reason,
                state=state,
                rejected_because=rejected.note if state == "rejected" and rejected else "",
                rejected_at=rejected.created_at if state == "rejected" and rejected else None,
            )
        )
    return out


def play_out(
    db: DbSession, user: User, troupe: Troupe, character: Character, sees: str
) -> PlayBoonsOut:
    found = [
        b
        for b in db.scalars(
            select(Boon)
            .where(
                Boon.troupe_id == troupe.id,
                or_(Boon.debtor_id == character.id, Boon.creditor_id == character.id),
            )
            .order_by(Boon.made_on.desc(), Boon.created_at.desc(), Boon.id.desc())
        )
        if b.state in ("registered", "settled")
    ]
    others = characters_of(db, found)
    disgraced = standing_disgraced(db, found)
    marks = boonbreakers.marked(db, troupe.id)
    playing = in_play(db, troupe, character)
    settles = playing and (character.kind == "npc" or boons.players_settle(troupe))
    staff = boons.can_manage(db, user, troupe)

    def gallant_for(b: Boon) -> GallantOut | None:
        """Gallant offered for a repaid boon's debtor, if the caller answers it here:
        its creditor's player, or staff."""
        found = boon_gallant.offer(db, b) if playing else None
        if found is None:
            return None
        if staff or boon_gallant.player_answers(troupe, found, user):
            return gallant_out(found)
        return None

    def out(b: Boon, owes: bool) -> PlayBoonOut:
        other_id, other_name = (
            (b.creditor_id, b.creditor_name) if owes else (b.debtor_id, b.debtor_name)
        )
        other = others.get(other_id) if other_id else None
        return PlayBoonOut(
            id=b.id,
            other=other.name if other is not None else other_name,
            other_id=other_id,
            kind=b.kind,  # type: ignore[arg-type]  # checked by the database
            made_on=b.made_on,
            reason=b.reason,
            conditions=b.conditions,
            notify_on_trade=b.notify_on_trade,
            state=b.state,  # type: ignore[arg-type]  # registered or settled, as found
            settled_how=b.settled_how,  # type: ignore[arg-type]  # checked by the database
            settled_at=b.closed_at,
            settled_note=b.closed_note,
            creditor_disgraced=b.state == "registered" and b.creditor_id in disgraced,
            can_settle=settles and not owes and b.state == "registered",
            other_boonbreaker=other_id in marks,
            gallant=gallant_for(b) if not owes and b.state == "settled" else None,
        )

    def side(owes: bool) -> list[PlayBoonOut]:
        mine = [b for b in found if (b.debtor_id if owes else b.creditor_id) == character.id]
        # Standing first, then settled, each newest first.
        mine.sort(key=lambda b: b.state != "registered")
        return [out(b, owes) for b in mine]

    return PlayBoonsOut(
        troupe_id=troupe.id,
        troupe_name=troupe.name,
        see=troupe.boon_players_see,  # type: ignore[arg-type]  # checked by the database
        can_report=playing,
        owes=side(True) if sees in ("owes", "owed") else None,
        owed=side(False) if sees == "owed" else None,
        characters=play_choices(db, troupe, character) if playing else [],
        reports=reports_of(db, troupe, character),
        approver=boon_reviews.approver(troupe),  # type: ignore[arg-type]  # harpy or staff
        harpy=harpy_ledgers(db, user, character),
        boonbreaker=character.id in marks,
    )


def harpy_ledgers(db: DbSession, user: User, character: Character) -> list[HarpyLedgerOut]:
    """The ledgers the character's player keeps as it: as the troupe's Harpy (#688),
    or as one of its Lesser Harpies (#689)."""
    if character.player_id != user.id:
        return []
    found = [
        HarpyLedgerOut(
            troupe_id=t.id,
            troupe_name=t.name,
            access=t.boon_harpy,  # type: ignore[arg-type]  # not "none", as found
            to_review=len(boon_reviews.queue(db, t)),
            talon_word=boon_talons.ONE[t.boon_talon_word],
            can_add=t.boon_harpy == "full",
            can_edit=t.boon_harpy == "full",
            can_settle=t.boon_harpy == "full",
            can_audit=t.boon_harpy == "full",
            can_export=boon_harpy.exports(t),
            gives_access=boon_talons.enabled(t),
            sees_standings=boon_harpy.reads_standings(t),
        )
        for t in boon_harpy.offices_of(db, character)
    ]
    harpy_of = {f.troupe_id for f in found}
    for t, talon in boon_talons.offices_of(db, character):
        if t.id in harpy_of:
            continue
        found.append(
            HarpyLedgerOut(
                troupe_id=t.id,
                troupe_name=t.name,
                access="full",
                to_review=len(boon_reviews.queue(db, t)) if talon.can_review else 0,
                role="talon",
                talon_word=boon_talons.ONE[t.boon_talon_word],
                can_add=talon.can_add,
                can_edit=talon.can_edit,
                can_settle=talon.can_settle,
                can_review=talon.can_review,
                can_audit=talon.can_audit,
                can_export=talon.can_export and boon_harpy.exports(t),
                sees_standings=boon_harpy.reads_standings(t),
            )
        )
    return sorted(found, key=lambda f: f.troupe_name)


@router.get("/characters/{character_id}/harpy-ledgers")
def character_harpy_ledgers(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[HarpyLedgerOut]:
    """The ledgers the character's player keeps as it, the troupe's Harpy (#688): for
    the Harpy's own page, linked from the Play View's Boons tab."""
    character = visible_character(db, user, character_id)
    return harpy_ledgers(db, user, character)


@router.get("/characters/{character_id}/play-boons")
def play_boons(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> PlayBoonsOut:
    """The Play View's Boons tab: the form to report a boon, and what the troupe lets
    its players see of the character's boons. Staff on a PC see what its player does;
    on an NPC they run, everything."""
    character, troupe = play_ledger(db, user, character_id)
    return play_out(db, user, troupe, character, player_sees(troupe, character))


@router.post("/characters/{character_id}/play-boons", status_code=status.HTTP_201_CREATED)
def report_boon(
    character_id: uuid.UUID, body: PlayBoonIn, db: DbSession, user: CurrentUser
) -> PlayBoonsOut:
    """A player reports a boon for their character, which goes in the troupe's ledger
    as theirs, done as the character: standing, or waiting for review where the troupe
    holds reports for review (#687), unless its kind goes straight in or a Lesser
    Harpy is on it (#993)."""
    character, troupe = play_ledger(db, user, character_id)
    if not in_play(db, troupe, character):
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"{character.name} isn't in play in {troupe.name}."
        )
    me = boons.Party(character, "")
    other = side(db, troupe, body.other, "other side")
    if other.character is not None and other.character.kind == "npc":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Name an NPC by name: the Harpy or staff link it to the ledger.",
        )
    debtor, creditor = (me, other) if body.direction == "owes" else (other, me)
    terms = boons.Terms(
        kind=body.kind,
        made_on=body.made_on,
        reason=body.reason,
        conditions=body.conditions,
        notify_on_trade=body.notify_on_trade,
    )
    made = boon_reviews.report(
        db,
        user,
        troupe,
        debtor,
        creditor,
        terms,
        body.count,
        "Reported in the Play View.",
        character,
    )
    boon_reviews.flag_new(db, troupe, made)
    boon_harpy.tell(db, troupe, made, character)
    db.commit()
    return play_out(db, user, troupe, character, player_sees(troupe, character))


@router.post("/characters/{character_id}/play-boons/{boon_id}/settle")
def settle_owed(
    character_id: uuid.UUID,
    boon_id: uuid.UUID,
    body: PlayBoonSettleIn,
    db: DbSession,
    user: CurrentUser,
) -> PlayBoonsOut:
    """A boon owed to the character is settled, called in or forgiven, by its
    creditor's player, where the troupe lets them."""
    character, troupe = play_ledger(db, user, character_id)
    boon = troupe_boon(db, troupe, boon_id)
    if boon.creditor_id != character.id:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only the player of the boon's creditor settles it here."
        )
    if not in_play(db, troupe, character):
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"{character.name} isn't in play in {troupe.name}."
        )
    if character.kind != "npc" and not boons.players_settle(troupe):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, f"{troupe.name}'s players don't mark boons settled."
        )
    boons.settle(db, user, boon, body.how, body.note, as_character=character)
    db.commit()
    return play_out(db, user, troupe, character, player_sees(troupe, character))
