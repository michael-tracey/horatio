"""The document a troupe's settings are shared as (horatio.troupe_settings_share): each
kind of item it holds, its sections and their names, and the whole file. The file is
untrusted, so everything here refuses keys it doesn't know."""

from datetime import date
from typing import Annotated, Any, Literal, get_args

from pydantic import BaseModel, ConfigDict, Field, JsonValue

from horatio import house_traits, keywords, posts, troupe_abbreviations

FORMAT = "horatio-troupe-settings"
FORMAT_VERSION = 1
# The most a document may be, as a request: around 2 MB.
MAX_BYTES = 2 * 1024 * 1024

Splat = Annotated[str, Field(min_length=1, max_length=20)]
Name = Annotated[str, Field(min_length=1, max_length=200)]


Blood = Annotated[int, Field(ge=0, le=30)]
Abbreviation = Annotated[
    str,
    Field(min_length=1, max_length=troupe_abbreviations.LONGEST, pattern=r"^[\w.\-]+$"),
]
Chart = Annotated[list[int], Field(max_length=20)]


class Strict(BaseModel):
    """Refuses keys it doesn't know: the file is untrusted."""

    model_config = ConfigDict(extra="forbid")


# --- the items ---------------------------------------------------------------------------


class SettingItem(Strict):
    """One of the troupe's own settings (a column of `troupes`), by its key."""

    type: Literal["setting"] = "setting"
    key: str = Field(max_length=60)
    value: JsonValue


class CheckItem(Strict):
    """How the troupe plays one of the rule set's checks."""

    type: Literal["check"] = "check"
    check: str = Field(min_length=1, max_length=300)
    strength: Literal["refuse", "complete", "review", "note", "off"]


class HouseCheckItem(Strict):
    """A check of the troupe's own (horatio.house_checks)."""

    type: Literal["house_check"] = "house_check"
    splat: Splat = "vampire"
    category: str = Field(min_length=1, max_length=100)
    name: str | None = Field(default=None, max_length=200)
    name_prefix: str | None = Field(default=None, max_length=200)
    kind: str | None = Field(default=None, max_length=100)
    mode: Literal["requires", "forbids"]
    condition: dict[str, JsonValue]
    strength: Literal["refuse", "complete", "review", "note"] = "refuse"
    message: str = Field(default="", max_length=500)
    step: str | None = Field(default=None, max_length=100)


class CostItem(Strict):
    """The troupe's price for a trait or a category, perhaps under a condition."""

    type: Literal["cost"] = "cost"
    splat: Splat = "vampire"
    category: str = Field(min_length=1, max_length=100)
    trait: str | None = Field(default=None, max_length=200)
    condition: dict[str, JsonValue] | None = None
    scheme: Literal["per_dot", "progressive", "table", "fixed", "free", "not_allowed"]
    rate: int | None = None
    table: list[int] | None = Field(default=None, max_length=20)
    # The house rule's own wording, shown with the trait.
    text: str | None = Field(default=None, max_length=2000)


class StartingRuleItem(Strict):
    rating: int | None = None
    picks: int | None = None
    points: int | None = None
    restriction: str | None = Field(default=None, max_length=100)
    when: dict[str, JsonValue] | None = None


class CreationItem(Strict):
    """What new characters start with in one category: these replace the troupe's."""

    type: Literal["creation"] = "creation"
    splat: Splat = "vampire"
    category: str = Field(min_length=1, max_length=100)
    rules: list[StartingRuleItem] = Field(min_length=1, max_length=20)


class StartingTraitItem(Strict):
    """A trait the troupe's new characters start with, free."""

    type: Literal["starting_trait"] = "starting_trait"
    splat: Splat = "vampire"
    category: str = Field(min_length=1, max_length=100)
    name: Name
    rating: int | None = None


class ActionKindItem(Strict):
    """A kind of downtime action the troupe added itself."""

    type: Literal["action_kind"] = "action_kind"
    splat: Splat = "vampire"
    key: str = Field(min_length=1, max_length=100)
    name: Name
    fields: list[dict[str, JsonValue]] = Field(default=[], max_length=20)
    actions: list[dict[str, JsonValue]] = Field(default=[], max_length=100)


class AllowanceItem(Strict):
    """The troupe's own rule for how many downtime actions characters get."""

    type: Literal["allowance"] = "allowance"
    splat: Splat = "vampire"
    action_kind: str = Field(min_length=1, max_length=100)
    category: str | None = Field(default=None, max_length=100)
    trait: str | None = Field(default=None, max_length=200)
    min_rating: int = Field(default=1, ge=1)
    scheme: Literal["fixed", "per_dot", "per_detail"] = "fixed"
    amount: int
    note: str = Field(default="", max_length=500)
    detail_ratings: list[int] = Field(default=[], max_length=10)


class KeywordItem(Strict):
    """One of the troupe's downtime keywords, as it has changed or added it."""

    type: Literal["keyword"] = "keyword"
    key: str = Field(pattern=r"^[a-z_]{1,40}$|^own_[0-9a-f]{8}$")
    name: str = Field(min_length=1, max_length=60)
    explanation: str = Field(default="", max_length=300)
    fields: list[str] = Field(default=[], max_length=6)
    action_kinds: list[str] = Field(default=["general"], max_length=20)
    computers_only: bool = False
    science: bool = False
    cost: int = Field(default=1, ge=0, le=5)
    required_for: list[str] = Field(default=[], max_length=3)
    step: int = Field(default=keywords.NORMAL_STEP, ge=1, le=6)


class HouseTraitItem(Strict):
    """A merit or flaw the troupe made itself (horatio.house_traits)."""

    type: Literal["house_trait"] = "house_trait"
    splat: Splat = "vampire"
    category: house_traits.Category
    name: str = Field(min_length=1, max_length=100)
    points: int = Field(ge=1, le=7)
    kind: house_traits.Kind = "General"
    availability: house_traits.Availability
    creation_only: bool = False
    description: str = Field(default="", max_length=4000)
    requirement: str = Field(default="", max_length=200)
    effects: list[dict[str, JsonValue]] = Field(default=[], max_length=20)


class TraitLinkItem(Strict):
    splat: Splat = "vampire"
    category: str = Field(min_length=1, max_length=100)
    name: Name


class WrittenRuleItem(Strict):
    """A house rule in words alone (horatio.written_rules)."""

    type: Literal["written_rule"] = "written_rule"
    section: str = Field(default="", max_length=100)
    title: Name
    body: str = Field(default="", max_length=20000)
    trait: TraitLinkItem | None = None
    page: str | None = Field(default=None, max_length=300)


class BookTraitItem(Strict):
    """The troupe's changes to one book trait (horatio.book_traits): a ban, its own
    wording, and a merit or flaw's category."""

    type: Literal["book_trait"] = "book_trait"
    splat: Splat = "vampire"
    category: str = Field(min_length=1, max_length=100)
    name: Name
    banned: bool = False
    ban_reason: str = Field(default="", max_length=500)
    wording: str = Field(default="", max_length=4000)
    wording_mode: Literal["added", "replaces"] = "added"
    kind: str | None = Field(default=None, max_length=100)


class TeacherRuleItem(Strict):
    """A rule that a kind of trait needs a teacher (horatio.teaching)."""

    type: Literal["teacher_rule"] = "teacher_rule"
    splat: Splat = "vampire"
    category: str = Field(min_length=1, max_length=100)
    names: list[str] = Field(default=[], max_length=50)
    name_prefix: str | None = Field(default=None, max_length=200)
    condition: dict[str, JsonValue] | None = None
    always: bool = False
    holds: Literal["same", "rating"] = "same"
    rating: int | None = Field(default=None, ge=1, le=10)
    actions: int = Field(default=0, ge=0, le=5)
    willpower: int = Field(default=0, ge=0, le=5)
    games: int = Field(default=0, ge=0, le=12)
    months: int = Field(default=0, ge=0, le=12)


class SpecialisationItem(Strict):
    """An option the troupe offers for one kind of specialisation."""

    type: Literal["specialisation"] = "specialisation"
    category: str = Field(min_length=1, max_length=100)
    name: Name


class FillTableItem(Strict):
    """A fill table: its entries, one per line, `[Table]` references kept as written."""

    type: Literal["fill_table"] = "fill_table"
    name: str = Field(min_length=1, max_length=100)
    entries: list[Annotated[str, Field(max_length=2000)]] = Field(default=[], max_length=1000)


class NewsAgencyItem(Strict):
    """A news agency: its name, description and colour, never its pictures (masthead
    and portrait) or channel."""

    type: Literal["news_agency"] = "news_agency"
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=500)
    colour: str = Field(default="#8b1e1e", pattern=posts.COLOUR)


Settings = list[SettingItem]


class Sections(Strict):
    """The settings by section, as Setting up groups them. The first eight are the
    groups of its Settings page."""

    who_may_join: Settings = []
    xp: Settings = []
    status_titles: Settings = []
    at_game: Settings = []
    downtimes: Settings = []
    feeding: Settings = []
    names: Settings = []
    between_characters: Settings = []
    checks: list[Annotated[CheckItem | HouseCheckItem, Field(discriminator="type")]] = []
    costs: list[CostItem] = []
    starting: list[
        Annotated[SettingItem | CreationItem | StartingTraitItem, Field(discriminator="type")]
    ] = []
    actions: list[
        Annotated[SettingItem | ActionKindItem | AllowanceItem, Field(discriminator="type")]
    ] = []
    keywords: list[KeywordItem] = []
    languages: Settings = []
    house_traits: list[HouseTraitItem] = []
    written_rules: list[Annotated[SettingItem | WrittenRuleItem, Field(discriminator="type")]] = []
    book_traits: list[BookTraitItem] = []
    locations: Settings = []
    quests: Settings = []
    retainers: Settings = []
    backstories: Settings = []
    free_changes: Settings = []
    teachers: list[TeacherRuleItem] = []
    specialisations: list[
        Annotated[SettingItem | SpecialisationItem, Field(discriminator="type")]
    ] = []
    fill_tables: list[FillTableItem] = []
    news_agencies: list[NewsAgencyItem] = []


SectionKey = Literal[
    "who_may_join",
    "xp",
    "status_titles",
    "at_game",
    "downtimes",
    "feeding",
    "names",
    "between_characters",
    "checks",
    "costs",
    "starting",
    "actions",
    "keywords",
    "languages",
    "house_traits",
    "written_rules",
    "book_traits",
    "locations",
    "quests",
    "retainers",
    "backstories",
    "free_changes",
    "teachers",
    "specialisations",
    "fill_tables",
    "news_agencies",
]

TROUPE_SETTINGS = "Settings"
# Each section's name, and the group it is in: those of the Settings page, then the
# parts of House rules, then the troupe's other catalogues.
SECTIONS: dict[SectionKey, tuple[str, str | None]] = {
    "who_may_join": ("Who may join", TROUPE_SETTINGS),
    "xp": ("XP", TROUPE_SETTINGS),
    "status_titles": ("Status and titles", TROUPE_SETTINGS),
    "at_game": ("At game", TROUPE_SETTINGS),
    "downtimes": ("Downtimes", TROUPE_SETTINGS),
    "feeding": ("Feeding", TROUPE_SETTINGS),
    "names": ("Names", TROUPE_SETTINGS),
    "between_characters": ("Between characters", TROUPE_SETTINGS),
    "checks": ("Checks", None),
    "costs": ("Costs", None),
    "starting": ("Starting points", None),
    "actions": ("Downtime actions", None),
    "keywords": ("Downtime keywords", None),
    "languages": ("Languages", None),
    "house_traits": ("House merits and flaws", None),
    "written_rules": ("Written rules", None),
    "book_traits": ("Book traits", None),
    "locations": ("Locations", None),
    "quests": ("Quests", None),
    "retainers": ("Retainers", None),
    "backstories": ("Backstories", None),
    "free_changes": ("Free changes", None),
    "teachers": ("Teachers", None),
    "specialisations": ("Specialisations", None),
    "fill_tables": ("Fill tables", None),
    "news_agencies": ("News agencies", None),
}
assert list(SECTIONS) == list(get_args(SectionKey)) == list(Sections.model_fields)


class SettingsDocument(Strict):
    """A troupe's settings, as Export writes them and Import reads them."""

    format: Literal["horatio-troupe-settings"] = FORMAT
    version: Literal[1] = FORMAT_VERSION
    # The Horatio it was made by, and the version of each rule set the troupe plays.
    horatio: str = Field(default="", max_length=50)
    rule_sets: dict[str, int] = Field(default={}, max_length=20)
    # The troupe it came from, shown on import and offered for find & replace.
    troupe: str = Field(default="", max_length=200)
    exported_on: date | None = None
    sections: Sections = Sections()


def items(document: SettingsDocument, section: SectionKey) -> list[Any]:
    return getattr(document.sections, section)
