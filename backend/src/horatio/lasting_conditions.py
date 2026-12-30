"""Lasting conditions on a character (issue #1372): what a power, a ritual or the
Storyteller leaves on a character that outlasts the game, with the book's clock.

Running staff put one on a character (TroupeAction.MANAGE_CONDITIONS): its name, what
it does, where it came from and who put it there, and when it ends:

- **clock**: after a number of games or months, whichever is longer, as the book words
  most of them ("two games or one month", MET: VTM pp. 127, 130, 183, 192-193). Its
  games are counted as an item's that expires after games (horatio.item_expiry): those a
  player's character comes to that start after it was set, or for an NPC, which never
  checks in, its troupe's. Its months run from the day it began on its troupe's clock
  (horatio.troupe_zones), as a status's do (horatio.sect_status).
- **date**: on a day staff choose, on its troupe's clock.
- **staff**: until staff end it, as Conditioning stays until broken (pp. 135-136).

**Hidden or shown.** A shown condition is on the character's sheet and its Play View's
Tracker, with when it ends. A hidden one (an implanted command its victim doesn't know
of) is seen by running staff only: never by its player, a narrator, or the person an NPC
is assigned to, and its log entries are left out of the player's view of the character's
log. A player who is also staff never sees one on their own character, nor sets one.

**A flaw for a while** (p. 235): a condition can name a flaw from the catalogue, shown
with the character's flaws until it ends. It is not a trait on the sheet, so it costs
and refunds no XP. What Play counts for some flaws (Notoriety, Conspicuous Consumption) it
counts for one given this way too, while it lasts (`flaws_on`).

Staff end one early; a clock or a date ends it by itself. `check_due` finds those whose
end has come and ends them; it runs from the delivery worker and from check-in, as item
expiry does. An ended condition stays, as the character's history; its troupe's log
records setting and ending each one.

**Presets** for the book's cases fill in a condition's name, page and clock:
`rules/data/bns_met_vampire_conditions.toml`.
"""

import tomllib
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from functools import cache

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from horatio import audit, item_expiry, request_cache, troupe_zones
from horatio.models import (
    Answer,
    Character,
    CharacterCondition,
    CycleParticipant,
    Response,
    SceneCharacter,
    Submission,
    Troupe,
    TroupeMembership,
    User,
)
from horatio.permissions import TroupeAction, may, troupe_role
from horatio.renames import add_months
from horatio.rules.files import DATA_DIR
from horatio.sheets import rules_for, unprocessable

PRESETS_FILE = DATA_DIR / "bns_met_vampire_conditions.toml"
KINDS = ("clock", "date", "staff")
MOST_GAMES = 100
MOST_MONTHS = 120

# The log's actions; a hidden condition's are their own, so the player's view of the
# character's log can leave them out (horatio.api.character_log).
ADDED, ENDED = "condition.added", "condition.ended"
ADDED_HIDDEN, ENDED_HIDDEN = "condition.added_hidden", "condition.ended_hidden"
HIDDEN_ACTIONS = (ADDED_HIDDEN, ENDED_HIDDEN)


def now() -> datetime:
    """The current time; tests replace this."""
    return datetime.now(UTC)


# --- presets -------------------------------------------------------------------------------


@dataclass(frozen=True)
class Preset:
    key: str
    name: str
    source: str
    effect: str
    page: str
    ends: str
    games: int | None
    months: int | None
    hidden: bool
    flaw: str | None


@cache
def presets() -> tuple[Preset, ...]:
    """The book's conditions, in the book's order."""
    raw = tomllib.loads(PRESETS_FILE.read_text())
    return tuple(
        Preset(
            key=p["key"],
            name=p["name"],
            source=p.get("source", ""),
            effect=p.get("effect", ""),
            page=p.get("page", ""),
            ends=p["ends"],
            games=p.get("games"),
            months=p.get("months"),
            hidden=p.get("hidden", False),
            flaw=p.get("flaw"),
        )
        for p in sorted(raw["presets"], key=lambda p: page_number(p.get("page", "")))
    )


def page_number(page: str) -> int:
    digits = "".join(c if c.isdigit() else " " for c in page).split()
    return int(digits[0]) if digits else 0


def preset(key: str) -> Preset | None:
    return next((p for p in presets() if p.key == key), None)


# --- who --------------------------------------------------------------------------------------


def home_troupe(db: Session, character: Character) -> Troupe | None:
    """Its home troupe, or the troupe an NPC belongs to."""
    troupe_id = character.home_troupe_id or character.owner_troupe_id
    return db.get(Troupe, troupe_id) if troupe_id else None


def staff_troupe(db: Session, user: User, character: Character) -> Troupe | None:
    """The troupe whose running staff `user` is, of those the character is in now (its
    home first): where a condition they set is kept and logged. None if they are none
    of those troupes' running staff, or the character is their own."""
    if character.kind == "pc" and character.player_id == user.id:
        return None
    troupes: list[Troupe] = []
    if home := home_troupe(db, character):
        troupes.append(home)
    troupes += [
        t
        for t in db.scalars(
            select(Troupe)
            .join(TroupeMembership, TroupeMembership.troupe_id == Troupe.id)
            .where(
                TroupeMembership.character_id == character.id,
                TroupeMembership.left_at.is_(None),
            )
            .order_by(Troupe.name)
        )
        if t not in troupes
    ]
    for troupe in troupes:
        if troupe.archived_at is None and may(
            user, troupe_role(db, user, troupe), TroupeAction.MANAGE_CONDITIONS, troupe
        ):
            return troupe
    return None


# --- when it ends ----------------------------------------------------------------------------


def day_text(day: date) -> str:
    return f"{day:%-d %B %Y}"


def plural(n: int, word: str) -> str:
    return f"1 {word}" if n == 1 else f"{n} {word}s"


def lasts_text(row: CharacterCondition) -> str:
    """How long it lasts, as set: "2 games or 1 month, whichever is longer", "until
    30 November 2026", "until staff end it"."""
    if row.ends == "date":
        assert row.ends_on is not None
        return f"until {day_text(row.ends_on)}"
    if row.ends == "staff":
        return "until staff end it"
    parts = [plural(n, w) for n, w in ((row.games, "game"), (row.months, "month")) if n]
    if len(parts) == 2:
        return f"{parts[0]} or {parts[1]}, whichever is longer"
    return parts[0] if parts else "until its next check"


@dataclass(frozen=True)
class Standing:
    """Where a condition stands at a moment: over, or what is left of it."""

    over: bool
    # In words: "Ends after 1 more game, and not before 8 January 2027".
    text: str
    games_left: int | None = None
    not_before: date | None = None


def games_since(db: Session, row: CharacterCondition, character: Character, at: datetime) -> int:
    """The games counted toward its end: those its player's character came to since it
    was set, or for an NPC, its troupe's."""
    if character.kind == "pc":
        return item_expiry.attended_games(db, character.id, row.created_at, at)
    return item_expiry.troupe_games(db, row.troupe_id, row.created_at, at)


def standing(
    db: Session, row: CharacterCondition, character: Character, at: datetime | None = None
) -> Standing:
    at = at or now()
    troupe = db.get(Troupe, row.troupe_id)
    if row.ended_at is not None:
        ended = troupe_zones.rule_day(troupe, row.ended_at)
        return Standing(over=True, text=f"Ended {day_text(ended)}")
    if row.ends == "staff":
        return Standing(over=False, text="Until staff end it")
    today = troupe_zones.rule_day(troupe, at)
    if row.ends == "date":
        assert row.ends_on is not None
        return Standing(over=today >= row.ends_on, text=f"Ends {day_text(row.ends_on)}")
    left = max(0, (row.games or 0) - games_since(db, row, character, at)) if row.games else 0
    not_before = add_months(row.began_on, row.months) if row.months else None
    waiting = not_before is not None and today < not_before
    parts = [f"after {plural(left, 'more game')}"] if left else []
    if waiting:
        assert not_before is not None
        parts.append(f"not before {day_text(not_before)}")
    over = left == 0 and not waiting
    return Standing(
        over=over,
        text="Ends now" if over else "Ends " + ", and ".join(parts),
        games_left=left if row.games else None,
        not_before=not_before,
    )


# --- setting and ending ----------------------------------------------------------------------


@dataclass(frozen=True)
class Asked:
    """A condition as staff set it."""

    name: str
    effect: str = ""
    source: str = ""
    source_by: str = ""
    page: str = ""
    preset: str | None = None
    flaw: str | None = None
    hidden: bool = False
    ends: str = "staff"
    games: int | None = None
    months: int | None = None
    ends_on: date | None = None
    response_id: uuid.UUID | None = None
    scene_id: uuid.UUID | None = None


def flaws(db: Session, character: Character) -> list[str]:
    """The flaws in the character's catalogue, for a condition to give for a while."""
    return sorted(
        {t.name for t in rules_for(db, character).rule_set.traits.values() if t.category == "flaws"}
    )


def checked(db: Session, character: Character, troupe: Troupe, asked: Asked) -> Asked:
    """The condition, trimmed and checked, or 422."""
    name = asked.name.strip()
    if not name:
        raise unprocessable("Name the condition.")
    if asked.preset is not None and preset(asked.preset) is None:
        raise unprocessable("There is no such condition in the book's list.")
    flaw = (asked.flaw or "").strip() or None
    if flaw is not None and flaw not in flaws(db, character):
        raise unprocessable(f"{flaw} isn't a flaw {character.name} could have.")
    if asked.ends not in KINDS:
        raise unprocessable(
            "A condition ends after games or months, on a day, or when staff end it."
        )
    games = months = ends_on = None
    if asked.ends == "clock":
        games, months = asked.games or None, asked.months or None
        if games is None and months is None:
            raise unprocessable("Say how many games or months it lasts.")
        if games is not None and not 1 <= games <= MOST_GAMES:
            raise unprocessable(f"It lasts 1 to {MOST_GAMES} games.")
        if months is not None and not 1 <= months <= MOST_MONTHS:
            raise unprocessable(f"It lasts 1 to {MOST_MONTHS} months.")
    if asked.ends == "date":
        ends_on = asked.ends_on
        if ends_on is None or ends_on <= troupe_zones.rule_day(troupe, now()):
            raise unprocessable("Choose a day after today for it to end.")
    if asked.response_id is not None and not from_response(db, character, asked.response_id):
        raise unprocessable(f"That downtime response isn't {character.name}'s.")
    if asked.scene_id is not None and not in_scene(db, character, asked.scene_id):
        raise unprocessable(f"{character.name} isn't in that scene.")
    return Asked(
        name=name,
        effect=asked.effect.strip(),
        source=asked.source.strip(),
        source_by=asked.source_by.strip(),
        page=asked.page.strip(),
        preset=asked.preset,
        flaw=flaw,
        hidden=asked.hidden,
        ends=asked.ends,
        games=games,
        months=months,
        ends_on=ends_on,
        response_id=asked.response_id,
        scene_id=asked.scene_id,
    )


def from_response(db: Session, character: Character, response_id: uuid.UUID) -> bool:
    return (
        db.scalar(
            select(func.count())
            .select_from(Response)
            .join(Answer, Response.answer_id == Answer.id)
            .join(Submission, Answer.submission_id == Submission.id)
            .join(CycleParticipant, Submission.participant_id == CycleParticipant.id)
            .where(Response.id == response_id, CycleParticipant.character_id == character.id)
        )
        or 0
    ) > 0


def in_scene(db: Session, character: Character, scene_id: uuid.UUID) -> bool:
    return (
        db.scalar(
            select(func.count())
            .select_from(SceneCharacter)
            .where(SceneCharacter.scene_id == scene_id, SceneCharacter.character_id == character.id)
        )
        or 0
    ) > 0


def add(
    db: Session, user: User, character: Character, troupe: Troupe, asked: Asked
) -> CharacterCondition:
    """Put the condition on the character, logged in `troupe`."""
    asked = checked(db, character, troupe, asked)
    row = CharacterCondition(
        character_id=character.id,
        troupe_id=troupe.id,
        name=asked.name,
        effect=asked.effect,
        source=asked.source,
        source_by=asked.source_by,
        page=asked.page,
        preset=asked.preset,
        flaw=asked.flaw,
        hidden=asked.hidden,
        began_on=troupe_zones.rule_day(troupe, now()),
        ends=asked.ends,
        games=asked.games,
        months=asked.months,
        ends_on=asked.ends_on,
        added_by=user.id,
        response_id=asked.response_id,
        scene_id=asked.scene_id,
    )
    db.add(row)
    db.flush()
    audit.record(
        db,
        user,
        ADDED_HIDDEN if row.hidden else ADDED,
        troupe_id=troupe.id,
        character_id=character.id,
        condition=row.name,
        lasts=lasts_text(row),
    )
    return row


def end(
    db: Session,
    actor: User | None,
    row: CharacterCondition,
    character: Character,
    how: str = "staff",
    at: datetime | None = None,
) -> None:
    """End it: by staff early, or by its clock or day."""
    row.ended_at = at or now()
    row.ended_how = how
    row.ended_by = actor.id if actor else None
    audit.record(
        db,
        actor,
        ENDED_HIDDEN if row.hidden else ENDED,
        troupe_id=row.troupe_id,
        character_id=character.id,
        condition=row.name,
        how="staff ended it early" if how == "staff" else "it ran its course",
    )
    db.flush()


def check_due(
    db: Session,
    at: datetime | None = None,
    *,
    character_ids: Sequence[uuid.UUID] | None = None,
) -> int:
    """End each condition whose clock or day has come, in troupes still running: only
    those of `character_ids`, when given. Rows another worker holds are left to it.
    Returns how many ended."""
    at = at or now()
    query = (
        select(CharacterCondition, Character)
        .join(Character, CharacterCondition.character_id == Character.id)
        .join(Troupe, CharacterCondition.troupe_id == Troupe.id)
        .where(
            CharacterCondition.ended_at.is_(None),
            CharacterCondition.ends.in_(("clock", "date")),
            Troupe.archived_at.is_(None),
        )
        .order_by(CharacterCondition.id)
        .with_for_update(of=CharacterCondition, skip_locked=True)
    )
    if character_ids is not None:
        query = query.where(CharacterCondition.character_id.in_(list(character_ids)))
    ended = 0
    for row, character in db.execute(query).all():
        if standing(db, row, character, at).over:
            end(db, None, row, character, how=row.ends, at=at)
            ended += 1
    db.flush()
    return ended


def check_due_now() -> int:
    """`check_due` in a session of its own, for the delivery worker."""
    from horatio.db import get_sessionmaker

    with get_sessionmaker()() as db:
        ended = check_due(db)
        db.commit()
        return ended


# --- reading ------------------------------------------------------------------------------


def of_character(
    db: Session, character: Character, *, hidden: bool, ended: bool = True
) -> list[CharacterCondition]:
    """The character's conditions, newest first: with the hidden ones for running staff,
    and the ended ones as its history."""
    query = select(CharacterCondition).where(CharacterCondition.character_id == character.id)
    if not hidden:
        query = query.where(CharacterCondition.hidden.is_(False))
    if not ended:
        query = query.where(CharacterCondition.ended_at.is_(None))
    return list(
        db.scalars(
            query.order_by(CharacterCondition.created_at.desc(), CharacterCondition.id.desc())
        )
    )


def current(
    db: Session, character: Character, *, hidden: bool, at: datetime | None = None
) -> list[tuple[CharacterCondition, Standing]]:
    """Those on the character now, each with where it stands: one whose end has come
    but the worker hasn't ended yet is left out."""
    found = [
        (row, standing(db, row, character, at))
        for row in of_character(db, character, hidden=hidden, ended=False)
    ]
    return [(row, s) for row, s in found if not s.over]


def flaws_on(db: Session, character: Character) -> list[str]:
    """The flaws its shown conditions give it now. A hidden one's is left out: what it
    changed would give it away to the player."""

    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, list[CharacterCondition]]:
        found: dict[uuid.UUID, list[CharacterCondition]] = {}
        for row in db.scalars(
            select(CharacterCondition)
            .where(
                CharacterCondition.character_id.in_(ids),
                CharacterCondition.flaw.is_not(None),
                CharacterCondition.hidden.is_(False),
                CharacterCondition.ended_at.is_(None),
            )
            .order_by(CharacterCondition.created_at, CharacterCondition.id)
        ):
            found.setdefault(row.character_id, []).append(row)
        return found

    rows = request_cache.read_ahead(db, "condition_flaws", character.id, read, [])
    return list(
        dict.fromkeys(r.flaw for r in rows if r.flaw and not standing(db, r, character).over)
    )


def ended_since(db: Session, character: Character, since: datetime) -> list[CharacterCondition]:
    """Those that ended since `since`, hidden ones too: for staff at check-in."""
    return list(
        db.scalars(
            select(CharacterCondition)
            .where(
                CharacterCondition.character_id == character.id,
                CharacterCondition.ended_at.is_not(None),
                CharacterCondition.ended_at >= since,
            )
            .order_by(CharacterCondition.ended_at.desc())
        )
    )
