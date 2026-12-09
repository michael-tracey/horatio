"""Breaches of Elysium (MET: VTM pp. 385-386, #1381), recorded by a troupe's staff on
the location where one happened.

- **The violator** gains Disgraced for a year and a day, whatever its intent; a name
  alone gains nothing, as Horatio keeps no sheet for it.
- **The site** forever loses its sanctity: it stops being an Elysium, its Elysium
  qualities go, and Horatio refuses to make it one again (horatio.locations).
- **The domain**: if the Kindred public knows of the breach and no fitting punishment
  comes within 30 days, every vampire resident of the domain gains Disgraced for three
  months, or six where the domain builds a new Elysium or gathers at other Elysiums
  meanwhile. Horatio shows staff the 30-day clock of a public breach; they mark it
  punished, or once it has run out, disgrace the residents (the troupe's PCs in play
  whose sect has status, the violator aside) or spare them. Nothing happens unasked.

Every step goes in the troupe's log, under the location, and each Disgraced in its
holder's log.
"""

import uuid
from dataclasses import dataclass, replace
from datetime import date, timedelta

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, locations, sect_status, troupe_zones
from horatio.models import Character, ElysiumBreach, HeldStatus, Location, Troupe, User
from horatio.renames import add_months
from horatio.sheets import conflict, lock_character, unprocessable

PAGE = "MET: VTM p. 386"
# A public breach left unpunished this long disgraces the domain.
CLOCK_DAYS = 30
# How long the domain's residents hold Disgraced: three months, or six (p. 386).
RESIDENT_MONTHS = (3, 6)


def violator_ends(happened_on: date) -> date:
    """A year and a day from the breach."""
    return add_months(happened_on, 12) + timedelta(days=1)


def of_location(db: Session, location_id: uuid.UUID) -> list[ElysiumBreach]:
    return list(
        db.scalars(
            select(ElysiumBreach)
            .where(ElysiumBreach.location_id == location_id)
            .order_by(ElysiumBreach.happened_on, ElysiumBreach.id)
        )
    )


def barred(db: Session, location_id: uuid.UUID) -> ElysiumBreach | None:
    """The breach that bars the location from being an Elysium, if any."""
    found = of_location(db, location_id)
    return found[0] if found else None


@dataclass(frozen=True)
class Clock:
    """A public breach's 30 days: the last day a punishment comes in time, and whether
    they have run out with none."""

    deadline: date
    run_out: bool


def clock(breach: ElysiumBreach, today: date) -> Clock | None:
    """The 30-day clock of a public breach still open; None once staff closed it, or
    for a breach the public never knew of."""
    if not breach.public or breach.outcome is not None:
        return None
    deadline = breach.happened_on + timedelta(days=CLOCK_DAYS)
    return Clock(deadline, today > deadline)


def violator_text(db: Session, breach: ElysiumBreach) -> str:
    if breach.violator_id is not None:
        character = db.get(Character, breach.violator_id)
        if character is not None:
            return character.name
    return breach.violator_name or "someone unknown"


def record(
    db: Session,
    user: User,
    troupe: Troupe,
    location: Location,
    *,
    violator_id: uuid.UUID | None,
    violator_name: str,
    happened_on: date,
    public: bool,
    story: str,
) -> tuple[ElysiumBreach, list[str]]:
    """Record a breach of the Elysium: the violator gains Disgraced for a year and a
    day, and the site is an Elysium no more. Returns it, and what staff should know:
    a violator with no status gains no Disgraced."""
    if location.elysium_since is None:
        raise unprocessable(f"{location.name} is not an Elysium: only an Elysium is breached.")
    today = troupe_zones.rule_day(troupe)
    if happened_on > today:
        raise unprocessable("A breach can't be recorded before it happens.")
    violator_name = " ".join(violator_name.split())
    violator = locations.checked_character(db, troupe, violator_id, None, "violator")
    if violator is None and not violator_name:
        raise unprocessable("Say who breached it: pick a character, or name them.")
    notes: list[str] = []
    breach = ElysiumBreach(
        troupe_id=troupe.id,
        location_id=location.id,
        violator_id=violator.id if violator else None,
        violator_name=violator.name if violator else violator_name,
        happened_on=happened_on,
        public=public,
        story=story.strip(),
        recorded_by=user.id,
    )
    db.add(breach)
    db.flush()
    if violator is not None:
        held = disgrace(
            db,
            user,
            violator,
            location,
            given_on=happened_on,
            ends_on=violator_ends(happened_on),
            story=breach.story,
            reason=f"Breached Elysium at {location.name} ({PAGE}).",
        )
        if held is None:
            notes.append(f"{violator.name} has no status, so gains no Disgraced.")
        else:
            breach.held_status_id = held.id

    rules = locations.rules_for(db, troupe)
    draft = locations.draft_of(location)
    kept = [q for q in draft.qualities if locations.kind_of(rules, q.name) != "elysium"]
    lost = [locations.quality_text(q) for q in draft.qualities if q not in kept]
    locations.apply(location, replace(draft, elysium_since=None, qualities=kept))
    audit.record(
        db,
        user,
        "location.breached",
        troupe_id=troupe.id,
        violator=breach.violator_name,
        happened_on=happened_on.isoformat(),
        public=public,
        lost=", ".join(lost),
        **locations.describe(location),
    )
    db.flush()
    return breach, notes


def disgrace(
    db: Session,
    user: User,
    character: Character,
    location: Location,
    *,
    given_on: date,
    ends_on: date,
    story: str,
    reason: str,
) -> HeldStatus | None:
    """Give the character Disgraced for the breach, ending on `ends_on`. None for a
    character with no status, which holds none."""
    lock_character(db, character.id)
    try:
        return sect_status.add(
            db,
            user,
            character,
            sect_status.home_troupe(db, character),
            name=sect_status.DISGRACED,
            patron_text=f"Breach of Elysium at {location.name}",
            place=location.name,
            given_on=given_on,
            story=story,
            reason=reason,
            acting="staff",
            ends_on=ends_on,
        )
    except HTTPException:
        return None


def open_breach(db: Session, location: Location, breach_id: uuid.UUID) -> ElysiumBreach:
    breach = db.get(ElysiumBreach, breach_id)
    if breach is None or breach.location_id != location.id:
        raise unprocessable("That is not a breach of this location.")
    if breach.outcome is not None:
        raise conflict("That breach is settled already.")
    return breach


def punished(
    db: Session, user: User, troupe: Troupe, location: Location, breach_id: uuid.UUID
) -> None:
    """Staff say the violator was punished as it deserved: the domain is spared."""
    breach = open_breach(db, location, breach_id)
    breach.outcome = "punished"
    breach.closed_on = troupe_zones.rule_day(troupe)
    audit.record(
        db,
        user,
        "location.breach_punished",
        troupe_id=troupe.id,
        violator=violator_text(db, breach),
        **locations.describe(location),
    )
    db.flush()


def residents(db: Session, troupe: Troupe, breach: ElysiumBreach) -> list[Character]:
    """The domain's vampire residents: the troupe's PCs in play, but the violator."""
    query = select(Character).where(
        Character.home_troupe_id == troupe.id,
        Character.kind == "pc",
        Character.status == "active",
    )
    if breach.violator_id is not None:
        query = query.where(Character.id != breach.violator_id)
    return list(db.scalars(query.order_by(Character.name)))


def unpunished(
    db: Session,
    user: User,
    troupe: Troupe,
    location: Location,
    breach_id: uuid.UUID,
    *,
    months: int | None,
) -> list[str]:
    """Once a public breach's 30 days have run out with no punishment: staff disgrace
    the domain's residents for `months` (3, or 6), or with None spare them. Says who
    gained Disgraced."""
    breach = open_breach(db, location, breach_id)
    today = troupe_zones.rule_day(troupe)
    running = clock(breach, today)
    if running is None:
        raise conflict("Only a breach the Kindred public knows of disgraces the domain.")
    if not running.run_out:
        raise conflict(
            f"The domain has until {running.deadline.isoformat()} to punish the breach ({PAGE})."
        )
    breach.closed_on = today
    if months is None:
        breach.outcome = "residents_spared"
        audit.record(
            db,
            user,
            "location.breach_spared",
            troupe_id=troupe.id,
            violator=violator_text(db, breach),
            **locations.describe(location),
        )
        db.flush()
        return []
    if months not in RESIDENT_MONTHS:
        raise unprocessable("The residents hold Disgraced for three months, or six.")
    disgraced: list[str] = []
    for character in residents(db, troupe, breach):
        held = disgrace(
            db,
            user,
            character,
            location,
            given_on=today,
            ends_on=add_months(today, months),
            story=f"The domain left a breach of Elysium at {location.name} unpunished.",
            reason=f"The breach of Elysium at {location.name} went unpunished ({PAGE}).",
        )
        if held is not None:
            disgraced.append(character.name)
    breach.outcome = "residents_disgraced"
    breach.residents_months = months
    audit.record(
        db,
        user,
        "location.breach_unpunished",
        troupe_id=troupe.id,
        violator=violator_text(db, breach),
        months=months,
        residents=", ".join(disgraced),
        **locations.describe(location),
    )
    db.flush()
    return disgraced


def overdue(db: Session, troupe: Troupe) -> list[ElysiumBreach]:
    """The troupe's public breaches whose 30 days have run out with no punishment, for
    its staff's waiting list."""
    today = troupe_zones.rule_day(troupe)
    return [
        b
        for b in db.scalars(
            select(ElysiumBreach)
            .where(
                ElysiumBreach.troupe_id == troupe.id,
                ElysiumBreach.public,
                ElysiumBreach.outcome.is_(None),
                ElysiumBreach.happened_on < today - timedelta(days=CLOCK_DAYS),
            )
            .order_by(ElysiumBreach.happened_on)
        )
        if (c := clock(b, today)) is not None and c.run_out
    ]
