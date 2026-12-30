import type { SetupOut, TroupeOut } from "../../api/types";
import { BOND_PAGE, BOND_SETTINGS } from "../../bonds";
import { BOON_PAGE } from "../../boons";
import { TABS, troupeTabs } from "../play/tabs";
import type { FeatureKey } from "./features";
import type { abilities } from "./roles";

/**
 * Setup (#1515): every option of a troupe, set once a season or so, in one place, by what
 * the storyteller is doing. This is the one list of them. Each setting is here once, with
 * its section, its title and the line under it, whether it differs from a new troupe or the
 * book, and its value in words; its card is drawn from `SETUP_CARDS` (SetupCards.tsx) by
 * the same key, and the cards take their titles and lines from here
 * (`<SettingCard setting={SETTINGS.x}>`). The section list and its counts, At a glance,
 * Getting ready's links and the search for settings all read this list, so none of them
 * can miss a setting. What changes in play stays on its working tab.
 */

/** The sections of Setup, in order, each at `setup/<section>`. At a glance comes before them. */
export const SETUP_SECTIONS = [
  {
    key: "troupe",
    label: "Troupe",
    intro: "Who runs it, where it plays, and how it connects.",
  },
  {
    key: "world",
    label: "The world",
    intro: "What players read before they build.",
  },
  {
    key: "joining",
    label: "Joining & creation",
    intro: "Who may join, and what a new character is built with.",
  },
  {
    key: "advancement",
    label: "Advancement",
    intro: "How characters earn XP, and what they spend it on.",
  },
  {
    key: "rules",
    label: "Rules played differently",
    intro: "Where the troupe's rules part from the book.",
  },
  {
    key: "game-nights",
    label: "Game nights",
    intro: "What players see and do at a game.",
  },
  {
    key: "between-games",
    label: "Between games",
    intro: "Downtimes, and what feeds them.",
  },
  {
    key: "court",
    label: "Court",
    intro: "Status, titles, and what characters owe each other.",
  },
  {
    key: "community",
    label: "Community",
    intro: "News, memories, and how characters reach each other.",
  },
] as const;

export type SetupSection = (typeof SETUP_SECTIONS)[number]["key"];

/** At a glance's address under `setup/`: the first of Setup's parts. */
export const AT_A_GLANCE = "at-a-glance";

/** What a setting's state is read from: the troupe, and its setup (`GET /troupes/{id}/setup`). */
export type SetupData = { troupe: TroupeOut; setup?: SetupOut };

export type CardSetting = {
  title: string;
  /** One line on what it does. */
  about: string;
  section: SetupSection;
  /** Its card's id: an address ending `#<anchor>` lands on it. */
  anchor: string;
  /**
   * Its editor is a page of its own under the section, `setup/<section>/<page>`: the section
   * shows a card with its value that opens it.
   */
  page?: string;
  /**
   * How much of a section its card takes on a wider screen (#1551): small (the default) sits
   * beside another, wide spans the row. Wide for a per-clan table or a long list. The small
   * cards between two wide ones come in pairs, so none is left beside a gap.
   */
  size?: "wide";
  /** A card drawn by another setting's (a part of the setting document): found, but not listed. */
  within?: SettingKey;
  /** A feature switched on and off in its card's header. */
  feature?: FeatureKey;
  /** The troupe's settings (`troupes` columns) it holds, for whether it differs from a new troupe's. */
  columns?: string[];
  /** The kinds of the troupe's own rows it holds ("cost", "check"), counted: any is a change. */
  rows?: string[];
  /** Whether it differs is measured against the book, or against what Horatio starts a troupe with. */
  basis?: "book" | "default";
  /** What the book or a new troupe has, in a few words, for "Book: …" or "Default: …". */
  was?: string | ((d: SetupData) => string);
  /** Its value now, in a few words. */
  value?: (d: SetupData) => string | undefined;
  /** Only for these, beyond being running staff or the custodian. */
  shown?: (t: TroupeOut, can: Can) => boolean;
};

type Can = ReturnType<typeof abilities>;

type Def = Omit<CardSetting, "anchor">;

/** The id of a setting's card. */
const anchorOf = (key: string) => `setting-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

const onOff = (on: boolean) => (on ? "On" : "Off");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? ""));
/** How many of the troupe's own rows of these kinds it keeps. */
export const rowCount = (d: SetupData, kinds: string[]) => kinds.reduce((n, k) => n + (d.setup?.rows[k] ?? 0), 0);
/** "3 house rules", or "As written" with none. */
const houseRules =
  (kinds: string[], one = "house rule", many?: string) =>
  (d: SetupData) => {
    const n = rowCount(d, kinds);
    return n ? plural(n, one, many) : "As written";
  };

/** Only for its running staff: what the custodian reading the troupe doesn't see (#1320). */
const running = (_t: TroupeOut, can: Can) => can.running;

const SETTING_DEFS = {
  // --- Troupe ------------------------------------------------------------------------------
  name: {
    title: "Name",
    about:
      "The troupe's name, on its pages, the troupe list, its calendar feed, emails and Discord invites. Its lead storyteller renames it, and the custodian; the name it had is kept, so a search for it still finds the troupe.",
    section: "troupe",
    value: ({ troupe }) => troupe.name,
  },
  abbreviation: {
    title: "Abbreviation",
    about:
      "The troupe's short name, beside its name: what it goes by where the full name won't fit, such as the pill on its search results when someone searches from another troupe. Up to 10 letters, digits, hyphens, underscores or full stops; no two troupes the same.",
    section: "troupe",
    columns: ["abbreviation"],
    was: ({ troupe }) => troupe.abbreviation_default,
    value: ({ troupe }) => troupe.abbreviation,
  },
  timeZone: {
    title: "Time zone",
    about:
      "Where the troupe plays. Games on the schedule are entered in it, the troupe directory's Day takes each game's day in it, and an NPC's item that expires on a date goes once that day is over here. The rules count their days and months in it too: a blood bond's nights, the monthly game XP and Retainer upkeep, a lost Retainer's return, how long status and influence last, and the day a record such as an XP line is dated. Left empty, it is the lead storyteller's, and the rules count in UTC.",
    section: "troupe",
    columns: ["time_zone"],
    was: ({ troupe }) => `the lead storyteller's, ${troupe.time_zone_default}`,
    value: ({ troupe }) => troupe.time_zone,
  },
  staff: {
    title: "Staff",
    about: "Who shares the work with the lead storyteller, and what each role may do. They're added and changed on the Staff page.",
    section: "troupe",
    value: ({ setup }) => (setup ? (setup.staff ? `The lead and ${plural(setup.staff, "other")}` : "The lead storyteller alone") : undefined),
    shown: (_t, can) => can.running,
  },
  twoStep: {
    title: "Two-step sign-in",
    about: "Whether the troupe's staff must sign in with a second step: they see players' emails, and their lines and veils.",
    section: "troupe",
    columns: ["staff_two_step"],
    was: "each person's choice",
    value: ({ setup }) => (setup?.changed.includes("staff_two_step") ? "Required of the staff" : "Each person's choice"),
    shown: (_t, can) => can.running,
  },
  connectors: {
    title: "Connectors",
    about: "How downtime results and posts reach players: Discord, its channels, email and Google Drive.",
    section: "troupe",
    page: "connectors",
    value: ({ setup }) => {
      const on = (setup?.connectors ?? []).filter((c) => c.state === "on" || c.state === "test").map((c) => c.name);
      return setup ? (on.length ? `${listed(on)} on` : "None on") : undefined;
    },
    shown: (_t, can) => can.running,
  },
  exportImport: {
    title: "Export and import",
    about: "Share the troupe's house rules, costs, wording and the rest of its settings with another troupe, as a file or from a troupe you run.",
    section: "troupe",
    page: "export-and-import",
    shown: (_t, can) => can.running,
  },
  archive: {
    title: "Archive the troupe",
    about: "Once the chronicle ends: the troupe stops, and every record is kept. Its lead storyteller archives it.",
    section: "troupe",
    value: ({ troupe }) => (troupe.archived ? "Archived" : "In play"),
    shown: (t, can) => can.lead && !t.archived,
  },

  // --- The world ---------------------------------------------------------------------------
  settingDocument: {
    title: "Setting document",
    about: "The chronicle's title, teaser, scope, themes and moods for players to read before they build (MET: VTM pp. 329–330), and the staff's story bible.",
    section: "world",
    page: "setting",
    columns: ["setting_subtitle", "setting_teaser", "setting_power", "setting_agency"],
    rows: ["motif"],
    basis: "default",
    value: (d) => (d.setup?.changed.some((c) => c.startsWith("setting_")) || rowCount(d, ["motif"]) ? "Written" : "Not written yet"),
  },
  whereRead: {
    title: "Where players read it",
    about:
      "Every member reads the whole document on the Setting tab, with the parts built from the troupe's settings: its sects, clan rarities, costs and mechanics. A character built to the troupe's rules shows its themes, moods and teaser as it is made.",
    section: "world",
    within: "settingDocument",
  },
  titleTeaser: {
    title: "Title and teaser",
    about: "The chronicle's name, and the chronicle as its characters know it.",
    section: "world",
    within: "settingDocument",
  },
  scope: {
    title: "Scope",
    about: "Where the chronicle is, and how far its characters reach (MET: VTM pp. 329–330).",
    section: "world",
    within: "settingDocument",
  },
  themes: {
    title: "Themes",
    about: "",
    section: "world",
    within: "settingDocument",
  },
  moods: {
    title: "Moods",
    about: "",
    section: "world",
    within: "settingDocument",
  },
  storytellerNotes: {
    title: "Storyteller notes",
    about: "",
    section: "world",
    within: "settingDocument",
  },
  specialisations: {
    title: "Specialisation lists",
    about: "The troupe's own lists of specialisations: the areas its Influences cover, and the notable people Contacts can be.",
    section: "world",
    page: "specialisations",
    columns: ["npcs_choose_from_lists"],
    rows: ["specialisation"],
    basis: "default",
    value: (d) => {
      const n = rowCount(d, ["specialisation"]);
      return n ? `${plural(n, "list")} of the troupe's own` : "The book's";
    },
    shown: (_t, can) => can.running,
  },
  clanNames: {
    title: "Banu Haqim or Assamite",
    about:
      "What Horatio calls the clan of Haqim on every screen here: sheets, the Play View, creation, the roster, the Who's Who and the rules. Only the name shown changes; the rules and the sheets are the same either way.",
    section: "world",
    columns: ["assamite_name"],
    was: "Banu Haqim",
    value: ({ troupe }) => troupe.assamite_name,
  },
  maps: {
    title: "Maps",
    about:
      "The troupe's domain maps: a picture of the city (a period map, a screenshot, one drawn by hand) or a real-world map. Its districts, domain claims, feeding territories and pins are drawn on the map itself; the main map is the one the Map page opens on.",
    section: "world",
    shown: running,
  },
  clanColours: {
    title: "Clan colours",
    about:
      "The colour each clan's feeding territories are shown in on the troupe's maps. Horatio's are picked to be told apart and to stand out on a dark map and a light picture; change any for the troupe, or put Horatio's back.",
    section: "world",
    size: "wide",
    columns: ["clan_colours"],
    basis: "default",
    value: ({ setup }) => (setup?.changed.includes("clan_colours") ? "The troupe's own" : "Horatio's"),
    shown: running,
  },
  sectColours: {
    title: "Sect colours",
    about:
      "The colour each sect's domains are bordered in on the troupe's maps. Horatio's are picked to be told apart and to stand out on a dark map and a light picture; change any for the troupe, or put Horatio's back.",
    section: "world",
    size: "wide",
    columns: ["sect_colours"],
    basis: "default",
    value: ({ setup }) => (setup?.changed.includes("sect_colours") ? "The troupe's own" : "Horatio's"),
    shown: running,
  },
  mapNews: {
    title: "News on the map",
    about: "The troupe's news stories, shown on its maps where they happened, in their agency's colour. Each fades with time, then leaves the map.",
    section: "world",
    columns: ["map_news", "map_news_days"],
    was: "Off",
    value: ({ troupe }) => (troupe.map_news ? `On, fading over ${plural(troupe.map_news_days, "day")}` : "Off"),
    shown: running,
  },
  mapPast: {
    title: "The map through time",
    about: "A slider on the troupe's maps goes back through the chronicle, and Play runs through its months. Staff always have it.",
    section: "world",
    columns: ["map_past"],
    was: "Staff only",
    value: ({ troupe }) => (troupe.map_past ? "Players too" : "Staff only"),
    shown: running,
  },

  // --- Joining & creation -----------------------------------------------------------------
  splats: {
    title: "Splats",
    about:
      "Which splats player characters may be. Tick at least one: new characters built for the troupe, and those joining it, must be one of these. NPCs are not limited.",
    section: "joining",
    columns: ["allowed_splats"],
    was: "Vampire",
    value: ({ troupe }) => listed(troupe.allowed_splats.map((s) => s[0]!.toUpperCase() + s.slice(1))),
  },
  sects: {
    title: "Sects",
    about: "Which sects player characters may join from. Leave all unticked to take any sect. NPCs are not limited.",
    section: "joining",
    columns: ["allowed_sects"],
    was: "any sect",
    value: ({ troupe }) => (troupe.allowed_sects.length ? listed(troupe.allowed_sects) : "Any sect"),
  },
  startingXp: {
    title: "Starting XP",
    about: "The XP a character had when the chronicle began. The XP floor and ceiling start from it.",
    section: "joining",
    columns: ["starting_xp"],
    basis: "book",
    was: "30 XP",
    value: ({ troupe }) => `${troupe.starting_xp} XP`,
  },
  newCharacterIncentive: {
    title: "New Character Incentive",
    about:
      "Without it, a new character built here starts at the XP floor. With it, as the book's optional rule has it (p. 349), a new character starts with the starting XP and a quarter of the XP a character could have earned here. Characters already made keep their XP.",
    section: "joining",
    columns: ["new_character_incentive"],
    basis: "book",
    was: "an optional rule, off (p. 349)",
    value: ({ troupe }) => (troupe.new_character_incentive ? `On: a new character starts with ${troupe.new_character_xp} XP` : "Off"),
  },
  startingPoints: {
    title: "Starting points",
    about: "The points and picks a new character is built with, splat by splat.",
    section: "joining",
    page: "starting-points",
    size: "wide",
    rows: ["creation", "starting_trait"],
    basis: "book",
    value: houseRules(["creation", "starting_trait"]),
  },
  clanRarity: {
    title: "Clan rarity",
    about: "How rare each clan is here: a rare or restricted clan needs the storytellers' approval to play.",
    section: "joining",
    size: "wide",
    columns: ["clan_rarity"],
    basis: "book",
    was: "by sect",
    value: ({ setup }) => (setup?.changed.includes("clan_rarity") ? "The troupe's own" : "By sect, as the book has it"),
  },
  defaultBloodlines: {
    title: "Default bloodlines",
    about: "The bloodline a clan's characters take unless they choose another.",
    section: "joining",
    size: "wide",
    columns: ["default_bloodlines"],
    basis: "book",
    value: ({ setup }) => (setup?.changed.includes("default_bloodlines") ? "The troupe's own" : "As written"),
  },
  freeChangeRules: {
    title: "Free changes for new characters",
    about:
      "For a while after the troupe accepts a character, its player can lower or remove traits for their full XP back, as during creation. Each change still has to keep to the rules, and waits on the Approvals tab. Changing this applies to the characters whose free changes are open; turning it on gives them only to characters accepted from then on.",
    section: "joining",
    columns: ["free_changes", "free_changes_days", "free_changes_games", "free_changes_excluded"],
    was: "off",
    value: ({ setup }) => (setup?.changed.includes("free_changes") ? "On" : "Off"),
    // Its endpoints are its running staff's: not the custodian reading the troupe (#1320).
    shown: running,
  },
  backstoryRules: {
    title: "Backstories",
    about:
      "Each character has one backstory, in Markdown, which only its player and this troupe's storytellers and assistant storytellers read. They read it as part of accepting the character, and can send it back with feedback.",
    section: "joining",
    columns: ["backstory_mode", "backstory_required"],
    was: "written freely, approved before acceptance",
    value: ({ troupe, setup }) => {
      const mode = setup?.changed.includes("backstory_mode") ? "With the troupe's questions" : "Written freely";
      return `${mode}, ${troupe.backstory_required ? "approved before acceptance" : "accepted without approval"}`;
    },
    // Its endpoints are its running staff's: not the custodian reading the troupe (#1320).
    shown: running,
  },
  backstoryQuestions: {
    title: "Backstory questions",
    about: "The troupe's own backstory questions, in sets, for players who answer them.",
    section: "joining",
    page: "questions",
    size: "wide",
    rows: ["backstory_question_set"],
    basis: "default",
    value: (d) => {
      const n = rowCount(d, ["backstory_question_set"]);
      return n ? plural(n, "set") : "None yet";
    },
    // Its endpoints are its running staff's: not the custodian reading the troupe (#1320).
    shown: running,
  },

  // --- Advancement -------------------------------------------------------------------------
  xpAwarded: {
    title: "XP awarded",
    about:
      "What this troupe usually gives. Awarding XP starts at the session amount, and each new downtime cycle at the completion amount; either can be changed there.",
    section: "advancement",
    columns: ["session_xp", "downtime_xp"],
    was: "8 a game, 2 a downtime",
    value: ({ troupe }) => `${troupe.session_xp} a game, ${troupe.downtime_xp} a downtime`,
  },
  xpRange: {
    title: "XP floor and ceiling",
    about:
      "The ceiling is the most XP a character here could have by now: the starting XP, every game's XP and every downtime's XP. The floor leaves out the downtimes. New characters built for this troupe start at the floor.",
    section: "advancement",
    value: ({ troupe }) => `Floor ${troupe.xp_floor}, ceiling ${troupe.xp_ceiling}`,
  },
  gameXp: {
    title: "Game XP chart",
    about:
      "How much XP a game gives each character. The book suggests 3 to 5 a game and no more than 8 to 10 a month (MET: VtM core, p. 108). A chart tapers it by how much XP a character has earned in play, not counting starting XP, what joining gave or catch-up XP.",
    section: "advancement",
    size: "wide",
    columns: ["game_xp"],
    value: ({ setup }) => (setup?.changed.includes("game_xp") ? "The troupe's own" : "As a new troupe has it"),
  },
  catchUpXp: {
    title: "Catch-up XP",
    about:
      "Extra XP on each award for a character well below the XP ceiling, until it is within the gap you set: a set amount more or double. It comes with a game's XP, Award XP and a downtime's XP for completing it, as its own entry, never with a correction. Off unless switched on.",
    section: "advancement",
    columns: ["catch_up_xp", "catch_up_gap", "catch_up_extra", "catch_up_plus"],
    was: "off",
    value: ({ setup }) => onOff(!!setup?.changed.includes("catch_up_xp")),
  },
  teacherRules: {
    title: "Teachers",
    about:
      "Out-of-clan discipline dots need a teacher by the book, who spends Willpower. Rules here ask one for other traits too. A player buying a matching trait picks a teacher from the troupe's characters who qualify, or names an NPC for you to approve, and the purchase waits on the Approvals tab.",
    section: "advancement",
    columns: ["discipline_teachers", "discipline_teacher_games", "discipline_teacher_months"],
    rows: ["teacher_rule"],
    basis: "book",
    was: "out-of-clan disciplines only, each Willpower back after 2 games or a month",
    value: (d) => {
      const rules = rowCount(d, ["teacher_rule"]);
      const more = rules ? `, and ${plural(rules, "rule")}` : "";
      return `${d.troupe.discipline_teachers ? "Out-of-clan disciplines" : "Off for disciplines"}${more}`;
    },
    // Its endpoints are its running staff's: not the custodian reading the troupe (#1320).
    shown: running,
  },
  costs: {
    title: "Costs",
    about: "What traits cost here, where the troupe's prices differ from the book's.",
    section: "advancement",
    page: "costs",
    rows: ["cost"],
    basis: "book",
    value: houseRules(["cost"], "house price"),
  },

  // --- Rules played differently -------------------------------------------------------------
  checks: {
    title: "Checks",
    about: "How the troupe plays each of the rule set's checks, and its own: refused, needed to finish, reviewed, only noted, or off.",
    section: "rules",
    page: "checks",
    rows: ["check", "house_check"],
    basis: "book",
    value: (d) => {
      const played = rowCount(d, ["check"]);
      const own = rowCount(d, ["house_check"]);
      const parts = [played && `${played} played differently`, own && `${own} of its own`].filter(Boolean);
      return parts.length ? parts.join(", ") : "Every check as written";
    },
  },
  houseTraits: {
    title: "House merits and flaws",
    about: "Merits and flaws of the troupe's own, not in the book.",
    section: "rules",
    page: "house-traits",
    rows: ["house_trait"],
    basis: "default",
    value: (d) => {
      const n = rowCount(d, ["house_trait"]);
      return n ? `${n} of the troupe's own` : "None";
    },
  },
  bookTraits: {
    title: "Book trait changes",
    about: "Book merits, flaws and powers played here with other wording or points.",
    section: "rules",
    page: "book-traits",
    rows: ["book_trait"],
    basis: "book",
    value: houseRules(["book_trait"], "change"),
  },
  languages: {
    title: "Languages",
    about: "How many languages Linguistics gives, and whether Natural Linguist doubles it.",
    section: "rules",
    page: "languages",
    columns: ["languages", "languages_table", "natural_linguist_doubles"],
    basis: "book",
    was: "one a dot",
    value: ({ setup }) =>
      setup?.changed.some((c) => c.startsWith("languages"))
        ? "The troupe's own"
        : setup?.changed.includes("natural_linguist_doubles")
          ? "One a dot, doubled"
          : "One a dot",
  },
  writtenRules: {
    title: "Written rules",
    about: "House rules in the troupe's own words, for players to read.",
    section: "rules",
    page: "written-rules",
    columns: ["written_rules_public"],
    rows: ["written_rule"],
    basis: "default",
    value: (d) => {
      const n = rowCount(d, ["written_rule"]);
      return n ? plural(n, "rule") : "None";
    },
  },
  golconda: {
    title: "Golconda and Enlightened",
    about: "Golconda Seekers hold the innate status Enlightened (Vol. 2, p. 267).",
    section: "rules",
    feature: "golconda",
    columns: ["golconda_enlightened"],
    was: "off",
    value: ({ troupe }) => onOff(troupe.golconda_enlightened),
  },
  clanWeaknesses: {
    title: "Clan weaknesses",
    about:
      "Which weakness a clan plays here where the books differ: the Tremere's, which Volume 2 replaced, and the Brujah's, which Volume 2's Lash Out reads as Beast traits. Characters, creation, the rules and the Play View show the one chosen.",
    section: "rules",
    columns: ["core_weaknesses", "vol2_weaknesses"],
    basis: "book",
    value: ({ setup }) => (setup?.changed.some((c) => c.endsWith("_weaknesses")) ? "The troupe's choice" : "As a new troupe has it"),
  },
  stockNpcs: {
    title: "Stock NPCs",
    about:
      "Optional rules for Stock NPCs, each off unless chosen: Epic Stock NPCs, rated up to 10 with Willpower (Vol. 2 p. 315), and Volume 2's rewrites of the core book's vampire hunters (Vol. 2 pp. 316–325).",
    section: "rules",
    columns: ["stock_epic", "vol2_npc_kinds"],
    basis: "book",
    was: "each off",
    value: ({ troupe }) => {
      const on = [troupe.stock_epic && "Epic Stock NPCs", troupe.vol2_npc_kinds.length > 0 && "Volume 2's hunters"].filter((s): s is string => !!s);
      return on.length ? listed(on) : "As written";
    },
  },
  diablerie: {
    title: "Diablerie and Lesser Generation",
    about:
      "What recording a diablerie does to a character who holds Lesser Generation or Thin Blooded. The diablerie form shows staff what this will do before they confirm.",
    section: "rules",
    columns: ["diablerie_flaws"],
    basis: "book",
    was: "the flaw stays",
    value: ({ troupe }) =>
      ({
        leave: "The flaw stays",
        remove: "The flaw goes, and the XP it gave",
        keep_xp: "The flaw goes, the XP stays",
      })[troupe.diablerie_flaws] ?? troupe.diablerie_flaws,
  },
  retainerRules: {
    title: "Retainers",
    about:
      "Upkeep and growth for Retainers, which the book has neither of. Upkeep is taken on the Play View as each character's night starts; growth goes to the NPC linked to a Retainer, for staff to spend.",
    section: "rules",
    columns: ["retainer_rules"],
    basis: "book",
    was: "neither upkeep nor growth",
    value: ({ setup }) => (setup?.changed.includes("retainer_rules") ? "The troupe's own" : "As written"),
    // Its endpoints are its running staff's: not the custodian reading the troupe (#1320).
    shown: running,
  },

  // --- Game nights -------------------------------------------------------------------------
  playTabs: {
    title: "Play View tabs",
    about:
      "The tabs players see on the Play View at games. Staff always see every tab on NPCs. Turn them all off if your players keep their sheets here but don't play from Horatio.",
    section: "game-nights",
    columns: ["play_tabs_off"],
    was: "every tab",
    value: ({ troupe }) => {
      const on = troupeTabs(troupe).length;
      const every = TABS.filter((t) => t.key !== "boons" || troupe.boons).length;
      return on === 0 ? "Off for players" : on === every ? "Every tab" : `${on} of ${every} tabs`;
    },
  },
  throwPictures: {
    title: "Throw pictures",
    about:
      "Your troupe's own rock, paper and scissors for the Play View's Throws tab, instead of Horatio's. Once all three are here, the set can be offered to your players.",
    section: "game-nights",
    columns: ["throw_images"],
    was: "Horatio's",
    value: ({ setup }) => (setup?.changed.includes("throw_images") ? "The troupe's own" : "Horatio's"),
  },
  nightsStatus: {
    title: "The night's status",
    about: "A character with more than one source of abiding status, such as a title and its social age, carries only one into a game (MET: VTM p. 311).",
    section: "game-nights",
    columns: ["status_at_checkin"],
    was: "off",
    value: ({ troupe }) => (troupe.status_at_checkin ? "Chosen at check-in" : "Off"),
  },
  askStorytellers: {
    title: "Asking the storytellers",
    about:
      "Players checked in to a game ask from their Play View for a scene, a rules question, a Contacts or Allies use or something else, and staff answer in turn under Game night › Requests: the book's request form (MET: VTM p. 331).",
    section: "game-nights",
    columns: ["at_game_requests"],
    was: "off",
    value: ({ troupe }) => onOff(troupe.at_game_requests),
  },
  startingBlood: {
    title: "Blood at the start of a game",
    about: "What resetting a character's Play View for the next game puts their blood back to.",
    section: "game-nights",
    columns: ["starting_blood"],
    was: "full",
    value: ({ troupe }) => (troupe.starting_blood === null ? "Full" : `${troupe.starting_blood}`),
  },
  badges: {
    title: "Badges",
    about: "What the troupe's game badges print. There is always room for stickers.",
    section: "game-nights",
    columns: ["badge_titles", "badge_status", "badge_pronouns"],
    was: "titles and all status",
    value: ({ troupe }) =>
      listed(
        [
          troupe.badge_titles && "titles",
          troupe.badge_status === "all" ? "all status" : troupe.badge_status === "negative" && "negative status",
          troupe.badge_pronouns && "pronouns",
        ].filter((s): s is string => !!s),
      ).replace(/^./, (c) => c.toUpperCase()) || "Names only",
  },

  // --- Between games -----------------------------------------------------------------------
  downtimeActions: {
    title: "Downtime actions",
    about: "How many downtime actions characters get, and the kinds of action there are.",
    section: "between-games",
    page: "downtime-actions",
    rows: ["action_kind", "allowance"],
    basis: "book",
    value: houseRules(["action_kind", "allowance"]),
  },
  keywords: {
    title: "Downtime keywords",
    about: "Words in downtime actions that sort them, route them to staff and fill in their tables.",
    section: "between-games",
    page: "keywords",
    rows: ["keyword"],
    basis: "default",
    value: (d) => {
      const n = rowCount(d, ["keyword"]);
      return n ? plural(n, "keyword") : "None";
    },
  },
  rareDisciplines: {
    title: "Rare disciplines",
    about: "As an optional rule, a dot of a rare discipline learned from a teacher takes two downtime actions (MET: VtM core p. 113).",
    section: "between-games",
    columns: ["rare_disciplines_two_actions"],
    basis: "book",
    was: "one action a dot",
    value: ({ troupe }) => (troupe.rare_disciplines_two_actions ? "Two actions a dot" : "One action a dot"),
  },
  feeding: {
    title: "Feeding",
    about:
      "How Horatio handles feeding between games. As the book has it, each clan needs a number of feeding actions a cycle, Herd and some traits change it, and staff answer full or half Blood for the next game.",
    section: "between-games",
    feature: "feeding",
    columns: ["feeding", "feeding_resonance", "feeding_territories", "feeding_rack"],
    was: "on, as the book has it",
    value: ({ troupe }) => {
      if (troupe.feeding === "off") return "Off";
      const options = [troupe.feeding_resonance && "Blood Resonance", troupe.feeding_territories && "territories", troupe.feeding_rack && "the Rack"].filter(
        (o): o is string => !!o,
      );
      return options.length ? `With ${listed(options)}` : "As the book has it";
    },
  },
  influenceLookups: {
    title: "Influence lookups",
    about: "How far back Gossip and Insider Trading and Word on the Street look in the influence log, counted to the minute from when their cycle closes.",
    section: "between-games",
    columns: ["influence_lookback_days"],
    basis: "book",
    was: "three months",
    value: ({ troupe }) => plural(troupe.influence_lookback_days, "day"),
  },
  quests: {
    title: "Quests",
    about:
      "Quests (MET: VTM Vol. II Issue 1, pp. 99-110): players ask for them in their downtimes, staff build them with requirements and scenarios, and Horatio keeps track as the party meets them. A request staff answer as not needed, or one withdrawn, does not count.",
    section: "between-games",
    feature: "quests",
    columns: ["quests_enabled", "quest_requests_per_cycle"],
    was: "off",
    value: ({ troupe }) => (troupe.quests_enabled ? `${plural(troupe.quest_requests_per_cycle, "request")} a character each cycle` : "Off"),
  },
  production: {
    title: "Characters produce items",
    about:
      "A Produce action on the downtime form for those whose powers, rituals or skills make things, such as a Sanguine Harvest or vials of Abyssal Ichor. Staff approve it, and the items arrive with the results, their uses counted down at games.",
    section: "between-games",
    feature: "production",
    columns: ["downtime_production"],
    was: "off",
    value: ({ troupe }) => onOff(!!troupe.downtime_production),
  },
  itemExpiry: {
    title: "Items that expire",
    about: "Staff can give an item an expiry: a day, a number of games, or the end of the cycle.",
    section: "between-games",
    feature: "item_expiry",
    columns: ["items_expire"],
    was: "off",
    value: ({ troupe }) => onOff(troupe.items_expire),
  },
  locationOptions: {
    title: "Locations: house options",
    about: "Changes to the book's Stock Locations that many troupes play. Each is on unless switched off here.",
    section: "between-games",
    size: "wide",
    columns: ["location_options_off"],
    was: "every one on",
    value: ({ setup }) => (setup?.changed.includes("location_options_off") ? "Some switched off" : "Every one on"),
    // Its endpoints are its running staff's: not the custodian reading the troupe (#1320).
    shown: running,
  },
  controlLimit: {
    title: "Control limit",
    about:
      "A character controls up to five locations, and one more for each dot of Retainers. Havens don't count, nor a conglomerate whose every subsidiary they control.",
    section: "between-games",
    columns: ["location_limit"],
    basis: "book",
    was: "going over is refused",
    value: ({ setup }) => (setup?.changed.includes("location_limit") ? "Going over is allowed, and shown to staff" : "Going over is refused"),
    // Its endpoints are its running staff's: not the custodian reading the troupe (#1320).
    shown: running,
  },
  ownQualities: {
    title: "The troupe's location qualities",
    about: "Location qualities of the troupe's own, marked ★, with what a quest for one should ask for.",
    section: "between-games",
    rows: ["location_quality"],
    basis: "default",
    value: (d) => {
      const n = rowCount(d, ["location_quality"]);
      return n ? plural(n, "quality", "qualities") : "None";
    },
    // Its endpoints are its running staff's: not the custodian reading the troupe (#1320).
    shown: running,
  },
  qualityCatalogue: {
    title: "The catalogue",
    about:
      "Each quality as played here, with its page and what a quest for it should ask for, by the location's rating. A standard location has up to its rating in qualities, a prestige or iconic one twice that; only an iconic one has iconic qualities, and no location more than one supernatural quality.",
    section: "between-games",
    within: "ownQualities",
    // Its endpoints are its running staff's: not the custodian reading the troupe (#1320).
    shown: running,
  },

  // --- Court -------------------------------------------------------------------------------
  statusOnSheets: {
    title: "Status on sheets",
    about:
      "Who adds and removes sect status on the sheets of characters whose home is here. Storytellers and assistant storytellers always can, with a reason for the character's log.",
    section: "court",
    columns: ["status_by"],
    was: "players too",
    value: ({ troupe }) => (troupe.status_by === "staff" ? "Staff only" : "Players too"),
  },
  titlesOnSheets: {
    title: "Titles on sheets",
    about:
      "Who gives titles to characters whose home is here. Storytellers and assistant storytellers always can, from the Roster tab or the character's Status & Titles tab.",
    section: "court",
    columns: ["titles_by"],
    was: "players too",
    value: ({ troupe }) => (troupe.titles_by === "staff" ? "Staff only" : "Players too"),
  },
  statusBans: {
    title: "Status bans on clans",
    about:
      "Which clans the sects' status bans name here: who counts as a pillar clan, say, which the books change from one edition to the next. A bloodline goes with its clan. Staff can still say a ban applies to a character, or exempt one, on its Status.",
    section: "court",
    columns: ["status_ban_clans"],
    basis: "book",
    value: ({ setup }) => (setup?.changed.includes("status_ban_clans") ? "The troupe's own" : "As written"),
  },
  seats: {
    title: "Seats at court",
    about:
      "Which clans have a seat at the troupe's court. On the Who's Who, characters of a clan without a seat are under Other, each with the clan or group that represents them.",
    section: "court",
    columns: ["seated_clans"],
    was: "the clans whose Primogen is held here",
    value: ({ setup }) => (setup?.changed.includes("seated_clans") ? "Chosen by the staff" : "Where Primogen is held"),
  },
  boonLedger: {
    title: "Boons",
    about: `The troupe's boon ledger: the debts characters owe each other, registered with the Harpy (${BOON_PAGE}), with its standings and statistics, and a Boons tab on the Play View.`,
    section: "court",
    feature: "boons",
    columns: [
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
      "boon_weights",
    ],
    was: "off",
    value: ({ troupe }) => (troupe.boons ? (troupe.boon_harpy === "none" ? "On" : "On, with the Harpy") : "Off"),
  },
  bloodBonds: {
    title: "Blood bonds",
    about: `How Horatio keeps the blood bonds between characters (${BOND_PAGE}): a Bonds tab, and a Bonds card on each sheet. A thrall's player sees their own bonds, a regnant's player only those staff mark known to them.`,
    section: "court",
    feature: "blood_bonds",
    columns: ["blood_bonds"],
    was: "off",
    value: ({ troupe }) => BOND_SETTINGS.find((s) => s.value === (troupe.blood_bonds ?? "off"))?.label ?? "Off",
  },
  whosWho: {
    title: "Who's Who",
    about: "Every character in play, with clan, status and titles, for the troupe's players and staff. It shows no sect status unless you add negative status.",
    section: "court",
    columns: ["whos_who_negative", "sire_lines_players"],
    was: "no status, sire lines for staff",
    value: ({ troupe }) =>
      listed(
        [troupe.whos_who_negative ? "Negative status shown" : "No status shown", troupe.sire_lines_players ? "sire lines for players" : ""].filter(Boolean),
      ),
  },
  courtHistory: {
    title: "Court over time, for players",
    about:
      "Who held each title, and when, on a Court over time tab for the troupe's players: titles are public at court, but not how each one ended, nor anyone's status. Staff always have it.",
    section: "court",
    feature: "court_history",
    columns: ["court_history_players"],
    was: "staff only",
    value: ({ troupe }) => (troupe.court_history_players ? "Players see it" : "Staff only"),
  },

  // --- Community ---------------------------------------------------------------------------
  newsAgencies: {
    title: "News agencies",
    about: "The troupe's news agencies, each with its masthead, kept under News.",
    section: "community",
    rows: ["news_agency"],
    basis: "default",
    value: (d) => {
      const n = rowCount(d, ["news_agency"]);
      return n ? plural(n, "agency", "agencies") : "None";
    },
    shown: (t) => !t.archived,
  },
  chronicle: {
    title: "Chronicle, for players",
    about:
      "The chronicle's timeline of games, downtimes and the court, on a Chronicle tab for the troupe's players: only what the troupe already shows them, not Embraces, diablerie or status. Staff always have it.",
    section: "community",
    feature: "chronicle",
    columns: ["chronicle_players"],
    was: "staff only",
    value: ({ troupe }) => (troupe.chronicle_players ? "Players see it" : "Staff only"),
  },
  nominations: {
    title: "Player Nominations",
    about:
      "Players praise each other's roleplaying in their downtimes, published each month without names: a Nominations tab, and a section on the downtime form.",
    section: "community",
    feature: "nominations",
    columns: ["player_nominations"],
    was: "off",
    value: ({ troupe }) => onOff(troupe.player_nominations),
  },
  remembrances: {
    title: "Remembrances",
    about:
      "Memories of a character who leaves play, asked of the players in the next downtime: a Remembrances tab, or a part of the Nominations tab while those are on.",
    section: "community",
    feature: "remembrances",
    columns: ["remembrances"],
    was: "off",
    value: ({ troupe }) => onOff(troupe.remembrances),
  },
  conversations: {
    title: "Private conversations",
    about:
      "Players ask for a private channel on the troupe's Discord between their character and others, which Horatio makes in its chat-1, chat-2… categories. They need a connected Discord server. Staff ask on behalf of any character, whatever the setting.",
    section: "community",
    columns: ["conversation_rules"],
    was: "off",
    value: ({ setup }) => (setup?.changed.includes("conversation_rules") ? "The troupe's own" : "Off"),
    shown: (_t, can) => can.running,
  },
  letters: {
    title: "Letters",
    about:
      "Characters write letters to each other in Horatio, from the character page and the Play View, and staff read every one under Game night › Letters. Staff write on behalf of any character, whatever the setting.",
    section: "community",
    columns: ["letters"],
    was: "off",
    value: ({ setup }) => (setup?.changed.includes("letters") ? "The troupe's own" : "Off"),
    shown: (_t, can) => can.running,
  },
  contactStopped: {
    title: "Players stopped",
    about:
      "A player stopped here can't ask for conversations or send letters, and is told the storytellers have turned it off for them; the reason is for staff alone. Others can still include their characters.",
    section: "community",
    columns: ["contact_stopped"],
    was: "none",
    value: ({ setup }) => (setup?.changed.includes("contact_stopped") ? "Some" : "None"),
    shown: (_t, can) => can.running,
  },
} satisfies Record<string, Omit<Def, "within"> & { within?: string }>;

export type SettingKey = keyof typeof SETTING_DEFS;

/** Every setting of a troupe, by key, in Setup's order: each card is drawn with its own (`<SettingCard setting={SETTINGS.x}>`). */
export const SETTINGS = Object.fromEntries(Object.entries(SETTING_DEFS).map(([key, def]) => [key, { ...def, anchor: anchorOf(key) }])) as {
  [K in SettingKey]: CardSetting;
};

export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

/** The address of Setup, at a section, a page in it, or a card. */
export function setupLink(troupeId: string, section?: SetupSection | typeof AT_A_GLANCE, page?: string) {
  return `/troupes/${troupeId}/setup${section ? `/${section}` : ""}${page ? `/${page}` : ""}`;
}

/** The address that opens a setting: its page, or its card in its section, scrolled to. */
export function settingLink(troupeId: string, key: SettingKey): string {
  const s = SETTINGS[key];
  const own = s.within ? SETTINGS[s.within] : s;
  const at = setupLink(troupeId, s.section, own.page);
  return s.within || !own.page ? `${at}#${s.anchor}` : at;
}

/** Whether the person sees a setting at all: running staff and the custodian see Setup, with these exceptions. */
export function settingShown(key: SettingKey, troupe: TroupeOut, can: Can): boolean {
  return SETTINGS[key].shown?.(troupe, can) ?? true;
}

/**
 * Whether a setting differs from a new troupe or the book: any of its columns changed, or any
 * row of its own kept. Undefined while the troupe's setup is loading, and for a setting with
 * nothing to compare (a name, the staff).
 */
export function settingChanged(key: SettingKey, d: SetupData): boolean | undefined {
  const s = SETTINGS[key];
  if (!s.columns && !s.rows) return undefined;
  if (!d.setup) return undefined;
  return (s.columns ?? []).some((c) => d.setup!.changed.includes(c)) || rowCount(d, s.rows ?? []) > 0;
}

/** "Book: 2 a cycle", "Default: off": what it was, for a setting that differs. */
export function settingWas(key: SettingKey, d: SetupData): string | undefined {
  const s = SETTINGS[key];
  const was = typeof s.was === "function" ? s.was(d) : (s.was ?? (s.basis === "book" ? "as written" : undefined));
  return was ? `${s.basis === "book" ? "Book" : "Default"}: ${was}` : undefined;
}

/** A setting's value now, in a few words. */
export function settingValue(key: SettingKey, d: SetupData): string | undefined {
  return SETTINGS[key].value?.(d);
}

/** The settings listed in a section, its own cards (not those within another's), shown to this person. */
export function sectionSettings(section: SetupSection, troupe: TroupeOut, can: Can): SettingKey[] {
  return SETTING_KEYS.filter((k) => SETTINGS[k].section === section && !SETTINGS[k].within && settingShown(k, troupe, can));
}

/** How many of a section's settings differ from a new troupe or the book. */
export function changedCount(section: SetupSection, d: SetupData, can: Can): number {
  return sectionSettings(section, d.troupe, can).filter((k) => settingChanged(k, d)).length;
}

/**
 * Setup's parts as links, At a glance first, each section with how many of its settings differ
 * (none while the setup loads): for the list beside Setup, the phone's list of sections, and the
 * troupe sidebar's sub-items under its Setup link (#1517).
 */
export function setupLinks(d: SetupData, can: Can): { key: SetupSection | typeof AT_A_GLANCE; to: string; label: string; about: string; count?: number }[] {
  return [
    { key: AT_A_GLANCE, to: setupLink(d.troupe.id, AT_A_GLANCE), label: "At a glance", about: "The troupe's whole setup on one page, and what differs." },
    ...SETUP_SECTIONS.map((s) => ({
      key: s.key,
      to: setupLink(d.troupe.id, s.key),
      label: s.label,
      about: s.intro,
      count: d.setup ? changedCount(s.key, d, can) : undefined,
    })),
  ];
}

/** The settings with a feature's switch, for At a glance's "What the troupe uses". */
export function featureSettings(troupe: TroupeOut, can: Can): SettingKey[] {
  return SETTING_KEYS.filter((k) => SETTINGS[k].feature && settingShown(k, troupe, can));
}

// --- Finding a setting (#1047), for Setup's search and the troupe sidebar's (#1517) ----------

/** A setting found: its name, where it is, a line on it, and the address that opens it. */
export type SettingEntry = {
  title: string;
  where: string;
  hint: string;
  to: string;
};

/**
 * Every setting of the troupe for someone who may open them: its running staff (storytellers
 * and the lead change them, assistant storytellers read them) and the custodian. Nobody else
 * sees any, as they see no Setup. Each opens where it is: its section's card, scrolled to,
 * or its page; each section too, by its name.
 */
export function settingsIndex(troupe: TroupeOut, can: Can, custodian = false): SettingEntry[] {
  if (!can.running && !(custodian && !troupe.archived)) return [];
  const label = (section: SetupSection) => SETUP_SECTIONS.find((s) => s.key === section)!.label;
  return [
    ...SETUP_SECTIONS.map((s) => ({
      title: s.label,
      where: "Setup",
      hint: s.intro,
      to: setupLink(troupe.id, s.key),
    })),
    ...SETTING_KEYS.filter((k) => settingShown(k, troupe, can) && !(SETTINGS[k].within && !settingShown(SETTINGS[k].within!, troupe, can))).map((k) => ({
      title: SETTINGS[k].title,
      where: `Setup › ${label(SETTINGS[k].section)}`,
      hint: SETTINGS[k].about,
      to: settingLink(troupe.id, k),
    })),
  ];
}

/** Words compared as people type them: any case, and a curly apostrophe as a straight one. */
export const plain = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'");

/**
 * The settings that have every word typed, in their name, where they are or their line:
 * those named by what was typed first, then those whose name has every word, then the rest,
 * each in the index's order.
 */
export function findSettings(index: SettingEntry[], query: string): SettingEntry[] {
  const q = plain(query.trim());
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const rank = (e: SettingEntry) => {
    const title = plain(e.title);
    if (title.startsWith(q)) return 0;
    if (words.every((w) => title.includes(w))) return 1;
    return 2;
  };
  return index
    .filter((e) => words.every((w) => plain(`${e.title} ${e.where} ${e.hint}`).includes(w)))
    .map((e, at) => ({ e, at, rank: rank(e) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map(({ e }) => e);
}
