"""Where a scheduled game is held (issue #1379), and what an Elysium does to those
there (MET: VTM Vol. II Issue 1, pp. 129-132).

The Prince chooses each gathering's place (p. 129). Staff set a game's venue when
they schedule it or later: one of the troupe's locations (not a Haven), or a place
named in free text, such as a hired hall, with no effects; or none.

A game is held only at a location there on its day (#1637; horatio.map_dates). One already
chosen that has ended by then stays chosen, marked for staff to change, and nobody is told
the game is there.

Players never see the location record (horatio.locations), but a venue is told to
the troupe's members on the game, at check-in and on the Play View for the night: its
name, whether it is an Elysium, its prohibitions under the domain's courtesies, which
staff keep on the location ("Ignorance is never an excuse", p. 130), and what its
Elysium qualities do. The profile, which may be public, never names it.

Each Elysium quality's effect at a game is rules data on the quality
(horatio.rules.locations.AtGame), offered and never applied by itself:

- **Soothing** (p. 132): once a game, a character there takes off a Beast trait with
  a button on its Tracker. It is a Play View tap, so its Undo gives the trait back and
  the use with it;
- **reminders**, such as Intimidating Ground's Willpower to violate it: a line;
- **Traditional** (p. 132): staff are offered to give those there the fleeting status
  Courteous, once every three games: not to a character given it at either of the
  troupe's two games before;
- **Old Boy's Club** (p. 132): staff, if the evening passed without a Masquerade
  incident, are offered to give those there a dot of Fame for a month or two games,
  whichever is longer (a background change, horatio.downtime_effects).

A quality Damaged has switched off (p. 127) does nothing.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, locations, map_dates, play, sect_status, troupe_zones
from horatio.influence_effects import a_month_on
from horatio.models import (
    BackgroundChange,
    Character,
    GameAttendance,
    Location,
    PlayEvent,
    PlayGame,
    ScheduledGame,
    Troupe,
    User,
)
from horatio.rules.locations import AtGame
from horatio.sheets import conflict, unprocessable

# The longest name of a venue given in free text.
VENUE_NAME = 120
BEAST = "beast"


@dataclass(frozen=True)
class VenueQuality:
    """One of an Elysium's qualities, as those at a game there read it."""

    name: str
    text: str
    page: str | None
    at_game: AtGame | None


@dataclass(frozen=True)
class Venue:
    name: str
    # The troupe's location it is; None for a place named in free text.
    location_id: uuid.UUID | None
    elysium: bool
    prohibitions: str
    qualities: tuple[VenueQuality, ...]

    def with_effect(self, effect: str) -> list[VenueQuality]:
        return [q for q in self.qualities if q.at_game and q.at_game.effect == effect]


def venue_of(db: Session, game: ScheduledGame) -> Venue | None:
    """Where the game is held, with what it does; None for nowhere set, or a location
    ended by the day of the game."""
    if game.location_id is not None:
        location = db.get(Location, game.location_id)
        if location is not None and not map_dates.ended(location, day_of(db, game)):
            return venue_at(db, location)
    if game.venue_name:
        return Venue(game.venue_name, None, False, "", ())
    return None


def day_of(db: Session, game: ScheduledGame) -> date:
    """The day the game starts, on its troupe's clock."""
    return troupe_zones.rule_day(db.get(Troupe, game.troupe_id), game.starts_at)


def venue_at(db: Session, location: Location) -> Venue:
    elysium = location.elysium_since is not None
    held: list[VenueQuality] = []
    if elysium:
        troupe = db.get_one(Troupe, location.troupe_id)
        rules = locations.rules_for(db, troupe)
        off = set(location.damaged_off)
        for q in location.qualities:
            known = rules.qualities.get(q["name"])
            if known is None or known.kind != "elysium" or known.name in off:
                continue
            held.append(
                VenueQuality(
                    name=known.name,
                    text=known.at_game.text if known.at_game else known.text,
                    page=known.page,
                    at_game=known.at_game,
                )
            )
    return Venue(
        name=location.name,
        location_id=location.id,
        elysium=elysium,
        prohibitions=location.prohibitions if elysium else "",
        qualities=tuple(held),
    )


@dataclass(frozen=True)
class Choice:
    location: Location
    # It is there on the day of the game: False only for the one chosen already.
    there: bool


def choices(db: Session, troupe: Troupe, game: ScheduledGame) -> list[Choice]:
    """The troupe's locations the game can be held at: any but a Haven, there on its day,
    by name; and the one it is held at, whatever its dates."""
    day = day_of(db, game)
    found = db.scalars(
        select(Location)
        .where(Location.troupe_id == troupe.id, Location.kind != "haven")
        .order_by(Location.name)
    )
    offered = [Choice(loc, map_dates.there(loc, day)) for loc in found]
    return [c for c in offered if c.there or c.location.id == game.location_id]


def set_venue(
    db: Session,
    actor: User,
    troupe: Troupe,
    game: ScheduledGame,
    location_id: uuid.UUID | None,
    venue_name: str,
) -> None:
    """Hold the game at one of the troupe's locations, or a place named, or nowhere set."""
    name = " ".join(venue_name.split())
    if location_id is not None:
        location = db.get(Location, location_id)
        if location is None or location.troupe_id != troupe.id:
            raise unprocessable("Choose one of the troupe's locations.")
        if location.kind == "haven":
            raise unprocessable("A Haven is a character's own: hold the game somewhere else.")
        if location_id != game.location_id and not map_dates.there(location, day_of(db, game)):
            raise unprocessable(f"{location.name} isn't there on the day of the game.")
        name = ""
    if len(name) > VENUE_NAME:
        raise unprocessable(f"Name the place in {VENUE_NAME} characters or fewer.")
    if game.location_id == location_id and game.venue_name == name:
        return
    game.location_id = location_id
    game.venue_name = name
    db.flush()
    venue = venue_of(db, game)
    audit.record(
        db,
        actor,
        "troupe.game_venue",
        troupe_id=troupe.id,
        venue=venue.name if venue else "nowhere set",
        starts_at=game.starts_at.isoformat(),
    )


# --- Soothing, on the Play View -----------------------------------------------------------


@dataclass(frozen=True)
class Night:
    """The scheduled game a character's Play View game is, through its check-in."""

    game: ScheduledGame
    attendance: GameAttendance
    venue: Venue | None


def night_of(db: Session, character: Character, at: PlayGame | None) -> Night | None:
    """The scheduled game the character checked in to that started or joined its Play
    View game `at`; None for a game not begun by a check-in."""
    if at is None:
        return None
    found = db.execute(
        select(GameAttendance, ScheduledGame)
        .join(ScheduledGame, GameAttendance.game_id == ScheduledGame.id)
        .where(
            GameAttendance.character_id == character.id,
            GameAttendance.play_game_id == at.id,
            GameAttendance.kind == "attended",
        )
        .order_by(ScheduledGame.starts_at.desc())
        .limit(1)
    ).first()
    if found is None:
        return None
    attendance, game = found
    return Night(game, attendance, venue_of(db, game))


def soothed(db: Session, attendance: GameAttendance) -> bool:
    """Whether the character has taken its Beast trait off at this game: the tap is
    there and not undone."""
    if attendance.soothing_event_id is None:
        return False
    event = db.get(PlayEvent, attendance.soothing_event_id)
    return event is not None and not play.undone_already(db, event)


def soothe(db: Session, actor: User, character: Character) -> None:
    """Take a Beast trait off at a Soothing Elysium, once a game. The caller holds the
    character's lock."""
    game = play.current_game(db, character)
    night = night_of(db, character, game)
    if game is None or night is None:
        raise conflict("Only a character checked in to tonight's game can do that.")
    soothing = night.venue.with_effect("remove_beast") if night.venue else []
    if not soothing:
        raise conflict("Tonight's venue isn't a Soothing Elysium.")
    if soothed(db, night.attendance):
        raise conflict(f"{character.name} has taken a Beast trait off here this game already.")
    state = play.replay(play.limits(db, character, game), play.game_events(db, game)).state
    if state.get(BEAST, 0) < 1:
        raise conflict(f"{character.name} has no Beast traits to take off.")
    tap_id = uuid.uuid4()
    play.record(
        db,
        character,
        actor,
        [
            play.Tap(
                id=tap_id,
                happened_at=datetime.now(UTC),
                kind="change",
                game_id=game.id,
                tracker=BEAST,
                amount=-1,
                note=f"{soothing[0].name}: {night.venue.name if night.venue else ''}",
            )
        ],
    )
    event = db.scalar(select(PlayEvent).where(PlayEvent.client_id == tap_id))
    if event is None:  # pragma: no cover - recorded just above
        raise HTTPException(500, "The tap was not recorded.")
    night.attendance.soothing_event_id = event.id
    db.flush()


# --- what staff give at the end of the game -------------------------------------------------


@dataclass(frozen=True)
class Candidate:
    character: Character
    attendance: GameAttendance
    given: bool
    # Why it can't be given now; "" when it can.
    held_back: str


@dataclass(frozen=True)
class Offer:
    """An Elysium quality's gift to those at the game, for staff to confirm."""

    quality: VenueQuality
    at_game: AtGame
    candidates: list[Candidate]


def attendees(db: Session, game: ScheduledGame) -> list[tuple[GameAttendance, Character]]:
    return [
        (a, c)
        for a, c in db.execute(
            select(GameAttendance, Character)
            .join(Character, GameAttendance.character_id == Character.id)
            .where(GameAttendance.game_id == game.id, GameAttendance.kind == "attended")
        )
    ]


def games_before(db: Session, game: ScheduledGame, count: int) -> list[uuid.UUID]:
    """The troupe's `count` scheduled games that started before this one, latest first."""
    if count < 1:
        return []
    return list(
        db.scalars(
            select(ScheduledGame.id)
            .where(
                ScheduledGame.troupe_id == game.troupe_id,
                ScheduledGame.starts_at < game.starts_at,
            )
            .order_by(ScheduledGame.starts_at.desc())
            .limit(count)
        )
    )


def given_lately(
    db: Session, game: ScheduledGame, quality: str, every: int, character_ids: list[uuid.UUID]
) -> set[uuid.UUID]:
    """Those given the quality's gift at one of the troupe's games before this one,
    within `every` games of it."""
    earlier = games_before(db, game, every - 1)
    if not earlier or not character_ids:
        return set()
    return {
        a.character_id
        for a in db.scalars(
            select(GameAttendance).where(
                GameAttendance.game_id.in_(earlier),
                GameAttendance.character_id.in_(character_ids),
            )
        )
        if quality in a.venue_given
    }


def offers(db: Session, game: ScheduledGame) -> list[Offer]:
    """What the venue's Elysium qualities give those at the game, once it has started:
    each with those there, whether each has had it, and why not, if it can't."""
    venue = venue_of(db, game)
    if venue is None or game.starts_at > datetime.now(UTC):
        return []
    there = sorted(attendees(db, game), key=lambda r: r[1].name.lower())
    found: list[Offer] = []
    for quality in venue.qualities:
        at_game = quality.at_game
        if at_game is None or at_game.effect not in ("status", "background"):
            continue
        lately = (
            given_lately(db, game, quality.name, at_game.every, [c.id for _, c in there])
            if at_game.effect == "status"
            else set[uuid.UUID]()
        )
        candidates: list[Candidate] = []
        for attendance, character in there:
            given = quality.name in attendance.venue_given
            held_back = ""
            if not given and character.id in lately:
                held_back = f"Given {at_game.status} here within the last {at_game.every} games."
            candidates.append(Candidate(character, attendance, given, held_back))
        found.append(Offer(quality, at_game, candidates))
    return found


@dataclass(frozen=True)
class GiveResult:
    given: list[str]
    # Those it couldn't be given to, each with why.
    refused: list[tuple[str, str]]


def give(
    db: Session,
    actor: User,
    troupe: Troupe,
    game: ScheduledGame,
    quality_name: str,
    character_ids: list[uuid.UUID],
) -> GiveResult:
    """Give the quality's gift to those chosen of the characters at the game, skipping
    any already given it, and saying why for any it can't go to."""
    offer = next((o for o in offers(db, game) if o.quality.name == quality_name), None)
    if offer is None:
        raise unprocessable(f"Tonight's venue gives nothing as {quality_name}.")
    venue = venue_of(db, game)
    assert venue is not None
    wanted = set(character_ids)
    given: list[str] = []
    refused: list[tuple[str, str]] = []
    at_game = offer.at_game
    for candidate in offer.candidates:
        character = candidate.character
        if character.id not in wanted or candidate.given:
            continue
        if candidate.held_back:
            refused.append((character.name, candidate.held_back))
            continue
        if at_game.effect == "status":
            try:
                with db.begin_nested():
                    sect_status.add(
                        db,
                        actor,
                        character,
                        troupe,
                        name=at_game.status,
                        patron_text=f"{venue.name} ({offer.quality.name} Elysium)",
                        place=venue.name,
                        reason=f"For the game at {venue.name}, a {offer.quality.name} Elysium.",
                        game_id=candidate.attendance.play_game_id,
                        acting="staff",
                    )
            except HTTPException as error:
                refused.append((character.name, str(error.detail)))
                continue
        else:
            starts = datetime.now(UTC)
            db.add(
                BackgroundChange(
                    character_id=character.id,
                    troupe_id=troupe.id,
                    trait=at_game.trait,
                    delta=at_game.delta,
                    source="elysium",
                    starts_at=starts,
                    games=at_game.games,
                    ends_at=a_month_on(starts, troupe_zones.rule_zone(troupe), at_game.months),
                    added_by=actor.id,
                )
            )
            audit.record(
                db,
                actor,
                "play.venue_gave",
                troupe_id=troupe.id,
                character_id=character.id,
                what=f"{at_game.trait} +{at_game.delta}",
                venue=venue.name,
                quality=offer.quality.name,
            )
        candidate.attendance.venue_given = {
            **candidate.attendance.venue_given,
            offer.quality.name: datetime.now(UTC).isoformat(),
        }
        given.append(character.name)
    db.flush()
    return GiveResult(given, refused)
