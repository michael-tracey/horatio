"""A troupe's locations (horatio.locations): kept by its storytellers and assistant
storytellers, with the catalogue of qualities as the troupe plays it. Its house
options for locations and its own qualities are house rules, which only
storytellers change. Narrators and players never see the record."""

import uuid
from collections import Counter
from dataclasses import asdict, replace
from datetime import UTC, date, datetime
from typing import Any, Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import or_, select

from horatio import (
    audit,
    elysium_breaches,
    location_import,
    location_pictures,
    location_quests,
    locations,
    map_dates,
    quick_npcs,
    specializations,
    troupe_zones,
)
from horatio.api.downtimes import staff_troupe
from horatio.api.roster import LogEntry, log_entries
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.influence import SPECIALIZATIONS, TYPES
from horatio.models import (
    AuditEvent,
    Character,
    ElysiumBreach,
    Location,
    Troupe,
    TroupeLocationQuality,
    TroupeMembership,
    User,
)
from horatio.permissions import (
    SWITCH_ON,
    TroupeAction,
    acting_as_custodian,
    is_staff_for,
    may,
    require_troupe_action,
    troupe_role,
    visible_character,
)
from horatio.pin_types import PinType
from horatio.rules import locations as catalogue
from horatio.rules.locations import LocationRules, Quality, Suggestion
from horatio.rules.store import read_troupe_rules
from horatio.sheets import unprocessable

router = APIRouter(tags=["locations"])

Kind = Literal["standard", "prestige", "iconic", "haven"]
Control = Literal["character", "named", "none", "uncontrollable"]
InfluenceType = Literal["elite", "underworld"]
QualityKind = Literal["standard", "iconic", "supernatural", "elysium"]
Strength = Literal["refuse", "note"]


# --- the catalogue ----------------------------------------------------------------------


class LocationSuggestion(BaseModel):
    """What a quest for a quality should ask for: a trait (or any one of `traits`)
    at `levels` by the location's rating, lowest first, or a power, or words."""

    trait: str = ""
    traits: list[str] = []
    power: str = ""
    levels: list[int] = []
    detail: str = ""
    expend: bool = False
    alternative: str = ""
    text: str = ""


class LocationQualityOut(BaseModel):
    name: str
    kind: QualityKind
    text: str
    page: str | None
    detail: str
    repeatable: bool
    counts: bool
    excludes: list[str]
    # The skill that gives it free on a Haven of its holder's.
    haven_free: str
    suggested: list[LocationSuggestion]
    # The house option it comes with, by name; the troupe's own quality.
    option: str | None
    house: bool
    # A house option's limits on it.
    min_rating: int | None
    per_qualities: int | None


class NegativeQualityOut(BaseModel):
    name: str
    page: str
    removed: str
    levels: list[str]
    raised_by: str
    names_who: bool


class HavenAdvantageOut(BaseModel):
    name: str
    page: str
    text: str
    needs: str
    # A skill that gives it free (Security).
    free_with: str


class LocationTypeOut(BaseModel):
    key: Kind
    name: str
    per_rating: int
    iconic: bool
    quest: str
    text: str


class LocationOptionOut(BaseModel):
    key: str
    name: str
    text: str
    on: bool


class OwnLocationQualityOut(BaseModel):
    id: uuid.UUID
    name: str
    kind: QualityKind
    text: str
    detail: str
    repeatable: bool
    suggested: list[LocationSuggestion]
    archived: bool
    # The troupe's locations that have it.
    held_by: int


class LocationCharacter(BaseModel):
    id: uuid.UUID
    name: str
    kind: str
    # Its Haven background's dots, for placing its Haven.
    haven: int
    # The Haven advantages it has free, with a skill that gives them (p. 102).
    haven_free: list[str]


class LocationCatalogueOut(BaseModel):
    types: list[LocationTypeOut]
    options: list[LocationOptionOut]
    qualities: list[LocationQualityOut]
    negatives: list[NegativeQualityOut]
    haven_advantages: list[HavenAdvantageOut]
    own: list[OwnLocationQualityOut]
    # What going over a character's control limit does here.
    limit: Strength
    pages: dict[str, str]
    book: str
    # Each influence type's areas, the troupe's list where it has one.
    influence_areas: dict[str, list[str]]
    characters: list[LocationCharacter]
    feeding_blocks: list[str]
    # The reader changes the house options and the troupe's own qualities.
    can_change_house: bool


def suggestion_model(s: Suggestion) -> LocationSuggestion:
    return LocationSuggestion(**{**asdict(s), "traits": list(s.traits), "levels": list(s.levels)})


def option_name(rules: LocationRules, key: str | None) -> str | None:
    return rules.catalogue.options[key].name if key else None


def quality_out(rules: LocationRules, q: Quality) -> LocationQualityOut:
    return LocationQualityOut(
        name=q.name,
        kind=q.kind,
        text=q.text,
        page=q.page,
        detail=q.detail,
        repeatable=q.repeatable or q.name in rules.per_qualities,
        counts=q.counts and q.kind != "elysium",
        excludes=list(q.excludes),
        haven_free=q.haven_free,
        suggested=[suggestion_model(s) for s in q.suggested],
        option=option_name(rules, q.option),
        house=q.house,
        min_rating=rules.min_rating.get(q.name),
        per_qualities=rules.per_qualities.get(q.name),
    )


def troupe_characters(db: DbSession, troupe_id: uuid.UUID) -> list[Character]:
    members = select(TroupeMembership.character_id).where(
        TroupeMembership.troupe_id == troupe_id, TroupeMembership.left_at.is_(None)
    )
    return list(
        db.scalars(
            select(Character)
            .where(
                or_(Character.id.in_(members), Character.owner_troupe_id == troupe_id),
                Character.status != "retired",
                quick_npcs.listed(),
            )
            .order_by(Character.name)
        )
    )


def influence_areas(db: DbSession, troupe: Troupe) -> dict[str, list[str]]:
    rules = read_troupe_rules(db, "vampire", troupe.id)
    listed = specializations.troupe_options(db, troupe.id)
    found: dict[str, list[str]] = {}
    for t in TYPES:
        category = SPECIALIZATIONS[t]
        found[t] = listed.get(category) or sorted(
            n for (c, n) in rules.rule_set.traits if c == category and n != specializations.CUSTOM
        )
    return found


def own_out(db: DbSession, troupe: Troupe, row: TroupeLocationQuality) -> OwnLocationQualityOut:
    return OwnLocationQualityOut(
        id=row.id,
        name=row.name,
        kind=row.kind,  # type: ignore[arg-type]
        text=row.text,
        detail=row.detail,
        repeatable=row.repeatable,
        suggested=[LocationSuggestion(**s) for s in row.suggested],
        archived=row.archived_at is not None,
        held_by=len(locations.holders(db, troupe, row.name)),
    )


def character_out(db: DbSession, rules: LocationRules, c: Character) -> LocationCharacter:
    haven = locations.rating_of(db, c, "backgrounds", locations.HAVEN)
    return LocationCharacter(
        id=c.id,
        name=c.name,
        kind=c.kind,
        haven=haven,
        haven_free=locations.free_advantages(db, rules, c) if haven else [],
    )


def catalogue_out(db: DbSession, user: User, troupe: Troupe) -> LocationCatalogueOut:
    rules = locations.rules_for(db, troupe)
    cat = rules.catalogue
    blocks = db.scalars(
        select(Location.feeding_block)
        .where(Location.troupe_id == troupe.id, Location.feeding_block != "")
        .distinct()
    )
    return LocationCatalogueOut(
        types=[LocationTypeOut(**asdict(t)) for t in cat.types.values()],  # type: ignore[arg-type]
        options=[
            LocationOptionOut(key=o.key, name=o.name, text=o.text, on=rules.on(o.key))
            for o in cat.options.values()
        ],
        qualities=[quality_out(rules, q) for q in rules.qualities.values()],
        negatives=[
            NegativeQualityOut(**{**asdict(n), "levels": list(n.levels)})
            for n in cat.negatives.values()
        ],
        haven_advantages=[HavenAdvantageOut(**asdict(a)) for a in cat.haven_advantages.values()],
        own=[own_out(db, troupe, q) for q in locations.own_qualities(db, troupe.id)],
        limit=troupe.location_limit,  # type: ignore[arg-type]
        pages=dict(cat.pages),
        book=catalogue.BOOK,
        influence_areas=influence_areas(db, troupe),
        characters=[character_out(db, rules, c) for c in troupe_characters(db, troupe.id)],
        feeding_blocks=sorted(blocks, key=str.casefold),
        can_change_house=may(
            user, troupe_role(db, user, troupe), TroupeAction.MANAGE_HOUSE_RULES, troupe
        ),
    )


@router.get("/troupes/{troupe_id}/locations/catalogue")
def read_catalogue(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> LocationCatalogueOut:
    """The location types, qualities, negative qualities and Haven advantages as the
    troupe plays them, with its house options, and what a location can name."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_LOCATIONS)
    return catalogue_out(db, user, troupe)


# --- house options --------------------------------------------------------------------


class LocationOptionIn(BaseModel):
    on: bool


@router.put("/troupes/{troupe_id}/location-options/{key}")
def set_option(
    troupe_id: uuid.UUID, key: str, body: LocationOptionIn, db: DbSession, user: CurrentUser
) -> LocationCatalogueOut:
    """Switch one of the house options for locations on or off."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    option = catalogue.load_catalogue().options.get(key)
    if option is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such house option.")
    off = [k for k in troupe.location_options_off if k != key]
    troupe.location_options_off = off if body.on else [*off, key]
    audit.record(
        db,
        user,
        "house.location_option",
        troupe_id=troupe.id,
        option=option.name,
        setting="on" if body.on else "off",
    )
    db.commit()
    return catalogue_out(db, user, troupe)


class LocationLimitIn(BaseModel):
    strength: Strength


LIMIT_TEXT = {"refuse": "refuse it", "note": "allow it, and show staff"}


@router.put("/troupes/{troupe_id}/location-limit")
def set_limit(
    troupe_id: uuid.UUID, body: LocationLimitIn, db: DbSession, user: CurrentUser
) -> LocationCatalogueOut:
    """What going over a character's control limit does: refuse it, or note it."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    troupe.location_limit = body.strength
    audit.record(
        db, user, "house.location_limit", troupe_id=troupe.id, setting=LIMIT_TEXT[body.strength]
    )
    db.commit()
    return catalogue_out(db, user, troupe)


# --- the troupe's own qualities -------------------------------------------------------


class OwnLocationQualityIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    kind: QualityKind = "standard"
    text: str = Field(min_length=1, max_length=2000)
    detail: str = Field(default="", max_length=80)
    repeatable: bool = False
    suggested: list[LocationSuggestion] = []


def checked_suggestions(body: OwnLocationQualityIn) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    for n, s in enumerate(body.suggested):
        raw = {k: v for k, v in s.model_dump().items() if v not in ("", [], False)}
        try:
            catalogue.suggestion_from(raw, f"Suggested requirement {n + 1}")
        except ValueError as e:
            raise unprocessable(f"{e}.") from e
        found.append(raw)
    return found


def own_row(db: DbSession, troupe: Troupe, quality_id: uuid.UUID) -> TroupeLocationQuality:
    row = db.get(TroupeLocationQuality, quality_id)
    if row is None or row.troupe_id != troupe.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such location quality.")
    return row


def new_quality(
    db: DbSession, user: User, troupe: Troupe, body: OwnLocationQualityIn
) -> TroupeLocationQuality:
    row = TroupeLocationQuality(
        troupe_id=troupe.id,
        name=locations.checked_quality_name(db, troupe, body.name, None),
        kind=body.kind,
        text=body.text.strip(),
        detail=locations.tidy(body.detail),
        repeatable=body.repeatable,
        suggested=checked_suggestions(body),
    )
    db.add(row)
    audit.record(
        db, user, "house.location_quality_added", troupe_id=troupe.id, name=row.name, kind=row.kind
    )
    return row


@router.post("/troupes/{troupe_id}/location-qualities", status_code=status.HTTP_201_CREATED)
def add_quality(
    troupe_id: uuid.UUID, body: OwnLocationQualityIn, db: DbSession, user: CurrentUser
) -> OwnLocationQualityOut:
    """Add a quality of the troupe's own to the catalogue."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    row = new_quality(db, user, troupe, body)
    db.commit()
    return own_out(db, troupe, row)


@router.put("/troupes/{troupe_id}/location-qualities/{quality_id}")
def change_quality(
    troupe_id: uuid.UUID,
    quality_id: uuid.UUID,
    body: OwnLocationQualityIn,
    db: DbSession,
    user: CurrentUser,
) -> OwnLocationQualityOut:
    """Change one of the troupe's own qualities; locations that have it keep it,
    renamed with it."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    row = own_row(db, troupe, quality_id)
    name = locations.checked_quality_name(db, troupe, body.name, row)
    if name != row.name:
        locations.rename_quality(db, troupe, row.name, name)
    row.name = name
    row.kind = body.kind
    row.text = body.text.strip()
    row.detail = locations.tidy(body.detail)
    row.repeatable = body.repeatable
    row.suggested = checked_suggestions(body)
    audit.record(db, user, "house.location_quality_changed", troupe_id=troupe.id, name=row.name)
    db.commit()
    return own_out(db, troupe, row)


class LocationQualityArchivedIn(BaseModel):
    archived: bool


@router.put("/troupes/{troupe_id}/location-qualities/{quality_id}/archived")
def archive_quality(
    troupe_id: uuid.UUID,
    quality_id: uuid.UUID,
    body: LocationQualityArchivedIn,
    db: DbSession,
    user: CurrentUser,
) -> OwnLocationQualityOut:
    """Stop offering one of the troupe's qualities, or offer it again. Locations that
    have it keep it."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    row = own_row(db, troupe, quality_id)
    row.archived_at = datetime.now(UTC) if body.archived else None
    audit.record(
        db,
        user,
        "house.location_quality_archived" if body.archived else "house.location_quality_restored",
        troupe_id=troupe.id,
        name=row.name,
    )
    db.commit()
    return own_out(db, troupe, row)


# --- locations ------------------------------------------------------------------------


class LocationQualityIn(BaseModel):
    name: str = Field(max_length=80)
    detail: str = Field(default="", max_length=120)


class LocationNegativeIn(BaseModel):
    name: str
    level: int = Field(default=1, ge=1, le=4)
    # Kept from the controller (p. 127).
    secret: bool = False
    # LocationPerson is behind it, such as "hunters".
    by: str = Field(default="", max_length=120)


class LocationIn(BaseModel):
    """A location's fields; on a change, those left out stay as they are."""

    name: str = Field(min_length=1, max_length=120)
    kind: Kind = "standard"
    rating: int = Field(default=1, ge=1, le=5)
    parent_id: uuid.UUID | None = None
    qualities: list[LocationQualityIn] = []
    negatives: list[LocationNegativeIn] = []
    control: Control = "none"
    controller_id: uuid.UUID | None = None
    controller_name: str = Field(default="", max_length=120)
    joint_id: uuid.UUID | None = None
    joint_name: str = Field(default="", max_length=120)
    heir_id: uuid.UUID | None = None
    heir_name: str = Field(default="", max_length=120)
    influence_type: InfluenceType | None = None
    influence_area: str = Field(default="", max_length=120)
    address: str = Field(default="", max_length=500)
    # A Haven's owner writes it too (#682).
    description: str = Field(default="", max_length=5000)
    # Players who see it on a map see its description and picture there (#1608).
    details_shown: bool = False
    # What kind of place its pins show it as; null for none.
    pin_type: PinType | None = None
    # When it began, and when it ended: from then on it is kept, but gone (#1637). And the
    # days before its end over which its pins fade; null for no fade.
    starts_on: date | None = None
    ends_on: date | None = None
    fade_days: int | None = Field(default=None, ge=1, le=map_dates.MOST_FADE)
    web_address: str = Field(default="", max_length=locations.WEB_ADDRESS)
    map_link: str = Field(default="", max_length=locations.MAP_LINK)
    feeding_block: str = Field(default="", max_length=120)
    locked: bool = False
    haven_of_id: uuid.UUID | None = None
    haven_advantages: list[str] = []
    elysium_since: int | None = Field(default=None, ge=1, le=9999)
    # An Elysium's prohibitions, which players see on a game held there (#1379).
    prohibitions: str = Field(default="", max_length=3000)
    # What a quest for it asks, in words (#1550): offered when one is built.
    quest_requirements: str = Field(default="", max_length=2000)
    notes: str = Field(default="", max_length=10000)
    # The qualities Damaged switches off, as staff choose them (p. 127).
    damaged_off: list[str] = []


class LocationChange(LocationIn):
    name: str = Field(default="", max_length=120)


class LocationPerson(BaseModel):
    # None for someone known only by name.
    id: uuid.UUID | None
    name: str


class LocationRef(BaseModel):
    id: uuid.UUID
    name: str


class HeldLocationQualityOut(BaseModel):
    name: str
    detail: str
    kind: QualityKind
    # Still in the troupe's catalogue; one no longer offered stays.
    known: bool
    # It counts toward the location's qualities.
    counts: bool
    house: bool
    # Its holder has it free here, as their Haven (Firewall, Security): why.
    free_here: str


class HeldNegativeQualityOut(BaseModel):
    name: str
    level: int
    secret: bool
    by: str
    # What its level does.
    effect: str
    # Out of Code: games passed at this level; it gets worse after two.
    games: int = 0


class LocationSubsidiaryOut(BaseModel):
    id: uuid.UUID
    name: str
    control: Control
    controller: LocationPerson | None
    # Its parent's controller controls it too.
    with_parent: bool


class LocationOut(BaseModel):
    id: uuid.UUID
    troupe_id: uuid.UUID
    name: str
    parent: LocationRef | None
    kind: Kind
    rating: int
    qualities: list[HeldLocationQualityOut]
    # How many count toward its limit, and the limit (p. 121).
    quality_count: int
    most_qualities: int
    negatives: list[HeldNegativeQualityOut]
    control: Control
    controller: LocationPerson | None
    joint: LocationPerson | None
    heir: LocationPerson | None
    influence_type: InfluenceType | None
    influence_area: str
    address: str
    description: str
    # Its picture: add "/1200.webp" or "/600.webp".
    picture: str | None
    details_shown: bool
    pin_type: PinType | None
    starts_on: date | None = None
    ends_on: date | None = None
    fade_days: int | None = None
    # Whether it is there today, on the troupe's clock, has ended, or is still to come.
    when: map_dates.When = "now"
    web_address: str
    map_link: str
    feeding_block: str
    locked: bool
    haven_of: LocationPerson | None
    haven_advantages: list[str]
    # Those its owner has free, with a skill that gives them (Security, p. 102).
    haven_free: list[str]
    # More advantages than its owner's Haven allows, since a skill or a dot went:
    # why, for staff to drop one. Nothing is taken off by itself.
    haven_over: str | None
    elysium_since: int | None
    # How many Elysium qualities it has earned.
    elysium_qualities: int | None
    prohibitions: str = ""
    quest_requirements: str = ""
    notes: str
    subsidiaries: list[LocationSubsidiaryOut]
    # For the controller: why it doesn't count toward their control limit, if not.
    not_counted: str | None
    damaged_off: list[str] = []
    # Insolvent ×2, with its controller's Resources below its rating: why it is
    # forfeit, for staff to confirm.
    forfeit: str | None = None
    updated_at: datetime


class SavedLocationOut(LocationOut):
    # What staff should know about the change: a control limit gone over.
    warnings: list[str]


class BreachOut(BaseModel):
    """A breach of Elysium at the location (MET: VTM p. 386, horatio.elysium_breaches)."""

    id: uuid.UUID
    violator: LocationPerson | None
    # The violator's name: the character's as it was, or a name alone.
    violator_name: str
    happened_on: date
    public: bool
    story: str
    # A public breach still open: the last day a punishment comes in time, and
    # whether that has passed with none, so the residents may be disgraced.
    deadline: date | None
    run_out: bool
    # How staff settled it, and when; and the months the residents hold Disgraced.
    outcome: Literal["punished", "residents_disgraced", "residents_spared"] | None
    closed_on: date | None
    residents_months: int | None


class LocationDetailOut(LocationOut):
    log: list[LogEntry]
    # Its breaches of Elysium, oldest first: once breached, it is never an Elysium again.
    breaches: list[BreachOut] = []


class BreachIn(BaseModel):
    # The violator: a character of the troupe, or a name.
    violator_id: uuid.UUID | None = None
    violator_name: str = Field(default="", max_length=200)
    happened_on: date
    # The Kindred public knows of it: the 30-day clock runs.
    public: bool = False
    story: str = Field(default="", max_length=2000)


class BreachUnpunishedIn(BaseModel):
    # The residents hold Disgraced for 3 months, or 6; None spares them.
    months: Literal[3, 6] | None


def who_out(db: DbSession, character_id: uuid.UUID | None, name: str) -> LocationPerson | None:
    if character_id is not None:
        character = db.get(Character, character_id)
        return LocationPerson(id=character_id, name=character.name if character else "")
    return LocationPerson(id=None, name=name) if name else None


def free_here(db: DbSession, location: Location, q: Quality | None) -> str:
    """Why the Haven's owner has the quality's benefit free here (pp. 122, 123)."""
    if q is None or not q.haven_free or location.haven_of_id is None:
        return ""
    owner = db.get(Character, location.haven_of_id)
    if owner is None:
        return ""
    if locations.rating_of(db, owner, "skills", q.haven_free) < 1:
        return f"Free on a Haven of someone with {q.haven_free}{locations.page(q.page)}."
    where = locations.page(q.page)
    return f"Free for {owner.name}, whose Haven this is, with {q.haven_free}{where}."


def location_out(db: DbSession, rules: LocationRules, location: Location) -> LocationOut:
    parent = db.get(Location, location.parent_id) if location.parent_id else None
    draft = locations.draft_of(location)
    held: list[HeldLocationQualityOut] = []
    for q in location.qualities:
        known = rules.qualities.get(q["name"])
        held.append(
            HeldLocationQualityOut(
                name=q["name"],
                detail=q.get("detail", ""),
                kind=known.kind if known else "standard",
                known=known is not None,
                counts=known is None or (known.counts and known.kind != "elysium"),
                house=known.house if known else False,
                free_here=free_here(db, location, known),
            )
        )
    negatives = [
        HeldNegativeQualityOut(
            name=n["name"],
            level=n["level"],
            secret=n.get("secret", False),
            by=n.get("by", ""),
            effect=effect(rules, n["name"], n["level"]),
            games=n.get("games", 0),
        )
        for n in location.negatives
    ]
    under = locations.subsidiaries(db, location)
    controller = location.controller_id
    owner = db.get(Character, location.haven_of_id) if location.haven_of_id else None
    count = locations.haven_count(db, rules, owner, location.haven_advantages) if owner else None
    return LocationOut(
        id=location.id,
        troupe_id=location.troupe_id,
        name=location.name,
        parent=LocationRef(id=parent.id, name=parent.name) if parent else None,
        kind=location.kind,  # type: ignore[arg-type]
        rating=location.rating,
        qualities=held,
        quality_count=locations.counted_qualities(rules, draft),
        most_qualities=locations.most_qualities(rules, draft),
        negatives=negatives,
        control=location.control,  # type: ignore[arg-type]
        controller=who_out(db, location.controller_id, location.controller_name),
        joint=who_out(db, location.joint_id, location.joint_name),
        heir=who_out(db, location.heir_id, location.heir_name),
        influence_type=location.influence_type,  # type: ignore[arg-type]
        influence_area=location.influence_area,
        address=location.address,
        description=location.description,
        picture=location_pictures.url(location.id, location.picture_id),
        details_shown=location.details_shown,
        pin_type=location.pin_type,  # type: ignore[arg-type]
        starts_on=location.starts_on,
        ends_on=location.ends_on,
        fade_days=location.fade_days,
        when=map_dates.when(location, locations.today(db, location)),
        web_address=location.web_address,
        map_link=location.map_link,
        feeding_block=location.feeding_block,
        locked=location.locked,
        haven_of=who_out(db, location.haven_of_id, ""),
        haven_advantages=list(location.haven_advantages),
        haven_free=list(count.free) if count else [],
        haven_over=locations.haven_over(owner, count) if owner and count else None,
        elysium_since=location.elysium_since,
        elysium_qualities=(
            catalogue.elysium_qualities(max(0, locations.this_year() - location.elysium_since))
            if location.elysium_since is not None
            else None
        ),
        prohibitions=location.prohibitions,
        quest_requirements=location.quest_requirements,
        notes=location.notes,
        subsidiaries=[
            LocationSubsidiaryOut(
                id=s.id,
                name=s.name,
                control=s.control,  # type: ignore[arg-type]
                controller=who_out(db, s.controller_id, s.controller_name),
                with_parent=controller is not None and controller in (s.controller_id, s.joint_id),
            )
            for s in under
        ],
        not_counted=(
            locations.not_counted(db, location, controller) if controller is not None else None
        ),
        damaged_off=list(location.damaged_off),
        forfeit=location_quests.forfeit_reason(db, location),
        updated_at=location.updated_at,
    )


def effect(rules: LocationRules, name: str, level: int) -> str:
    known = rules.negatives.get(name)
    if known is None:
        return ""
    return known.levels[min(level, len(known.levels)) - 1]


def managed_location(db: DbSession, user: User, location_id: uuid.UUID) -> tuple[Location, Troupe]:
    location = db.get(Location, location_id)
    if location is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such location.")
    troupe = db.get_one(Troupe, location.troupe_id)
    try:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_LOCATIONS)
    except HTTPException:
        # Not even whether it exists, to those who can't see the list.
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such location.") from None
    return location, troupe


def draft_from(body: LocationIn, base: locations.Draft | None = None) -> locations.Draft:
    given = body.model_dump(exclude_unset=base is not None)
    if "qualities" in given:
        given["qualities"] = [locations.QualityIn(**q) for q in given["qualities"]]
    if "negatives" in given:
        given["negatives"] = [locations.NegativeIn(**n) for n in given["negatives"]]
    if base is None:
        return locations.Draft(**given)
    return replace(base, **given)


def detail_out(db: DbSession, location: Location) -> LocationDetailOut:
    troupe = db.get_one(Troupe, location.troupe_id)
    rules = locations.rules_for(db, troupe)
    query = (
        select(AuditEvent, User.display_name)
        .outerjoin(User, AuditEvent.actor_id == User.id)
        .where(
            AuditEvent.troupe_id == location.troupe_id,
            AuditEvent.data["location_id"].astext == str(location.id),
            AuditEvent.level != "debug",
        )
        .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc())
        .limit(200)
    )
    today = troupe_zones.rule_day(troupe)
    return LocationDetailOut(
        **location_out(db, rules, location).model_dump(),
        log=log_entries(db, query),
        breaches=[breach_out(db, b, today) for b in elysium_breaches.of_location(db, location.id)],
    )


def breach_out(db: DbSession, breach: ElysiumBreach, today: date) -> BreachOut:
    running = elysium_breaches.clock(breach, today)
    return BreachOut(
        id=breach.id,
        violator=who_out(db, breach.violator_id, breach.violator_name)
        if breach.violator_id
        else None,
        violator_name=breach.violator_name,
        happened_on=breach.happened_on,
        public=breach.public,
        story=breach.story,
        deadline=running.deadline if running else None,
        run_out=running.run_out if running else False,
        outcome=breach.outcome,  # pyright: ignore[reportArgumentType]
        closed_on=breach.closed_on,
        residents_months=breach.residents_months,
    )


def breach_staff(db: DbSession, user: User, location_id: uuid.UUID) -> tuple[Location, Troupe]:
    """The location, for staff who keep locations and change status: a breach gives
    Disgraced."""
    location, troupe = managed_location(db, user, location_id)
    require_troupe_action(db, user, troupe, TroupeAction.CHANGE_STATUS)
    return location, troupe


@router.get("/troupes/{troupe_id}/locations")
def list_locations(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[LocationOut]:
    """Every location the troupe keeps, by name."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_LOCATIONS)
    rules = locations.rules_for(db, troupe)
    found = db.scalars(
        select(Location).where(Location.troupe_id == troupe.id).order_by(Location.name)
    )
    return [location_out(db, rules, loc) for loc in found]


@router.post("/troupes/{troupe_id}/locations", status_code=status.HTTP_201_CREATED)
def add_location(
    troupe_id: uuid.UUID, body: LocationIn, db: DbSession, user: CurrentUser
) -> SavedLocationOut:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_LOCATIONS)
    location, warnings = locations.save(db, user, troupe, None, draft_from(body))
    db.commit()
    rules = locations.rules_for(db, troupe)
    return SavedLocationOut(**location_out(db, rules, location).model_dump(), warnings=warnings)


@router.get("/locations/{location_id}")
def read_location(location_id: uuid.UUID, db: DbSession, user: CurrentUser) -> LocationDetailOut:
    location, _ = managed_location(db, user, location_id)
    return detail_out(db, location)


@router.patch("/locations/{location_id}")
def change_location(
    location_id: uuid.UUID, body: LocationChange, db: DbSession, user: CurrentUser
) -> SavedLocationOut:
    """Change a location: the fields given, the rest as they are."""
    location, troupe = managed_location(db, user, location_id)
    draft = draft_from(body, locations.draft_of(location))
    location, warnings = locations.save(db, user, troupe, location, draft)
    db.commit()
    rules = locations.rules_for(db, troupe)
    return SavedLocationOut(**location_out(db, rules, location).model_dump(), warnings=warnings)


@router.delete("/locations/{location_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_location(location_id: uuid.UUID, db: DbSession, user: CurrentUser) -> None:
    """Take a location off the list; its subsidiaries stay, with no conglomerate."""
    location, _ = managed_location(db, user, location_id)
    # Held, so a picture given it meanwhile goes too.
    db.refresh(location, with_for_update=True)
    picture = locations.remove(db, user, location)
    db.commit()
    location_pictures.drop(picture)


# --- a character's locations, for staff ---------------------------------------------------


class HeldLocationOut(BaseModel):
    id: uuid.UUID
    troupe_id: uuid.UUID
    name: str
    joint: bool
    not_counted: str | None


class LocationControlOut(BaseModel):
    # Locations counted toward its limit, in every troupe, and the limit.
    controls: int
    limit: int
    why: str
    over: bool
    # Those in troupes the reader keeps locations for.
    locations: list[HeldLocationOut]
    # Counted, in troupes the reader can't see.
    elsewhere: int


@router.get("/characters/{character_id}/locations")
def character_locations(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> LocationControlOut:
    """For staff: how many locations the character controls, of how many it may."""
    character = visible_character(db, user, character_id)
    if not is_staff_for(db, user, character):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only staff see a character's locations.")
    found = locations.standing(db, character)
    readable: dict[uuid.UUID, bool] = {}

    def can_read(troupe_id: uuid.UUID) -> bool:
        if troupe_id not in readable:
            troupe = db.get_one(Troupe, troupe_id)
            readable[troupe_id] = troupe.archived_at is None and may(
                user, troupe_role(db, user, troupe), TroupeAction.MANAGE_LOCATIONS, troupe
            )
        return readable[troupe_id]

    shown = [h for h in found.held if can_read(h.location.troupe_id)]
    return LocationControlOut(
        controls=found.controls,
        limit=found.limit,
        why=found.why,
        over=found.over,
        locations=[
            HeldLocationOut(
                id=h.location.id,
                troupe_id=h.location.troupe_id,
                name=h.location.name,
                joint=h.location.joint_id == character.id,
                not_counted=h.not_counted,
            )
            for h in shown
        ],
        elsewhere=sum(
            1 for h in found.held if h.not_counted is None and not can_read(h.location.troupe_id)
        ),
    )


@router.post("/locations/{location_id}/breaches", status_code=status.HTTP_201_CREATED)
def record_breach(
    location_id: uuid.UUID, body: BreachIn, db: DbSession, user: CurrentUser
) -> SavedLocationOut:
    """Record a breach of the Elysium (MET: VTM p. 386): the violator gains Disgraced for
    a year and a day, and the site is never an Elysium again. A public breach starts
    the domain's 30 days to punish it."""
    location, troupe = breach_staff(db, user, location_id)
    _, notes = elysium_breaches.record(
        db,
        user,
        troupe,
        location,
        violator_id=body.violator_id,
        violator_name=body.violator_name,
        happened_on=body.happened_on,
        public=body.public,
        story=body.story,
    )
    db.commit()
    rules = locations.rules_for(db, troupe)
    return SavedLocationOut(**location_out(db, rules, location).model_dump(), warnings=notes)


@router.post("/locations/{location_id}/breaches/{breach_id}/punished")
def breach_punished(
    location_id: uuid.UUID, breach_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> LocationDetailOut:
    """Staff say the violator was punished as the breach deserved: the domain is spared."""
    location, troupe = breach_staff(db, user, location_id)
    elysium_breaches.punished(db, user, troupe, location, breach_id)
    db.commit()
    return detail_out(db, location)


@router.post("/locations/{location_id}/breaches/{breach_id}/unpunished")
def breach_unpunished(
    location_id: uuid.UUID,
    breach_id: uuid.UUID,
    body: BreachUnpunishedIn,
    db: DbSession,
    user: CurrentUser,
) -> LocationDetailOut:
    """Once a public breach's 30 days run out unpunished: disgrace the domain's residents
    for three months or six, or spare them."""
    location, troupe = breach_staff(db, user, location_id)
    elysium_breaches.unpunished(db, user, troupe, location, breach_id, months=body.months)
    db.commit()
    return detail_out(db, location)


# --- an import from a troupe's spreadsheet (#1550) -------------------------------------------


class ImportPinIn(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


class ImportedLocationIn(LocationChange):
    """One location from the sheet: its fields, those left out staying as they are on
    a change; a new one needs its name. A new Haven's rating left out is its owner's
    dots of Haven."""

    # The troupe's location it changes; none to add it.
    id: uuid.UUID | None = None
    # Its conglomerate by name: one of the troupe's locations, or one added before it
    # in this import; "" for none. Left out, it stays as it is.
    parent: str | None = Field(default=None, max_length=120)
    # Where its pin goes on the troupe's main map, a real-world one.
    pin: ImportPinIn | None = None


class LocationImportIn(BaseModel):
    # Do it all, say what happened, and undo it.
    dry_run: bool = False
    # Qualities to add to the troupe's catalogue first; one it has already is left.
    qualities: list[OwnLocationQualityIn] = Field(default=[], max_length=500)
    # In the order to save them: a conglomerate before its subsidiaries.
    locations: list[ImportedLocationIn] = Field(default=[], max_length=200)
    # For a dry run in parts: the names of the locations earlier parts would add.
    planned: list[str] = Field(default=[], max_length=5000)


class ImportedQualityOut(BaseModel):
    name: str
    result: Literal["added", "already", "failed"]
    detail: str


class ImportedLocationOut(BaseModel):
    name: str
    id: uuid.UUID | None
    result: Literal["added", "changed", "unchanged", "failed"]
    # What changed, or why it failed.
    detail: str
    # What the custodian should know: a control limit gone over, a pin not placed.
    warnings: list[str]


class LocationImportOut(BaseModel):
    dry_run: bool
    qualities: list[ImportedQualityOut]
    locations: list[ImportedLocationOut]


def import_troupe(db: DbSession, user: User, troupe_id: uuid.UUID) -> Troupe:
    troupe = db.get(Troupe, troupe_id)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    if not acting_as_custodian(user, troupe):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            SWITCH_ON if user.is_custodian else "Only the custodian imports locations.",
        )
    if troupe.archived_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This troupe is archived.")
    return troupe


def imported_quality(
    db: DbSession, user: User, troupe: Troupe, body: OwnLocationQualityIn
) -> ImportedQualityOut:
    name = locations.tidy(body.name)
    if name in locations.rules_for(db, troupe).qualities or any(
        q.name == name for q in locations.own_qualities(db, troupe.id)
    ):
        return ImportedQualityOut(name=name, result="already", detail="")
    try:
        with db.begin_nested():
            new_quality(db, user, troupe, body)
    except HTTPException as e:
        return ImportedQualityOut(name=name, result="failed", detail=str(e.detail))
    return ImportedQualityOut(name=name, result="added", detail="")


def import_row(body: ImportedLocationIn) -> location_import.Row:
    given = body.model_dump(exclude_unset=True, exclude={"id", "parent", "pin"})
    if "qualities" in given:
        given["qualities"] = [locations.QualityIn(**q) for q in given["qualities"]]
    if "negatives" in given:
        given["negatives"] = [locations.NegativeIn(**n) for n in given["negatives"]]
    return location_import.Row(
        fields=given,
        id=body.id,
        parent=body.parent,
        pin=location_import.Pin(body.pin.lat, body.pin.lon) if body.pin else None,
    )


@router.post("/troupes/{troupe_id}/locations/import")
def import_locations(
    troupe_id: uuid.UUID, body: LocationImportIn, db: DbSession, user: CurrentUser
) -> LocationImportOut:
    """The custodian, with custodian access on, imports a troupe's locations from its
    spreadsheet (tools/import_locations.py): its own qualities first, then each
    location, added or changed by the rules staff's changes keep, in the same log
    (horatio.location_import). One refused leaves the rest. A dry run says what would
    happen, and changes nothing."""
    troupe = import_troupe(db, user, troupe_id)
    qualities = [imported_quality(db, user, troupe, q) for q in body.qualities]
    the_map = location_import.main_map(db, troupe)
    planned = {locations.tidy(n) for n in body.planned}
    done = [
        location_import.import_row(db, user, troupe, the_map, import_row(row), planned)
        for row in body.locations
    ]
    if body.dry_run:
        db.rollback()
    else:
        counts = Counter(d.result for d in done)
        if counts["added"] or counts["changed"] or any(q.result == "added" for q in qualities):
            audit.record(
                db,
                user,
                "location.imported",
                troupe_id=troupe.id,
                added=counts["added"],
                changed=counts["changed"],
                failed=counts["failed"],
            )
        db.commit()
    return LocationImportOut(
        dry_run=body.dry_run,
        qualities=qualities,
        locations=[ImportedLocationOut(**asdict(d)) for d in done],
    )
