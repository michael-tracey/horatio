import { describe, expect, it } from "vitest";
import { blockOf } from "../statBlocks/blocks";
import { plainBlock } from "../statBlocks/copies";
import { differences, linesOf, notesOf, problemOf, requestOf, UNCHANGED, wholeOf, type Changes, type Reviewed } from "./drafts";
import { readPaste } from "./paste";
import { BOOK, NAMED, sheetSource } from "./testBook";

// Sheeted NPCs' blocks (#1693). Every NPC here is made up.

const read = (...lines: string[]) => readPaste(lines.join("\n"), BOOK);
const one = (...lines: string[]) => {
  const found = read(...lines);
  expect(found.npcs.map((n) => n.name)).toHaveLength(1);
  return found.npcs[0]!;
};
type Npc = ReturnType<typeof one>;
/** "skills/Brawl 4", "lore_specializations/Custom: Harbour 1", "clan/Toreador". */
const traits = (npc: Npc) => npc.traits!.map((t) => `${t.category}/${t.name}${t.detail && `: ${t.detail}`}${t.rating === null ? "" : ` ${t.rating}`}`);
const t = (category: string, name: string, rating: number | null = null, detail = "") => ({ category, name, detail, rating });
const change = (line: string, text: string, label = "") => ({ line, label, text, explained: false, replaced: "" });

const ODILE = {
  name: "Odile Marchetti", npc_kind: "vampire",
  traits: [
    t("clan", "Toreador"), t("attributes", "Physical", 7), t("focus_physicals", "Dexterity", 1), t("attributes", "Social", 5), t("attributes", "Mental", 3),
    t("skills", "Brawl", 4), t("skills", "Crafts", 2, "Boats"), t("skills", "Lore", 2), t("lore_specializations", "Custom", 1, "Harbour"), t("lore_specializations", "Camarilla", 1),
    t("disciplines", "Celerity", 2), t("disciplines", "Thaumaturgy: Path of Blood", 1), t("techniques", "Quick Hands, Quick Work", 1), t("paths", "Humanity", 4),
    t("backgrounds", "Contacts", 2), t("contacts_specializations", "Police", 1), t("backgrounds", "Retainers", 3, "Old Sal, the boatman"), t("backgrounds", "Generation", 3),
    t("merits", "Ambidextrous", 2), t("flaws", "Addiction (Sedatives)", 1),
  ],
};
const sorted = (list: { category: string; name: string }[]) => [...list].sort((a, b) => `${a.category}/${a.name}`.localeCompare(`${b.category}/${b.name}`));

describe("a round trip", () => {
  const made = (text: string, changes: Changes = UNCHANGED) => {
    const npc = one(text);
    const request = requestOf(npc, changes);
    return { npc, request, source: sheetSource({ ...request, ...linesOf(npc, changes, sheetSource(request), NAMED) }) };
  };
  it.each([
    ["as Horatio has it", sheetSource(ODILE as never)],
    ["with its own numbers", sheetSource({ ...ODILE, numbers: { health: { Healthy: 5, Injured: 0 }, willpower: 8, resource_size: 14, resource_per_turn: 3, tracks: [{ name: "Tarred coat", boxes: 3 }], heals: "1 a round", resists: "2 damage" } } as never)],
    ["with lines staff changed, added and left out", sheetSource({ ...ODILE, lines: [change("attack:Brawl", "15, 2 damage", "Brawl"), change("combat", "Initiative 9. Dodge 9."), change("defences", "", "Defences"), change("own", "never sleeps", "Habit")] } as never)],
    ["of a clan with another name", sheetSource({ ...ODILE, name: "Samira", traits: [t("clan", "Assamite"), t("attributes", "Physical", 4), t("rituals", "Thaumaturgy: Kiss of the Asp (Assamite)", 1), t("backgrounds", "Generation", 1)] } as never)],
    ["that is a ghoul", sheetSource({ name: "Bram", npc_kind: "ghoul", traits: [t("clan", "Brujah"), t("attributes", "Physical", 3), t("disciplines", "Potence", 1)] } as never)],
    ["with nothing but attributes", sheetSource({ name: "Bram", npc_kind: "werewolf", traits: [t("attributes", "Physical", 3)] } as never)],
  ])("gives the same NPC: one %s", (_, source) => {
    const copy = plainBlock(blockOf(source, NAMED));
    const again = made(copy);
    expect(plainBlock(blockOf(again.source, NAMED))).toBe(copy);
    const was = source.sheet!.traits.map(({ category, name, detail, rating }) => ({ category, name, detail, rating }));
    // Copy doesn't say what a merit or flaw is rated.
    const unrated = (list: typeof was) => sorted(list).map((x) => (["merits", "flaws", "rituals"].includes(x.category) ? { ...x, rating: 0 } : x));
    expect(unrated(again.request.traits as typeof was)).toEqual(unrated(was));
    expect(again.source.changes.map((c) => c.line).sort()).toEqual(source.changes.map((c) => c.line).sort());
  });

  it("keeps staff notes, as a line only staff see", () => {
    const source = sheetSource({ ...ODILE, lines: [change("notes", "Owes a boon. Hates dogs.", "Staff notes")] } as never);
    const copy = plainBlock(blockOf(source, NAMED), true);
    expect(copy).toContain("Staff notes: Owes a boon.");
    expect(plainBlock(blockOf(source, NAMED))).not.toContain("boon");
    const { source: again } = made(copy);
    expect(plainBlock(blockOf(again, NAMED), true)).toBe(copy);
  });
});

describe("a block typed by hand", () => {
  it("is read into its sheet, whatever order it is in", () => {
    const n = one(
      "**Odile Marchetti** - Toreador, Camarilla, 11th gen",
      "Physical 7 (Dex), Social 5 (Manipulation), Mental 3",
      "Health 3/3/3, Willpower 6, Blood 11 (1/round)",
      "Brawl 4, Dodge 3, Celerity 2",
      "Humanity 4",
    );
    expect(n).toMatchObject({ sheeted: true, copied: false, name: "Odile Marchetti", kind: "vampire", generation: 11, parts: { Healthy: 3, Injured: 3, Incapacitated: 3 }, willpower: 6, resource: 11, perTurn: 1, extras: [] });
    expect(traits(n)).toEqual([
      "clan/Toreador", "sect/Camarilla", "focus_physicals/Dexterity 1", "attributes/Physical 7", "focus_socials/Manipulation 1", "attributes/Social 5", "attributes/Mental 3",
      "skills/Brawl 4", "skills/Dodge 3", "disciplines/Celerity 2", "paths/Humanity 4", "backgrounds/Generation 1",
    ]);
  });

  it("is read from headings, short forms and slips, which are shown as guesses", () => {
    const n = one(
      "Name: Bram Oake", "Clan: Brujah", "Attributes: Physical: 5, Social: 2, Mental: 3",
      "Skills: Brwal 3; Ath 2; Lore 2 (Harbour, Camarilla); Crafts: Boats 2", "Disciplines: Potence ••, Celerity (1)", "Backgrounds: Contacts 2 (Police)", "Merits: Ambidextrous", "Flaws: Addiction (Sedatives)",
    );
    expect(traits(n)).toEqual([
      "clan/Brujah", "attributes/Physical 5", "attributes/Social 2", "attributes/Mental 3", "skills/Brawl 3", "skills/Athletics 2",
      "lore_specializations/Custom: Harbour 1", "lore_specializations/Camarilla 1", "skills/Lore 2", "skills/Crafts: Boats 2",
      "disciplines/Potence 2", "disciplines/Celerity 1", "contacts_specializations/Police 1", "backgrounds/Contacts 2", "merits/Ambidextrous 2", "flaws/Addiction (Sedatives) 1",
    ]);
    expect(n.guesses.traits).toContain("“Brwal 3” read as Brawl");
    expect(n.extras).toEqual([]);
  });

  it("is read with nothing between its numbers, slashes for commas, and headings on lines of their own", () => {
    const n = one("Quill, Nosferatu elder, 7th generation", "Attributes 9/1/6", "Healthy 5 Injured 4 Incapacitated 3", "Skills", "Stealth 5 / Lore: Harbour 2", "Initiative 9, Dodge 6");
    expect(n).toMatchObject({ name: "Quill", generation: 7, parts: { Healthy: 5, Injured: 4, Incapacitated: 3 } });
    expect(traits(n)).toEqual(["clan/Nosferatu", "attributes/Physical 9", "attributes/Social 1", "attributes/Mental 6", "skills/Stealth 5", "lore_specializations/Custom: Harbour 1", "skills/Lore 2", "backgrounds/Generation 4"]);
    // What it rolls isn't its dots.
    expect(n.extras.map((e) => e.text)).toEqual(["elder", "Initiative 9, Dodge 6"]);
    expect(n.guesses.traits).toContain("“Attributes 9/1/6” read as Physical 9, Social 1, Mental 6");
  });

  it("reads numbers and boxes on one line", () => {
    expect(one("Ives (Gangrel)", "Physical 4, Social 2, Mental 2", "Health 5/3/3, Willpower 8, Tarred coat □□□")).toMatchObject({ parts: { Healthy: 5, Injured: 3, Incapacitated: 3 }, willpower: 8, tracks: [{ name: "Tarred coat", boxes: 3 }], extras: [] });
  });

  it("keeps a second focus of one attribute as a note, as a sheet has one", () => {
    const n = one("Ives (Gangrel)", "Physical 4 (Dexterity, Stamina), Social 2, Mental 2");
    expect(traits(n)).toContain("focus_physicals/Dexterity 1");
    expect(n.extras.map((e) => e.text)).toEqual(["Physical: Stamina focus"]);
  });

  it("takes a generation that isn't in dots as the background and flaw that give it", () => {
    expect(traits(one("Ives (Gangrel, 12th generation)", "Physical 4, Social 2, Mental 2"))).toEqual(expect.arrayContaining(["backgrounds/Generation 1", "flaws/Lesser Generation 1 2"]));
    expect(traits(one("Ives (Gangrel, 8th generation)", "Physical 4, Social 2, Mental 2", "Generation 3")).filter((x) => x.includes("Generation"))).toEqual(["backgrounds/Generation 3"]);
  });

  it("takes health given as one number as shared out, and says so", () => {
    const n = one("Ives", "Physical 4, Social 2, Mental 2", "Health 10");
    expect(n.parts).toEqual({ Healthy: 4, Injured: 3, Incapacitated: 3 });
    expect(n.guesses.health).toContain("10 levels in all");
  });

  it("drops nothing it can't place", () => {
    const n = one("Ives (Gangrel)", "Physical 4, Social 2, Mental 2", "Skills: Brawl 3, Whittling 2", "Keeps a tame heron, and talks to it.", "Brawl 15, 2 damage");
    const kept = n.extras.map((e) => e.text).join("\n");
    for (const said of ["Whittling 2", "tame heron", "Brawl 15, 2 damage"]) expect(kept).toContain(said);
    expect(traits(n)).toContain("skills/Brawl 3");
  });

  it("is read beside Stock NPCs in one paste", () => {
    const found = read("Pier Rats × 2 (Stock 4 Vampire)", "Health 4", "", "Ives (Gangrel)", "Physical 4, Social 2, Mental 2", "Brawl 3", "", "Bouncer (Stock 2 Mortal)", "Health 2");
    expect(found.npcs.map((n) => [n.name, n.sheeted])).toEqual([["Pier Rats", false], ["Ives", true], ["Bouncer", false]]);
  });
});

describe("what is made of it", () => {
  const npc = one("Ives (Gangrel)", "Physical 4, Social 2, Mental 2", "Celerity 2 (Alacrity, Swiftness)", "Keeps a tame heron.");
  const source = sheetSource(requestOf(npc, UNCHANGED));
  const review = { error: null, source, same_name: [], refused: [], broken: [] } as unknown as Reviewed;

  it("is a sheeted NPC, whose unplaced text is a line of staff notes", () => {
    expect(requestOf(npc, UNCHANGED)).toMatchObject({ npc_kind: "vampire", count: 1, notes: "", update: null });
    const { lines } = linesOf(npc, UNCHANGED, source);
    expect(lines).toEqual([{ line: "notes", label: "Staff notes", text: "Keeps a tame heron.", explained: false, replaced: "" }]);
  });

  it("doesn't list the powers its dots give it, but does any others", () => {
    expect(notesOf(npc, UNCHANGED, wholeOf(npc, UNCHANGED), blockOf(source))).toBe("Keeps a tame heron.");
    const other = one("Ives (Gangrel)", "Physical 4, Social 2, Mental 2", "Celerity 2 (Alacrity, Tidewalk)");
    const block = blockOf(sheetSource(requestOf(other, UNCHANGED)));
    expect(notesOf(other, UNCHANGED, wholeOf(other, UNCHANGED), block)).toContain("Tidewalk");
  });

  it("isn't made while it has a trait it can't have", () => {
    expect(problemOf(npc, UNCHANGED, review)).toBeNull();
    expect(problemOf(npc, UNCHANGED, { ...review, refused: [{ index: 0, message: "No." }] })).toContain("Take off");
  });

  it("follows staff's changes where they and the paste's lines disagree", () => {
    const copy = one(plainBlock(blockOf(sheetSource(ODILE as never), NAMED)));
    const changes = { ...UNCHANGED, edits: { traits: copy.traits!.map((x) => (x.name === "Brawl" ? { ...x, rating: 5 } : x)) } };
    const differing = differences(copy, changes, sheetSource(requestOf(copy, changes)), NAMED);
    expect(differing.map((d) => [d.key, d.whose])).toEqual(expect.arrayContaining([["traits:skills", "horatio"], ["attack:Brawl", "horatio"]]));
  });
});
