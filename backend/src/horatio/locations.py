"""A troupe's locations (CONTEXT.md: Location): the Stock Locations that matter in
its chronicle, and its characters' Havens placed on the list. Its storytellers and
assistant storytellers keep them; players never see the record (#326 shows a
controller the names of their locations, and what their qualities give them).
A Haven's owner sees their own Haven, and sets its name, description, picture, address,
map link and advantages (#682): the same rules and log as staff's changes.
Before any troupe has accepted the character, there is no list to put it on: its
player keeps a draft with the character (#683), by the same rules, and the first
troupe to accept the character puts it on its list.

The rules (MET: VTM Vol. II Issue 1, pp. 117-133), as horatio.rules.locations has
them for the troupe:

- a location is standard, prestige or iconic, rated 1 to 5. A standard one has
  up to its rating in qualities, the others twice that; only an iconic one has
  iconic qualities, and none has more than one supernatural quality (p. 121);
- an Elysium has Elysium qualities: one, a second after a decade unviolated,
  then one more each century (p. 131);
- negative qualities go to ×3 (×4 for Damaged with Sturdy, Out of Code with
  Public Property), and staff may keep any of them secret (p. 127);
- a character controls up to five locations, and one more for each dot of
  Retainers (or Kinfolk) (p. 119). A Haven doesn't count (p. 117), nor, under the
  conglomerates house option, a parent whose every subsidiary the character
  controls. Going over is refused, or allowed and shown to staff, as the troupe
  sets it (`Troupe.location_limit`). Joint control counts for both controllers.

A change breaking a rule is refused with the reason. A quality a location already
has stays when the catalogue no longer offers it (an option switched off, a troupe
quality archived), and counts as a standard quality.

A location can have a day it begins and a day it ends (#1637; horatio.map_dates), burnt
down, say. One that has ended stays on the list, marked, with all it had, and its quests
under way go on; but it gives its controller nothing and doesn't count toward their limit,
no new quest, game or subsidiary is given it, and players no longer see it, a Haven's owner
included, who can put a new one on the list.

Every change goes in the troupe's audit log, naming the location, which is also
the location's own log. No event names a character, so none reaches a character's
log, which its player can read.
"""

import uuid
from collections import Counter
from collections.abc import Collection, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import Any

from fastapi import HTTPException
from sqlalchemy import ColumnElement, Date, and_, cast, func, or_, select
from sqlalchemy.orm import Session

from horatio import audit, links, map_dates, map_placement, place_history, troupe_zones
from horatio.influence_log import in_troupe
from horatio.models import AuditEvent, Character, Location, Troupe, TroupeLocationQuality, User
from horatio.rules import locations as catalogue
from horatio.rules.locations import (
    BASE_CONTROL,
    BOOK,
    CONTROL_BACKGROUNDS,
    LocationRules,
    Quality,
    Suggestion,
)
from horatio.sheets import conflict, sheet_rows, unprocessable

CONTROLS = ("character", "named", "none", "uncontrollable")
INFLUENCE_TYPES = ("elite", "underworld")
HAVEN = "Haven"
# The longest web address and map link a location keeps.
WEB_ADDRESS = 500
MAP_LINK = 1000


def suggestion_from(raw: dict[str, Any]) -> Suggestion:
    return catalogue.suggestion_from(raw, "suggestion")


def own_quality(row: TroupeLocationQuality) -> Quality:
    return Quality(
        name=row.name,
        kind=row.kind,  # type: ignore[arg-type]
        text=row.text,
        detail=row.detail,
        repeatable=row.repeatable,
        suggested=tuple(suggestion_from(s) for s in row.suggested),
        house=True,
    )


def own_qualities(db: Session, troupe_id: uuid.UUID) -> list[TroupeLocationQuality]:
    """The troupe's own qualities, archived ones too, by name."""
    return list(
        db.scalars(
            select(TroupeLocationQuality)
            .where(TroupeLocationQuality.troupe_id == troupe_id)
            .order_by(TroupeLocationQuality.name)
        )
    )


def rules_for(db: Session, troupe: Troupe) -> LocationRules:
    """The catalogue as the troupe plays it."""
    own = [own_quality(q) for q in own_qualities(db, troupe.id) if q.archived_at is None]
    return catalogue.played(catalogue.load_catalogue(), troupe.location_options_off, own)


def this_year() -> int:
    return datetime.now(UTC).year


def page(p: str | None) -> str:
    return f" ({BOOK}, p. {p})" if p else ""


# --- a location's fields ----------------------------------------------------------------


@dataclass
class QualityIn:
    name: str
    detail: str = ""


@dataclass
class NegativeIn:
    name: str
    level: int = 1
    secret: bool = False
    by: str = ""


@dataclass
class Draft:
    """Everything a location holds that staff set."""

    name: str
    kind: str = "standard"
    rating: int = 1
    parent_id: uuid.UUID | None = None
    qualities: list[QualityIn] = field(default_factory=list[QualityIn])
    negatives: list[NegativeIn] = field(default_factory=list[NegativeIn])
    control: str = "none"
    controller_id: uuid.UUID | None = None
    controller_name: str = ""
    joint_id: uuid.UUID | None = None
    joint_name: str = ""
    heir_id: uuid.UUID | None = None
    heir_name: str = ""
    influence_type: str | None = None
    influence_area: str = ""
    address: str = ""
    description: str = ""
    # Players who see it on a map see its description and picture there (#1608).
    details_shown: bool = False
    # What kind of place its pins show it as (horatio.pin_types).
    pin_type: str | None = None
    # When it began, when it ended, and the days before that it fades on the maps (#1637).
    starts_on: date | None = None
    ends_on: date | None = None
    fade_days: int | None = None
    web_address: str = ""
    map_link: str = ""
    feeding_block: str = ""
    locked: bool = False
    haven_of_id: uuid.UUID | None = None
    haven_advantages: list[str] = field(default_factory=list[str])
    elysium_since: int | None = None
    # An Elysium's prohibitions (p. 130), which players see on a game held here.
    prohibitions: str = ""
    # What a quest for it asks, in words (#1550).
    quest_requirements: str = ""
    notes: str = ""
    # The qualities Damaged has switched off, as staff chose them (p. 127).
    damaged_off: list[str] = field(default_factory=list[str])


SCALARS = (
    "name",
    "kind",
    "rating",
    "parent_id",
    "control",
    "controller_id",
    "controller_name",
    "joint_id",
    "joint_name",
    "heir_id",
    "heir_name",
    "influence_type",
    "influence_area",
    "address",
    "description",
    "details_shown",
    "pin_type",
    "starts_on",
    "ends_on",
    "fade_days",
    "web_address",
    "map_link",
    "feeding_block",
    "locked",
    "haven_of_id",
    "elysium_since",
    "prohibitions",
    "quest_requirements",
    "notes",
)


def draft_of(location: Location) -> Draft:
    return Draft(
        **{k: getattr(location, k) for k in SCALARS},
        qualities=[QualityIn(q["name"], q.get("detail", "")) for q in location.qualities],
        negatives=[
            NegativeIn(n["name"], n["level"], n.get("secret", False), n.get("by", ""))
            for n in location.negatives
        ],
        haven_advantages=list(location.haven_advantages),
        damaged_off=list(location.damaged_off),
    )


def tidy(text: str) -> str:
    return " ".join(text.split())


def tidied(draft: Draft) -> Draft:
    """The draft with its text trimmed, and what its control leaves out cleared."""
    draft.name = tidy(draft.name)
    for key in ("controller_name", "joint_name", "heir_name", "influence_area", "feeding_block"):
        setattr(draft, key, tidy(getattr(draft, key)))
    for key in (
        "address",
        "description",
        "web_address",
        "map_link",
        "prohibitions",
        "quest_requirements",
        "notes",
    ):
        setattr(draft, key, getattr(draft, key).strip())
    if draft.elysium_since is None:
        draft.prohibitions = ""
    draft.qualities = [QualityIn(tidy(q.name), tidy(q.detail)) for q in draft.qualities]
    draft.negatives = [
        NegativeIn(tidy(n.name), n.level, n.secret, tidy(n.by)) for n in draft.negatives
    ]
    if draft.control != "character":
        draft.controller_id = None
    if draft.control != "named":
        draft.controller_name = ""
    if draft.joint_id is not None:
        draft.joint_name = ""
    if draft.heir_id is not None:
        draft.heir_name = ""
    if draft.influence_type is None:
        draft.influence_area = ""
    if draft.haven_of_id is None:
        draft.haven_advantages = []
    # Damaged switches off only qualities the location has, and only while it is Damaged.
    held = {q.name for q in draft.qualities}
    damaged = any(n.name == "Damaged" for n in draft.negatives)
    draft.damaged_off = [q for q in dict.fromkeys(draft.damaged_off) if q in held and damaged]
    return draft


# --- the rules on one location ----------------------------------------------------------


def most_qualities(rules: LocationRules, draft: Draft) -> int:
    return catalogue.most_qualities(rules, draft.kind, draft.rating)


def type_name(rules: LocationRules, draft: Draft) -> str:
    return f"{rules.types[draft.kind].name.lower()} {draft.rating}"


def counted_qualities(rules: LocationRules, draft: Draft) -> int:
    """Its qualities that count toward its limit: not Elysium qualities, nor one
    that says it doesn't count (Derelict). One no longer offered counts."""
    found = 0
    for q in draft.qualities:
        known = rules.qualities.get(q.name)
        if known is None or (known.counts and known.kind != "elysium"):
            found += 1
    return found


def quality_problem(rules: LocationRules, draft: Draft, had: set[str], year: int) -> str | None:
    """Why the location's qualities break the rules, if they do."""
    if draft.kind == "haven":
        if draft.qualities:
            return (
                "A haven has its Haven's advantages, not qualities: make it a standard, "
                "prestige or iconic location to give it qualities."
            )
        return None
    names = Counter(q.name for q in draft.qualities)
    limit = most_qualities(rules, draft)
    for q in draft.qualities:
        if not q.name:
            return "Choose a quality."
        known = rules.qualities.get(q.name)
        if known is None:
            if q.name in had:
                continue
            return f"{q.name} isn't a location quality in this troupe."
        if known.kind == "iconic" and draft.kind != "iconic":
            return f"{q.name} is an iconic quality: only an iconic location has one{page('121')}."
        if known.kind == "elysium" and draft.elysium_since is None:
            return f"{q.name} is an Elysium quality: only an Elysium has one{page('131')}."
        lowest = rules.min_rating.get(q.name)
        if lowest is not None and draft.rating < lowest:
            return (
                f"{q.name} needs a location rated {lowest} or higher "
                "(house option: Limits on qualities)."
            )
        for other in known.excludes:
            if other in names:
                return f"{q.name} can't be held with {other}{page(known.page)}."
        if q.name in rules.per_qualities:
            most = catalogue.most_of(rules, q.name, limit)
            if names[q.name] > most:
                return (
                    f"A location that can have {limit} qualities has {q.name} at most "
                    f"{times(most)}: one for each {rules.per_qualities[q.name]} "
                    "(house option: Limits on qualities)."
                )
        elif known.repeatable:
            same = [x for x in draft.qualities if x.name == q.name and x.detail == q.detail]
            if len(same) > 1:
                what = f" for {q.detail}" if q.detail else ""
                other = known.detail.lower() or "detail"
                return f"This location has {q.name}{what} twice: give each another {other}."
        elif names[q.name] > 1:
            return f"A location has {q.name} only once{page(known.page)}."
    supernatural = [q.name for q in draft.qualities if kind_of(rules, q.name) == "supernatural"]
    if len(supernatural) > 1:
        both = " and ".join(supernatural)
        return f"A location has one supernatural quality at most{page('125')}, not {both}."
    counted = counted_qualities(rules, draft)
    if counted > limit:
        return (
            f"A {type_name(rules, draft)} location has at most {limit} qualities{page('121')}; "
            f"this one would have {counted}."
        )
    if draft.elysium_since is not None:
        if draft.elysium_since > year:
            return "An Elysium can't be unviolated since a year still to come."
        allowed = catalogue.elysium_qualities(year - draft.elysium_since)
        held = sum(1 for q in draft.qualities if kind_of(rules, q.name) == "elysium")
        if held > allowed:
            return (
                f"An Elysium unviolated since {draft.elysium_since} has "
                f"{allowed} Elysium {'quality' if allowed == 1 else 'qualities'}: one, a second "
                f"after a decade, and one more each century{page('131')}."
            )
    return None


def kind_of(rules: LocationRules, name: str) -> str:
    known = rules.qualities.get(name)
    return known.kind if known else "standard"


def times(n: int) -> str:
    return {1: "once", 2: "twice"}.get(n, f"{n} times")


def negative_problem(rules: LocationRules, draft: Draft) -> str | None:
    seen: set[str] = set()
    names = {q.name for q in draft.qualities}
    for n in draft.negatives:
        known = rules.negatives.get(n.name)
        if known is None:
            return f"{n.name or 'That'} isn't a negative quality."
        if n.name in seen:
            return f"Give {n.name} once, at its level."
        seen.add(n.name)
        most = catalogue.most_negative(rules, n.name, names)
        if not 1 <= n.level <= most:
            raised = f" ({most} with {known.raised_by})" if most > 3 else ""
            return f"{n.name} goes from ×1 to ×{min(most, 3)}{raised}{page(known.page)}."
    return None


def control_problem(draft: Draft) -> str | None:
    if draft.control not in CONTROLS:
        return "Choose who controls it."
    if draft.control == "character" and draft.controller_id is None:
        return "Choose the character who controls it."
    if draft.control == "named" and not draft.controller_name:
        return "Give the name of whoever controls it."
    has_joint = draft.joint_id is not None or bool(draft.joint_name)
    if has_joint and draft.control not in ("character", "named"):
        return "Joint control needs someone in control to share it with."
    if draft.joint_id is not None and draft.joint_id == draft.controller_id:
        return "Joint control is shared with someone else."
    if draft.kind == "haven" and draft.control == "uncontrollable":
        return "A haven is its owner's: it can't be uncontrollable."
    return None


def haven_problem(rules: LocationRules, draft: Draft) -> str | None:
    if draft.kind == "haven" and draft.haven_of_id is None:
        return "Choose whose Haven it is."
    if draft.kind == "haven" and draft.elysium_since is not None:
        return "A haven can't be an Elysium: make it a Stock Location first."
    if len(set(draft.haven_advantages)) != len(draft.haven_advantages):
        return f"A Haven has each advantage once{page_core('102')}."
    for name in draft.haven_advantages:
        if name not in rules.haven_advantages:
            return f"{name} isn't a Haven advantage."
    return None


def page_core(p: str) -> str:
    return f" (MET: VTM, p. {p})"


def problem(rules: LocationRules, draft: Draft, had: set[str], year: int) -> str | None:
    """Why the draft breaks the rules, before looking at anyone's sheet."""
    if not draft.name:
        return "Give the location a name."
    if draft.kind not in rules.types:
        return "Choose standard, prestige, iconic or haven."
    if not 1 <= draft.rating <= 5:
        return f"A location is rated 1 to 5{page('118')}."
    if draft.influence_type is not None and draft.influence_type not in INFLUENCE_TYPES:
        return "Its influence area is Elite or Underworld."
    return (
        quality_problem(rules, draft, had, year)
        or negative_problem(rules, draft)
        or control_problem(draft)
        or haven_problem(rules, draft)
        or map_dates.problem(draft.starts_on, draft.ends_on, draft.fade_days)
    )


# --- whether it is there ------------------------------------------------------------------


def today(db: Session, location: Location) -> date:
    """Today, on its troupe's clock."""
    return troupe_zones.rule_day(db.get(Troupe, location.troupe_id))


def ended(db: Session, location: Location) -> bool:
    """Whether it has ended by today."""
    return map_dates.ended(location, today(db, location))


def there(db: Session, location: Location) -> bool:
    """Whether it has begun and not ended today: what players learn of a location, they
    learn only then."""
    return map_dates.there(location, today(db, location))


def there_now() -> ColumnElement[bool]:
    """`there`, in a query over `locations` and `troupes`."""
    day = cast(func.timezone(troupe_zones.rule_column(), troupe_zones.now()), Date)
    return and_(
        or_(Location.starts_on.is_(None), Location.starts_on <= day),
        or_(Location.ends_on.is_(None), Location.ends_on > day),
    )


# --- control ------------------------------------------------------------------------------


def rating_of(db: Session, character: Character, category: str, name: str) -> int:
    """Every dot of `name` on the sheet, across its instances (each Retainer)."""
    return sum(
        r.trait.rating or 0
        for r in sheet_rows(db, character)
        if r.category.key == category and r.definition.name == name
    )


def control_limit(db: Session, character: Character) -> tuple[int, str]:
    """How many locations the character can control, and why: five, and one for each
    dot of Retainers or Kinfolk (p. 119)."""
    extra = {n: rating_of(db, character, "backgrounds", n) for n in CONTROL_BACKGROUNDS}
    held = [f"{n} {r}" for n, r in extra.items() if r]
    why = f"{BASE_CONTROL}, and one for each dot of Retainers" + (
        f" ({', '.join(held)})" if held else ""
    )
    return BASE_CONTROL + sum(extra.values()), why


def held_by(db: Session, character_id: uuid.UUID) -> list[Location]:
    """The locations the character controls, alone or jointly, in every troupe."""
    return list(db.scalars(select(Location).where(held([character_id])).order_by(Location.name)))


def held(character_ids: Collection[uuid.UUID]) -> ColumnElement[bool]:
    """The locations any of the characters controls, alone or jointly, as a condition
    on Location: what their players learn the names of (horatio.search too)."""
    ids = list(character_ids)
    return or_(Location.controller_id.in_(ids), Location.joint_id.in_(ids))


def subsidiaries(db: Session, location: Location) -> list[Location]:
    query = select(Location).where(Location.parent_id == location.id)
    return list(db.scalars(query.order_by(Location.name)))


def options_off(db: Session, troupe_id: uuid.UUID) -> list[str]:
    return db.get_one(Troupe, troupe_id).location_options_off


def not_counted(db: Session, location: Location, character_id: uuid.UUID) -> str | None:
    """Why the location doesn't count toward the character's control limit, if it
    doesn't: a Haven (p. 117), one that has ended (#1637), or a conglomerate whose every
    subsidiary it controls."""
    if location.kind == "haven" or location.haven_of_id is not None:
        return "a Haven"
    if ended(db, location):
        return "it has ended"
    if "conglomerates" in options_off(db, location.troupe_id):
        return None
    under = [s for s in subsidiaries(db, location) if not ended(db, s)]
    if under and all(character_id in (s.controller_id, s.joint_id) for s in under):
        return "a conglomerate whose every subsidiary it controls"
    return None


@dataclass
class Held:
    location: Location
    # Why it isn't counted toward the limit; None when it is.
    not_counted: str | None


@dataclass
class Standing:
    held: list[Held]
    limit: int
    why: str

    @property
    def controls(self) -> int:
        return sum(1 for h in self.held if h.not_counted is None)

    @property
    def over(self) -> bool:
        return self.controls > self.limit


def standing(db: Session, character: Character) -> Standing:
    limit, why = control_limit(db, character)
    held = [Held(loc, not_counted(db, loc, character.id)) for loc in held_by(db, character.id)]
    return Standing(held, limit, why)


def over_limit(db: Session, character: Character) -> str | None:
    found = standing(db, character)
    if not found.over:
        return None
    return (
        f"{character.name} would control {found.controls} locations, over the {found.limit} "
        f"they can: {found.why}{page(catalogue.load_catalogue().pages.get('control_page'))}."
    )


# --- checks against the troupe and its characters -----------------------------------------


def checked_character(
    db: Session, troupe: Troupe, character_id: uuid.UUID | None, was: uuid.UUID | None, role: str
) -> Character | None:
    """The character named for `role`, which must be in the troupe; one already named
    stays, even if it has since left."""
    if character_id is None:
        return None
    character = db.get(Character, character_id)
    if character is None or (character_id != was and not in_troupe(db, troupe.id, character)):
        raise unprocessable(f"The {role} must be a character in the troupe.")
    return character


def checked_parent(
    db: Session, rules: LocationRules, troupe: Troupe, location: Location | None, draft: Draft
) -> None:
    if draft.parent_id is None:
        return
    was = location.parent_id if location else None
    if draft.parent_id != was and not rules.on("conglomerates"):
        raise unprocessable("Conglomerates are switched off in this troupe's house rules.")
    parent = db.get(Location, draft.parent_id)
    if parent is None or parent.troupe_id != troupe.id:
        raise unprocessable("Its conglomerate must be one of the troupe's locations.")
    if draft.parent_id != was and ended(db, parent):
        raise unprocessable(f"{parent.name} has ended: choose a conglomerate that is still there.")
    seen: set[uuid.UUID] = set()
    while parent is not None:
        if location is not None and parent.id == location.id:
            raise unprocessable("A location can't be a subsidiary of itself, even in a ring.")
        if parent.id in seen:
            break
        seen.add(parent.id)
        parent = db.get(Location, parent.parent_id) if parent.parent_id else None


def free_advantages(db: Session, rules: LocationRules, owner: Character) -> list[str]:
    """The Haven advantages `owner` has free, with a skill that gives them (Security,
    p. 102): they don't use a dot of Haven."""
    return [
        a.name
        for a in rules.haven_advantages.values()
        if a.free_with and rating_of(db, owner, "skills", a.free_with) > 0
    ]


@dataclass(frozen=True)
class HavenCount:
    """A Haven's advantages against its owner's dots of Haven (p. 102)."""

    dots: int
    # The advantages it has that use a dot, and those it has free.
    used: int
    free: tuple[str, ...]

    @property
    def over(self) -> bool:
        return self.used > self.dots


def haven_count(
    db: Session, rules: LocationRules, owner: Character, advantages: Sequence[str]
) -> HavenCount:
    free = set(free_advantages(db, rules, owner))
    return HavenCount(
        dots=rating_of(db, owner, "backgrounds", HAVEN),
        used=sum(1 for a in advantages if a not in free),
        free=tuple(a for a in advantages if a in free),
    )


def haven_over(owner: Character, count: HavenCount) -> str | None:
    """Why the Haven has more advantages than its owner's dots allow, if it does."""
    if not count.over:
        return None
    free = f", plus {' and '.join(count.free)} free" if count.free else ""
    return (
        f"{owner.name} has Haven {count.dots}: one advantage for each dot{free}"
        f"{page_core('102')}. This Haven has {count.used} that use a dot: drop "
        f"{count.used - count.dots}."
    )


def checked_haven(db: Session, rules: LocationRules, owner: Character | None, draft: Draft) -> None:
    if owner is None:
        return
    count = haven_count(db, rules, owner, draft.haven_advantages)
    if count.dots < 1:
        raise unprocessable(f"{owner.name} has no Haven background.")
    if reason := haven_over(owner, count):
        raise unprocessable(reason)
    for name in draft.haven_advantages:
        needs = rules.haven_advantages[name].needs
        if needs and rating_of(db, owner, "skills", needs) < 1:
            raise unprocessable(f"The {name} advantage needs the {needs} skill{page_core('102')}.")


def name_taken(db: Session, troupe: Troupe, name: str, keep: Location | None) -> None:
    clash = db.scalar(
        select(Location.id).where(Location.troupe_id == troupe.id, Location.name == name)
    )
    if clash is not None and (keep is None or clash != keep.id):
        raise conflict(f"The troupe already has a location called {name}.")


# --- saving ---------------------------------------------------------------------------------


def apply(location: Location, draft: Draft) -> None:
    for key in SCALARS:
        setattr(location, key, getattr(draft, key))
    location.qualities = [{"name": q.name, "detail": q.detail} for q in draft.qualities]
    # Out of Code keeps its count of games passed while its level stays
    # (horatio.location_quests).
    games = {(n["name"], n["level"]): n.get("games", 0) for n in location.negatives or []}
    location.negatives = [
        {"name": n.name, "level": n.level, "secret": n.secret, "by": n.by}
        | ({"games": g} if (g := games.get((n.name, n.level), 0)) else {})
        for n in draft.negatives
    ]
    location.haven_advantages = list(draft.haven_advantages)
    location.damaged_off = list(draft.damaged_off)


def counted_for(db: Session, location: Location) -> set[uuid.UUID]:
    """The characters the location counts toward the control limit of."""
    return {
        c
        for c in (location.controller_id, location.joint_id)
        if c is not None and not_counted(db, location, c) is None
    }


def checked_links(draft: Draft, before: Draft | None) -> None:
    """Refuse a web address or map link, new or changed, that isn't a web address.
    One kept from before is left for the page to show as plain text."""
    for key, longest in (("web_address", WEB_ADDRESS), ("map_link", MAP_LINK)):
        url = getattr(draft, key)
        if url != (getattr(before, key) if before else ""):
            links.optional_web_address(url, longest)


def save(
    db: Session,
    actor: User,
    troupe: Troupe,
    location: Location | None,
    draft: Draft,
    *,
    limit: str | None = None,
) -> tuple[Location, list[str]]:
    """Add or change a location, refusing what breaks the rules. Returns it, and
    what staff should know: a control limit gone over where the troupe only notes it.
    `limit` says what going over does in place of the troupe's setting: an import
    notes it (horatio.location_import)."""
    draft = tidied(draft)
    rules = rules_for(db, troupe)
    before = draft_of(location) if location is not None else None
    had = {q.name for q in before.qualities} if before else set[str]()
    checked_links(draft, before)
    if reason := problem(rules, draft, had, this_year()):
        raise unprocessable(reason)
    if draft.elysium_since is not None and location is not None:
        from horatio import elysium_breaches  # imports this module

        if (breach := elysium_breaches.barred(db, location.id)) is not None:
            raise unprocessable(
                f"{location.name}'s Elysium was breached on {breach.happened_on.isoformat()}: it"
                f" can never be an Elysium again ({elysium_breaches.PAGE})."
            )
    name_taken(db, troupe, draft.name, location)
    checked_parent(db, rules, troupe, location, draft)
    roles = {
        "controller": ("controller_id", "controller"),
        "joint": ("joint_id", "joint controller"),
        "heir": ("heir_id", "heir"),
        "haven": ("haven_of_id", "Haven's owner"),
    }
    people = {
        key: checked_character(
            db, troupe, getattr(draft, attr), getattr(before, attr) if before else None, role
        )
        for key, (attr, role) in roles.items()
    }
    if (
        before is None
        or draft.haven_advantages != before.haven_advantages
        or (draft.haven_of_id != before.haven_of_id)
    ):
        checked_haven(db, rules, people["haven"], draft)

    followed = before is not None and map_placement.followed(
        db, before.haven_of_id, before.controller_id, before.joint_id
    )
    counted_before = counted_for(db, location) if location is not None else set[uuid.UUID]()
    # The limit is counted with the change made; refusing it undoes the change.
    savepoint = db.begin_nested()
    if location is None:
        location = Location(troupe_id=troupe.id, created_by=actor.id, name=draft.name)
        db.add(location)
    apply(location, draft)
    db.flush()
    warnings: list[str] = []
    for character_id in counted_for(db, location) - counted_before:
        character = db.get_one(Character, character_id)
        if (over := over_limit(db, character)) is None:
            continue
        if (limit or troupe.location_limit) == "refuse":
            savepoint.rollback()
            raise conflict(over)
        warnings.append(over)
    savepoint.commit()
    place_history.record(db, troupe, location)

    if before is None:
        audit.record(db, actor, "location.added", troupe_id=troupe.id, **describe(location))
    elif changes := changed(db, before, draft):
        audit.record(
            db,
            actor,
            "location.changed",
            troupe_id=troupe.id,
            fields="; ".join(changes),
            **describe(location),
        )
    for warning in warnings:
        audit.record(
            db, actor, "location.over_limit", troupe_id=troupe.id, why=warning, **describe(location)
        )
    # A Haven's or a player's location's pins, placed from its address (#1523).
    map_placement.saved(db, location, before.address if before else None, followed)
    return location, warnings


def describe(location: Location) -> dict[str, Any]:
    """What the audit log says about it: also how its own log finds it."""
    return {"location": location.name, "location_id": str(location.id)}


def set_picture(
    db: Session, actor: User, location: Location, picture_id: uuid.UUID | None
) -> uuid.UUID | None:
    """Give the location its new picture, or none (#1608); returns the one it replaces,
    whose files can go once this is saved (horatio.location_pictures.drop)."""
    old = location.picture_id
    if old == picture_id:
        return None
    location.picture_id = picture_id
    audit.record(
        db,
        actor,
        "location.changed",
        troupe_id=location.troupe_id,
        fields="picture" if picture_id else "picture removed",
        **describe(location),
    )
    return old


def remove(db: Session, actor: User, location: Location) -> uuid.UUID | None:
    """Take it off the list; returns its picture, whose files can go once this is saved."""
    picture = location.picture_id
    for child in subsidiaries(db, location):
        child.parent_id = None
    audit.record(db, actor, "location.removed", troupe_id=location.troupe_id, **describe(location))
    db.delete(location)
    return picture


# --- a player's own Haven -------------------------------------------------------------------


@dataclass
class OwnHaven:
    """What a Haven's owner sets on it (#682): the rest is staff's."""

    name: str
    description: str = ""
    address: str = ""
    map_link: str = ""
    haven_advantages: list[str] = field(default_factory=list[str])


def own_havens(db: Session, character: Character) -> list[Location]:
    """The locations that are the character's Haven, there today: a haven its own first,
    then one in its home troupe, then the oldest."""
    found = db.scalars(select(Location).where(Location.haven_of_id == character.id))
    return sorted(
        (loc for loc in found if there(db, loc)),
        key=lambda loc: (
            loc.kind != "haven",
            loc.troupe_id != character.home_troupe_id,
            loc.created_at,
        ),
    )


def own_haven(db: Session, character: Character) -> Location | None:
    found = own_havens(db, character)
    return found[0] if found else None


def read_only(db: Session, character: Character, location: Location) -> str | None:
    """Why the owner can't change their Haven, if they can't."""
    if character.status == "retired":
        return f"{character.name} is retired: their Haven stays as it is."
    if db.get_one(Troupe, location.troupe_id).archived_at is not None:
        return f"{location.name} is on an archived troupe's list."
    if location.kind != "haven":
        return (
            f"Staff made {location.name}, one of the troupe's locations, {character.name}'s "
            "Haven: ask them to change it."
        )
    return None


def cannot_create(db: Session, character: Character, troupe: Troupe | None) -> str | None:
    """Why the owner can't put their Haven on the list, if they can't."""
    if character.status == "retired":
        return f"{character.name} is retired."
    if own_havens(db, character):
        return f"{character.name} already has a Haven."
    if troupe is None:
        return f"{character.name} needs a home troupe first: its Haven goes on that troupe's list."
    if rating_of(db, character, "backgrounds", HAVEN) < 1:
        return f"{character.name} has no Haven background."
    return None


def save_own_haven(
    db: Session,
    actor: User,
    character: Character,
    troupe: Troupe | None,
    location: Location | None,
    own: OwnHaven,
) -> Location:
    """Put the character's Haven on its home troupe's list, or change the owner's
    part of it, by the same rules and log as staff's changes."""
    if location is None:
        if reason := cannot_create(db, character, troupe):
            raise conflict(reason)
        assert troupe is not None
        dots = rating_of(db, character, "backgrounds", HAVEN)
        draft = Draft(name=own.name, kind="haven", rating=min(dots, 5), haven_of_id=character.id)
    else:
        if reason := read_only(db, character, location):
            raise conflict(reason)
        troupe = db.get_one(Troupe, location.troupe_id)
        draft = draft_of(location)
    draft.name = own.name
    draft.description = own.description
    draft.address = own.address
    draft.map_link = own.map_link
    draft.haven_advantages = list(own.haven_advantages)
    saved, _ = save(db, actor, troupe, location, draft)
    return saved


# --- a Haven named before any troupe accepted its owner (#683) ------------------------------


def building_troupe(db: Session, character: Character) -> Troupe | None:
    """The troupe the character is being built for, if any: its rules apply."""
    if character.building_troupe_id is None:
        return None
    return db.get(Troupe, character.building_troupe_id)


def draft_rules(db: Session, character: Character) -> LocationRules:
    """The catalogue a draft Haven is judged by: the home troupe's, else the troupe
    it is being built for, else the book's."""
    troupe = (
        db.get(Troupe, character.home_troupe_id)
        if character.home_troupe_id
        else building_troupe(db, character)
    )
    if troupe is None:
        return catalogue.played(catalogue.load_catalogue(), [], [])
    return rules_for(db, troupe)


def haven_draft(character: Character) -> OwnHaven | None:
    """The Haven its player named before a troupe accepted the character, if any."""
    found = character.haven_draft
    if not found:
        return None
    return OwnHaven(
        name=str(found.get("name", "")),
        description=str(found.get("description", "")),
        address=str(found.get("address", "")),
        map_link=str(found.get("map_link", "")),
        haven_advantages=[str(a) for a in found.get("haven_advantages", [])],
    )


def cannot_draft(db: Session, character: Character) -> str | None:
    """Why the owner can't keep a draft Haven, if they can't: a draft is only for a
    character no troupe has accepted yet, whose Haven has no troupe's list to go on."""
    if character.status == "retired":
        return f"{character.name} is retired."
    if character.home_troupe_id is not None:
        return f"A troupe has accepted {character.name}: put the Haven on its list instead."
    if own_havens(db, character):
        return f"{character.name} already has a Haven."
    if rating_of(db, character, "backgrounds", HAVEN) < 1:
        return f"{character.name} has no Haven background."
    return None


def save_haven_draft(db: Session, actor: User, character: Character, own: OwnHaven) -> None:
    """Keep the Haven its player names before any troupe accepts the character, by
    the rules a Haven on the list keeps: the first troupe to accept it puts it there."""
    if reason := cannot_draft(db, character):
        raise conflict(reason)
    rules = draft_rules(db, character)
    draft = tidied(
        Draft(
            name=own.name,
            kind="haven",
            rating=1,
            haven_of_id=character.id,
            description=own.description,
            address=own.address,
            map_link=own.map_link,
            haven_advantages=list(own.haven_advantages),
        )
    )
    if not draft.name:
        raise unprocessable("Give the Haven a name.")
    # A map link kept from before is left as it is, as on the list (checked_links).
    before = haven_draft(character)
    if draft.map_link != (before.map_link if before else ""):
        links.optional_web_address(draft.map_link, MAP_LINK)
    if reason := haven_problem(rules, draft):
        raise unprocessable(reason)
    checked_haven(db, rules, character, draft)
    character.haven_draft = {
        "name": draft.name,
        "description": draft.description,
        "address": draft.address,
        "map_link": draft.map_link,
        "haven_advantages": list(draft.haven_advantages),
    }
    db.flush()
    audit.record(db, actor, "creation.haven", character_id=character.id)


def place_haven_draft(db: Session, character: Character, troupe: Troupe) -> Location | None:
    """On a troupe's acceptance, put the Haven its player named in creation on that
    troupe's list, as the player's own change, and clear the draft. A draft that no
    longer fits (a dot of Haven gone, its name taken in the troupe) stays for the
    player to fix from the sheet: acceptance never fails over it."""
    own = haven_draft(character)
    if own is None or cannot_create(db, character, troupe) is not None:
        return None
    player = db.get_one(User, character.player_id)
    try:
        with db.begin_nested():
            placed = save_own_haven(db, player, character, troupe, None, own)
    except HTTPException:
        return None
    character.haven_draft = None
    db.flush()
    return placed


# --- its log ----------------------------------------------------------------------------------


LABELS = {
    "name": "name",
    "kind": "type",
    "rating": "rating",
    "parent_id": "conglomerate",
    "control": "control",
    "controller_id": "controller",
    "controller_name": "controller",
    "joint_id": "joint control",
    "joint_name": "joint control",
    "heir_id": "heir",
    "heir_name": "heir",
    "influence_type": "influence area",
    "influence_area": "influence area",
    "address": "address",
    "description": "description",
    "details_shown": "details shown",
    "pin_type": "type of pin",
    "starts_on": "start date",
    "ends_on": "end date",
    "fade_days": "fade",
    "web_address": "web address",
    "map_link": "map link",
    "feeding_block": "feeding block",
    "locked": "locked",
    "haven_of_id": "Haven",
    "elysium_since": "Elysium",
    "prohibitions": "prohibitions",
    "quest_requirements": "quest requirements",
    "notes": "notes",
}


def who(db: Session, character_id: uuid.UUID | None, name: str) -> str:
    if character_id is not None:
        character = db.get(Character, character_id)
        return character.name if character else "someone"
    return name or "nobody"


def quality_text(q: QualityIn) -> str:
    return f"{q.name} ({q.detail})" if q.detail else q.name


def negative_text(n: NegativeIn) -> str:
    return f"{n.name} ×{n.level}{', secret' if n.secret else ''}{f' ({n.by})' if n.by else ''}"


def listed_change(label: str, was: list[str], now: list[str]) -> str | None:
    added = Counter(now) - Counter(was)
    gone = Counter(was) - Counter(now)
    if not added and not gone:
        return None
    parts = [f"+{x}" for x in added.elements()] + [f"−{x}" for x in gone.elements()]
    return f"{label} {', '.join(parts)}"


def changed(db: Session, before: Draft, after: Draft) -> list[str]:
    """What a change did, in a few words each, for the log."""
    found: list[str] = []
    labels: list[str] = []
    for key in SCALARS:
        if getattr(before, key) != getattr(after, key) and LABELS[key] not in labels:
            labels.append(LABELS[key])
    for label in labels:
        if label in ("controller", "control"):
            found.append(f"controller {who(db, after.controller_id, after.controller_name)}")
        elif label == "joint control":
            found.append(f"joint control {who(db, after.joint_id, after.joint_name)}")
        elif label == "heir":
            found.append(f"heir {who(db, after.heir_id, after.heir_name)}")
        elif label == "locked":
            found.append("locked" if after.locked else "unlocked")
        elif label == "details shown":
            found.append(
                "description and picture "
                + ("shown to players" if after.details_shown else "hidden from players")
            )
        elif label == "end date":
            ends = after.ends_on
            found.append(f"end date {ends.isoformat()}" if ends else "no end date")
        elif label in ("type", "rating"):
            if f"type {after.kind} {after.rating}" not in found:
                found.append(f"type {after.kind} {after.rating}")
        else:
            found.append(label)
    found = list(dict.fromkeys(found))
    for item in (
        listed_change(
            "qualities",
            [quality_text(q) for q in before.qualities],
            [quality_text(q) for q in after.qualities],
        ),
        listed_change(
            "negatives",
            [negative_text(n) for n in before.negatives],
            [negative_text(n) for n in after.negatives],
        ),
        listed_change("advantages", before.haven_advantages, after.haven_advantages),
        listed_change("switched off by Damaged", before.damaged_off, after.damaged_off),
    ):
        if item:
            found.append(item)
    return found


def log_query(location: Location) -> Any:
    return select(AuditEvent).where(
        AuditEvent.troupe_id == location.troupe_id,
        AuditEvent.data["location_id"].astext == str(location.id),
    )


# --- the troupe's own qualities -----------------------------------------------------------


def checked_quality_name(
    db: Session, troupe: Troupe, name: str, keep: TroupeLocationQuality | None
) -> str:
    name = tidy(name)
    if not name:
        raise unprocessable("Give the quality a name.")
    book = {q.name for q in catalogue.load_catalogue().qualities}
    if name in book:
        raise conflict(f"{name} is already a location quality.")
    clash = db.scalar(
        select(TroupeLocationQuality.id).where(
            TroupeLocationQuality.troupe_id == troupe.id, TroupeLocationQuality.name == name
        )
    )
    if clash is not None and (keep is None or clash != keep.id):
        raise conflict(f"The troupe already has a location quality called {name}.")
    return name


def rename_quality(db: Session, troupe: Troupe, old: str, new: str) -> None:
    """Keep the troupe's locations holding a quality it renamed."""
    for location in db.scalars(select(Location).where(Location.troupe_id == troupe.id)):
        if any(q["name"] == old for q in location.qualities):
            location.qualities = [
                {**q, "name": new} if q["name"] == old else q for q in location.qualities
            ]


def holders(db: Session, troupe: Troupe, name: str) -> Sequence[Location]:
    return [
        loc
        for loc in db.scalars(select(Location).where(Location.troupe_id == troupe.id))
        if any(q["name"] == name for q in loc.qualities)
    ]
