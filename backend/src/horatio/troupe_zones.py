"""A troupe's time zone (#1211): where its games' days fall, and its NPCs' days end.

Its storytellers choose one from the IANA list, as each person chooses their own in
Settings (horatio.preferences). A troupe that hasn't, as every troupe made before it
had none, uses its lead storyteller's, and UTC while they haven't chosen one either.
A new troupe starts with the zone of whoever made or asked for it, or their browser's.

Game times are kept as moments, never as a zone's clock (horatio.calendar_feed), so a
change of zone moves no game: it changes which day each falls on, here.

Everything that needs a troupe's zone asks here: `name` and `zone` for one troupe,
`names` for many at once, and `column` inside a query.

**Rule days and months** (#1215) are counted on the troupe's clock too: the night a
bond is on, a calendar month's game XP and Retainer upkeep, an influence effect's
month. A New York troupe's game at 11 pm on 31 October is still October's. They use
the troupe's own zone only (`rule_zone`, `rule_day`, `rule_column`): a troupe that has
none, as every troupe made before #1211, counts them in UTC, as they always were, not
on its lead's clock, so the rules don't change under it.

**Record days** (#1226) are dated on the same clock: an XP line's day, and a change to
a troupe's XP floor and ceiling (`date_xp_lines`), a quest's ending, a Boonbreaker's
appeal; and the day the age of a boon's debt is counted to and from, and the day an
export is made (#1764).
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo, available_timezones

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, event, func, inspect, select
from sqlalchemy.orm import InstrumentedAttribute, Session

from horatio import audit, preferences
from horatio.models import Character, Troupe, User, XpEntry, XpRangeEntry

UTC_NAME = "UTC"


@dataclass(frozen=True)
class Zones:
    # The troupe's zone now: the one its staff chose, else `default`.
    zone: str
    # Its zone with none chosen: its lead storyteller's, else UTC.
    default: str


def checked(value: str | None) -> str | None:
    """A zone as given, trimmed; None for none ("" clears it). 422 for one Horatio
    doesn't know."""
    value = (value or "").strip()
    if not value:
        return None
    if value not in available_timezones():
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, f"{value} is not a time zone Horatio knows."
        )
    return value


def words(zone: str) -> str:
    """A zone as people read it: "America/New York"."""
    return zone.replace("_", " ")


def lead_zone(user: User | None) -> str:
    """A lead storyteller's own zone, or UTC for one who chose none."""
    return (preferences.read(user).time_zone if user else None) or UTC_NAME


def names(db: Session, troupes: Sequence[Troupe]) -> dict[uuid.UUID, Zones]:
    """Each troupe's zone and its default, by its id, asking the database once for all
    their leads."""
    lead_ids = {t.lead_user_id for t in troupes}
    leads = (
        {u.id: u for u in db.scalars(select(User).where(User.id.in_(lead_ids)))} if lead_ids else {}
    )
    found: dict[uuid.UUID, Zones] = {}
    for t in troupes:
        default = lead_zone(leads.get(t.lead_user_id))
        found[t.id] = Zones(t.time_zone or default, default)
    return found


def name(db: Session, troupe: Troupe) -> str:
    """The troupe's zone, such as "America/New_York"."""
    return troupe.time_zone or lead_zone(db.get(User, troupe.lead_user_id))


def zone(db: Session, troupe: Troupe | None) -> ZoneInfo:
    """The troupe's zone, to put a moment on its clock; UTC with no troupe."""
    return ZoneInfo(name(db, troupe) if troupe else UTC_NAME)


def column() -> ColumnElement[str]:
    """The troupe's zone in a query over `troupes`, as `name` decides it."""
    lead = (
        select(User.preferences["time_zone"].astext)
        .where(User.id == Troupe.lead_user_id)
        .correlate(Troupe)
        .scalar_subquery()
    )
    return func.coalesce(Troupe.time_zone, lead, UTC_NAME)


def rule_zone(troupe: Troupe | None) -> ZoneInfo:
    """The zone the troupe's rule days and months are counted in: its own, or UTC for a
    troupe that has none, or no troupe."""
    return ZoneInfo(troupe.time_zone if troupe is not None and troupe.time_zone else UTC_NAME)


def now() -> datetime:
    """The current time; tests replace this."""
    return datetime.now(UTC)


def rule_day(troupe: Troupe | None, at: datetime | None = None) -> date:
    """The day `at` (now) falls on, on the troupe's rule clock."""
    return (at or now()).astimezone(rule_zone(troupe)).date()


def own_day(user: User | None, at: datetime | None = None) -> date:
    """The day `at` (now) falls on for a person, for what is theirs and no troupe's: in
    their own zone, or UTC while they have chosen none."""
    return (at or now()).astimezone(ZoneInfo(lead_zone(user))).date()


def month_began(troupe: Troupe | None, at: datetime | None = None) -> datetime:
    """The moment the calendar month of `at` (now) began, on the troupe's rule clock."""
    zone = rule_zone(troupe)
    day = (at or now()).astimezone(zone).date().replace(day=1)
    return datetime.combine(day, datetime.min.time(), zone)


def rule_column() -> ColumnElement[str]:
    """The troupe's rule zone in a query over `troupes`, as `rule_zone` decides it."""
    return func.coalesce(Troupe.time_zone, UTC_NAME)


def home_of(db: Session, character: Character) -> Troupe | None:
    """The troupe whose clock dates the character's records: its home troupe, or the
    troupe an NPC belongs to; None for a character in neither."""
    troupe_id = character.home_troupe_id or character.owner_troupe_id
    return db.get(Troupe, troupe_id) if troupe_id else None


def home_rule_column(character_id: InstrumentedAttribute[uuid.UUID]) -> ColumnElement[str]:
    """The rule zone of a character's troupe in a query, as `home_of` finds it: UTC for
    a character in none."""
    home = func.coalesce(Character.home_troupe_id, Character.owner_troupe_id)
    found = (
        select(rule_column())
        .select_from(Character)
        .join(Troupe, Troupe.id == home)
        .where(Character.id == character_id)
        .scalar_subquery()
    )
    return func.coalesce(found, UTC_NAME)


@event.listens_for(Session, "before_flush")
def date_xp_lines(session: Session, *_: object) -> None:
    """Date each new XP line on its character's home troupe's clock, and each change to
    a troupe's XP floor and ceiling on that troupe's (#1226): an award made at 11 pm on
    31 October to a character of a New York troupe is dated the 31st. A line given its
    day, such as one restored from a backup, keeps it. The column's own default, the
    database's day, is for lines added without the ORM."""
    for found in session.new:
        if not isinstance(found, XpEntry | XpRangeEntry):
            continue
        # Read without loading: a flush cannot load what it is about to write.
        kept = inspect(found).dict
        if kept.get("entered_on") is not None:
            continue
        if isinstance(found, XpRangeEntry):
            troupe = session.get(Troupe, kept["troupe_id"])
        else:
            character = session.get(Character, kept["character_id"])
            troupe = home_of(session, character) if character else None
        found.entered_on = rule_day(troupe)


def set_zone(db: Session, user: User, troupe: Troupe, value: str | None) -> None:
    """Set the troupe's zone, or with None or "", clear it to use its lead's. The
    caller checks who may."""
    value = checked(value)
    if value == troupe.time_zone:
        return
    troupe.time_zone = value
    if value is None:
        audit.record(
            db, user, "troupe.time_zone_cleared", troupe_id=troupe.id, zone=words(name(db, troupe))
        )
    else:
        audit.record(db, user, "troupe.time_zone_set", troupe_id=troupe.id, zone=words(value))
