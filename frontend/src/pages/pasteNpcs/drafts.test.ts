import { describe, expect, it } from "vitest";
import { blockOf } from "../statBlocks/blocks";
import { plainBlock } from "../statBlocks/copies";
import { differences, linesOf, notesOf, problemOf, requestOf, UNCHANGED, wholeOf, type Changes, type Reviewed, type SameName } from "./drafts";
import { readPaste } from "./paste";
import { BOOK, stockSource } from "./testBook";

// Every NPC here is made up.

const read = (...lines: string[]) => {
  const [npc, ...others] = readPaste(lines.join("\n"), BOOK).npcs;
  expect(others).toEqual([]);
  return npc!;
};
const change = (line: string, text: string, label = "") => ({ line, label, text, explained: false, replaced: "", for_good: true });
/** Read, looked over and made, as the page and the server do. */
const made = (text: string, changes: Changes = UNCHANGED) => {
  const npc = read(text);
  const request = requestOf(npc, changes);
  return stockSource({ ...request, ...linesOf(npc, changes, stockSource(request)) });
};

describe("a round trip", () => {
  const PRISTINE = stockSource({
    name: "Pier Rats", npc_kind: "vampire", rating: 4, count: 3,
    specializations: [{ type: "power", name: "Potence" }, { type: "skill", name: "Brawl" }, { type: "skill", name: "Athletics" }],
    numbers: { health: { "Health levels": 7 }, tracks: [{ name: "Tarred coat", boxes: 3 }], members: { 2: "Nettle" }, heals: "1 a round", resists: "2 damage" },
  } as never);
  it.each([
    ["with its own numbers", PRISTINE],
    ["with lines staff changed, added and left out", { ...PRISTINE, changes: [change("damage", "2 (3 exceptional)", "Damage"), change("combat", "Initiative 8. Brawl 15. Dodge 8."), change("powers", ""), change("member:1", "limps"), change("own", "never sleeps", "Habit")] }],
    ["alone, a giant", stockSource({ name: "Big Moll", npc_kind: "werewolf", rating: 5, size: "alpha" })],
    ["with a kind's own pool", stockSource({ name: "Sister Agathe", npc_kind: "hunter_inquisition", rating: 3 })],
    ["of the troupe's own kind", stockSource({ name: "Undertow", npc_kind: "custom", rating: 3, custom_kind: { name: "Tide spirit", nature: "supernatural", resource: { name: "Brine", size: 7, per_turn: 2, regains: "" } } })],
    ["with nothing to spend", stockSource({ name: "Unit 7", npc_kind: "twilight_drone", rating: 5 })],
  ])("gives the same NPC: one %s", (_, source) => {
    const copy = plainBlock(blockOf(source));
    const again = made(copy);
    expect(plainBlock(blockOf(again))).toBe(copy);
    expect(again.stock!.specializations).toEqual(source.stock!.specializations);
    expect(again.changes.map((c) => c.line).sort()).toEqual(source.changes.map((c) => c.line).sort());
  });

  it("keeps staff notes as notes", () => {
    const source = stockSource({ name: "Rusty", npc_kind: "ghoul", rating: 2, notes: "Owes a boon.\nHates dogs." });
    const again = made(plainBlock(blockOf(source), true));
    expect(again.stock!.notes).toBe("Owes a boon.\nHates dogs.");
    expect(again.changes).toEqual([]);
  });
});

describe("a line that isn't Horatio's", () => {
  const npc = read("Rusty (Stock 4 Vampire)", "Health 4", "Brawl 15", "Obfuscate 3", "Dodge 8");
  const source = stockSource(requestOf(npc, UNCHANGED));

  it("is set beside Horatio's, and is the paste's unless staff say", () => {
    expect(npc.specializations).toEqual([{ type: "power", name: "Obfuscate" }]);
    expect(differences(npc, UNCHANGED, source).map((d) => [d.key, d.pasted.text, d.own.text, d.whose])).toEqual([
      ["combat", "Initiative 8. Attacks 8. Brawl 15. Dodge 8.", "Initiative 8. Attacks 8. Dodge 8.", "pasted"],
      ["powers", "Obfuscate 3", "Obfuscate 2", "pasted"],
    ]);
    const lines = linesOf(npc, { ...UNCHANGED, lines: { powers: "horatio" } }, source).lines;
    expect(lines).toEqual([{ line: "combat", label: "", text: "Initiative 8. Attacks 8. Brawl 15. Dodge 8.", explained: false, replaced: "Initiative 8. Attacks 8. Dodge 8." }]);
  });

  it("is Horatio's once staff change what it is worked out from", () => {
    const changes = { ...UNCHANGED, edits: { rating: 3 } };
    expect(differences(npc, changes, stockSource(requestOf(npc, changes))).map((d) => d.whose)).toEqual(["horatio", "horatio"]);
  });

  it("is nothing when the numbers agree", () => {
    const same = read("Rusty (Stock 4 Vampire)", "Brawl 13", "Initiative 8", "Stealth 8");
    expect(differences(same, UNCHANGED, stockSource(requestOf(same, UNCHANGED)))).toEqual([]);
  });
});

describe("what has no place", () => {
  const npc = read("Rusty (Stock 4 Vampire)", "Smells of low tide.", "Claws 13, 2 aggravated damage", "Bite 13, 3 lethal damage");
  const source = stockSource(requestOf(npc, UNCHANGED));

  it("goes to staff notes or its stat block, each on a line of its own", () => {
    expect(requestOf(npc, UNCHANGED).notes).toBe("Smells of low tide.");
    expect(linesOf(npc, UNCHANGED, source).lines.map((l) => [l.line, l.text])).toEqual([["own", "Claws 13, 2 aggravated damage"], ["pasted:1", "Bite 13, 3 lethal damage"]]);
  });

  it("goes where staff put it, or nowhere", () => {
    const changes: Changes = { ...UNCHANGED, places: { 0: "out", 1: "notes" } };
    expect(notesOf(npc, changes, wholeOf(npc, changes))).toBe("Claws 13, 2 aggravated damage");
    expect(linesOf(npc, changes, source).lines.map((l) => l.text)).toEqual(["Bite 13, 3 lethal damage"]);
  });
});

describe("one that updates an NPC the troupe has", () => {
  const here = stockSource({ name: "Rusty", npc_kind: "ghoul", rating: 2, count: 3, specializations: [{ type: "skill", name: "Drive" }], numbers: { willpower: 2, heals: "slowly" } as never }, [change("combat", "Initiative 9."), change("own", "never sleeps")]);
  const same = [{ character_id: "rusty", name: "Rusty", npc_kind_name: "Ghoul", quick: false, archived: false, retired: false, stock: { ...here.stock!, numbers: here.numbers } }] as unknown as SameName[];
  const changes: Changes = { ...UNCHANGED, clash: { update: "rusty" } };

  it("keeps what the paste doesn't say", () => {
    const npc = read("Rusty", "Health 5", "Claws 9, 2 lethal damage");
    expect(requestOf(npc, changes, same)).toMatchObject({
      update: "rusty", npc_kind: "ghoul", rating: 2, count: 3, specializations: [{ type: "skill", name: "Drive" }], numbers: { health: { "Health levels": 5 }, willpower: 2, heals: "slowly" },
    });
    expect(linesOf(npc, changes, here)).toMatchObject({ lines: [{ line: "pasted:1", text: "Claws 9, 2 lethal damage" }], put_back: [] });
  });

  it("puts a changed line back where the paste has Horatio's", () => {
    const npc = read(plainBlock(blockOf({ ...here, changes: [] })));
    expect(linesOf(npc, changes, here)).toEqual({ lines: [], put_back: ["combat"] });
  });
});

it("says what stops one being made", () => {
  const reviewed = (more: Partial<Reviewed> = {}): Reviewed => ({ error: null, source: null, same_name: [], refused: [], broken: [], ...more });
  const npc = read("Rusty (Stock 4 Vampire)", "Health 4");
  const edit = (edits: Changes["edits"]) => ({ ...UNCHANGED, edits });
  expect(problemOf(npc, UNCHANGED, reviewed())).toBeNull();
  expect(problemOf(npc, edit({ name: " " }), reviewed())).toContain("name");
  expect(problemOf(npc, edit({ rating: null }), reviewed())).toContain("rating");
  expect(problemOf(npc, edit({ notes: "x".repeat(10_001) }), reviewed())).toContain("10,000");
  expect(problemOf(npc, UNCHANGED, reviewed({ error: "No." }))).toBe("No.");
  const clash = reviewed({ same_name: [{} as SameName] });
  expect(problemOf(npc, UNCHANGED, clash)).toContain("already");
  expect(problemOf(npc, { ...UNCHANGED, clash: "another" }, clash)).toBeNull();
});
