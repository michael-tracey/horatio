// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { SetupOut, TroupeOut } from "../../api/types";
import { settingsSource } from "../../search/search";
import { abilities } from "./roles";
import {
  changedCount,
  findSettings,
  sectionSettings,
  settingChanged,
  settingLink,
  settingsIndex,
  settingValue,
  settingWas,
  SETTING_KEYS,
  SETTINGS,
  SETUP_SECTIONS,
} from "./setupRegistry";

// Every feature on, so every card is there to be found.
const TROUPE = {
  id: "t1",
  name: "Court of Ash",
  archived: false,
  my_role: "storyteller",
  whos_who: true,
  boons: true,
  boon_harpy: "none",
  blood_bonds: "staff",
  player_nominations: true,
  remembrances: true,
  nominations: true,
  court_history_players: true,
  chronicle_players: true,
  quests_enabled: true,
  quest_requests_per_cycle: 1,
  feeding: "book",
  feeding_resonance: false,
  feeding_territories: true,
  feeding_rack: false,
  golconda_enlightened: false,
  items_expire: false,
  play_tabs_off: [],
  session_xp: 8,
  downtime_xp: 2,
} as unknown as TroupeOut;

const SETUP = { changed: [], rows: {}, connectors: [], staff: 0 } as unknown as SetupOut;

const storyteller = abilities("storyteller", false);
const titles = (t: TroupeOut = TROUPE, can = storyteller, custodian = false) => settingsIndex(t, can, custodian).map((e) => e.title);

/** The source of the troupe's screens. */
function sources(dir: URL): { file: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
    f.isDirectory()
      ? sources(new URL(`${f.name}/`, dir))
      : /\.tsx?$/.test(f.name) && !/\.test\./.test(f.name)
        ? [{ file: f.name, text: readFileSync(new URL(f.name, dir), "utf8") }]
        : [],
  );
}
const screens = sources(new URL("./", import.meta.url));

describe("Setup's list of settings (#1515)", () => {
  it("puts every setting in one of the sections, each section with some", () => {
    const keys = new Set(SETUP_SECTIONS.map((s) => s.key));
    for (const k of SETTING_KEYS) expect(keys.has(SETTINGS[k].section), k).toBe(true);
    for (const s of SETUP_SECTIONS) expect(sectionSettings(s.key, TROUPE, storyteller).length, s.key).toBeGreaterThan(0);
  });

  it("gives each card an id of its own", () => {
    const anchors = SETTING_KEYS.map((k) => SETTINGS[k].anchor);
    expect(new Set(anchors).size).toBe(anchors.length);
  });

  it("draws each setting from a card that names it, or the card of the setting it is within", () => {
    const all = screens
      .filter((s) => s.file !== "setupRegistry.ts")
      .map((s) => s.text)
      .join("\n");
    const unnamed = SETTING_KEYS.filter((k) => !SETTINGS[k].page && !new RegExp(`SETTINGS\\.${k}\\b|setting="${k}"`).test(all));
    expect(unnamed).toEqual([]);
    for (const k of SETTING_KEYS) {
      const within = SETTINGS[k].within;
      if (within) expect(SETTINGS[within].section, k).toBe(SETTINGS[k].section);
    }
  });

  it("puts what the issue lists in its sections: Teachers under Advancement, Specialisation lists under The world", () => {
    expect(SETTINGS.teacherRules.section).toBe("advancement");
    expect(SETTINGS.specialisations.section).toBe("world");
    expect(SETTINGS.seats.section).toBe("court");
    expect(SETTINGS.twoStep.section).toBe("troupe");
    expect(SETTINGS.clanRarity.section).toBe("joining");
  });

  it("opens each setting where it is: its card in its section, its page, or the page it is within", () => {
    expect(settingLink("t1", "xpRange")).toBe("/troupes/t1/setup/advancement#setting-xp-range");
    expect(settingLink("t1", "costs")).toBe("/troupes/t1/setup/advancement/costs");
    expect(settingLink("t1", "themes")).toBe("/troupes/t1/setup/world/setting#setting-themes");
    expect(settingLink("t1", "boonLedger")).toBe("/troupes/t1/setup/court#setting-boon-ledger");
  });
});

describe("cards' sizes on a wider screen (#1551)", () => {
  it("makes the per-clan tables and long lists wide, and leaves the rest small", () => {
    for (const k of SETTING_KEYS) expect([undefined, "wide"], k).toContain(SETTINGS[k].size);
    expect(SETTING_KEYS.filter((k) => SETTINGS[k].size === "wide")).toEqual([
      "clanColours",
      "sectColours",
      "startingPoints",
      "clanRarity",
      "defaultBloodlines",
      "backstoryQuestions",
      "gameXp",
      "locationOptions",
    ]);
  });

  it("pairs the small cards before each wide one, so only a section's last card can sit beside an empty cell", () => {
    for (const lead of [abilities("lead_storyteller", false), storyteller]) {
      for (const s of SETUP_SECTIONS) {
        let small = 0;
        for (const k of sectionSettings(s.key, TROUPE, lead)) {
          if (SETTINGS[k].size !== "wide") small++;
          else {
            expect(small % 2, `${s.key}: the small cards before ${k}`).toBe(0);
            small = 0;
          }
        }
      }
    }
  });

  it("gives the backstory questions a page of their own, opened from their card in Joining & creation", () => {
    expect(SETTINGS.backstoryQuestions.page).toBe("questions");
    expect(settingLink("t1", "backstoryQuestions")).toBe("/troupes/t1/setup/joining/questions");
    expect(sectionSettings("joining", TROUPE, storyteller).slice(-2)).toEqual(["backstoryRules", "backstoryQuestions"]);
  });
});

describe("what differs from a new troupe or the book", () => {
  const data = { troupe: TROUPE, setup: { ...SETUP, changed: ["session_xp", "boons"], rows: { cost: 2, check: 0 } } };

  it("marks a setting whose columns changed, or that keeps rows of its own", () => {
    expect(settingChanged("xpAwarded", data)).toBe(true);
    expect(settingChanged("costs", data)).toBe(true);
    expect(settingChanged("checks", data)).toBe(false);
    expect(settingChanged("catchUpXp", data)).toBe(false);
    // Nothing to compare a name with, and nothing known while the setup loads.
    expect(settingChanged("name", data)).toBeUndefined();
    expect(settingChanged("xpAwarded", { troupe: TROUPE })).toBeUndefined();
  });

  it("counts them by section, and says what the book or a new troupe has", () => {
    expect(changedCount("advancement", data, storyteller)).toBe(2);
    expect(changedCount("court", data, storyteller)).toBe(1);
    expect(changedCount("rules", data, storyteller)).toBe(0);
    expect(settingWas("costs", data)).toBe("Book: as written");
    expect(settingWas("xpAwarded", data)).toBe("Default: 8 a game, 2 a downtime");
  });

  it("gives each its value in words", () => {
    expect(settingValue("costs", data)).toBe("2 house prices");
    expect(settingValue("checks", data)).toBe("Every check as written");
    expect(settingValue("xpAwarded", data)).toBe("8 a game, 2 a downtime");
    expect(settingValue("quests", data)).toBe("1 request a character each cycle");
  });
});

describe("finding a setting", () => {
  const index = settingsIndex(TROUPE, storyteller);
  const find = (q: string) => findSettings(index, q).map((e) => e.title);

  it("finds every setting and section of a troupe with every feature on, each at its own address", () => {
    // The lead's: archiving the troupe is theirs.
    const found = titles(TROUPE, abilities("lead_storyteller", false));
    expect(titles()).not.toContain("Archive the troupe");
    for (const k of SETTING_KEYS) expect(found).toContain(SETTINGS[k].title);
    for (const s of SETUP_SECTIONS) expect(found).toContain(s.label);
    const addresses = index.map((e) => e.to);
    expect(new Set(addresses).size).toBe(addresses.length);
  });

  it("finds what Find a setting used to miss or send astray (#1515)", () => {
    expect(find("rarity")[0]).toBe("Clan rarity");
    expect(find("bloodline")[0]).toBe("Default bloodlines");
    expect(find("seats")[0]).toBe("Seats at court");
    expect(find("rare disciplines")[0]).toBe("Rare disciplines");
    expect(find("two-step")[0]).toBe("Two-step sign-in");
  });

  it("finds the troupe's maps by the words staff use for them (#1522)", () => {
    expect(find("map")[0]).toBe("Maps");
    expect(find("domain map")[0]).toBe("Maps");
    expect(settingLink("t1", "maps")).toBe("/troupes/t1/setup/world#setting-maps");
  });

  it("finds part of a name in any case, and every word in any order, in the name, the place or the line", () => {
    expect(find("FLOOR")[0]).toBe("XP floor and ceiling");
    expect(find("night’s status")).toContain("The night's status");
    expect(find("discord")).toContain("Connectors");
    expect(find("assamite")).toEqual(["Banu Haqim or Assamite"]);
    expect(find("zzzz")).toEqual([]);
    expect(find("   ")).toEqual([]);
  });

  it("is for those who may open Setup: running staff and the custodian, nobody else", () => {
    expect(titles(TROUPE, abilities("lead_storyteller", false))).toContain("Sects");
    expect(titles(TROUPE, abilities("assistant_storyteller", false))).toContain("Sects");
    expect(titles(TROUPE, abilities(null, true))).toContain("Sects");
    expect(titles(TROUPE, abilities("narrator", false))).toEqual([]);
    expect(titles(TROUPE, abilities(null, false))).toEqual([]);
  });

  it("leaves out for the custodian reading the troupe what is play: the players stopped, and the connectors (#1320)", () => {
    const custodian = titles(TROUPE, abilities(null, false), true);
    expect(custodian).toContain("Sects");
    expect(custodian).not.toContain("Players stopped");
    expect(custodian).not.toContain("Letters");
    expect(custodian).not.toContain("Connectors");
    expect(titles({ ...TROUPE, archived: true }, abilities(null, false), true)).toEqual([]);
  });

  it("gives the top bar's search the troupe's settings, for its storytellers alone", async () => {
    const hits = await settingsSource.find("sects", { troupeId: "t1", troupe: TROUPE, custodian: false });
    expect(hits[0]).toMatchObject({ title: "Sects", to: "/troupes/t1/setup/joining#setting-sects", troupe_id: "t1" });
    expect(hits[0]?.detail).toMatch(/^Setup › Joining & creation · Which sects/);
    expect(await settingsSource.find("sects", { troupeId: "t1", troupe: { ...TROUPE, my_role: "assistant_storyteller" } })).toEqual([]);
    expect(await settingsSource.find("sects", { troupeId: "t1", troupe: { ...TROUPE, my_role: null }, custodian: true })).not.toEqual([]);
  });
});
