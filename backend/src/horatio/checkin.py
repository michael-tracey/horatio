"""Game-night check-in (issue #421): who came to each of a troupe's scheduled games,
and the start of their night on the Play View.

Staff open a game's check-in, which gives the door a short code, and a QR code of a
link to it. A player scans or types the code, or taps Check in on the game, picks
the character they are playing tonight, and lands in its Play View. Staff can check
a character in or out by hand too. Check-in opens from OPENS_BEFORE the game starts
and works until it ends. A new code stops the old one working, and so does closing
check-in.

Checking in starts or joins the character's night as the Play View does
(horatio.play): its game now, if that has no taps yet or only tonight's; otherwise
a reset ends the last game, kept with its log, and starts the next. Blood starts as
the Play View has it: the troupe's "Blood at the start of a game", or half if the
character fed short and the troupe tracks feeding. Willpower starts full after a
complete day's rest (MET: VtM core, p. 288). The player says whether the character
had one; if not, it starts where the last game left it. Checking in begins the night,
so the troupe's Retainer upkeep is taken then (horatio.retainer_upkeep).

Attendance is fact, apart from the RSVP (intent), and is what staff award a game's
XP from (horatio.api.checkin). The book suggests 3 to 5 XP a game, and no more than
8 to 10 a month (core, p. 108, "XP for Playing"), so an award that takes a character
past MONTHLY_XP earned in the calendar month is warned of, never refused. The month is
the troupe's, on its clock (horatio.troupe_zones.rule_zone, #1215). A troupe
may chart its game XP instead, cap it monthly, and record absentee games
(horatio.game_xp). An absentee game is its own kind of attendance, never counted as
having been there: ATTENDED picks out the characters who came.

Where the troupe chooses each character's source of abiding status at check-in
(issue #441), checking in fixes it for the night (horatio.play_status.fix_at_checkin).
An absentee game starts no night, so chooses none.
"""

import secrets
import uuid
from collections.abc import Iterable
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import ColumnElement, Date, and_, cast, func, literal, or_, select
from sqlalchemy.orm import InstrumentedAttribute, Session

from horatio import (
    audit,
    catch_up_xp,
    free_changes,
    item_expiry,
    lasting_conditions,
    play,
    play_status,
    retainer_upkeep,
    troupe_zones,
    xp_range,
)
from horatio.models import (
    Character,
    GameAttendance,
    PlayGame,
    ScheduledGame,
    Troupe,
    User,
    XpEntry,
)
from horatio.sheets import conflict, unprocessable

# Check-in can open this long before a game starts, and taps made on the Play View
# since then are tonight's.
OPENS_BEFORE = timedelta(hours=12)
# No 0 or O, 1 or I, to read off a sign in a dim room.
CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_LENGTH = 6
NOT_OPEN_YET = (
    f"Check-in opens {int(OPENS_BEFORE.total_seconds() // 3600)} hours before the game starts."
)
# The book's guidance (MET: VtM core, p. 108): 3 to 5 XP a game, and no more than
# 8 to 10 a month. Passing the higher figure is warned of.
GAME_XP = (3, 5)
MONTHLY_XP = 10
# Awards that are not XP earned in play: a new character's starting XP
# (horatio.sheets.start_character, restart_character), the top-up and extra a troupe
# gives on joining (horatio.xp_range.top_up, give_extra), and catch-up XP (horatio.catch_up_xp).
# Matched by how their reasons start.
NOT_EARNED = (xp_range.STARTING, "Top-up to ", "Extra XP on joining ", catch_up_xp.REASON)
# Attendance that was being there: not an absentee game (horatio.game_xp).
ATTENDED = GameAttendance.kind == "attended"


def now() -> datetime:
    return datetime.now(UTC)


def opens_at(game: ScheduledGame) -> datetime:
    return game.starts_at - OPENS_BEFORE


def can_open(game: ScheduledGame, at: datetime | None = None) -> bool:
    """Whether check-in can be open now: from OPENS_BEFORE the game starts until it ends."""
    at = at or now()
    return opens_at(game) <= at < game.ends_at


def is_open(game: ScheduledGame, at: datetime | None = None) -> bool:
    """Staff have opened check-in, and the game has not ended."""
    return game.checkin_code is not None and (at or now()) < game.ends_at


def tidy_code(raw: str) -> str:
    """A code as typed, in capitals, without the spaces or dashes a sign might show."""
    return "".join(c for c in raw.upper() if c.isalnum())


def game_for_code(db: Session, raw: str) -> ScheduledGame | None:
    """The game whose check-in is open with this code, if any."""
    code = tidy_code(raw)
    if len(code) != CODE_LENGTH:
        return None
    game = db.scalar(select(ScheduledGame).where(ScheduledGame.checkin_code == code))
    return game if game is not None and is_open(game) else None


def when(db: Session, game: ScheduledGame) -> str:
    """The game's day, for the log: "9 March 2030", in its troupe's time zone."""
    zone = troupe_zones.zone(db, db.get_one(Troupe, game.troupe_id))
    return f"{game.starts_at.astimezone(zone):%-d %B %Y}"


def open_checkin(db: Session, actor: User, game: ScheduledGame) -> None:
    """Open check-in with a new code, which stops any old one working."""
    if not can_open(game):
        if now() >= game.ends_at:
            raise unprocessable("That game is over.")
        raise unprocessable(NOT_OPEN_YET)
    while True:
        code = "".join(secrets.choice(CODE_LETTERS) for _ in range(CODE_LENGTH))
        if db.scalar(select(ScheduledGame.id).where(ScheduledGame.checkin_code == code)) is None:
            break
    game.checkin_code = code
    audit.record(db, actor, "play.checkin_opened", troupe_id=game.troupe_id, game=when(db, game))
    db.flush()


def close_checkin(db: Session, actor: User, game: ScheduledGame) -> None:
    if game.checkin_code is None:
        return
    game.checkin_code = None
    audit.record(db, actor, "play.checkin_closed", troupe_id=game.troupe_id, game=when(db, game))
    db.flush()


def left_willpower(db: Session, character: Character, night: PlayGame) -> int | None:
    """Willpower as the game before `night` ended; None, for full, before a first game."""
    before = db.scalar(
        select(PlayGame)
        .where(
            PlayGame.character_id == character.id,
            PlayGame.number < night.number,
            PlayGame.ended_at.is_not(None),
        )
        .order_by(PlayGame.number.desc())
        .limit(1)
    )
    value = before.state.get("willpower") if before is not None else None
    return value if isinstance(value, int) else None


def joined_night(db: Session, character: Character, game: ScheduledGame) -> PlayGame | None:
    """The character's game now on the Play View, if checking in to `game` would join
    it: it has no taps from before tonight."""
    current = play.current_game(db, character)
    if current is None or any(
        tap.happened_at < opens_at(game) for tap in play.game_events(db, current)
    ):
        return None
    return current


def start_night(
    db: Session, character: Character, actor: User, game: ScheduledGame, *, rested: bool
) -> PlayGame:
    """Start or join the character's night on the Play View: its game now, unless that
    has taps from before tonight, when a reset ends it and starts the next. The caller
    holds the character's lock."""
    if play.current_game(db, character) is not None and joined_night(db, character, game) is None:
        play.reset(db, character, actor, troupe_id=game.troupe_id)
    night = play.start_game(db, character)
    night.willpower_start = None if rested else left_willpower(db, character, night)
    if not play.game_events(db, night):
        # The night begins now, with the Beast traits its flaws give now: worked out
        # again for one checked in to before that nothing came of.
        night.beast_flaws = None
        limits = play.limits(db, character, night)
        night.beast_flaws = [dict(f) for f in limits.beast_flaws]
    db.flush()
    retainer_upkeep.begin(db, character, actor, night, at=now())
    return night


def attendance_of(db: Session, game: ScheduledGame, character: Character) -> GameAttendance | None:
    return db.scalar(
        select(GameAttendance).where(
            GameAttendance.game_id == game.id, GameAttendance.character_id == character.id
        )
    )


def check_in(
    db: Session,
    actor: User,
    game: ScheduledGame,
    character: Character,
    *,
    by_staff: bool,
    rested: bool,
    source: str | None = None,
) -> tuple[GameAttendance, bool]:
    """Record the character at the game and, while the game is not over, start its
    night, with its source of abiding status (`source`) where the troupe fixes it at
    check-in. Says whether it is new: checking in twice changes nothing. The caller
    holds the character's lock."""
    found = attendance_of(db, game, character)
    if found is not None and found.kind == "absentee":
        # It came after all: staff put right an absentee game.
        db.delete(found)
        db.flush()
    elif found is not None:
        return found, False
    night = start_night(db, character, actor, game, rested=rested) if now() < game.ends_at else None
    if night is not None:
        play_status.fix_at_checkin(db, actor, character, night, game, source, by_staff=by_staff)
    attendance = GameAttendance(
        game_id=game.id,
        character_id=character.id,
        checked_in_by=actor.id,
        by_staff=by_staff,
        play_game_id=night.id if night else None,
        rested=rested if night else None,
    )
    db.add(attendance)
    audit.record(
        db,
        actor,
        "play.checked_in",
        troupe_id=game.troupe_id,
        character_id=character.id,
        game=when(db, game),
    )
    db.flush()
    # The game that uses up its free changes ends them (horatio.free_changes).
    free_changes.notice(db, character)
    attended(db, character)
    return attendance, True


def mark_absentee(
    db: Session, actor: User, game: ScheduledGame, character: Character, *, by_staff: bool
) -> GameAttendance:
    """Record the character as absentee for the game (horatio.game_xp). Marking it
    twice changes nothing; a character who checked in came, and is not absentee."""
    found = attendance_of(db, game, character)
    if found is not None:
        if found.kind != "absentee":
            raise conflict(f"{character.name} checked in to this game, so it came.")
        return found
    attendance = GameAttendance(
        game_id=game.id,
        character_id=character.id,
        checked_in_by=actor.id,
        by_staff=by_staff,
        kind="absentee",
    )
    db.add(attendance)
    audit.record(
        db,
        actor,
        "play.absentee_marked",
        troupe_id=game.troupe_id,
        character_id=character.id,
        game=when(db, game),
    )
    db.flush()
    return attendance


def check_out(db: Session, actor: User, game: ScheduledGame, character: Character) -> None:
    """Take the character off the game's attendance, checked in or absentee. Its Play
    View is left as it is."""
    found = attendance_of(db, game, character)
    if found is None:
        return
    db.delete(found)
    audit.record(
        db,
        actor,
        "play.absentee_unmarked" if found.kind == "absentee" else "play.checked_out",
        troupe_id=game.troupe_id,
        character_id=character.id,
        game=when(db, game),
    )
    db.flush()


def attended(db: Session, character: Character) -> None:
    """The character's attendance was recorded: an item expiring after its games may
    have run out, or have one game left (horatio.item_expiry), and a lasting condition's
    games may be up (horatio.lasting_conditions). Checked here as well as by the
    delivery worker, for a check-in by hand after the game ended."""
    item_expiry.check_due(db, character_ids=[character.id])
    lasting_conditions.check_due(db, character_ids=[character.id])


def month_start(today: date) -> date:
    return today.replace(day=1)


def in_month(
    troupe: Troupe | None,
    created_at: InstrumentedAttribute[datetime],
    entered_on: InstrumentedAttribute[date],
    at: datetime | None = None,
    dated_in: ColumnElement[str] | None = None,
) -> ColumnElement[bool]:
    """An XP line made in the calendar month of `at` (now), on the troupe's clock
    (#1215). What counts is the moment it was made. A line's day (`entered_on`) is the
    day it was made on its own clock, `dated_in`, the troupe's unless given: an XP
    line's is its character's home troupe's (#1226), which needn't be this troupe, and
    a line from before then has UTC's. A line dated before the day it was made, such
    as one restored from a backup, which keeps the day it was first entered, counts
    only if its day is in the month too."""
    began = troupe_zones.month_began(troupe, at or now())
    first = began.date()
    zone = dated_in if dated_in is not None else literal(troupe_zones.rule_zone(troupe).key)
    made_on = cast(func.timezone(zone, created_at), Date)
    made_on_in_utc = cast(func.timezone(troupe_zones.UTC_NAME, created_at), Date)
    return and_(
        created_at >= began,
        or_(entered_on >= first, entered_on >= made_on, entered_on >= made_on_in_utc),
    )


def earned(
    db: Session, character_ids: Iterable[uuid.UUID], *within: ColumnElement[bool]
) -> dict[uuid.UUID, int]:
    """XP each character has been awarded, in all or `within` a time (`in_month`),
    corrections included. Starting XP, what joining a troupe gave and catch-up XP are
    left out, as they were not earned in play, and so are corrections to them. A game
    XP chart's bands count it in all (horatio.game_xp). A correction to a purchase or a
    line of creation takes back XP a flaw gave (a diablerie removing one), which was
    never awarded, so it is left out, as in horatio.xp_range.given_xp (#1279). So is a
    correction to self-entered XP, which isn't counted either (#1278)."""
    ids = list(character_ids)
    if not ids:
        return {}
    left_out = select(XpEntry.id).where(
        or_(
            XpEntry.kind.in_((*xp_range.SPENDING, "self_entered")),
            *(XpEntry.reason.startswith(start, autoescape=True) for start in NOT_EARNED),
        )
    )
    rows = db.execute(
        select(XpEntry.character_id, func.sum(XpEntry.amount))
        .where(
            XpEntry.character_id.in_(ids),
            XpEntry.kind.in_(("award", "correction")),
            XpEntry.corrects_id.is_(None) | XpEntry.corrects_id.not_in(left_out),
            *within,
            *(~XpEntry.reason.startswith(start, autoescape=True) for start in NOT_EARNED),
        )
        .group_by(XpEntry.character_id)
    )
    found = {character_id: int(total or 0) for character_id, total in rows}
    return {i: found.get(i, 0) for i in ids}


def earned_this_month(
    db: Session, character_ids: Iterable[uuid.UUID], troupe: Troupe | None
) -> dict[uuid.UUID, int]:
    """XP each character has earned in the calendar month so far, the troupe's month:
    what the book's monthly guidance counts."""
    dated_in = troupe_zones.home_rule_column(XpEntry.character_id)
    return earned(
        db, character_ids, in_month(troupe, XpEntry.created_at, XpEntry.entered_on, None, dated_in)
    )
