import { describe, expect, it } from "vitest";
import { atGameCrumbs, troupeCrumbs } from "../../components/Breadcrumb";
import { ageRank, clanText, movedRosterLink, nextSort, rosterCrumbs, rosterHome, rosterLevelCrumbs, rosterLink, showOf, shows, SHOWS, sortRows } from "./roster";

describe("clanText", () => {
  it("names the clan, or says a vampire has none yet", () => {
    expect(clanText("Brujah", "Neonate")).toBe("Brujah");
    expect(clanText(null, "Elder")).toBe("No clan yet");
  });

  it("says nothing for what is no vampire: its age says what it is", () => {
    expect(clanText(null, "Mortal")).toBeNull();
    expect(clanText(null, "Werewolf")).toBeNull();
    expect(clanText(null, "Ghoul")).toBeNull();
    // A ghoul's clan is its domitor's.
    expect(clanText("Nosferatu", "Ghoul")).toBe("Nosferatu");
  });
});

describe("sorting", () => {
  const rows = [
    { name: "Mara", age: "Elder", player: "Jo" },
    { name: "agnes", age: "Neonate", player: null },
    { name: "Nell", age: "Mortal", player: "Al" },
    { name: "Bram", age: "Ancilla", player: "Al" },
  ];
  const names = (list: typeof rows) => list.map((r) => r.name);

  it("goes A to Z, Z to A, then back to the list's own order", () => {
    expect(nextSort(null, "character")).toEqual({ by: "character", descending: false });
    expect(nextSort({ by: "character", descending: false }, "character")).toEqual({ by: "character", descending: true });
    expect(nextSort({ by: "character", descending: true }, "character")).toBeNull();
    expect(nextSort({ by: "character", descending: true }, "age")).toEqual({ by: "age", descending: false });
  });

  it("sorts names regardless of case, and keeps the list's order among equals", () => {
    expect(names(sortRows(rows, (r) => r.name, false))).toEqual(["agnes", "Bram", "Mara", "Nell"]);
    expect(names(sortRows(rows, (r) => r.player, false))).toEqual(["Nell", "Bram", "Mara", "agnes"]);
    expect(names(sortRows(rows, null, false))).toEqual(["Mara", "agnes", "Nell", "Bram"]);
  });

  it("puts a row with nothing to sort by last, either way", () => {
    expect(names(sortRows(rows, (r) => r.player, true))).toEqual(["Mara", "Nell", "Bram", "agnes"]);
  });

  it("sorts ages youngest first, with what is no vampire after the elders", () => {
    expect(names(sortRows(rows, (r) => ageRank(r.age), false))).toEqual(["agnes", "Bram", "Mara", "Nell"]);
    expect(names(sortRows(rows, (r) => ageRank(r.age), true))).toEqual(["Nell", "Mara", "Bram", "agnes"]);
  });

  it("sorts numbers as numbers", () => {
    const values = [{ v: 10 }, { v: 2 }, { v: 0 }];
    expect(sortRows(values, (r) => r.v, false).map((r) => r.v)).toEqual([0, 2, 10]);
  });
});

describe("showing player characters, NPCs or everyone", () => {
  it("reads an old ?show= as the level it named, anything else as player characters", () => {
    expect(showOf(null)).toBe("pcs");
    expect(showOf("npcs")).toBe("npcs");
    expect(showOf("everyone")).toBe("everyone");
    expect(showOf("ghosts")).toBe("pcs");
  });

  it("shows each kind of character where it belongs", () => {
    expect([shows("pcs", "pc"), shows("pcs", "npc")]).toEqual([true, false]);
    expect([shows("npcs", "pc"), shows("npcs", "npc")]).toEqual([false, true]);
    expect([shows("everyone", "pc"), shows("everyone", "npc")]).toEqual([true, true]);
  });
});

describe("the Roster's levels (#1342)", () => {
  it("gives each level an address of its own under the Roster's", () => {
    expect(rosterHome("t1")).toBe("/troupes/t1/roster");
    expect(rosterLink("t1", "pcs")).toBe("/troupes/t1/roster/characters");
    expect(rosterLink("t1", "npcs", "?kind=mage")).toBe("/troupes/t1/roster/npcs?kind=mage");
    expect(rosterLink("t1", "everyone")).toBe("/troupes/t1/roster/everyone");
  });

  it("offers player characters, NPCs and everyone, in that order", () => {
    expect(SHOWS).toEqual(["pcs", "npcs", "everyone"]);
  });

  it("leads back to the troupe from the Roster", () => {
    expect(rosterCrumbs("t1", "The Night Court")).toEqual([
      { label: "The Night Court", to: "/troupes/t1" },
      { label: "Roster", to: "/troupes/t1/roster" },
    ]);
    expect(rosterCrumbs("t1", undefined)[0]).toEqual({ label: "Troupe", to: "/troupes/t1" });
  });

  it("adds a level's own crumb to the Roster's, for a page under it", () => {
    const roster = rosterCrumbs("t1", "The Night Court");
    expect(rosterLevelCrumbs("t1", "The Night Court", "npcs")).toEqual([...roster, { label: "NPCs", to: "/troupes/t1/roster/npcs" }]);
    expect(rosterLevelCrumbs("t1", "The Night Court", "pcs")).toEqual([...roster, { label: "Characters", to: "/troupes/t1/roster/characters" }]);
    expect(rosterLevelCrumbs("t1", "The Night Court", "everyone")).toEqual([...roster, { label: "Everyone", to: "/troupes/t1/roster/everyone" }]);
  });

  it("builds on the troupe's trail, as At game's does", () => {
    expect(rosterCrumbs("t1", "The Night Court")[0]).toEqual(troupeCrumbs("t1", "The Night Court")[0]);
    expect(atGameCrumbs("t1", "The Night Court")[0]).toEqual(troupeCrumbs("t1", "The Night Court")[0]);
  });

  it("sends an old ?show= address to its level's own, keeping the rest of its query", () => {
    expect(movedRosterLink("t1", "?show=npcs")).toBe("/troupes/t1/roster/npcs");
    expect(movedRosterLink("t1", "?show=npcs&kind=mage&form=stock")).toBe("/troupes/t1/roster/npcs?kind=mage&form=stock");
    expect(movedRosterLink("t1", "?show=pcs&filter=abc")).toBe("/troupes/t1/roster/characters?filter=abc");
    expect(movedRosterLink("t1", "?filter=abc&show=everyone")).toBe("/troupes/t1/roster/everyone?filter=abc");
    // An empty or unknown one is player characters, as the list opens on them.
    expect(movedRosterLink("t1", "?show=")).toBe("/troupes/t1/roster/characters");
    expect(movedRosterLink("t1", "?show=ghosts")).toBe("/troupes/t1/roster/characters");
  });

  it("leaves an address without ?show= where it is", () => {
    expect(movedRosterLink("t1", "")).toBeNull();
    expect(movedRosterLink("t1", "?kind=mage")).toBeNull();
  });
});
