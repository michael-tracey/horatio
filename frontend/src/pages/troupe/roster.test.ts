import { describe, expect, it } from "vitest";
import { atGameCrumbs, troupeCrumbs } from "../../components/Breadcrumb";
import { ageRank, clanText, everyoneLink, nextSort, npcCrumbs, npcsLink, rosterCrumbs, rosterHome, shows, sortRows } from "./roster";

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
  it("shows each kind of character where it belongs", () => {
    expect([shows("pcs", "pc"), shows("pcs", "npc")]).toEqual([true, false]);
    expect([shows("npcs", "pc"), shows("npcs", "npc")]).toEqual([false, true]);
    expect([shows("everyone", "pc"), shows("everyone", "npc")]).toEqual([true, true]);
  });
});

describe("the Roster and the NPCs, each a page of its own (#1516)", () => {
  it("gives the Roster and the NPCs an address each under the troupe's", () => {
    expect(rosterHome("t1")).toBe("/troupes/t1/roster");
    expect(npcsLink("t1")).toBe("/troupes/t1/npcs");
    expect(npcsLink("t1", "?kind=mage")).toBe("/troupes/t1/npcs?kind=mage");
  });

  it("shows the NPCs on the Roster too when asked, keeping a filter", () => {
    expect(everyoneLink("t1")).toBe("/troupes/t1/roster?npcs=1");
    expect(everyoneLink("t1", { filter: "abc" })).toBe("/troupes/t1/roster?npcs=1&filter=abc");
  });

  it("leads back to the troupe from the Roster", () => {
    expect(rosterCrumbs("t1", "The Night Court")).toEqual([
      { label: "The Night Court", to: "/troupes/t1" },
      { label: "Roster", to: "/troupes/t1/roster" },
    ]);
    expect(rosterCrumbs("t1", undefined)[0]).toEqual({ label: "Troupe", to: "/troupes/t1" });
  });

  it("leads back to the troupe from the NPCs, not through the Roster", () => {
    expect(npcCrumbs("t1", "The Night Court")).toEqual([
      { label: "The Night Court", to: "/troupes/t1" },
      { label: "NPCs", to: "/troupes/t1/npcs" },
    ]);
  });

  it("builds on the troupe's trail, as At game's does", () => {
    expect(rosterCrumbs("t1", "The Night Court")[0]).toEqual(troupeCrumbs("t1", "The Night Court")[0]);
    expect(npcCrumbs("t1", "The Night Court")[0]).toEqual(troupeCrumbs("t1", "The Night Court")[0]);
    expect(atGameCrumbs("t1", "The Night Court")[0]).toEqual(troupeCrumbs("t1", "The Night Court")[0]);
  });
});
