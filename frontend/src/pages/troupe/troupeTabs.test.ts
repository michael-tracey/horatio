import { describe, expect, it } from "vitest";
import { repeatedLabels } from "../character/characterTabs";
import { openTab } from "../../title";
import { tabAddress } from "./recentTabs";
import { abilities } from "./roles";
import { everyoneLink, npcsLink, rosterHome } from "./roster";
import { shortcuts, troupeTabGroups, type TroupeTabsTroupe } from "./troupeTabs";
import { WHOS_WHO_VIEWS, whosWhoHome, whosWhoLink } from "./whosWho";

// Every optional part switched on, so each role's whole set shows.
const troupe: TroupeTabsTroupe = {
  id: "t1",
  archived: false,
  my_npcs: 0,
  whos_who: true,
  nominations: true,
  player_nominations: true,
  court_history_players: true,
  chronicle_players: true,
  blood_bonds: "staff",
  boons: true,
  quests_enabled: true,
  at_game_requests: true,
  feeding: "book",
  feeding_territories: true,
};

const roles = ["lead_storyteller", "storyteller", "assistant_storyteller", "narrator", null] as const;
const flags = ["archived", "whos_who", "nominations", "player_nominations", "court_history_players", "chronicle_players", "boons", "quests_enabled", "at_game_requests"] as const;

/** Every combination of the troupe's switches, with blood bonds off and on. */
function everyTroupe(): TroupeTabsTroupe[] {
  return Array.from({ length: 1 << (flags.length + 1) }, (_, n) => {
    const t: TroupeTabsTroupe = { ...troupe, blood_bonds: n & (1 << flags.length) ? "staff" : "off" };
    flags.forEach((f, i) => (t[f] = !!(n & (1 << i))));
    return t;
  });
}

/** Each shown group with its tabs' labels. */
function layout(can: ReturnType<typeof abilities>, t: TroupeTabsTroupe = troupe, custodian = false) {
  return Object.fromEntries(
    troupeTabGroups(t, can, {}, custodian)
      .filter((g) => g.tabs.length > 0)
      .map((g) => [g.label, g.tabs.map((tab) => tab.label)]),
  );
}

const storytellerLayout = {
  Troupe: ["Overview", "The setting", "Who's Who", "News", "Announcements", "Nominations", "Chronicle", "Staff"],
  Characters: ["Approvals", "Roster", "Players", "Lines and veils", "Shared backgrounds", "Equipment"],
  NPCs: ["All NPCs"],
  "Game night": ["At game", "Scenes ↗", "Requests", "Conversations", "Letters", "Award XP"],
  Court: ["Titles", "Court over time", "Boons", "Bonds", "Web of obligation"],
  // The city (#1524): its map, and Locations moved here from Between games.
  City: ["Map", "Locations", "Feeding territories"],
  "Between games": ["Downtimes", "My work", "Fill tables", "Influence log", "Quests"],
  // Every option in one place (#1515), a link of its own, as the sidebar has it (#1517).
  Setup: ["Setup"],
};

describe("troupeTabGroups (#779, #1048)", () => {
  it("groups a lead storyteller's tabs by what staff are doing: 35 tabs in eight groups, the NPCs apart from the characters (#1516, #1515), the city after the court (#1524)", () => {
    expect(Object.values(storytellerLayout).flat()).toHaveLength(35);
    expect(layout(abilities("lead_storyteller", false))).toEqual(storytellerLayout);
  });

  it("never shows two tabs with one label, nor a tab named as its group (#905), but Setup, a group of its one tab (#1515)", () => {
    for (const t of everyTroupe()) {
      for (const role of roles) {
        for (const [on, custodian] of [[false, false], [false, true], [true, true]] as const) {
          const groups = troupeTabGroups(t, abilities(role, on), {}, custodian);
          const why = JSON.stringify({ role, on, custodian, ...t });
          expect(repeatedLabels(groups), why).toEqual([]);
          expect(groups.filter((g) => g.tabs.length > 1).flatMap((g) => g.tabs.filter((tab) => tab.label === g.label).map((tab) => `${g.label} › ${tab.label}`)), why).toEqual([]);
        }
      }
    }
  });

  it("gives a storyteller and an assistant storyteller the same groups as the lead", () => {
    expect(layout(abilities("storyteller", false))).toEqual(storytellerLayout);
    expect(layout(abilities("assistant_storyteller", false))).toEqual(storytellerLayout);
  });

  it("gives a narrator the troupe, lines and veils, players' requests at games, and their downtime work", () => {
    expect(layout(abilities("narrator", false))).toEqual({
      Troupe: ["Overview", "The setting", "Who's Who", "News", "Announcements", "Nominations", "Chronicle", "House rules", "Staff"],
      Characters: ["Lines and veils"],
      // Where the troupe takes requests at its games (#1371).
      "Game night": ["Requests"],
      Court: ["Court over time"],
      // Every member reads who holds the feeding territories (#1623).
      City: ["Feeding territories"],
      "Between games": ["My work", "Fill tables", "Quests"],
    });
  });

  it("gives a narrator with NPCs assigned to them My NPCs, under NPCs (#1341, #1516)", () => {
    const holding = { ...troupe, my_npcs: 2 };
    const narrator = layout(abilities("narrator", false), holding);
    expect(narrator.Characters).toEqual(["Lines and veils"]);
    expect(narrator.NPCs).toEqual(["My NPCs"]);
    const npcs = troupeTabGroups(holding, abilities("narrator", false)).find((g) => g.label === "NPCs");
    expect(npcs?.tabs[0]?.to).toBe(npcsLink("t1"));
    // Not in an archived troupe, which is closed to them.
    expect(layout(abilities("narrator", false), { ...holding, archived: true }).NPCs).toBeUndefined();
  });

  it("keeps a player's Roster tab for the NPCs assigned to them, under Characters, as it was (#1341)", () => {
    const holding = { ...troupe, my_npcs: 2 };
    expect(layout(abilities(null, false), holding).Characters).toEqual(["Roster"]);
    expect(layout(abilities(null, false), holding).NPCs).toBeUndefined();
    const roster = troupeTabGroups(holding, abilities(null, false)).find((g) => g.label === "Characters");
    expect(roster?.tabs[0]?.to).toBe(npcsLink("t1"));
    expect(layout(abilities(null, false), { ...holding, archived: true }).Characters).toBeUndefined();
  });

  it("puts the chronicle under Troupe and the court over time under Court for a player, as for staff", () => {
    expect(layout(abilities(null, false))).toEqual({
      Troupe: ["Overview", "The setting", "Feeding territories", "Who's Who", "News", "Announcements", "Nominations", "Chronicle", "House rules"],
      Court: ["Court over time"],
    });
  });

  it("gives the custodian with custodian access off a troupe's Setup, as its staff read it (#1320, #1515)", () => {
    expect(layout(abilities(null, false), troupe, true)).toEqual({
      Troupe: ["Overview", "The setting", "Who's Who", "News", "Announcements", "Nominations", "Chronicle"],
      Court: ["Court over time"],
      City: ["Feeding territories"],
      Setup: ["Setup"],
    });
    // An archived troupe's are its contents: only with custodian access on.
    expect(layout(abilities(null, false), { ...troupe, archived: true }, true).Setup).toBeUndefined();
  });

  it("leaves a player's Court group out when the troupe doesn't share its court over time, so they see one group", () => {
    const quiet = { ...troupe, court_history_players: false };
    expect(Object.keys(layout(abilities(null, false), quiet))).toEqual(["Troupe"]);
  });

  it("names each tab's address after the tab (#1048)", () => {
    const addresses = troupeTabGroups(troupe, abilities("lead_storyteller", false)).flatMap((g) => g.tabs.map((tab) => tab.to));
    expect(addresses).toEqual([
      "/troupes/t1",
      "/troupes/t1/setting",
      "/troupes/t1/whos-who",
      "/troupes/t1/news",
      "/troupes/t1/announcements",
      "/troupes/t1/nominations",
      "/troupes/t1/chronicle",
      "/troupes/t1/staff",
      "/troupes/t1/approvals",
      "/troupes/t1/roster",
      "/troupes/t1/players",
      "/troupes/t1/lines-and-veils",
      "/troupes/t1/shared-backgrounds",
      "/troupes/t1/equipment",
      "/troupes/t1/npcs",
      "/troupes/t1/at-game",
      "/play/troupes/t1/scenes",
      "/troupes/t1/requests",
      "/troupes/t1/conversations",
      "/troupes/t1/letters",
      "/troupes/t1/award-xp",
      "/troupes/t1/titles",
      "/troupes/t1/court-over-time",
      "/troupes/t1/boons",
      "/troupes/t1/bonds",
      "/troupes/t1/web-of-obligation",
      "/troupes/t1/map",
      "/troupes/t1/locations",
      "/troupes/t1/feeding-territories",
      "/troupes/t1/downtimes",
      "/troupes/t1/my-work",
      "/troupes/t1/fill-tables",
      "/troupes/t1/influence-log",
      "/troupes/t1/quests",
      "/troupes/t1/setup",
    ]);
  });

  it("keeps the Overview open on the troupe's log, which has no tab of its own, for running staff (#1048)", () => {
    const overview = (role: Parameters<typeof abilities>[0]) => troupeTabGroups(troupe, abilities(role, false))[0]!.tabs[0]!;
    expect(overview("assistant_storyteller")).toMatchObject({ label: "Overview", also: "/troupes/t1/log" });
    expect(overview("narrator").also).toBeUndefined();
  });

  it("keeps each tab in one group whoever is looking, but House rules, Map and Feeding territories", () => {
    const groupOf = (role: Parameters<typeof abilities>[0]) =>
      new Map(troupeTabGroups(troupe, abilities(role, false), { maps: 1 }).flatMap((g) => g.tabs.map((tab) => [tab.to, g.label] as const)));
    const lead = groupOf("lead_storyteller");
    for (const role of ["storyteller", "assistant_storyteller", "narrator", null] as const) {
      for (const [to, group] of groupOf(role)) {
        if (to === "/troupes/t1/house-rules" || to === "/troupes/t1/map" || to === "/troupes/t1/feeding-territories") continue;
        expect(group, `${to} for ${role}`).toBe(lead.get(to));
      }
    }
  });

  it("gives House rules a tab under Troupe for those who read it, and none for running staff, who change it in Setup (#782, #1515)", () => {
    const houseRulesIn = (role: Parameters<typeof abilities>[0]) =>
      troupeTabGroups(troupe, abilities(role, false)).find((g) => g.tabs.some((tab) => tab.to === "/troupes/t1/house-rules"))?.label;
    expect(houseRulesIn("lead_storyteller")).toBeUndefined();
    expect(houseRulesIn("assistant_storyteller")).toBeUndefined();
    expect(houseRulesIn("narrator")).toBe("Troupe");
    expect(houseRulesIn(null)).toBe("Troupe");
  });

  it("gives running staff Map under City, and everyone else Map once the troupe has one: staff and the custodian under City, a player beside The setting (#1524)", () => {
    const mapIn = (role: Parameters<typeof abilities>[0], maps?: number, custodian = false) =>
      troupeTabGroups(troupe, abilities(role, false), { maps }, custodian)
        .filter((g) => g.tabs.some((tab) => tab.to === "/troupes/t1/map"))
        .map((g) => `${g.label} › ${g.tabs.map((tab) => tab.label).join(", ")}`);
    expect(mapIn("storyteller")).toEqual(["City › Map, Locations, Feeding territories"]);
    expect(mapIn("narrator")).toEqual([]);
    expect(mapIn("narrator", 1)).toEqual(["City › Map, Feeding territories"]);
    expect(mapIn(null)).toEqual([]);
    expect(mapIn(null, 0)).toEqual([]);
    expect(mapIn(null, 2)).toEqual(["Troupe › Overview, The setting, Map, Feeding territories, Who's Who, News, Announcements, Nominations, Chronicle, House rules"]);
    expect(mapIn(null, 1, true)).toEqual(["City › Map, Feeding territories"]);
  });

  it("gives Feeding territories a page under City while the troupe plays feeding with territories (#1515, #1524)", () => {
    const city = (t: TroupeTabsTroupe) => layout(abilities("storyteller", false), t).City;
    expect(city({ ...troupe, feeding_territories: false })).toEqual(["Map", "Locations"]);
    expect(city({ ...troupe, feeding: "off" })).toEqual(["Map", "Locations"]);
  });

  it("gives a player Feeding territories beside The setting while they may see who is in the troupe (#1623)", () => {
    const has = (t: TroupeTabsTroupe) => layout(abilities(null, false), t).Troupe!.includes("Feeding territories");
    expect(has(troupe)).toBe(true);
    expect(has({ ...troupe, whos_who: false })).toBe(false);
    expect(has({ ...troupe, feeding_territories: false })).toBe(false);
  });

  it("keeps a narrator's My work open inside a cycle, where their work opens (#789)", () => {
    const work = (role: Parameters<typeof abilities>[0]) =>
      troupeTabGroups(troupe, abilities(role, false))
        .find((g) => g.label === "Between games")
        ?.tabs.find((tab) => tab.label === "My work");
    expect(work("narrator")?.also).toBe("/troupes/t1/downtimes");
    expect(work("storyteller")?.also).toBeUndefined();
  });

  it("opens Characters on the roster, and Scenes on the scenes page, saying it leaves (#922)", () => {
    const groups = troupeTabGroups(troupe, abilities("storyteller", false));
    expect(groups.find((g) => g.label === "Characters")?.to).toBe("/troupes/t1/roster");
    const scenes = groups.find((g) => g.label === "Game night")?.tabs.find((tab) => tab.to === "/play/troupes/t1/scenes");
    expect(scenes).toMatchObject({ label: "Scenes ↗", ariaLabel: "Scenes (opens the scenes page)" });
  });

  it("keeps the Roster open with its NPCs too, and All NPCs open on a Stock NPC's builder (#1516)", () => {
    const tabs = troupeTabGroups(troupe, abilities("storyteller", false)).flatMap((g) => g.tabs);
    for (const at of [rosterHome("t1"), everyoneLink("t1").replace(/\?.*$/, ""), `${rosterHome("t1")}/import`]) {
      const open = openTab(tabs, at);
      expect(open?.label, at).toBe("Roster");
      expect(tabAddress(open!, "/troupes/t1")).toBe("/roster");
    }
    for (const at of [npcsLink("t1"), `${npcsLink("t1")}/n1`]) {
      const open = openTab(tabs, at);
      expect(open?.label, at).toBe("All NPCs");
      expect(tabAddress(open!, "/troupes/t1")).toBe("/npcs");
    }
  });

  it("keeps the Who's Who tab open on each of its levels, and remembers it as the Who's Who among the tabs opened last (#1344)", () => {
    const tabs = troupeTabGroups(troupe, abilities(null, false)).flatMap((g) => g.tabs);
    for (const at of [whosWhoHome("t1"), ...WHOS_WHO_VIEWS.map((view) => whosWhoLink("t1", view))]) {
      const open = openTab(tabs, at);
      expect(open?.label, at).toBe("Who's Who");
      expect(tabAddress(open!, "/troupes/t1")).toBe("/whos-who");
    }
  });

  it("gives every tab an icon and a line on what it is, for the sidebar's tooltips and the search (#1517)", () => {
    for (const role of roles) {
      for (const tab of troupeTabGroups(troupe, abilities(role, false), { maps: 1 }, true).flatMap((g) => g.tabs)) {
        expect(tab.icon, tab.label).toBeTruthy();
        expect(tab.about.length, tab.label).toBeGreaterThan(10);
      }
    }
  });
});

describe("shortcuts: the phone's bottom bar for staff (#1517)", () => {
  const bar = (role: Parameters<typeof abilities>[0], t: TroupeTabsTroupe = troupe, custodian = false) => {
    const can = abilities(role, false);
    return shortcuts(troupeTabGroups(t, can, { approvals: 3 }, custodian), t.id, can).map((s) => `${s.short} ${s.tab.to}`);
  };

  it("gives storytellers and assistants Home, Approvals, Game and Downtimes, Approvals with its count", () => {
    const want = ["Home /troupes/t1", "Approvals /troupes/t1/approvals", "Game /troupes/t1/at-game", "Downtimes /troupes/t1/downtimes"];
    for (const role of ["lead_storyteller", "storyteller", "assistant_storyteller"] as const) expect(bar(role)).toEqual(want);
    const can = abilities("storyteller", false);
    expect(shortcuts(troupeTabGroups(troupe, can, { approvals: 3 }), "t1", can)[1]?.tab.count).toBe(3);
  });

  it("gives a narrator Home, My work, the game's Requests and their NPCs, leaving out what they don't have", () => {
    expect(bar("narrator", { ...troupe, my_npcs: 1 })).toEqual(["Home /troupes/t1", "My work /troupes/t1/my-work", "Game /troupes/t1/requests", "NPCs /troupes/t1/npcs"]);
    expect(bar("narrator", { ...troupe, at_game_requests: false })).toEqual(["Home /troupes/t1", "My work /troupes/t1/my-work"]);
  });

  it("gives the custodian reading a troupe they don't run Home alone", () => {
    expect(bar(null, troupe, true)).toEqual(["Home /troupes/t1"]);
  });
});
