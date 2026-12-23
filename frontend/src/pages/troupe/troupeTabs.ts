import type { TroupeOut } from "../../api/types";
import type { IconName } from "../../components/Icon";
import type { Tab } from "../../components/ui";
import type { abilities } from "./roles";
import { npcsLink, seesRoster } from "./roster";

/** A troupe's tab: its icon and a line on what it is (#1517), for the staff's sidebar, phone
 * menu, bottom bar and search. `children` are links nested under it in the sidebar, for a
 * page of sections such as Setup (#1515). */
export type TroupeTab = Tab & { icon: IconName; about: string; children?: TroupeTab[] };

/** The tabs given, when `shown`; none otherwise. */
function when(shown: boolean | null | undefined, ...tabs: TroupeTab[]): TroupeTab[] {
  return shown ? tabs : [];
}

/** A group of tabs under its heading. `to` is where the group opens in the players' tabs. */
export type TabGroup = { label: string; to?: string; tabs: TroupeTab[] };

/** What of the troupe decides which tabs show. */
export type TroupeTabsTroupe = Pick<
  TroupeOut,
  "id" | "archived" | "my_npcs" | "whos_who" | "nominations" | "player_nominations" | "court_history_players" | "chronicle_players" | "blood_bonds" | "boons" | "quests_enabled" | "at_game_requests" | "feeding" | "feeding_territories"
>;

/** The counts on the tabs: what waits on the staff member, and what's unread. */
export type TroupeTabCounts = {
  approvals?: number;
  characters?: number;
  downtimes?: number;
  work?: number;
  influence?: number;
  quests?: number;
  newsUnread?: number;
  announcementsUnread?: number;
  /** How many maps the troupe has (#1524): Map shows to those who don't keep the maps once there is one. */
  maps?: number;
  /** Setup's sections, each with how many of its settings differ (#1515), nested under Setup. */
  setup?: { to: string; label: string; about: string; count?: number }[];
};

/**
 * A troupe's tabs, grouped by what staff are doing (#779, #1048): what everyone reads,
 * the player characters, the NPCs (#1516), a game night, the court, the city (#1524), between
 * games, and Setup (#1515). A tab sits in the same group whoever is looking, but for House
 * rules (#782) and a player's Map (#1524) and Feeding territories (#1623); each sees only
 * the tabs they may open, and a group with none is left out. Each tab's address is
 * its name (#1048); the old ones go to the new (`TroupePage`). The `custodian`, with
 * custodian access on or off, reads the Setup of a troupe that isn't archived as its
 * running staff do (#1320, #1515).
 */
export function troupeTabGroups(t: TroupeTabsTroupe, can: ReturnType<typeof abilities>, counts: TroupeTabCounts = {}, custodian = false): TabGroup[] {
  const base = `/troupes/${t.id}`;
  const live = !t.archived;
  const settings = can.running || (custodian && live);
  const bonds = (t.blood_bonds ?? "off") !== "off";
  const houseRules: TroupeTab = { to: `${base}/house-rules`, label: "House rules", icon: "scales", about: "Where the troupe’s rules part from the book." };
  // NPCs assigned to a narrator or player, which they see alone (#1341).
  const assignedNpcs = !can.running && live && seesRoster(false, t.my_npcs);
  // The domain's maps (#1521), for every member. Running staff always have the page, to find
  // that a troupe has none yet; everyone else once there is one (#1524). Staff, and the custodian,
  // find it under City; a player beside The setting, the rest of their tabs as they were.
  const sidebar = can.staff || custodian;
  const map: TroupeTab = { to: `${base}/map`, label: "Map", icon: "map", about: "The domain’s map: its districts, claims, territories and places." };
  const seesMap = can.running || (counts.maps ?? 0) > 0;
  // Every member reads who holds the feeding territories (#1623), whoever may see its Who's Who.
  const seesTerritories = t.feeding !== "off" && !!t.feeding_territories && (can.running || t.whos_who);
  const territories: TroupeTab = {
    to: `${base}/feeding-territories`,
    label: "Feeding territories",
    icon: "flag",
    about: "Where only those the Authority names may feed, and who holds each.",
  };
  return [
    {
      // What everyone in the troupe reads.
      label: "Troupe",
      tabs: [
        // About and Profile in one (#781), with the latest of the log for running staff,
        // whose page opens from there (#1048).
        { to: base, label: "Overview", icon: "home", about: "The troupe’s front page: what waits on you, the news, the next games.", end: true, ...(can.running ? { also: `${base}/log` } : {}) },
        // The Setting Style Document, for everyone to read before they build (#771), and
        // for running staff its staff-only companion, the story bible, as a part (#879).
        { to: `${base}/setting`, label: "The setting", icon: "book", about: "The setting document everyone reads before they build." },
        ...when(seesMap && !sidebar, map),
        ...when(seesTerritories && !sidebar, territories),
        ...when(t.whos_who, { to: `${base}/whos-who`, label: "Who's Who", icon: "card", about: "Every character in play, with clan, status and titles." }),
        ...when(t.whos_who && live, { to: `${base}/news`, label: "News", icon: "news", about: "Stories from the troupe’s news agencies.", count: counts.newsUnread ?? 0, countLabel: "unread" }),
        ...when(t.whos_who && live, { to: `${base}/announcements`, label: "Announcements", icon: "mega", about: "The storytellers’ announcements.", count: counts.announcementsUnread ?? 0, countLabel: "unread" }),
        ...when(t.nominations && t.player_nominations, { to: `${base}/nominations`, label: "Nominations", icon: "rosette", about: "Players praise each other’s roleplaying, published each month." }),
        ...when(t.nominations && !t.player_nominations, { to: `${base}/nominations`, label: "Remembrances", icon: "rosette", about: "Memories of characters who have left play." }),
        // The story so far, beside the setting and the news it grew from.
        ...when(can.running || (t.whos_who && t.chronicle_players), { to: `${base}/chronicle`, label: "Chronicle", icon: "scroll", about: "The story so far: games, downtimes and the court." }),
        // The house rules as players read them (#782): running staff change them in Setup, and
        // preview this from there (#1515).
        ...when(!settings, houseRules),
        ...when(can.staff, { to: `${base}/staff`, label: "Staff", icon: "shield", about: "Who runs the troupe, and their roles." }),
      ],
    },
    {
      // The players and their characters, any time. Approvals first, as what most often waits,
      // with what is being built as a part of it (#774); the group still opens on the roster.
      label: "Characters",
      ...(can.running ? { to: `${base}/roster` } : {}),
      tabs: [
        ...when(can.running, { to: `${base}/approvals`, label: "Approvals", icon: "check", about: "What players have asked of the storytellers.", count: counts.approvals }),
        ...when(can.running, { to: `${base}/roster`, label: "Roster", icon: "user", about: "The troupe’s player characters.", count: counts.characters }),
        // A player sees there the NPCs assigned to them (#1341), as they always have.
        ...when(!can.staff && assignedNpcs, { to: npcsLink(t.id), label: "Roster", icon: "mask", about: "The NPCs assigned to you, to read and play." }),
        ...when(can.running, { to: `${base}/players`, label: "Players", icon: "users", about: "The troupe’s players, and who is waiting to join." }),
        ...when(can.staff, { to: `${base}/lines-and-veils`, label: "Lines and veils", icon: "eye", about: "What the troupe’s players won’t play, or play only off screen." }),
        ...when(can.running, { to: `${base}/shared-backgrounds`, label: "Shared backgrounds", icon: "link", about: "Backgrounds characters hold together." }),
        ...when(can.running, { to: `${base}/equipment`, label: "Equipment", icon: "box", about: "Items given to characters, with their cards." }),
      ],
    },
    {
      // Running NPCs is a job of its own, often a narrator's (#1516): running staff see every
      // NPC, with Quick NPCs and who plays each; a narrator sees those assigned to them (#1341).
      label: "NPCs",
      tabs: [
        ...when(can.running, { to: npcsLink(t.id), label: "All NPCs", icon: "mask", about: "The troupe’s NPCs, sheeted and Stock, with Quick NPCs and who plays each." }),
        ...when(!can.running && can.staff && assignedNpcs, { to: npcsLink(t.id), label: "My NPCs", icon: "mask", about: "The NPCs assigned to you, to read and play." }),
      ],
    },
    {
      // Running a game night: Scenes opens the scenes page, outside the troupe's tabs,
      // and says so (#922).
      label: "Game night",
      tabs: [
        // Open on a game's own page too, which its breadcrumb puts under At game.
        ...when(can.running, { to: `${base}/at-game`, label: "At game", icon: "moon", about: "Check-in, and every character’s night as it happens.", also: `${base}/games` }),
        ...when(can.running, { to: `/play/troupes/${t.id}/scenes`, label: "Scenes ↗", icon: "screen", about: "The scenes page, for running scenes.", ariaLabel: "Scenes (opens the scenes page)" }),
        // What players ask the storytellers at a game, where the troupe takes requests (#1371):
        // for every member of staff, narrators too.
        ...when(can.staff && t.at_game_requests && live, { to: `${base}/requests`, label: "Requests", icon: "alert", about: "What players ask the storytellers at a game." }),
        // Players' private Discord conversations (#1465): the requests to approve, and every one.
        ...when(can.running && live, { to: `${base}/conversations`, label: "Conversations", icon: "chat", about: "Players’ private conversations between characters." }),
        // Letters between characters in Horatio (#1473): those to approve, to deliver, and every one.
        ...when(can.running && live, { to: `${base}/letters`, label: "Letters", icon: "mail", about: "Letters between characters." }),
        ...when(can.running, { to: `${base}/award-xp`, label: "Award XP", icon: "star", about: "XP for a game, or for anything else." }),
      ],
    },
    {
      // The court, its titles over time, and the debts and bonds between its members.
      label: "Court",
      tabs: [
        ...when(can.running, { to: `${base}/titles`, label: "Titles", icon: "crown", about: "Who holds which title now." }),
        ...when(can.running || (t.whos_who && t.court_history_players), { to: `${base}/court-over-time`, label: "Court over time", icon: "clock", about: "Who held each title, and when." }),
        ...when(can.running && t.boons, { to: `${base}/boons`, label: "Boons", icon: "coins", about: "The boon ledger, registered with the Harpy." }),
        ...when(can.running && bonds, { to: `${base}/bonds`, label: "Bonds", icon: "drop", about: "Blood bonds between characters." }),
        ...when(can.running, { to: `${base}/web-of-obligation`, label: "Web of obligation", icon: "web", about: "Boons and bonds drawn as one web." }),
      ],
    },
    {
      // The city itself (#1518, #1524): its map, its locations, and its feeding territories,
      // whose holders change in play as the Authority proclaims them (#1515).
      label: "City",
      tabs: [
        ...when(seesMap && sidebar, map),
        ...when(can.running, { to: `${base}/locations`, label: "Locations", icon: "pin", about: "The city’s locations and who controls them." }),
        ...when(seesTerritories && sidebar, territories),
      ],
    },
    {
      // Downtimes and what feeds them.
      label: "Between games",
      tabs: [
        ...when(can.running, { to: `${base}/downtimes`, label: "Downtimes", icon: "hourglass", about: "This cycle’s downtimes, and the ones before.", count: counts.downtimes }),
        // A narrator's cycle opens on their own work in it, so My work stays open there (#789).
        ...when(can.staff, { to: `${base}/my-work`, label: "My work", icon: "brief", about: "What waits on you in this cycle.", count: counts.work, ...(can.running ? {} : { also: `${base}/downtimes` }) }),
        ...when(can.staff, { to: `${base}/fill-tables`, label: "Fill tables", icon: "table", about: "Tables to fill in for downtimes." }),
        ...when(can.running, { to: `${base}/influence-log`, label: "Influence log", icon: "chart", about: "Influence used, and its effects.", count: counts.influence }),
        ...when(can.staff && t.quests_enabled, { to: `${base}/quests`, label: "Quests", icon: "compass", about: "Quests asked for and being run.", count: counts.quests }),
      ],
    },
    {
      // Every option of the troupe, set once a season or so, by what the storyteller is doing
      // (#1515): its sections nest under it in the sidebar, each with how many of its settings differ.
      label: "Setup",
      tabs: when(settings, {
        to: `${base}/setup`,
        label: "Setup",
        icon: "gear",
        about: "Every option for the troupe, by what you’re doing.",
        children: counts.setup?.map((s) => ({ ...s, icon: "gear" as const, countLabel: "changed" })),
      }),
    },
  ];
}

/** A shortcut on the phone's bottom bar: a tab, under a shorter name. */
export type Shortcut = { tab: TroupeTab; short: string };

/** Each role's shortcuts, by address under the troupe's, with their short names (#1517). */
const RUNNING_SHORTCUTS: [string, string][] = [
  ["", "Home"],
  ["/approvals", "Approvals"],
  ["/at-game", "Game"],
  ["/downtimes", "Downtimes"],
];
const NARRATOR_SHORTCUTS: [string, string][] = [
  ["", "Home"],
  ["/my-work", "My work"],
  ["/requests", "Game"],
  ["/npcs", "NPCs"],
];

/**
 * The phone's bottom bar for staff (#1517): four shortcuts, the same for everyone in a role,
 * before Menu. Running staff get Home, Approvals, At game and Downtimes; a narrator Home, My
 * work, the game's Requests and their NPCs. One whose tab they don't have here (a troupe
 * that takes no requests, a narrator with no NPCs assigned) is left out, as is all but Home
 * for the custodian reading a troupe they don't run.
 */
export function shortcuts(groups: TabGroup[], troupeId: string, can: ReturnType<typeof abilities>): Shortcut[] {
  const base = `/troupes/${troupeId}`;
  const tabs = groups.flatMap((g) => g.tabs);
  const wanted = can.running ? RUNNING_SHORTCUTS : can.staff ? NARRATOR_SHORTCUTS : RUNNING_SHORTCUTS.slice(0, 1);
  return wanted.flatMap(([at, short]) => {
    const tab = tabs.find((t) => t.to === `${base}${at}`);
    return tab ? [{ tab, short }] : [];
  });
}
