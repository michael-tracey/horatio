import { describe, expect, it } from "vitest";
import { blockOf } from "../statBlocks/blocks";
import { plainBlocks, plainEncounter } from "../statBlocks/copies";
import { readPaste } from "./paste";
import { PASTE_MAX, type ReadNpc } from "./reader";
import { BOOK, stockSource } from "./testBook";

// Every NPC here is made up.

const read = (...lines: string[]) => readPaste(lines.join("\n"), BOOK);
const one = (...lines: string[]): ReadNpc => {
  const found = read(...lines);
  expect(found.npcs.map((n) => n.name)).toHaveLength(1);
  return found.npcs[0]!;
};
const skills = (...names: string[]) => names.map((name) => ({ type: "skill", name }));
const powers = (...names: string[]) => names.map((name) => ({ type: "power", name }));
/** Every word pasted turns up somewhere: read, kept or listed as left out. */
const kept = (n: ReadNpc) => n.extras.map((e) => e.text).join("\n");

const RATS = [
  "Pier Rats × 2 (Stock 4 Vampire)",
  "Member 1   Health 🟥🟥🟥🟥🟥/🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴   Tarred coat ⬜⬜⬜",
  "Nettle   Health 🟥🟥🟥🟥🟥/🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴   Tarred coat ⬜⬜⬜",
  "Heals: 1 normal a round",
  "Resists: ignores 2 damage",
  "Specialisations: Potence, Brawl, Dodge",
  "Powers: Potence 2",
  "Pools: 8, specialised 13",
  "Initiative 8. Brawl 13. Dodge 13.",
  "Damage: 2 (3 exceptional)",
];

describe("what Copy gives", () => {
  it("is read in full: a group, its members, boxes and lines", () => {
    const n = one(...RATS);
    expect(n).toMatchObject({
      copied: true, sheeted: false, name: "Pier Rats", kind: "vampire", rating: 4, count: 2, health: 6, resource: 10, perTurn: 1, willpower: 0,
      tracks: [{ name: "Tarred coat", boxes: 3 }], members: { 2: "Nettle" }, heals: "1 normal a round", resists: "ignores 2 damage",
      specializations: [...powers("Potence"), ...skills("Brawl", "Dodge")], extras: [], guesses: {},
    });
    expect(n.lines).toContainEqual({ key: "damage", label: "Damage", text: "2 (3 exceptional)" });
    expect(n.lines).toContainEqual({ key: "combat", label: "", text: "Initiative 8. Brawl 13. Dodge 13." });
  });

  it("is read as several, one block after another", () => {
    const found = read(...RATS, "", "Bouncer (Stock 2 Mortal)", "Health 🟥🟥   Blood 🔴🔴🔴🔴🔴", "Pools: 4", "Initiative 4. Attacks 4. Dodge 4.", "");
    expect(found.npcs.map((n) => [n.name, n.kind, n.rating, n.count])).toEqual([["Pier Rats", "vampire", 4, 2], ["Bouncer", "mortal", 2, 1]]);
    expect(found.npcs[1]).toMatchObject({ health: 2, resource: 5, perTurn: 0, tracks: [], extras: [] });
    expect(found.leftOut).toEqual([]);
  });

  it("knows its extra tracks from a kind's own pools, by name", () => {
    const n = one("Sister Agathe (Stock 3 Vampire Hunter: Inquisition)", "Health 🟥🟥🟥   Blood 🔴🔴🔴🔴🔴   True Faith ⬜⬜⬜   Kevlar ⬜⬜");
    expect(n).toMatchObject({ kind: "hunter_inquisition", tracks: [{ name: "Kevlar", boxes: 2 }], extras: [] });
  });

  it("keeps staff's words after the boxes, and their notes with the lines they had", () => {
    const n = one("Old Tom (the elder) (Stock 3 Vampire)", "Health 🟥🟥🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴   limps on the left", "Pools: 6", "Initiative 6. Attacks 6. Dodge 6.", "Staff notes: Owes a boon. / Hates dogs.");
    expect(n.name).toBe("Old Tom (the elder)");
    expect(n.lines).toContainEqual({ key: "tracks", label: "", text: "limps on the left" });
    expect(n.notes).toBe("Owes a boon.\nHates dogs.");
  });

  it("keeps a line of its own that Horatio has no place for", () => {
    const n = one("Bouncer (Stock 2 Mortal)", "Health 🟥🟥   Blood 🔴🔴🔴🔴🔴", "Pools: 4", "Tell: cracks their knuckles");
    expect(n.extras).toEqual([{ text: "Tell: cracks their knuckles", to: "block" }]);
  });

  it("has a kind of the troupe's own, with what it spends", () => {
    const n = one("Undertow (Stock 3 Tide Spirit)", "Health 🟥🟥🟥   Brine (2/round) 🔴🔴🔴🔴🔴/🔴🔴", "Pools: 6");
    expect(n).toMatchObject({ kind: "custom", custom: { name: "Tide Spirit", resource: { name: "Brine", size: 7, per_turn: 2 } }, resource: 7, perTurn: 2 });
    expect(n.guesses.kind).toContain("Tide Spirit");
  });

  it("reads what the page itself writes, whatever the NPC", () => {
    const sources = [
      stockSource({ name: "Pier Rats", npc_kind: "vampire", rating: 4, count: 3, specializations: [...powers("Potence", "Thaumaturgy: Lure of Flames"), ...skills("Brawl")] as never, numbers: { health: { "Health levels": 7 }, tracks: [{ name: "Coat", boxes: 3 }], members: { 2: "Nettle" }, heals: "1 a round", resists: "" } as never }),
      stockSource({ name: "Big Moll", npc_kind: "werewolf", rating: 5, size: "alpha", numbers: { willpower: 4, resource_per_turn: 5 } as never }),
      stockSource({ name: "Unit 7", npc_kind: "twilight_drone", rating: 5 }),
    ];
    const found = readPaste(plainBlocks(sources.map((s) => blockOf(s))), BOOK);
    expect(found.leftOut).toEqual([]);
    expect(found.npcs).toMatchObject([
      { name: "Pier Rats", kind: "vampire", rating: 4, count: 3, health: 7, resource: 10, perTurn: 1, members: { 2: "Nettle" }, tracks: [{ name: "Coat", boxes: 3 }], heals: "1 a round", specializations: [...powers("Potence", "Thaumaturgy: Lure of Flames"), ...skills("Brawl")], extras: [], guesses: {} },
      { name: "Big Moll", kind: "werewolf", rating: 5, count: 1, giant: "alpha", health: 10, resource: 10, perTurn: 5, willpower: 4, extras: [], guesses: {} },
      { name: "Unit 7", kind: "twilight_drone", rating: 5, health: 5, extras: [], guesses: {} },
    ]);
  });

  it("makes no NPC of an encounter sheet's title, tactics or turn order, and says so", () => {
    const blocks = [stockSource({ name: "Bouncer", npc_kind: "mortal", rating: 2 })].map((s) => blockOf(s));
    const turn = { id: "b", name: "Bouncer", initiative: 4, celerity: null, npc: true, line: { ...blocks[0]!.lines[0]!, text: "Attacks 4. Dodge 4" } };
    const found = readPaste(plainEncounter({ name: "The Drowned Vault", tactics: "Bouncer holds the door.\n\nThe rest run (Stock 4 Vampire).", turns: [turn], blocks }), BOOK);
    expect(found.npcs.map((n) => n.name)).toEqual(["Bouncer"]);
    expect(found.leftOut.map((l) => l.what)).toEqual(["title", "tactics", "turns"]);
    expect(found.leftOut[1]!.text).toContain("The rest run");
  });
});

describe("a block typed by hand", () => {
  it.each([
    ["squares", "Health ■■■■■ ■", "Blood □□□□□ □□□□□"],
    ["circles", "Health: ○○○○○/○", "Blood: ●●●●●/●●●●●"],
    ["brackets", "Health [ ][ ][ ][ ][ ][ ]", "Blood ( ) ( ) ( ) ( ) ( ) ( ) ( ) ( ) ( ) ( )"],
    ["letters", "Health OOOOO/O", "Blood O O O O O O O O O O"],
    ["ticked boxes", "Health [x][x][ ][ ][ ][ ]", "Blood XXXXX XXXXX"],
    ["other emoji", "Health ❤️❤️❤️❤️❤️❤️", "Blood 🩸🩸🩸🩸🩸🩸🩸🩸🩸🩸"],
    ["boxes before their names", "■■■■■ ■ health", "□□□□□ □□□□□ blood"],
    ["numbers", "Health 6", "Blood: 10"],
    ["numbers before", "6 health", "10 blood"],
  ])("has its boxes counted, drawn as %s", (_, health, blood) => {
    expect(one("Pier Rat (Stock 4 Vampire)", health, blood)).toMatchObject({ health: 6, resource: 10, extras: [] });
  });

  it.each([
    ["Blood 10, Health 6"],
    ["Blood ○○○○○○○○○○  Health ○○○○○○"],
    ["Health 6 Blood 10"],
    ["HP 6 | BP 10"],
    ["Health levels: 6; Blood pool: 10"],
  ])("has health and blood in either order on one line: %s", (line) => {
    expect(one("Pier Rat (Stock 4 Vampire)", line)).toMatchObject({ health: 6, resource: 10, extras: [] });
  });

  it.each(["Blood 10 (2/round)", "Blood (2/turn) 10", "Blood 10, 2 per turn", "Blood ○○○○○○○○○○ (2 a turn)", "Blood (2 per round): ○○○○○/○○○○○", "Blood 10 (max 2/turn)"])("has what it spends a turn: %s", (line) => {
    expect(one("Pier Rat (Stock 4 Vampire)", "Health 4", line)).toMatchObject({ resource: 10, perTurn: 2, extras: [] });
  });

  it.each([
    ["Pier Rats × 3 (Stock 4 Vampire)", "Pier Rats", 3],
    ["Pier Rats x3 (Stock 4 Vampire)", "Pier Rats", 3],
    ["3 x Pier Rats (Stock 4 Vampire)", "Pier Rats", 3],
    ["3 Pier Rats (Stock 4 Vampire)", "Pier Rats", 3],
    ["Pier Rats (3) (Stock 4 Vampire)", "Pier Rats", 3],
    ["Pier Rat (Stock 4 Vampire)", "Pier Rat", undefined],
  ])("has how many there are: %s", (heading, name, count) => {
    const n = one(heading, "Health 4");
    expect([n.name, n.count]).toEqual([name, count]);
  });

  it.each(["Rusty, Stock 5 vampire", "Rusty (Rating 5 Vampire)", "Rusty - 5 Stock Vampire", "Rusty (Vampire, Stock 5)", "Stock 5 Vampire: Rusty", "Name: Rusty (Stock 5 vamp)", "RUSTY".slice(0, 1) + "usty — Stock Rating: 5, Vampire"])("has its name, rating and kind: %s", (heading) => {
    expect(one(heading, "Health 5", "Blood 10")).toMatchObject({ name: "Rusty", kind: "vampire", rating: 5, extras: [] });
  });

  it("has its name alone on the first line, and the rest below", () => {
    expect(one("Rusty", "Stock 3 ghoul", "Health 3", "Brawl 11")).toMatchObject({ name: "Rusty", kind: "ghoul", rating: 3, health: 3, specializations: skills("Brawl") });
  });

  it("knows short and misspelt names, and says what it took each for", () => {
    const n = one("Rusty (Stock 4 Vampre)", "Disciplines: Obfuscte, Dom, Lure of Flames", "Skills: Intimidaton, Stelth");
    expect(n.kind).toBe("vampire");
    expect(n.specializations).toEqual([...powers("Obfuscate", "Dominate", "Thaumaturgy: Lure of Flames"), ...skills("Intimidation", "Stealth")]);
    expect(n.guesses.specializations).toContain("“Obfuscte” read as Obfuscate");
    expect(n.guesses.specializations).toContain("“Dom” read as Dominate");
    expect(n.guesses.kind).toContain("Vampre");
  });

  it("keeps a word it doesn't know, rather than drop or guess it", () => {
    const n = one("Rusty (Stock 4 Vampire)", "Specialisations: Brawl, Basketweaving", "Smells of low tide.");
    expect(n.specializations).toEqual(skills("Brawl"));
    expect(kept(n)).toContain("Basketweaving");
    expect(kept(n)).toContain("Smells of low tide.");
    expect(n.extras.every((e) => e.to === "notes")).toBe(true);
  });

  it.each(["Brawl 13", "Brawl: 13", "Pools: Brawl 13, Initiative 8", "Attacks: Brawl 13"])("has a skill five over its test pool as one it specialises in: %s", (line) => {
    const n = one("Rusty (Stock 4 Vampire)", line);
    expect(n.specializations).toEqual(skills("Brawl"));
    expect(n.pools).toContainEqual({ name: "Brawl", total: 13 });
    expect(n.guesses.specializations).toContain("Brawl 13");
  });

  it("keeps an attack and its damage as written", () => {
    const n = one("Rusty (Stock 4 Vampire)", "Claws 13, 2 aggravated damage");
    expect(n.extras).toEqual([{ text: "Claws 13, 2 aggravated damage", to: "block" }]);
  });

  it("reads through what a word processor leaves", () => {
    const n = one("**Rusty** (Stock\u{a0}4 Vampire)", "•\t**Health:** ■■■■", "•\tBlood:\t■■■■■\u{2003}■■■■■", "* Specialisations: _Brawl_");
    expect(n).toMatchObject({ name: "Rusty", rating: 4, health: 4, resource: 10 });
  });

  it("gives a rating it isn't told, as a guess", () => {
    const n = one("Rusty (Vampire)", "Health 3", "Blood 10");
    expect(n.rating).toBe(3);
    expect(n.guesses.rating).toContain("health");
    expect(one("Rusty (Vampire)", "Health 3", "Initiative 8").rating).toBe(4);
  });

  it("starts another where a new first line is clear, with no blank line between", () => {
    const found = read("Rusty (Stock 4 Vampire)", "Health 4", "Blood 10", "Nettle (Stock 2 Ghoul)", "Health 2", "Blood 5");
    expect(found.npcs.map((n) => [n.name, n.rating, n.health])).toEqual([["Rusty", 4, 4], ["Nettle", 2, 2]]);
  });

  it("keeps a blank line within a block from losing what follows it", () => {
    const n = one("Rusty (Stock 4 Vampire)", "", "Health 4", "Blood 10", "", "Rusty never forgets a debt.");
    expect(n).toMatchObject({ health: 4, resource: 10 });
    expect(kept(n)).toContain("never forgets a debt");
  });

  it("has a group's members by their own lines, a list's numbers left off names, and a name alone for a specialisation", () => {
    expect(one("2 Guards (Mortal, rating 1)", "Guard 1: ▢", "Guard 2: ▢")).toMatchObject({ name: "Guards", count: 2, health: 1, members: { 1: "Guard 1", 2: "Guard 2" }, extras: [] });
    expect(read("1. Finch (Stock 2 Mortal)", "Health 2", "2. Wren (Stock 2 Mortal)", "Health 2").npcs.map((n) => n.name)).toEqual(["Finch", "Wren"]);
    const eel = one("The Eel", "Werewolf 4", "Stealth, Brawl", "Damage 2, 3 exceptional");
    expect(eel).toMatchObject({ kind: "werewolf", rating: 4, specializations: skills("Stealth", "Brawl"), lines: [{ key: "damage", text: "2, 3 exceptional" }], extras: [] });
    expect(eel.guesses.rating).toContain("Werewolf 4");
  });

  it("has it all from one line, parted by bars or commas", () => {
    for (const line of ["Rusty | Vampire | Stock 4 | Health 5 | Blood 10", "Rusty, Stock 4 vampire, health 5, blood 10"]) expect(one(line, "Brawl 13")).toMatchObject({ name: "Rusty", kind: "vampire", rating: 4, health: 5, resource: 10, extras: [] });
  });

  it("reads numbers and boxes on one line", () => {
    expect(one("Rusty (Stock 4 Vampire)", "Health 5, Willpower 2, Tarred coat □□□")).toMatchObject({ health: 5, willpower: 2, tracks: [{ name: "Tarred coat", boxes: 3 }], extras: [] });
  });

  it("knows a sheeted NPC, and doesn't take it for a Stock one", () => {
    const n = one("Odile Marchetti (Toreador, 11th generation)", "Health   Healthy 🟩🟩🟩   Injured 🟨🟨🟨   Incapacitated 🟥🟥🟥", "Attributes: Physical 7 (Dexterity), Social 5, Mental 3", "Skills: Brawl 4, Lore 2 (Harbour)");
    expect([n.name, n.sheeted]).toEqual(["Odile Marchetti", true]);
    expect(one("Odile", "Physical 7, Social 5, Mental 3", "Brawl 4", "Celerity 2").sheeted).toBe(true);
  });
});

describe("what isn't a stat block", () => {
  it("makes no NPC, and is listed", () => {
    const found = read("The harbourmaster wants the ledger back by Friday.", "Nobody has told the prince.", "", "Shopping: rope, chalk, a lantern.");
    expect(found.npcs).toEqual([]);
    expect(found.leftOut.map((l) => l.text).join("\n")).toContain("ledger");
    expect(found.leftOut.map((l) => l.text).join("\n")).toContain("a lantern");
  });

  it("is nothing at all for nothing", () => {
    expect(read("", "  ", "")).toEqual({ npcs: [], leftOut: [], refused: null });
  });

  it("is refused, whole, past the limits", () => {
    expect(readPaste("x".repeat(PASTE_MAX + 1), BOOK).refused).toContain("letters");
    const many = Array.from({ length: 41 }, (_, i) => `Rat ${i} (Stock 1 Mortal)\nHealth 1`).join("\n\n");
    expect(readPaste(many, BOOK)).toMatchObject({ npcs: [], refused: expect.stringContaining("41 stat blocks") });
  });
});

it("reads any text quickly, however it is made up", () => {
  const nasty = ["(", "[ ", "( ) ", "O ", "O/", "x ", "■ ", "1 ", "a ", "Stock ", "Blood ", "2/", "a: ", "Brawl 13, ", ": ", "- ", "■ a   ", "× 2 ", "1 x ", "\u{1f534}/", "(1/round) ", "and ", ". ", "Physical (", "—", "**", "vampire ", "⛪", "⛪ ⛪ ", "👻/", "Rage (", "Heals 1. ", "■ (a, ", "Health 3\nBrawl 9\nWren\n", "Path of ", "regens 1 per turn, ", "Dodge (if, "];
  for (const piece of nasty) {
    // The first is a sheeted NPC's, each line of it a list under a heading.
    for (const text of ["Ives (Gangrel, 11th generation)\n" + ("Skills: " + piece.repeat(Math.floor(560 / piece.length)) + "\n" + piece.repeat(Math.floor(240 / piece.length)) + "!\n").repeat(240), piece.repeat(Math.floor(PASTE_MAX / piece.length)), (piece.repeat(Math.floor(240 / piece.length)) + "\n").repeat(500), (piece.repeat(Math.floor(590 / piece.length)) + "!\n").repeat(200)]) {
      const from = performance.now();
      readPaste(text, BOOK);
      expect(performance.now() - from, JSON.stringify(piece) + text.length).toBeLessThan(3000);
    }
  }
}, 120_000);
