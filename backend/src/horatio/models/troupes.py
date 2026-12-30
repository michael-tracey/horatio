import uuid
from datetime import UTC, date, datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Imported, Record


class Troupe(Imported, Record):
    """The top-level group. Archived rather than deleted."""

    __tablename__ = "troupes"
    __table_args__ = (
        CheckConstraint(
            "diablerie_flaws in ('leave', 'remove', 'keep_xp')", name="diablerie_flaws"
        ),
        CheckConstraint("catch_up_extra in ('plus', 'double')", name="catch_up_extra"),
        CheckConstraint("status_by in ('players', 'staff')", name="status_by"),
        CheckConstraint("titles_by in ('players', 'staff')", name="titles_by"),
        CheckConstraint("badge_status in ('all', 'negative', 'none')", name="badge_status"),
        CheckConstraint("location_limit in ('refuse', 'note')", name="location_limit"),
        CheckConstraint("map_news_days between 1 and 3650", name="map_news_days"),
        CheckConstraint("backstory_mode in ('free', 'either', 'wizard')", name="backstory_mode"),
        CheckConstraint("feeding in ('off', 'book')", name="feeding"),
        CheckConstraint("languages in ('book', 'accelerated', 'custom')", name="languages"),
        CheckConstraint("free_changes in ('none', 'date', 'games')", name="free_changes"),
        CheckConstraint("assamite_name in ('Banu Haqim', 'Assamite')", name="assamite_name"),
        CheckConstraint(
            "blood_bonds in ('off', 'staff', 'players_report', 'players_manage')",
            name="blood_bonds",
        ),
        CheckConstraint("boon_players_see in ('intake', 'owes', 'owed')", name="boon_players_see"),
        CheckConstraint("boon_harpy in ('none', 'submissions', 'full')", name="boon_harpy"),
        CheckConstraint("boon_talon_word in ('Lesser Harpies', 'Talons')", name="boon_talon_word"),
        # No two troupes go by the same abbreviation, whatever the case (#1153).
        Index("uq_troupes_abbreviation_lower", text("lower(abbreviation)"), unique=True),
    )

    name: Mapped[str]
    # The short name it goes by, as its lead set it (horatio.troupe_abbreviations);
    # None to go by the one made from its name.
    abbreviation: Mapped[str | None]
    description: Mapped[str] = mapped_column(default="", server_default="")
    # Its time zone, from the IANA list, such as "America/New_York": where its games'
    # days fall. None uses its lead storyteller's, then UTC (horatio.troupe_zones).
    time_zone: Mapped[str | None] = mapped_column(String(64))
    # Not null: every troupe has exactly one lead storyteller, enforced here
    # rather than by counting rows in troupe_staff.
    lead_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Sects whose PCs may join; empty means any.
    allowed_sects: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # Splats whose PCs may join, and be built for it (horatio.rules.splats): never
    # empty. NPCs are the troupe's own, of any splat.
    allowed_splats: Mapped[list[str]] = mapped_column(
        JSONB, default=lambda: ["vampire"], server_default='["vampire"]'
    )
    # Experience the troupe usually gives: for a game session, and for completing a
    # downtime. Defaults for awarding and for new cycles; each can be changed there.
    session_xp: Mapped[int] = mapped_column(default=8, server_default="8")
    downtime_xp: Mapped[int] = mapped_column(default=2, server_default="2")
    # The XP a character had when the chronicle began: where the troupe's XP floor
    # and ceiling start (horatio.xp_range).
    starting_xp: Mapped[int] = mapped_column(default=30, server_default="30")
    # The optional New Character Incentive (MET: VTM p. 349, #771): a new character
    # built for it starts with the starting XP and a quarter of the XP a character could
    # have earned here, rather than at the XP floor (horatio.xp_range.new_character_xp).
    new_character_incentive: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Catch-up XP (horatio.catch_up_xp, #1235): a character more than `catch_up_gap` XP
    # below the troupe's XP ceiling gets extra XP on each award, until it is within the
    # gap: `catch_up_plus` more ("plus"), or as much again ("double"). Off unless
    # switched on.
    catch_up_xp: Mapped[bool] = mapped_column(default=False, server_default="false")
    catch_up_gap: Mapped[int] = mapped_column(default=30, server_default="30")
    catch_up_extra: Mapped[str] = mapped_column(default="plus", server_default="plus")
    catch_up_plus: Mapped[int] = mapped_column(default=2, server_default="2")
    # House rule: the blood characters start a game with (no more than their
    # generation's most). None starts them full.
    starting_blood: Mapped[int | None]
    # House rule: how many days back Gossip & Insider Trading and Word on the
    # Street look in the influence log, from the close of the lookup's cycle
    # (horatio.influence_lookups). The rules' "within the last 3 months".
    influence_lookback_days: Mapped[int] = mapped_column(default=90, server_default="90")
    # House rule: what a diablerie does to a Lesser Generation or Thin Blooded flaw
    # (horatio.diablerie): "leave" it, "remove" it and the XP it gave, or "keep_xp"
    # to remove it and keep that XP.
    diablerie_flaws: Mapped[str] = mapped_column(default="leave", server_default="leave")
    # House option: the troupe's sect recognises the pursuit of Golconda, so a
    # Golconda Seeker holds the innate status Enlightened (Vol. 2, p. 267). Off unless
    # switched on (horatio.rules.grants.HOUSE_OPTIONS).
    golconda_enlightened: Mapped[bool] = mapped_column(default=False, server_default="false")
    # House option: learning a dot of a rare discipline from a teacher takes two downtime
    # actions, not one (MET: VtM core p. 113). Off unless switched on (horatio.sheets).
    rare_disciplines_two_actions: Mapped[bool] = mapped_column(
        default=False, server_default="false"
    )
    # Out-of-clan discipline dots need a teacher who holds the discipline in-clan and
    # spends 1 Willpower for each power, as the book has it (MET: VtM core p. 112;
    # horatio.teaching); and the games and calendar months before each one returns.
    discipline_teachers: Mapped[bool] = mapped_column(default=True, server_default="true")
    discipline_teacher_games: Mapped[int] = mapped_column(default=2, server_default="2")
    discipline_teacher_months: Mapped[int] = mapped_column(default=1, server_default="1")
    # House rule: how many languages Linguistics gives (horatio.rules.languages):
    # "book", one per dot; "accelerated", the accelerated chart; or "custom", its own
    # figure for each rating in languages_table (kept while another is chosen). And
    # whether Natural Linguist doubles it, as the book has it.
    languages: Mapped[str] = mapped_column(default="book", server_default="book")
    languages_table: Mapped[list[int] | None] = mapped_column(JSONB)
    natural_linguist_doubles: Mapped[bool] = mapped_column(default=True, server_default="true")
    # House option: the troupe's NPCs choose specialisations from its own lists, as its
    # player characters do (horatio.specializations). Off: staff may also name their
    # own. A kind without a list uses the catalogue either way.
    npcs_choose_from_lists: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Optional rule: Epic Stock NPCs, rated up to 10, with Willpower from 6 (Vol. 2
    # p. 315; horatio.rules.stock, #1382). And the NPC kinds it plays by Volume 2's
    # rewrite of them, by key ("hunter_arcanum"); every other by the core book's
    # (horatio.rules.npc_kinds).
    stock_epic: Mapped[bool] = mapped_column(default=False, server_default="false")
    vol2_npc_kinds: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # Downtime production (horatio.production, #1374): characters make items with uses,
    # doses and spoil dates through a Produce action on the downtime form, which staff
    # approve. Off: the form has no Produce action, and nothing of it shows.
    downtime_production: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Feeding (horatio.feeding): "book", tracked in downtimes as the core book has it,
    # or "off", left out of Horatio altogether. What was recorded while it was on is
    # kept, and comes back when it is switched on again.
    feeding: Mapped[str] = mapped_column(default="book", server_default="book")
    # The optional rule Blood Resonance (Vol. 2, pp. 294-297), while feeding is
    # tracked: a character hunts for blood of one humor, and staff answer with the
    # Resonance it fed on and any Dyscrasia (horatio.resonance).
    feeding_resonance: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The optional rules Feeding Territories (Vol. 2, pp. 304-307) and Advanced
    # Feeding, the Rack (pp. 298-303), while feeding is tracked; the Rack only with
    # Blood Resonance, as its vessels each carry one (horatio.territories, horatio.rack).
    feeding_territories: Mapped[bool] = mapped_column(default=False, server_default="false")
    feeding_rack: Mapped[bool] = mapped_column(default=False, server_default="false")
    # What the clan stored as "Assamite" is called here (horatio.clan_names): "Banu
    # Haqim", its later name, or "Assamite", the books'. Only what is shown changes;
    # the rules and sheets keep "Assamite".
    assamite_name: Mapped[str] = mapped_column(default="Banu Haqim", server_default="Banu Haqim")
    # Status on sheets (horatio.sect_status): who adds and removes fleeting and
    # negative status on its characters' sheets: "players", each on their own, naming
    # the patron; or "staff", its running staff only. Running staff always can.
    status_by: Mapped[str] = mapped_column(default="players", server_default="players")
    # Titles on sheets (horatio.titles): whether "players" choose their own
    # characters' titles from their sect's, or only its running "staff" give them.
    titles_by: Mapped[str] = mapped_column(default="players", server_default="players")
    # House rule: the rule sets' titles, by office (Baron for an Advocate too), that
    # only one character here holds at a time, so a player cannot choose one while
    # someone does (horatio.titles). Its own titles say so in TroupeTitle.unique.
    one_holder_titles: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # House rule: each character's source of abiding status is chosen as it checks in
    # to a game, and fixed for that game (horatio.play_status). Off: as the book has it.
    status_at_checkin: Mapped[bool] = mapped_column(default=False, server_default="false")
    # What its game badges print (horatio.badges): the titles held here, or not; and
    # the status carried into a game here, "all" of it, "negative" status only, or
    # "none", leaving the space for stickers.
    badge_titles: Mapped[bool] = mapped_column(default=True, server_default="true")
    badge_status: Mapped[str] = mapped_column(default="all", server_default="all")
    # Its badges print each character's pronouns; never the player's.
    badge_pronouns: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Its Who's Who (horatio.whos_who) adds the negative status each character carries
    # into a game here, which is public in the sect anyway (MET: VTM p. 312).
    whos_who_negative: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Its players see its sire lines on the Who's Who (horatio.sire_lines); its staff
    # always do.
    sire_lines_players: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Quests (horatio.quests): on or off, and how many quest requests each character
    # may make in a downtime cycle. While off, players see nothing of them.
    quests_enabled: Mapped[bool] = mapped_column(default=False, server_default="false")
    quest_requests_per_cycle: Mapped[int] = mapped_column(default=1, server_default="1")
    # Its staff can give items that expire (horatio.item_expiry, #443). Off, no expiry
    # shows or runs; those set before wait until it is switched on again.
    items_expire: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Its players can ask the storytellers at a game from the Play View, for a scene,
    # a ruling or a Contacts or Allies use, and staff answer in turn (horatio.game_requests,
    # #1371). Off, none of it shows.
    at_game_requests: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The Play View's tabs its players don't see, by key (horatio.play_tabs, #673):
    # every other is on, a new one too. With all off it doesn't use the Play View.
    play_tabs_off: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # Player Nominations (horatio.nominations, #470): players praise others'
    # roleplaying in their downtimes, published monthly without names. While off,
    # nothing of them shows anywhere.
    player_nominations: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Remembrances (horatio.remembrances, #471): staff open them for a character who
    # leaves play, and the next downtime asks for memories of them. While off, nothing
    # of them shows, but those already published stay with the characters.
    remembrances: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Blood bonds (horatio.bonds, #660): "off", not tracked at all, with what was
    # recorded kept hidden until it is switched on again; "staff", who record every
    # drink; "players_report", players report drinks for staff to approve; or
    # "players_manage", players record them. The player modes come with #661; until
    # then they work as "staff".
    blood_bonds: Mapped[str] = mapped_column(default="off", server_default="off")
    # The day the troupe's bonds' clocks start from (#665): no bond drops or ends for
    # time spent apart before it, so bonds kept before fading with time came in, or
    # entered from before Horatio, don't all fade at once.
    bond_clock_from: Mapped[date] = mapped_column(
        Date, default=lambda: datetime.now(UTC).date(), server_default=text("current_date")
    )
    # Boons (horatio.boons, #685): whether the troupe keeps a boon ledger. While off,
    # nothing of it shows, not even in the log; what was registered is kept, and comes
    # back when it is on again.
    boons: Mapped[bool] = mapped_column(default=False, server_default="false")
    # What its players see of the ledger in the Play View's Boons tab (#686): "intake",
    # the form to report a boon, and nothing of the ledger; "owes", also the boons
    # their characters owe; "owed", also those owed to them.
    boon_players_see: Mapped[str] = mapped_column(default="intake", server_default="intake")
    # A boon's creditor's player may mark it settled, called in or forgiven, from the
    # Play View (#686). Only with "owed", where they see it.
    boon_players_settle: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The ledger judges the Camarilla's ban on no boons registered with the Harpy (p. 403,
    # horatio.sect_status, #692): off by default, for a ledger that holds every boon.
    # While off, staff mark that ban by hand.
    boons_judge_ban: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Boons its players report wait for review by its running staff (and the Harpy,
    # #688) before they stand (horatio.boon_reviews, #687); off, they stand at once.
    boon_review: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The kinds of boon a player reports that go straight into the ledger while reports
    # wait for review (horatio.boon_reviews, #993): "trivial", "minor"... Empty, every
    # one waits.
    boon_auto_accept: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # The Harpy's access to the ledger (horatio.boon_harpy, #688): "none"; "submissions",
    # the review queue and word of each boon its players report; or "full", the whole
    # ledger, to register, edit and settle boons like its staff.
    boon_harpy: Mapped[str] = mapped_column(default="none", server_default="none")
    # The Harpy with the full ledger also reads its boon standings and statistics, with
    # who has left as the court knows it (horatio.court_knows, #749).
    boon_harpy_standings: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The Harpy may give others access to the ledger (horatio.boon_talons, #689): Lesser
    # Harpies, or talons, as the troupe calls them (`boon_talon_word`). Only while the
    # Harpy has the full ledger.
    boon_talons: Mapped[bool] = mapped_column(default=False, server_default="false")
    boon_talon_word: Mapped[str] = mapped_column(
        default="Lesser Harpies", server_default="Lesser Harpies"
    )
    # The Harpy sees, in a boon's log, what their Lesser Harpies changed (#992). Off, a
    # Lesser Harpy's lines are kept from the Harpy as an earlier Harpy's are.
    boon_harpy_sees_talons: Mapped[bool] = mapped_column(default=True, server_default="true")
    # The Harpy with the full ledger may export it as a CSV file or a spreadsheet, as
    # they see it (horatio.boon_export, #987); a Lesser Harpy too, if the Harpy lets them.
    boon_harpy_export: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The court over time (horatio.title_history, #712): whether its players see who
    # held each title and when. Its staff always do.
    court_history_players: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The chronicle timeline (horatio.chronicle, #711): whether its players see the
    # troupe's public history. Its staff always see all of it.
    chronicle_players: Mapped[bool] = mapped_column(default=False, server_default="false")
    # What each kind of boon weighs in its boon standings (horatio.boon_standings,
    # #691), by kind: {"major": 3}. A kind left out weighs its default.
    boon_weights: Mapped[dict[str, float]] = mapped_column(JSONB, default=dict, server_default="{}")
    # House rules for Retainers (horatio.retainer_upkeep): upkeep, in Blood or
    # Willpower, and growth, in XP a month. Each is off while it is absent.
    retainer_rules: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    # House rule: free changes for new characters (horatio.free_changes). "none" locks
    # a character on acceptance; "date" leaves it open for `free_changes_days` days
    # from acceptance, "games" until it has attended `free_changes_games` games. Only
    # characters accepted since the troupe last turned it on (`free_changes_since`)
    # have one, and the traits in `free_changes_excluded` ([{category, name}]) are
    # never refunded in it.
    # Whether its staff must sign in with a second step (horatio.auth.two_step,
    # #1057): its lead storyteller chooses. Staff of several troupes need one if any
    # of them asks.
    staff_two_step: Mapped[bool] = mapped_column(default=False, server_default="false")
    free_changes: Mapped[str] = mapped_column(default="none", server_default="none")
    free_changes_days: Mapped[int] = mapped_column(default=30, server_default="30")
    free_changes_games: Mapped[int] = mapped_column(default=3, server_default="3")
    free_changes_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    free_changes_excluded: Mapped[list[dict[str, str]]] = mapped_column(
        JSONB, default=list, server_default="[]"
    )
    # The clans with a seat at its court, by clan without the bloodline; None until
    # staff choose, for the clans whose Primogen is held there (horatio.whos_who).
    seated_clans: Mapped[list[str] | None] = mapped_column(JSONB)
    # The colours its maps show clan territories in (#1543), by clan without the
    # bloodline, where staff changed Horatio's (horatio.clan_colours): "#rrggbb".
    clan_colours: Mapped[dict[str, str]] = mapped_column(JSONB, default=dict, server_default="{}")
    # The colours its maps show sects' domains in (#1628), likewise (horatio.sect_colours).
    sect_colours: Mapped[dict[str, str]] = mapped_column(JSONB, default=dict, server_default="{}")
    # Whether its news stories show on its maps where they happened (#1639;
    # horatio.map_news), and over how many days one fades from them, unless the story
    # has its own.
    map_news: Mapped[bool] = mapped_column(default=False, server_default="false")
    map_news_days: Mapped[int] = mapped_column(default=90, server_default="90")
    # Whether its players may look back through its maps, as its staff always may (#1640;
    # horatio.map_past).
    map_past: Mapped[bool] = mapped_column(default=False, server_default="false")
    # House rule: how rare each clan is in its setting, by clan without the bloodline
    # ("Lasombra": "rare"), over the book's rarity for the setting's sect. A character
    # built here takes the rarity merit it names (horatio.clan_merits).
    clan_rarity: Mapped[dict[str, str]] = mapped_column(JSONB, default=dict, server_default="{}")
    # Why, for each clan it rates itself, as the Setting Style Document gives it ("due to
    # story", MET: VTM p. 332): by clan, kept only for a clan in `clan_rarity`.
    clan_rarity_notes: Mapped[dict[str, str]] = mapped_column(
        JSONB, default=dict, server_default="{}"
    )
    # House rule: the bloodline each clan plays as by default, by clan ("Tzimisce":
    # "Tzimisce: Koldun"), or the clan itself for none, over the book's default for the
    # setting's sect. A clan it leaves out goes by the book (horatio.clan_merits).
    default_bloodlines: Mapped[dict[str, str]] = mapped_column(
        JSONB, default=dict, server_default="{}"
    )
    # The clans, without their bloodlines, whose weakness here is the core book's where
    # a later book replaced it (the Tremere's, Vol. 2, p. 22). Every other plays the
    # later book's, as the rules data has it (horatio.clan_weaknesses, #1127).
    core_weaknesses: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # The same the other way: the clans whose weakness is the core book's unless the
    # troupe chooses Volume 2's reading of it (the Brujah's, Vol. 2, p. 121), played
    # here by Volume 2's (#1197).
    vol2_weaknesses: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # House rule: the clans each of the sects' bans on clans names here, by the ban's
    # key ("pillar_clans": ["Assamite", "Gangrel", ...]), over the rule set's. A ban it
    # leaves out goes by the rule set; one it names no clans for is off here
    # (horatio.rules.status, issue #553).
    status_ban_clans: Mapped[dict[str, list[str]]] = mapped_column(
        JSONB, default=dict, server_default="{}"
    )
    # House options for Stock Locations (horatio.rules.locations) it has switched
    # off, by key: every other is on. And what going over a character's control
    # limit does: "refuse" it, or "note" it for staff (horatio.locations).
    location_options_off: Mapped[list[str]] = mapped_column(
        JSONB, default=list, server_default="[]"
    )
    location_limit: Mapped[str] = mapped_column(default="refuse", server_default="refuse")
    # Backstories (horatio.backstories): how its characters' are written, "free" text
    # only, "either" free text or its questions, or its questions only ("wizard");
    # and whether one must be approved before a character is accepted here.
    backstory_mode: Mapped[str] = mapped_column(default="free", server_default="free")
    backstory_required: Mapped[bool] = mapped_column(default=True, server_default="true")
    # Its profile (horatio.troupe_profiles), which anyone signed in can see, and
    # anyone at all when `public` is ticked. The portrait and banner are the ids
    # their files are kept under (horatio.pictures); the portrait's crop is as a
    # character picture's.
    public: Mapped[bool] = mapped_column(default=False, server_default="false")
    portrait_id: Mapped[uuid.UUID | None]
    portrait_crop: Mapped[dict[str, float] | None] = mapped_column(JSONB)
    banner_id: Mapped[uuid.UUID | None]
    # Its own rock, paper and scissors for the Throws tab (horatio.api.throw_images,
    # issue #670): {"name", "rock", "paper", "scissors"}, each picture the id its
    # files are kept under (horatio.pictures). Offered only with all three.
    throw_images: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    # Links, schedule, venue, setting, new players, age and content: all optional
    # text, kept as horatio.troupe_profiles.Profile writes it.
    profile: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    # Who new players should contact: one of its staff.
    contact_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # Its storytellers hid Getting your troupe ready from its Overview (horatio.api.setup,
    # issue #1049); they bring it back from Settings › Getting ready.
    getting_ready_hidden: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Its written house rules (horatio.written_rules) show on its profile too.
    written_rules_public: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Its Setting Style Document (horatio.setting_style), which players read: the
    # chronicle's subtitle under its name ("A City Under Siege"), its teaser in
    # Markdown (in-world, unlike the listing's description), and the power and agency
    # of its scope. The locale is the profile's city; themes, moods and storyteller
    # notes are ChronicleMotif entries.
    setting_subtitle: Mapped[str] = mapped_column(default="", server_default="")
    setting_teaser: Mapped[str] = mapped_column(Text, default="", server_default="")
    setting_power: Mapped[str] = mapped_column(Text, default="", server_default="")
    setting_agency: Mapped[str] = mapped_column(Text, default="", server_default="")
    # The document shows on the troupe's profile too, as its written rules can (#771):
    # a public profile shows it to anyone at all.
    setting_public: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Game XP (horatio.game_xp): a chart of XP by earned-XP band and attendance kind,
    # adjustments, the monthly cap and absentee games, as GameXpSettings writes it.
    # Empty is the book's way: the session XP for everyone there, warned past 10 a month.
    game_xp: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    # Between characters (#1473), set under Settings › Between characters: how its
    # players ask for private conversations on Discord (horatio.conversations: who can
    # ask and the limits), and how its characters write letters in Horatio
    # (horatio.letters: who can write, the allowance and delivery). Each holds only
    # what differs from the default. `letters_since` is when letters were last turned
    # on, which a troupe that has never opened a cycle counts its allowance from.
    conversation_rules: Mapped[dict[str, Any]] = mapped_column(
        JSONB, default=dict, server_default="{}"
    )
    letters: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    letters_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The players stopped from asking for conversations and from sending letters, by
    # user id: the reason (for staff only), who stopped them and when.
    contact_stopped: Mapped[dict[str, Any]] = mapped_column(
        JSONB, default=dict, server_default="{}"
    )
    # Changed by the database whenever this row or anything its rules are read from
    # changes (migration 0162), so each process can keep them: read it with
    # horatio.rules.store.rules_version, as a row loaded before a change keeps the old.
    rules_version: Mapped[uuid.UUID] = mapped_column(server_default=text("gen_random_uuid()"))


class ScheduledGame(Record):
    """A game the troupe will run, on its profile. Kept once it is past, but no
    longer shown."""

    __tablename__ = "scheduled_games"
    __table_args__ = (CheckConstraint("ends_at > starts_at", name="ends_after_start"),)

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Check-in at the door (horatio.checkin): the short code players scan or type,
    # while staff have check-in open; None while it is closed. It works only until
    # the game ends, and a new one stops the old one working.
    checkin_code: Mapped[str | None] = mapped_column(unique=True)
    # The game's XP, once staff award it to everyone checked in: how much, when and
    # by whom. A game's XP is awarded once.
    xp_awarded: Mapped[int | None]
    xp_awarded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    xp_awarded_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # Where it is held (horatio.venues, #1379): one of the troupe's locations, whose
    # Elysium qualities act on those there; or a place named in `venue_name`, with no
    # effects; or neither.
    location_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("locations.id", ondelete="SET NULL")
    )
    venue_name: Mapped[str] = mapped_column(default="", server_default="")
    # What staff warn its players of (horatio.content_warnings, #1380), in the words
    # lines and veils use: "spiders", "torture". Players read them on the game and at
    # check-in; staff see whose lines or veils they touch among those there.
    content_warnings: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")


class GameRsvp(Record):
    """Whether a person means to come to one of their troupe's scheduled games
    (horatio.api.games): "coming", "maybe" or "not_coming". One per person, not per
    character. It is intent only: who came is a fact recorded at the game, apart
    from this. It goes with its game when the game is taken off the schedule."""

    __tablename__ = "game_rsvps"
    __table_args__ = (
        CheckConstraint("answer in ('coming', 'maybe', 'not_coming')", name="answer"),
        UniqueConstraint("game_id", "user_id"),
    )

    game_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("scheduled_games.id", ondelete="CASCADE"))
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    answer: Mapped[str]


class GameAttendance(Record):
    """A character at one of its troupe's scheduled games (horatio.checkin): checked
    in at the door by its player, or by staff by hand. It is fact, apart from the
    RSVP, which is intent. A game someone came to stays on the schedule as the
    record."""

    __tablename__ = "game_attendances"
    __table_args__ = (
        UniqueConstraint("game_id", "character_id"),
        CheckConstraint("kind in ('attended', 'absentee')", name="kind"),
    )

    game_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("scheduled_games.id"))
    character_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("characters.id"), index=True)
    checked_in_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    # Staff checked the character in by hand, rather than its player.
    by_staff: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The Play View game check-in started or joined; None when the game was over.
    play_game_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("play_games.id"))
    # Whether its player said it had a full day's rest; None when no night started.
    rested: Mapped[bool | None]
    # "attended": the character was there. "absentee": it missed the game, and staff
    # (or its player, where the troupe allows) recorded it as an absentee game
    # (horatio.game_xp), which earns the chart's absentee XP. Only "attended" is having
    # been there (horatio.checkin.ATTENDED).
    kind: Mapped[str] = mapped_column(default="attended", server_default="attended")
    # A Soothing Elysium's Beast trait taken off at this game (horatio.venues): the
    # Play View tap that took it. Undoing the tap lets it be taken again.
    soothing_event_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("play_events.id", ondelete="SET NULL")
    )
    # What the venue's Elysium qualities gave at the end of the game, staff
    # confirming: {quality name: when}, such as Traditional's Courteous.
    venue_given: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")


class GameXpAward(Record):
    """What one character got for one game's XP (horatio.game_xp): its attendance
    kind, its band on the troupe's chart, the adjustments ticked, what the monthly cap
    and the XP ceiling held back, any figure staff set by hand, and the XP entry it
    made. Adjustments' monthly limits count from here."""

    __tablename__ = "game_xp_awards"
    __table_args__ = (UniqueConstraint("game_id", "character_id"),)

    game_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("scheduled_games.id"))
    character_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("characters.id"), index=True)
    kind: Mapped[str]
    # The band's label ("201–300"); None with no chart.
    band: Mapped[str | None]
    # The chart's figure (or the flat amount), before adjustments and the cap.
    figure: Mapped[int]
    # Each adjustment ticked: {"key", "name", "amount"}.
    adjustments: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, default=list, server_default="[]"
    )
    # What the monthly cap held back.
    capped: Mapped[int] = mapped_column(default=0, server_default="0")
    # What the troupe's XP ceiling held back, after the monthly cap (horatio.xp_range).
    ceiling_held: Mapped[int] = mapped_column(default=0, server_default="0")
    # Catch-up XP given with it (horatio.catch_up_xp), its own XP entry.
    catch_up: Mapped[int] = mapped_column(default=0, server_default="0")
    # A figure staff set by hand, and why.
    override: Mapped[int | None]
    override_reason: Mapped[str] = mapped_column(default="", server_default="")
    amount: Mapped[int]
    # None when it gave nothing.
    xp_entry_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("xp_entries.id"))
    awarded_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))


class CalendarFeed(Record):
    """A person's secret calendar link (horatio.api.calendar): one troupe's games
    and downtime dates, or, with no troupe, those of every troupe they are in. The
    token is the whole of the link's secret; resetting the link gives it a new one,
    and the old link stops working."""

    __tablename__ = "calendar_feeds"
    __table_args__ = (UniqueConstraint("user_id", "troupe_id", postgresql_nulls_not_distinct=True),)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    # None for the person's own feed of all their troupes.
    troupe_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("troupes.id"))
    token: Mapped[str] = mapped_column(unique=True)


class XpRangeEntry(Record):
    """One change to a troupe's XP floor and ceiling: a game's XP, a downtime
    cycle's XP for completing it, or staff setting either figure by hand. The
    figures are the troupe's starting XP plus every change (horatio.xp_range)."""

    __tablename__ = "xp_range_entries"
    __table_args__ = (CheckConstraint("kind in ('game', 'downtime', 'set')", name="kind"),)

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    kind: Mapped[str]
    floor_change: Mapped[int]
    ceiling_change: Mapped[int]
    reason: Mapped[str] = mapped_column(default="", server_default="")
    entered_on: Mapped[date] = mapped_column(Date, server_default=func.current_date())
    # Null for a downtime cycle counted when the floor and ceiling began.
    entered_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # For a downtime: the cycle whose closing added it.
    cycle_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("downtime_cycles.id"))


class TroupeFormerName(Record):
    """A name a troupe went by before it was renamed (#1405), and when it was renamed
    from it. Kept for good, so a search for the old name still finds the troupe
    (horatio.troupe_renames)."""

    __tablename__ = "troupe_former_names"

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    renamed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TroupeRequest(Record):
    """Someone asking the custodian for a new troupe, which they would lead. Kept
    after it is decided or withdrawn, as the record of how the troupe began."""

    __tablename__ = "troupe_requests"
    __table_args__ = (
        CheckConstraint(
            "status in ('pending', 'approved', 'declined', 'withdrawn')", name="status"
        ),
    )

    requester_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    name: Mapped[str]
    description: Mapped[str] = mapped_column(default="", server_default="")
    # Anything the requester wants the custodian to know.
    note: Mapped[str] = mapped_column(default="", server_default="")
    # The requester's time zone as they asked, for the troupe's (horatio.troupe_zones).
    time_zone: Mapped[str | None] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(default="pending", server_default="pending", index=True)
    decided_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Why it was declined, if the custodian said.
    reason: Mapped[str] = mapped_column(default="", server_default="")
    # The troupe approving it made.
    troupe_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("troupes.id"))


class TroupeStaff(Record):
    """A storyteller, assistant storyteller or narrator. The lead is not listed here."""

    __tablename__ = "troupe_staff"
    __table_args__ = (
        UniqueConstraint("troupe_id", "user_id"),
        CheckConstraint(
            "role in ('storyteller', 'assistant_storyteller', 'narrator')", name="role"
        ),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    role: Mapped[str]


class TroupeMembership(Record):
    """A character's membership of a troupe. Kept after the character leaves."""

    __tablename__ = "troupe_memberships"
    __table_args__ = (
        # A character can rejoin a troupe, but is only a current member once.
        Index(
            "uq_troupe_memberships_current",
            "troupe_id",
            "character_id",
            unique=True,
            postgresql_where=text("left_at is null"),
        ),
        CheckConstraint("left_at is null or left_at >= joined_at", name="left_after_joined"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    character_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("characters.id"), index=True)
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    left_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The sheet as this troupe accepted it as the character's home troupe. Null for a
    # troupe the character only visits.
    approved_version_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("sheet_versions.id", use_alter=True)
    )
    # Who speaks at this troupe's court for a character of a clan without a seat
    # there: a seated clan, or the player's own words ("Anarch"). Kept only while
    # the character is in the troupe (horatio.whos_who).
    represented_by: Mapped[str | None]
    # Its own limits on conversations in this troupe, which the troupe's storytellers
    # set over the troupe's (#1509), by the limit's name (horatio.conversations.OWN_LIMITS):
    # only those set. Kept only while the character is in the troupe.
    conversation_limits: Mapped[dict[str, int]] = mapped_column(
        JSONB, default=dict, server_default="{}"
    )


class TroupeSpecialization(Record):
    """An option a troupe offers for one kind of specialisation (an Influence's
    areas, its city's notable Contacts). Where a troupe has a list for a kind,
    its characters choose from it."""

    __tablename__ = "troupe_specializations"
    __table_args__ = (UniqueConstraint("troupe_id", "category_key", "name"),)

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    category_key: Mapped[str]
    name: Mapped[str]


class TroupeTitle(Record):
    """A title a troupe added to the rule set's list: its sect, if it has one, and
    the abiding status it gives (horatio.rules.status)."""

    __tablename__ = "troupe_titles"
    __table_args__ = (UniqueConstraint("troupe_id", "name"),)

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    # None: it can go to a character of any sect.
    sect: Mapped[str | None]
    status: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # Where it comes on the troupe's Who's Who, after the rule sets' titles
    # (horatio.whos_who): the troupe sets the order of its own.
    position: Mapped[int] = mapped_column(default=0, server_default="0")
    # House rule: only one character in the troupe holds it at a time, so players
    # cannot choose it while someone does (horatio.titles).
    unique: Mapped[bool] = mapped_column(default=False, server_default="false")


class CharacterTitle(Record):
    """A title a character holds in one troupe (CONTEXT.md: Title). Of the titles
    it holds there, at most one is active, and only that one gives status."""

    __tablename__ = "character_titles"
    __table_args__ = (
        UniqueConstraint("troupe_id", "character_id", "name"),
        Index(
            "uq_character_titles_active",
            "troupe_id",
            "character_id",
            unique=True,
            postgresql_where=text("active"),
        ),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    character_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("characters.id"), index=True)
    name: Mapped[str]
    active: Mapped[bool] = mapped_column(default=False, server_default="false")
    # For the Harpy title (horatio.boon_harpy): its holder is told of each boon players
    # report (#1018). Their own choice; each holding starts on.
    boon_reports_told: Mapped[bool] = mapped_column(default=True, server_default="true")


# How a holding of a title began and ended (horatio.title_history). "unknown" is for
# one the backfill found held, or given up, with no record of how.
HOLDING_BEGAN = ("given", "chosen", "unknown")
HOLDING_ENDED = ("taken", "given_up", "retired", "left", "removed", "deleted", "unknown")


class TitleHolding(Record):
    """One character's holding of one title in one troupe, from when it began to when
    it ended (CONTEXT.md: Title History): the court over time (#712). Written as
    titles change (horatio.titles); those from before were recovered from the log.
    A deleted character's holdings stay, under its name."""

    __tablename__ = "title_holdings"
    __table_args__ = (
        CheckConstraint(
            "began_how in (" + ", ".join(f"'{h}'" for h in HOLDING_BEGAN) + ")", name="began_how"
        ),
        CheckConstraint(
            "ended_how is null or ended_how in ("
            + ", ".join(f"'{h}'" for h in HOLDING_ENDED)
            + ")",
            name="ended_how",
        ),
        CheckConstraint("(ended_at is null) = (ended_how is null)", name="ended"),
        CheckConstraint("ended_at is null or ended_at >= began_at", name="in_order"),
        # A character holds a title in a troupe once at a time.
        Index(
            "uq_title_holdings_open",
            "troupe_id",
            "character_id",
            "name",
            unique=True,
            postgresql_where=text("ended_at is null"),
        ),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("troupes.id", ondelete="CASCADE"), index=True
    )
    character_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL"), index=True
    )
    # Its name when the holding began, so it still reads once the character is deleted.
    character_name: Mapped[str]
    name: Mapped[str]
    began_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    began_how: Mapped[str]
    # None while it is held.
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_how: Mapped[str | None]
    # The in-game dates, where staff give them; the real dates are always kept.
    began_in_game: Mapped[date | None] = mapped_column(Date)
    ended_in_game: Mapped[date | None] = mapped_column(Date)
    # Recovered from the log by the migration that began the history, not seen happen.
    backfilled: Mapped[bool] = mapped_column(default=False, server_default="false")
