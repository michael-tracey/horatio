"""The troupe's own settings, columns of `troupes`, as they are shared
(horatio.troupe_settings_share): each one's section, type and wording, its default, and
how one coming in is compared with the troupe's."""

import json
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from functools import cached_property
from typing import Annotated, Any, Literal

from pydantic import Field, JsonValue, TypeAdapter, ValidationError

from horatio import (
    backstories,
    boon_standings,
    boons,
    catch_up_xp,
    conversation_closing,
    conversations,
    game_xp,
    letters,
    play_tabs,
    retainer_upkeep,
    troupe_abbreviations,
)
from horatio.models import Troupe, User
from horatio.permissions import TroupeAction, may, troupe_role
from horatio.settings_share_document import (
    Abbreviation,
    Blood,
    Chart,
    SectionKey,
    SettingItem,
    Splat,
    Strict,
)
from horatio.settings_share_kinds import Kind, Target, shown


@dataclass(frozen=True)
class Setting:
    """A troupe setting that is exported, where it goes and what it may be."""

    key: str
    section: SectionKey
    label: str
    type: Any
    words: Callable[[Any], str] | None = None

    @cached_property
    def adapter(self) -> TypeAdapter[Any]:
        return TypeAdapter(self.type)


def on_off(value: Any) -> str:
    return "On" if value else "Off"


def chosen(choices: Mapping[str, str]) -> Callable[[Any], str]:
    return lambda value: choices.get(str(value), str(value))


def listing(value: Any) -> str:
    return ", ".join(str(v) for v in value) if value else "None"


def pairs(value: Any) -> str:
    return ", ".join(f"{k}: {v}" for k, v in value.items()) if value else "The book's"


def blood(value: Any) -> str:
    return "Full" if value is None else str(value)


def retainer_words(value: Any) -> str:
    rules = retainer_rules_of(value)
    found = [rules.upkeep.text() if rules.upkeep else "", rules.growth_text() or ""]
    return "; ".join(f for f in found if f) or "None"


def boon_weights_words(value: Any) -> str:
    """What each kind of boon weighs in the standings (horatio.boon_standings)."""
    if not value:
        return "As the defaults"
    weights = {**boon_standings.DEFAULT_WEIGHTS, **value}
    return ", ".join(f"{boons.KINDS[k]} {float(w):g}" for k, w in weights.items())


def game_xp_words(value: Any) -> str:
    found = game_xp.GameXpSettings.model_validate(value or {})
    return "; ".join(
        [
            game_xp.chart_text(found),
            f"Cap: {game_xp.cap_text(found).lower()}",
            f"Absentee games: {game_xp.absentee_text(found).lower()}",
        ]
    )


def ban_clans_words(value: Any) -> str:
    """ "Pillar clans: Assamite, Gangrel; Lesser antitribu: none"."""
    return (
        "; ".join(
            f"{key.replace('_', ' ').capitalize()}: {', '.join(clans) or 'none'}"
            for key, clans in value.items()
        )
        or "The rule set's"
    )


def excluded_words(value: Any) -> str:
    return ", ".join(e["name"] for e in value) if value else "None"


class UpkeepIn(Strict):
    amount: int = Field(ge=1, le=retainer_upkeep.MOST_UPKEEP)
    pool: Literal["blood", "willpower"]
    ghouls_only: bool = False
    per: Literal["game", "month"] = "game"
    month_at: Literal["game", "downtime"] = "game"


class RetainerRulesIn(Strict):
    upkeep: UpkeepIn | None = None
    growth: int | None = Field(default=None, ge=1, le=retainer_upkeep.MOST_GROWTH)


def retainer_rules_of(value: Any) -> retainer_upkeep.Rules:
    found = RetainerRulesIn.model_validate(value or {})
    upkeep = found.upkeep
    return retainer_upkeep.Rules(
        upkeep=retainer_upkeep.Upkeep(
            amount=upkeep.amount,
            pool=upkeep.pool,
            ghouls_only=upkeep.ghouls_only,
            per=upkeep.per,
            month_at=upkeep.month_at if upkeep.per == "month" else "game",
        )
        if upkeep
        else None,
        growth=found.growth,
    )


class ConversationRulesIn(Strict):
    """Who can ask for private conversations and the limits (horatio.conversations):
    each left out is Horatio's default."""

    mode: Literal["off", "open", "approval"] | None = None
    # Where they are held (#1510): left out, Discord with a server connected, else Horatio.
    place: Literal["discord", "horatio"] | None = None
    most_characters: int | None = Field(default=None, ge=2, le=conversations.MOST_CHARACTERS_LIMIT)
    most_open: int | None = Field(default=None, ge=1, le=conversations.MOST_OPEN_LIMIT)
    idle_days: int | None = Field(
        default=None,
        ge=conversation_closing.IDLE_DAYS_LEAST,
        le=conversation_closing.IDLE_DAYS_MOST,
    )
    cooldown_hours: int | None = Field(default=None, ge=0, le=conversations.COOLDOWN_HOURS_MOST)
    # The most on hold for each character, and the hours a request for a busy one lasts
    # (#1508).
    most_held: int | None = Field(default=None, ge=0, le=conversations.MOST_HELD_LIMIT)
    lapse_hours: int | None = Field(
        default=None, ge=conversations.LAPSE_HOURS_LEAST, le=conversations.LAPSE_HOURS_MOST
    )


def conversation_rules_words(value: Any) -> str:
    found = ConversationRulesIn.model_validate(value or {}).model_dump(exclude_none=True)
    rules = {
        "mode": conversations.OPEN,
        "most_characters": conversations.MOST_CHARACTERS,
        "most_open": conversations.MOST_OPEN,
        "idle_days": conversations.IDLE_DAYS,
        "cooldown_hours": conversations.COOLDOWN_HOURS,
        "most_held": conversations.MOST_HELD,
        "lapse_hours": conversations.LAPSE_HOURS,
        **found,
    }
    hours = rules["cooldown_hours"]
    words = (
        f"Players ask: {conversations.MODE_WORDS[rules['mode']]}; at most"
        f" {rules['most_characters']} characters in one, {rules['most_open']} open and"
        f" {rules['most_held']} on hold for a character; closing after {rules['idle_days']}"
        " days without a message"
        + (f"; {hours} {'hour' if hours == 1 else 'hours'} to wait after one ends" if hours else "")
        + f"; a request for a busy character lapsing after {rules['lapse_hours']} hours"
    )
    if rules.get("place"):
        words += f"; held {conversations.PLACE_WORDS[rules['place']]}"
    return words


def letters_words(value: Any) -> str:
    found = letters.LetterSettings.model_validate(value or {})
    return (
        f"{letters.MODE_WORDS[found.mode].capitalize()}; {letters.allowance_words(found)};"
        f" delivered {letters.delivery_words(found)}; at most {found.most_recipients}"
        f" recipients; in-world touches: {letters.touches_words(found)}"
        f"; awarded from a downtime: {letters.awards_words(found)}"
        f"; packages: {letters.packages_words(found)}"
    )


class ExcludedTrait(Strict):
    category: str = Field(max_length=100)
    name: str = Field(max_length=200)


SETTINGS: dict[str, Setting] = {
    s.key: s
    for s in [
        Setting("allowed_splats", "who_may_join", "Splats", list[Splat], listing),
        Setting(
            "allowed_sects",
            "who_may_join",
            "Sects",
            Annotated[list[str], Field(max_length=20)],
            lambda v: listing(v) if v else "Any",
        ),
        Setting("session_xp", "xp", "Session XP", Annotated[int, Field(ge=0, le=100)]),
        Setting("downtime_xp", "xp", "Downtime XP", Annotated[int, Field(ge=0, le=100)]),
        Setting("starting_xp", "xp", "Starting XP", Annotated[int, Field(ge=0, le=10000)]),
        Setting("new_character_incentive", "xp", "New Character Incentive", bool, on_off),
        Setting("catch_up_xp", "xp", "Catch-up XP", bool, on_off),
        Setting(
            "catch_up_gap",
            "xp",
            "Catch-up XP: gap below the ceiling",
            Annotated[int, Field(ge=1, le=10_000)],
        ),
        Setting(
            "catch_up_extra",
            "xp",
            "Catch-up XP: extra",
            catch_up_xp.Extra,
            chosen({"plus": "A set amount more", "double": "Double"}),
        ),
        Setting(
            "catch_up_plus",
            "xp",
            "Catch-up XP: XP more with each award",
            Annotated[int, Field(ge=1, le=100)],
        ),
        Setting("game_xp", "xp", "Game XP", dict[str, JsonValue], game_xp_words),
        Setting(
            "status_by",
            "status_titles",
            "Who keeps fleeting and negative status",
            Literal["players", "staff"],
            chosen({"players": "Players", "staff": "Staff only"}),
        ),
        Setting(
            "titles_by",
            "status_titles",
            "Who chooses titles",
            Literal["players", "staff"],
            chosen({"players": "Players", "staff": "Staff only"}),
        ),
        Setting(
            "one_holder_titles",
            "status_titles",
            "Titles held to one holder at a time",
            Annotated[list[str], Field(max_length=200)],
            listing,
        ),
        Setting(
            "status_at_checkin", "status_titles", "Abiding status chosen at check-in", bool, on_off
        ),
        Setting(
            "whos_who_negative", "status_titles", "Negative status on the Who's Who", bool, on_off
        ),
        Setting("sire_lines_players", "status_titles", "Sire lines shown to players", bool, on_off),
        Setting(
            "golconda_enlightened",
            "status_titles",
            "Golconda Seekers are Enlightened",
            bool,
            on_off,
        ),
        Setting(
            "status_ban_clans",
            "status_titles",
            "The clans the status bans name",
            dict[
                Annotated[str, Field(max_length=100)],
                Annotated[list[Annotated[str, Field(max_length=200)]], Field(max_length=100)],
            ],
            ban_clans_words,
        ),
        Setting("badge_titles", "at_game", "Titles on badges", bool, on_off),
        Setting(
            "badge_status",
            "at_game",
            "Status on badges",
            Literal["all", "negative", "none"],
            chosen({"all": "All status", "negative": "Negative status only", "none": "None"}),
        ),
        Setting("badge_pronouns", "at_game", "Pronouns on badges", bool, on_off),
        Setting(
            "starting_blood",
            "at_game",
            "Blood at the start of a game",
            Blood | None,
            blood,
        ),
        Setting(
            "core_weaknesses",
            "at_game",
            "Clans played by the core book's weakness, not Volume 2's",
            Annotated[list[str], Field(max_length=50)],
            listing,
        ),
        Setting(
            "vol2_weaknesses",
            "at_game",
            "Clans played by Volume 2's weakness, not the core book's",
            Annotated[list[str], Field(max_length=50)],
            listing,
        ),
        Setting("stock_epic", "at_game", "Epic Stock NPCs, rated up to 10", bool, on_off),
        Setting(
            "vol2_npc_kinds",
            "at_game",
            "NPC kinds played by Volume 2's rewrite, not the core book's",
            Annotated[list[str], Field(max_length=20)],
            listing,
        ),
        Setting(
            "diablerie_flaws",
            "at_game",
            "What diablerie does to Lesser Generation and Thin Blooded",
            Literal["leave", "remove", "keep_xp"],
            chosen(
                {
                    "leave": "Leave the flaw",
                    "remove": "Remove it, and the XP it gave",
                    "keep_xp": "Remove it, keep the XP",
                }
            ),
        ),
        Setting("items_expire", "at_game", "Items can expire", bool, on_off),
        Setting(
            "at_game_requests",
            "at_game",
            "Players can ask the storytellers at game",
            bool,
            on_off,
        ),
        Setting(
            "blood_bonds",
            "at_game",
            "Blood bonds",
            Literal["off", "staff", "players_report", "players_manage"],
            chosen(
                {
                    "off": "Off",
                    "staff": "Staff manages",
                    "players_report": "Players report and staff approves",
                    "players_manage": "Players manage",
                }
            ),
        ),
        Setting("boons", "at_game", "Boons", bool, on_off),
        Setting(
            "boon_players_see",
            "at_game",
            "What players see of the boon ledger",
            Literal["intake", "owes", "owed"],
            chosen(
                {
                    "intake": "The form to report a boon only",
                    "owes": "Also what they owe",
                    "owed": "Also what they owe and are owed",
                }
            ),
        ),
        Setting(
            "boon_players_settle",
            "at_game",
            "Players mark boons owed to them settled",
            bool,
            on_off,
        ),
        Setting(
            "boon_review",
            "at_game",
            "Boons players report wait for review",
            bool,
            on_off,
        ),
        Setting(
            "boon_auto_accept",
            "at_game",
            "Boons players report that go straight into the ledger",
            list[Literal["trivial", "minor", "major", "blood", "life"]],
            listing,
        ),
        Setting(
            "boons_judge_ban",
            "at_game",
            'Judge "No boons registered" from the boon ledger',
            bool,
            on_off,
        ),
        Setting(
            "boon_harpy",
            "at_game",
            "The Harpy's access to the boon ledger",
            Literal["none", "submissions", "full"],
            chosen(
                {
                    "none": "None",
                    "submissions": "Receives submissions",
                    "full": "The full ledger",
                }
            ),
        ),
        Setting(
            "boon_harpy_standings",
            "at_game",
            "The Harpy reads the boon standings and statistics",
            bool,
            on_off,
        ),
        Setting(
            "boon_harpy_export",
            "at_game",
            "The Harpy may export the boon ledger",
            bool,
            on_off,
        ),
        Setting(
            "boon_talons",
            "at_game",
            "The Harpy may give others access to the boon ledger",
            bool,
            on_off,
        ),
        Setting(
            "boon_talon_word",
            "at_game",
            "What the troupe calls those the Harpy gives access",
            Literal["Lesser Harpies", "Talons"],
            chosen({"Lesser Harpies": "Lesser Harpies", "Talons": "Talons"}),
        ),
        Setting(
            "boon_harpy_sees_talons",
            "at_game",
            "The Harpy sees what their Lesser Harpies change",
            bool,
            on_off,
        ),
        Setting(
            "boon_weights",
            "at_game",
            "Boon weights",
            dict[Literal["trivial", "minor", "major", "blood", "life"], float],
            boon_weights_words,
        ),
        Setting(
            "court_history_players",
            "status_titles",
            "Players see the court over time",
            bool,
            on_off,
        ),
        Setting(
            "chronicle_players",
            "status_titles",
            "Players see the chronicle",
            bool,
            on_off,
        ),
        Setting(
            "play_tabs_off",
            "at_game",
            "Play View tabs for players",
            Annotated[list[play_tabs.PlayTab], Field(max_length=len(play_tabs.PLAY_TABS))],
            play_tabs.words,
        ),
        Setting("player_nominations", "downtimes", "Player Nominations", bool, on_off),
        Setting("remembrances", "downtimes", "Remembrances", bool, on_off),
        Setting(
            "downtime_production",
            "downtimes",
            "Characters produce items in downtime",
            bool,
            on_off,
        ),
        Setting(
            "feeding",
            "feeding",
            "Feeding",
            Literal["off", "book"],
            chosen({"off": "Not tracked", "book": "Tracked as the book has it"}),
        ),
        Setting("feeding_resonance", "feeding", "Blood Resonance", bool, on_off),
        Setting("feeding_territories", "feeding", "Feeding territories", bool, on_off),
        Setting("feeding_rack", "feeding", "The Rack", bool, on_off),
        # Unique on the site: it comes in only where no other troupe has it (#1153).
        Setting(
            "abbreviation",
            "names",
            "The troupe's abbreviation",
            Abbreviation | None,
        ),
        Setting(
            "assamite_name", "names", "The Assamites are called", Literal["Banu Haqim", "Assamite"]
        ),
        Setting(
            "clan_rarity",
            "starting",
            "How rare clans are",
            dict[str, Literal["common", "uncommon", "rare", "restricted"]],
            pairs,
        ),
        Setting("default_bloodlines", "starting", "Default bloodlines", dict[str, str], pairs),
        Setting(
            "influence_lookback_days",
            "actions",
            "Days influence lookups look back",
            Annotated[int, Field(ge=1, le=3650)],
        ),
        Setting(
            "rare_disciplines_two_actions",
            "actions",
            "Rare disciplines take two actions a dot",
            bool,
            on_off,
        ),
        Setting(
            "discipline_teachers",
            "actions",
            "Out-of-clan disciplines need a teacher",
            bool,
            on_off,
        ),
        Setting(
            "discipline_teacher_games",
            "actions",
            "Games before a teacher's Willpower returns",
            Annotated[int, Field(ge=0, le=12)],
        ),
        Setting(
            "discipline_teacher_months",
            "actions",
            "Months before a teacher's Willpower returns",
            Annotated[int, Field(ge=0, le=12)],
        ),
        Setting(
            "languages",
            "languages",
            "Languages Linguistics gives",
            Literal["book", "accelerated", "custom"],
            chosen(
                {"book": "One a dot", "accelerated": "The accelerated chart", "custom": "Our own"}
            ),
        ),
        Setting(
            "languages_table",
            "languages",
            "Our own chart",
            Chart | None,
            listing,
        ),
        Setting(
            "natural_linguist_doubles", "languages", "Natural Linguist doubles it", bool, on_off
        ),
        Setting(
            "written_rules_public", "written_rules", "Written rules on the profile", bool, on_off
        ),
        Setting(
            "location_options_off",
            "locations",
            "House options switched off",
            Annotated[list[str], Field(max_length=50)],
            listing,
        ),
        Setting(
            "location_limit",
            "locations",
            "Going over the control limit",
            Literal["refuse", "note"],
            chosen({"refuse": "Refuse it", "note": "Allow it, and show staff"}),
        ),
        Setting(
            "sect_colours",
            "locations",
            "The colours maps show sects' domains in",
            Annotated[
                dict[
                    Annotated[str, Field(max_length=120)],
                    Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")],
                ],
                Field(max_length=100),
            ],
            lambda v: pairs(v) if v else "Horatio's",
        ),
        Setting("map_news", "locations", "News stories on the troupe's maps", bool, on_off),
        Setting(
            "map_news_days",
            "locations",
            "Days a news story takes to fade from the maps",
            Annotated[int, Field(ge=1, le=3650)],
        ),
        Setting("map_past", "locations", "Players look back through the maps", bool, on_off),
        Setting("quests_enabled", "quests", "Quests", bool, on_off),
        Setting(
            "npcs_choose_from_lists",
            "specialisations",
            "NPCs choose from the troupe's lists",
            bool,
            on_off,
        ),
        Setting(
            "quest_requests_per_cycle",
            "quests",
            "Quest requests a cycle",
            Annotated[int, Field(ge=0, le=20)],
        ),
        Setting("retainer_rules", "retainers", "Retainer rules", RetainerRulesIn, retainer_words),
        Setting(
            "backstory_mode",
            "backstories",
            "How backstories are written",
            Literal["free", "either", "wizard"],
            chosen(backstories.MODE_WORDS),
        ),
        Setting("backstory_required", "backstories", "An approved backstory to join", bool, on_off),
        Setting(
            "free_changes",
            "free_changes",
            "Free changes",
            Literal["none", "date", "games"],
            chosen({"none": "None", "date": "For some days", "games": "For some games"}),
        ),
        Setting("free_changes_days", "free_changes", "Days", Annotated[int, Field(ge=1, le=365)]),
        Setting("free_changes_games", "free_changes", "Games", Annotated[int, Field(ge=1, le=50)]),
        Setting(
            "free_changes_excluded",
            "free_changes",
            "Never refunded",
            Annotated[list[ExcludedTrait], Field(max_length=100)],
            excluded_words,
        ),
        Setting(
            "conversation_rules",
            "between_characters",
            "Private conversations",
            ConversationRulesIn,
            conversation_rules_words,
        ),
        Setting("letters", "between_characters", "Letters", letters.LetterSettings, letters_words),
    ]
}


def column_default(key: str) -> Any:
    """What a new troupe has for a setting: Horatio's default."""
    default = Troupe.__table__.c[key].default
    if default is None:
        return None
    arg = getattr(default, "arg", None)
    return arg(None) if callable(arg) else arg


def setting_value(troupe: Troupe, key: str) -> Any:
    return json.loads(json.dumps(getattr(troupe, key), default=str))


class SettingKind(Kind[SettingItem]):
    def export(self, target: Target) -> list[SettingItem]:
        raise NotImplementedError  # by section, in troupe_settings_share.export

    def label(self, target: Target, item: SettingItem) -> str:
        found = SETTINGS.get(item.key)
        return found.label if found else item.key

    def current(self, target: Target, item: SettingItem) -> SettingItem | None:
        if item.key not in SETTINGS:
            return None
        return SettingItem(key=item.key, value=setting_value(target.troupe, item.key))

    def problem(self, target: Target, item: SettingItem) -> str | None:
        found = SETTINGS.get(item.key)
        if found is None:
            return "Not a setting this Horatio has."
        try:
            value = found.adapter.validate_python(item.value)
        except ValidationError as error:
            return f"Not a value it can have: {error.errors()[0]['msg']}."
        if item.key == "abbreviation":
            return abbreviation_problem(target, value)
        return None

    def same(self, item: SettingItem, current: SettingItem | None) -> bool:
        if current is None:
            return False
        found = SETTINGS[item.key]
        try:
            mine = found.adapter.validate_python(current.value)
        except ValidationError:
            # A value its editor could no longer save: the import puts it right.
            return False
        dump = found.adapter.dump_python
        return dump(found.adapter.validate_python(item.value), mode="json") == dump(
            mine, mode="json"
        )

    def words(self, item: SettingItem, current: SettingItem) -> tuple[str, str]:
        found = SETTINGS[item.key]
        say = found.words or shown
        return say(current.value), say(item.value)

    def apply(
        self, target: Target, user: User, item: SettingItem, current: SettingItem | None
    ) -> None:
        raise NotImplementedError  # together, in troupe_settings_share.apply_settings


def abbreviation_problem(target: Target, value: str | None) -> str | None:
    """Why the troupe can't take this abbreviation: another troupe has it, or the importer
    may not rename the troupe, as only those who may can set it (#1153)."""
    user = target.user
    if (
        user is not None
        and value != target.troupe.abbreviation
        and not may(
            user,
            troupe_role(target.db, user, target.troupe),
            TroupeAction.RENAME,
            target.troupe,
        )
    ):
        return "Only the lead storyteller sets the troupe's abbreviation."
    return troupe_abbreviations.clash(target.db, value, target.troupe) if value else None


def setting_value_of_default(key: str) -> Any:
    return json.loads(json.dumps(column_default(key), default=str))
