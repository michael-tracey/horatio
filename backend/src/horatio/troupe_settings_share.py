"""Sharing a troupe's settings (issue #521): exporting its customisation as a file,
and importing one into another troupe, merging.

**The document** is what Export downloads and Import reads: a format version, the
Horatio and rule set versions it was made against, the source troupe's name, and
its settings by section, grouped as Setting up groups them. It never holds an id:
traits, categories and checks are named by their keys and names. Only what differs
from Horatio's default goes in: a troupe setting at its default is left out, and
every row a troupe keeps for itself (a house merit, a house check, a price) is a
change by definition. Archived and retired items are left out. What is never
carried, and why, is listed in horatio.settings_share_scope; a test fails on a column or
table that is in neither that nor the export.

**Reviewing** compares a document with the troupe it is going into, item by item:
**New**, **Changes yours** (with what it is now and what it would be), **Same as
yours**, or **Can't import** (with why: a trait this troupe's rule set lacks, say).
The client edits the document's text, and finds and replaces in it, between
reviewing and applying.

**Applying** takes the edited document and the items ticked, in one transaction:
all of them or none. Each goes through the same service as its editor in Setting up
(horatio.house_traits, horatio.house_checks, horatio.keywords, the rule store's
checks of prices and starting points...), so an imported item is checked exactly as
one made by hand; a failure names the item and saves nothing. It merges: what
matches is overwritten, and nothing the document leaves out is reset or removed.
House merits and flaws go first, so the rules that name them can find them. One
entry in the troupe's log says who imported what, from where.

**Where the parts are.** This module exports, reviews and applies. The document's shape is
horatio.settings_share_document; what every kind of item does,
horatio.settings_share_kinds; and the kinds themselves, the troupe's own settings
(horatio.settings_share_columns), its house rules (horatio.settings_share_house_rules)
and its catalogues (horatio.settings_share_catalogues).
"""

from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from importlib.metadata import PackageNotFoundError, version
from typing import Any, Literal

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import (
    audit,
    backstories,
    boon_standings,
    catch_up_xp,
    clan_weaknesses,
    conversations,
    feeding,
    free_changes,
    game_xp,
    influence_lookups,
    languages,
    letters,
    npcs,
    play_tabs,
    quests,
    retainer_upkeep,
    sect_colours,
    titles,
    troupe_abbreviations,
    troupe_settings,
    troupe_zones,
)
from horatio.models import RuleSet, Troupe, User
from horatio.rules import locations as location_catalogue
from horatio.rules.store import forget_rules
from horatio.settings_share_catalogues import (
    BookTraitKind,
    FillTableKind,
    HouseTraitKind,
    KeywordKind,
    NewsAgencyKind,
    SpecialisationKind,
    TeacherRuleKind,
    WrittenRuleKind,
)
from horatio.settings_share_columns import (
    SETTINGS,
    SettingKind,
    retainer_rules_of,
    setting_value,
    setting_value_of_default,
)
from horatio.settings_share_document import (
    SECTIONS,
    SectionKey,
    Sections,
    SettingItem,
    SettingsDocument,
    items,
)
from horatio.settings_share_house_rules import (
    ActionKindKind,
    AllowanceKind,
    CheckKind,
    CostKind,
    CreationKind,
    HouseCheckKind,
    StartingTraitKind,
)
from horatio.settings_share_kinds import Editable, Kind, Target, unprocessable
from horatio.sheets import sync_troupe_fixed_ratings

KINDS: dict[str, Kind[Any]] = {
    "setting": SettingKind(),
    "check": CheckKind(),
    "house_check": HouseCheckKind(),
    "cost": CostKind(),
    "creation": CreationKind(),
    "starting_trait": StartingTraitKind(),
    "action_kind": ActionKindKind(),
    "allowance": AllowanceKind(),
    "keyword": KeywordKind(),
    "house_trait": HouseTraitKind(),
    "written_rule": WrittenRuleKind(),
    "book_trait": BookTraitKind(),
    "teacher_rule": TeacherRuleKind(),
    "specialisation": SpecialisationKind(),
    "fill_table": FillTableKind(),
    "news_agency": NewsAgencyKind(),
}

# The kinds of rows each section exports, after its settings, in order.
SECTION_KINDS: dict[SectionKey, tuple[str, ...]] = {
    "checks": ("check", "house_check"),
    "costs": ("cost",),
    "starting": ("creation", "starting_trait"),
    "actions": ("action_kind", "allowance"),
    "keywords": ("keyword",),
    "house_traits": ("house_trait",),
    "written_rules": ("written_rule",),
    "book_traits": ("book_trait",),
    "teachers": ("teacher_rule",),
    "specialisations": ("specialisation",),
    "fill_tables": ("fill_table",),
    "news_agencies": ("news_agency",),
}


# --- exporting --------------------------------------------------------------------------------


def horatio_version() -> str:
    try:
        return version("horatio")
    except PackageNotFoundError:
        return ""


def export(db: Session, troupe: Troupe) -> SettingsDocument:
    """The troupe's settings that differ from Horatio's default, every section."""
    target = Target(db, troupe)
    sections: dict[str, list[Any]] = {key: [] for key in SECTIONS}
    for setting in SETTINGS.values():
        value = setting_value(troupe, setting.key)
        if value != setting_value_of_default(setting.key):
            sections[setting.section].append(SettingItem(key=setting.key, value=value))
    for section, kinds in SECTION_KINDS.items():
        for kind in kinds:
            sections[section] += KINDS[kind].export(target)
    versions = {
        r.splat: r.version
        for r in db.scalars(select(RuleSet).where(RuleSet.splat.in_(target.splats)))
    }
    return SettingsDocument(
        horatio=horatio_version(),
        rule_sets=dict(sorted(versions.items())),
        troupe=troupe.name,
        exported_on=troupe_zones.rule_day(troupe),
        sections=Sections.model_validate(
            {k: [i.model_dump() for i in v] for k, v in sections.items()}
        ),
    )


# --- reviewing ---------------------------------------------------------------------------------

Status = Literal["new", "changes", "same", "cannot"]


@dataclass(frozen=True)
class Reviewed:
    section: SectionKey
    index: int
    label: str
    status: Status
    reason: str | None = None
    before: str | None = None
    after: str | None = None
    editable: tuple[Editable, ...] = ()


@dataclass(frozen=True)
class Review:
    troupe: str
    items: list[Reviewed]
    warnings: list[str] = field(default_factory=list[str])


def section_items(document: SettingsDocument) -> Iterable[tuple[SectionKey, int, Any]]:
    for section in SECTIONS:
        for index, item in enumerate(items(document, section)):
            yield section, index, item


def setting_in_place(section: SectionKey, item: Any) -> str | None:
    """Why a setting is in a section it doesn't belong to, or None."""
    if not isinstance(item, SettingItem):
        return None
    found = SETTINGS.get(item.key)
    if found is not None and found.section != section:
        return f"It belongs under {SECTIONS[found.section][0]}."
    return None


def review_item(target: Target, section: SectionKey, index: int, item: Any) -> Reviewed:
    kind = KINDS[item.type]
    problem = setting_in_place(section, item) or kind.problem(target, item)
    label = kind.label(target, item)
    if problem is not None:
        return Reviewed(section, index, label, "cannot", reason=problem)
    current = kind.current(target, item)
    editable = kind.editable
    if current is None:
        return Reviewed(section, index, label, "new", editable=editable)
    if kind.same(item, current):
        return Reviewed(section, index, label, "same", editable=editable)
    before, after = kind.words(item, current)
    return Reviewed(section, index, label, "changes", before=before, after=after, editable=editable)


def review(
    db: Session, troupe: Troupe, document: SettingsDocument, user: User | None = None
) -> Review:
    """Each item of the document as it stands against the troupe, for `user` to import."""
    target = Target(db, troupe, document, user)
    found = [review_item(target, s, i, item) for s, i, item in section_items(document)]
    return Review(troupe=document.troupe, items=found, warnings=warnings(target, document))


def warnings(target: Target, document: SettingsDocument) -> list[str]:
    """What the troupe should know before importing: backstory questions it lacks."""
    found: list[str] = []
    mode = next((i.value for i in document.sections.backstories if i.key == "backstory_mode"), None)
    if mode in ("either", "wizard") and not backstories.question_sets(
        target.db, target.troupe, archived=False
    ):
        found.append(
            "Backstory questions aren't carried, and this troupe has none: add some in the "
            "Settings at the top of Characters › Approvals, or players won't be able to write "
            "a backstory from questions."
        )
    return found


# --- applying -----------------------------------------------------------------------------------


@dataclass(frozen=True)
class Pick:
    section: SectionKey
    index: int


@dataclass
class Applied:
    # By section: how many items were added and how many changed.
    added: dict[str, int] = field(default_factory=dict[str, int])
    changed: dict[str, int] = field(default_factory=dict[str, int])

    def count(self, section: SectionKey, status: Status) -> None:
        tally = self.added if status == "new" else self.changed
        tally[section] = tally.get(section, 0) + 1

    def text(self) -> str:
        parts = []
        for key, (label, _) in SECTIONS.items():
            added, changed = self.added.get(key, 0), self.changed.get(key, 0)
            if added or changed:
                said = [f"{added} added" if added else "", f"{changed} changed" if changed else ""]
                parts.append(f"{label} ({', '.join(s for s in said if s)})")
        return "; ".join(parts) or "nothing"


# Applied first: what the others can name. The splats a troupe takes, then its house
# merits and flaws, then its own action kinds.
FIRST: tuple[SectionKey, ...] = ("who_may_join", "house_traits", "actions")
KIND_ORDER = ("setting", "action_kind")


def apply(
    db: Session,
    user: User,
    troupe: Troupe,
    document: SettingsDocument,
    picks: Sequence[Pick],
    source: str,
) -> Applied:
    """Import the ticked items, all or none. A failure names the item, and nothing is
    saved. One entry in the troupe's log says what came in, from where."""
    if troupe.archived_at is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Nothing can be imported into an archived troupe."
        )
    ticked = set(picks)
    for pick in ticked:
        if not 0 <= pick.index < len(items(document, pick.section)):
            raise unprocessable(f"{SECTIONS[pick.section][0]} has no item {pick.index + 1}.")
    order: list[SectionKey] = [*FIRST, *(s for s in SECTIONS if s not in FIRST)]
    applied = Applied()
    try:
        with db.begin_nested(), audit.quiet(db):
            target = Target(db, troupe, document, user)
            priced = False
            for section in order:
                chosen_items = sorted(
                    (
                        (i, item)
                        for i, item in enumerate(items(document, section))
                        if Pick(section, i) in ticked
                    ),
                    key=lambda found: (
                        KIND_ORDER.index(found[1].type) if found[1].type in KIND_ORDER else 9
                    ),
                )
                # A section's settings are set together, first: those set as one
                # (feeding, languages, free changes...) are always in one section.
                settings: list[tuple[str, SettingItem]] = []
                for index, item in chosen_items:
                    seen = review_item(target, section, index, item)
                    where = f"{SECTIONS[section][0]} › {seen.label}"
                    if seen.status == "cannot":
                        raise unprocessable(f"{where}: {seen.reason}")
                    if seen.status == "same":
                        continue
                    applied.count(section, seen.status)
                    if isinstance(item, SettingItem):
                        settings.append((where, item))
                        continue
                    if settings:
                        apply_settings(target, user, settings)
                        settings = []
                    kind = KINDS[item.type]
                    with failing(where):
                        kind.apply(target, user, item, kind.current(target, item))
                    priced = priced or item.type == "cost"
                if settings:
                    apply_settings(target, user, settings)
            if priced:
                # A troupe's fixed price for a fixed-rating merit is its value.
                sync_troupe_fixed_ratings(db, troupe.id)
        audit.record(
            db,
            user,
            "house.settings_imported",
            troupe_id=troupe.id,
            source=source,
            what=applied.text(),
        )
    finally:
        forget_rules(db)
    return applied


@contextmanager
def failing(where: str) -> Iterator[None]:
    """Name the item in any failure to apply it."""
    try:
        yield
    except HTTPException as error:
        if error.status_code >= 500:
            raise
        raise unprocessable(f"{where}: {error.detail}") from error
    except (ValueError, LookupError, ValidationError) as error:
        raise unprocessable(f"{where}: {error}") from error


def apply_settings(target: Target, user: User, chosen: Sequence[tuple[str, SettingItem]]) -> None:
    """Set some of the troupe's settings, each through what sets it in Setting up; those
    that are set together (feeding, languages, free changes...) with the troupe's
    others. A failure names the setting, or for several, them all."""
    db, troupe = target.db, target.troupe
    values: dict[str, Any] = {}
    for _, item in chosen:
        setting = SETTINGS[item.key]
        values[item.key] = setting.adapter.validate_python(item.value)
    where = chosen[0][0] if len(chosen) == 1 else "; ".join(w for w, _ in chosen)

    def now(key: str) -> Any:
        return values[key] if key in values else getattr(troupe, key)

    def touched(*keys: str) -> bool:
        return any(k in values for k in keys)

    with failing(where):
        if touched("allowed_splats"):
            troupe_settings.set_splats(db, user, troupe, values["allowed_splats"])
        if touched("allowed_sects"):
            troupe_settings.set_sects(db, user, troupe, values["allowed_sects"])
        for key in (
            "session_xp",
            "downtime_xp",
            "starting_xp",
            "new_character_incentive",
            "status_by",
            "titles_by",
            "status_at_checkin",
            "whos_who_negative",
            "sire_lines_players",
            "court_history_players",
            "chronicle_players",
            "badge_titles",
            "badge_status",
            "badge_pronouns",
            "starting_blood",
            "diablerie_flaws",
            "items_expire",
            "at_game_requests",
            "blood_bonds",
            "boons",
            "boon_players_see",
            "boon_players_settle",
            "boon_review",
            "boon_auto_accept",
            "boons_judge_ban",
            "boon_harpy",
            "boon_harpy_standings",
            "boon_harpy_export",
            "boon_talons",
            "boon_talon_word",
            "boon_harpy_sees_talons",
            "player_nominations",
            "remembrances",
            "downtime_production",
            "assamite_name",
            "rare_disciplines_two_actions",
            "discipline_teachers",
            "discipline_teacher_games",
            "discipline_teacher_months",
            "npcs_choose_from_lists",
            "written_rules_public",
            "location_limit",
            "map_news",
            "map_news_days",
            "map_past",
        ):
            # Set as their editors set them: the value alone, checked by its type.
            if key in values:
                setattr(troupe, key, values[key])
        if touched("boon_weights"):
            given = values["boon_weights"] or {}
            boon_standings.set_weights(
                db,
                user,
                troupe,
                {k: float(given.get(k, w)) for k, w in boon_standings.DEFAULT_WEIGHTS.items()},
            )
        if touched("play_tabs_off"):
            play_tabs.set_tabs_off(db, user, troupe, values["play_tabs_off"])
        if touched("game_xp"):
            game_xp.save(db, user, troupe, game_xp.GameXpSettings.model_validate(values["game_xp"]))
        if touched("catch_up_xp", "catch_up_gap", "catch_up_extra", "catch_up_plus"):
            catch_up_xp.set_setting(
                db,
                user,
                troupe,
                catch_up_xp.CatchUp(
                    on=now("catch_up_xp"),
                    gap=now("catch_up_gap"),
                    extra=now("catch_up_extra"),
                    plus=now("catch_up_plus"),
                ),
            )
        if touched("one_holder_titles"):
            # The rule sets' titles only: the troupe's own aren't carried.
            troupe.one_holder_titles = titles.offices(db, values["one_holder_titles"])
        if touched("abbreviation"):
            troupe_abbreviations.set_abbreviation(db, user, troupe, values["abbreviation"])
        if touched("golconda_enlightened"):
            troupe_settings.set_golconda(db, user, troupe, values["golconda_enlightened"])
        if touched("feeding", "feeding_resonance", "feeding_territories", "feeding_rack"):
            feeding.set_setting(
                db,
                user,
                troupe,
                feeding.Setting(
                    now("feeding"),
                    now("feeding_resonance"),
                    now("feeding_territories"),
                    now("feeding_rack"),
                ),
            )
        if touched("clan_rarity"):
            troupe_settings.set_clan_rarity(db, user, troupe, values["clan_rarity"])
        if touched("status_ban_clans"):
            troupe_settings.set_status_ban_clans(db, user, troupe, values["status_ban_clans"])
        if touched("core_weaknesses", "vol2_weaknesses"):
            clan_weaknesses.set_lists(
                db, user, troupe, now("core_weaknesses"), now("vol2_weaknesses")
            )
        if touched("stock_epic", "vol2_npc_kinds"):
            npcs.set_stock_options(db, user, troupe, now("stock_epic"), now("vol2_npc_kinds"))
        if touched("default_bloodlines"):
            troupe_settings.set_default_bloodlines(db, user, troupe, values["default_bloodlines"])
        if touched("influence_lookback_days"):
            influence_lookups.set_lookback(db, user, troupe, values["influence_lookback_days"])
        if touched("languages", "languages_table", "natural_linguist_doubles"):
            languages.set_rule(
                db,
                user,
                troupe,
                now("languages"),
                values.get("languages_table"),
                now("natural_linguist_doubles"),
            )
        if touched("location_options_off"):
            options = location_catalogue.load_catalogue().options
            unknown = [k for k in values["location_options_off"] if k not in options]
            if unknown:
                raise unprocessable(f"No house option {unknown[0]!r} for locations.")
            troupe.location_options_off = sorted(set(values["location_options_off"]))
        if touched("sect_colours"):
            sect_colours.COLOURS.set_all(db, user, troupe, values["sect_colours"])
        if touched("quests_enabled", "quest_requests_per_cycle"):
            quests.set_settings(
                db, user, troupe, now("quests_enabled"), now("quest_requests_per_cycle")
            )
        if touched("conversation_rules"):
            given = values["conversation_rules"].model_dump(exclude_none=True)
            rules = {**conversations.rules_of(troupe), **given}
            conversations.change_settings(
                db,
                user,
                troupe,
                rules["mode"],
                rules["most_characters"],
                rules["most_open"],
                rules["idle_days"],
                rules["cooldown_hours"],
                place=given.get("place"),
                most_held=rules["most_held"],
                lapse_hours=rules["lapse_hours"],
            )
        if touched("letters"):
            letters.change_settings(db, user, troupe, values["letters"])
        if touched("retainer_rules"):
            retainer_upkeep.set_rules(
                db, user, troupe, retainer_rules_of(values["retainer_rules"].model_dump())
            )
        if touched("backstory_mode", "backstory_required"):
            backstories.set_settings(
                db, user, troupe, now("backstory_mode"), now("backstory_required")
            )
        if touched(
            "free_changes", "free_changes_days", "free_changes_games", "free_changes_excluded"
        ):
            excluded = (
                [(e.category, e.name) for e in values["free_changes_excluded"]]
                if "free_changes_excluded" in values
                else [(e["category"], e["name"]) for e in troupe.free_changes_excluded]
            )
            free_changes.check_excluded(db, troupe, excluded)
            free_changes.change_setting(
                db,
                user,
                troupe,
                now("free_changes"),
                now("free_changes_days"),
                now("free_changes_games"),
                excluded,
            )
        db.flush()
        forget_rules(db)
