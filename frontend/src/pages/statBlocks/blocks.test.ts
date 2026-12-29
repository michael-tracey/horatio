// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { EncounterSheetOut, StatBlockSourceOut, TestPool, TurnOut } from "../../api/types";
import { blockOf, encounterOf, said, shownLines } from "./blocks";
import { fives, htmlBlocks, htmlEncounter, plainBlock, plainEncounter } from "./copies";

type Changed = StatBlockSourceOut["changes"][number];

const pool = (key: string, name: string, parts: [string, number][], more: Partial<TestPool> = {}): TestPool => ({
  key, name, group: "Combat", parts: parts.map(([label, value]) => ({ label, value })), total: parts.reduce((sum, [, v]) => sum + v, 0),
  adds_willpower: false, willpower_floor: 0, notes: [], swaps: [], switched: [], variants: [], ...more,
});

const change = (line: string, text: string, more: Partial<Changed> = {}): Changed => ({ line, label: "", text, explained: false, replaced: "", for_good: true, ...more });

type Numbers = StatBlockSourceOut["numbers"];
type Set = { health?: Record<string, number>; willpower?: number; size?: number; perTurn?: number } & Partial<Pick<Numbers, "tracks" | "heals" | "resists" | "members">>;

/** What an NPC has: Horatio's numbers, with those staff set in their place. */
function numbered(health: Record<string, number>, willpower: number, resource: [string, number, number], own: Set = {}): Numbers {
  const n = (book: number, set?: number) => ({ book, own: set ?? null, now: set ?? book });
  return {
    health: Object.entries(health).map(([name, book]) => ({ name, ...n(book, own.health?.[name]) })),
    willpower: n(willpower, own.willpower),
    resource_name: resource[0],
    resource_size: n(resource[1], own.size),
    resource_per_turn: n(resource[2], own.perTurn),
    tracks: own.tracks ?? [],
    heals: own.heals ?? "",
    resists: own.resists ?? "",
    members: own.members ?? {},
  };
}
const ratNumbers = (own?: Set) => numbered({ "Health levels": 4 }, 0, ["Blood", 10, 1], own);
const odileNumbers = (own?: Set) => numbered({ Healthy: 3, Injured: 3, Incapacitated: 3 }, 6, ["Blood", 12, 2], own);

/** A group of two made-up Stock vampires. */
function rats(more: Partial<StatBlockSourceOut> = {}, stock: Record<string, unknown> = {}): StatBlockSourceOut {
  return {
    character_id: "rats",
    name: "Pier Rats",
    npc_kind_name: "Vampire",
    quick: false,
    stock: {
      count: 2,
      rating: 4,
      notes: "Paid by the harbourmaster.",
      item_members: {},
      kind: { name: "Vampire" },
      specializations: [{ type: "power", name: "Potence" }, { type: "skill", name: "Brawl" }, { type: "skill", name: "Dodge" }],
      stats: {
        rating: 4, pool: 8, health: 4, willpower: 0, retests: false, rules: [], pools: [], size: null, attacks: 2, built_in: [],
        skill_pools: [{ name: "Brawl", pool: 13 }, { name: "Dodge", pool: 13 }],
        powers: [{ name: "Potence", dots: 2 }],
        resource: { name: "Blood", size: 10, per_turn: 1, regains: "", sized: null },
      },
      ...stock,
    } as unknown as StatBlockSourceOut["stock"],
    items: [],
    numbers: ratNumbers(),
    sheet: null,
    celerity_rounds: 0,
    generation: null,
    powers: [
      { key: "power:Potence/Prowess", of: "Potence", name: "Prowess", note: "Ignores armour.", page: "p. 150" },
      { key: "power:Potence/Might", of: "Potence", name: "Might", note: "Hits do 2 damage.", page: "p. 150" },
    ],
    changes: [],
    ...more,
  };
}

const trait = (category: string, category_name: string, name: string, rating: number | null, more = {}) => ({
  category, category_name, group: "", name, detail: "", rating, attribute: null, pending_from: null, specializes: null, house: null, ...more,
});

const DAMAGE = { kind: "unarmed", type: "normal" as const, parts: [{ label: "unarmed", value: 1 }], total: 1, exceptional: 1, notes: [], switched: [], reducible: true };

/** A made-up sheeted vampire, fast and good with her fists. */
function odile(more: Partial<StatBlockSourceOut> = {}): StatBlockSourceOut {
  return {
    character_id: "odile",
    name: "Odile Marchetti",
    npc_kind_name: "Vampire",
    quick: false,
    stock: null,
    items: [],
    numbers: odileNumbers(),
    celerity_rounds: 1,
    generation: 11,
    sheet: {
      blood: { most: 12, per_turn: 2, pool: null },
      modifiers: [],
      equipment: [],
      equipped: [],
      traits: [
        trait("clan", "Clan", "Toreador", null),
        trait("attributes", "Attributes", "Physical", 7),
        trait("attributes", "Attributes", "Social", 5),
        trait("attributes", "Attributes", "Mental", 3),
        trait("focus_physicals", "Physical Focus", "Dexterity", null),
        trait("health_levels", "Health Levels", "Healthy", 3),
        trait("health_levels", "Health Levels", "Injured", 3),
        trait("health_levels", "Health Levels", "Incapacitated", 3),
        trait("willpower_sources", "Willpower", "Willpower", 6),
        trait("skills", "Skills", "Brawl", 4),
        trait("skills", "Skills", "Lore", 2),
        trait("lore_specializations", "Lore Specialisations", "Harbour", null, { specializes: { category: "skills", name: "Lore" } }),
        trait("disciplines", "Disciplines", "Celerity", 2),
        trait("techniques", "Techniques", "Relentless Pursuit", null),
        trait("merits", "Merits", "Ambidextrous", 2),
        trait("paths", "Path", "Humanity", 4),
      ],
      pools: [
        pool("initiative", "Initiative", [["Physical", 7]], { switched: [{ switch: "Celerity", label: "Celerity powers", value: 2, attribute: null, most: null, others: [], needs: null }] }),
        pool("dodge", "Dodge", [["Physical", 7], ["Dodge", 2]]),
        pool("attack:Brawl", "Unarmed attack", [["Physical", 7], ["Brawl", 4]], { damage: DAMAGE }),
        pool("attack:Melee", "Melee attack", [["Physical", 7]], { damage: { ...DAMAGE, type: "aggravated" } }),
        pool("defense:Mental", "Mental defence", [["Mental", 3]], { group: "Defence", adds_willpower: true }),
      ],
    } as unknown as StatBlockSourceOut["sheet"],
    powers: [
      { key: "power:Celerity/Alacrity", of: "Celerity", name: "Alacrity", note: "Faster.", page: "p. 122" },
      { key: "power:Celerity/Swiftness", of: "Celerity", name: "Swiftness", note: "Quicker.", page: "p. 122" },
      { key: "power:Relentless Pursuit", of: "", name: "Relentless Pursuit", note: "Runs them down.", page: "231" },
    ],
    changes: [],
    ...more,
  };
}

describe("a stat block", () => {
  it("sets out a group of Stock NPCs, a row of boxes to each member, one line under another", () => {
    expect(plainBlock(blockOf(rats()))).toBe(
      [
        "Pier Rats × 2 (Stock 4 Vampire)",
        "Member 1   Health 🟥🟥🟥🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴",
        "Member 2   Health 🟥🟥🟥🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴",
        "Specialisations: Potence, Brawl, Dodge",
        "Powers: Potence 2",
        "Pools: 8, specialised 13",
        "Initiative 8. Brawl 13. Dodge 13.",
      ].join("\n"),
    );
  });

  it("sets out a Quick NPC with nothing it specialises in, and no damage Horatio can't work out", () => {
    const stock = rats({ name: "Bouncer", npc_kind_name: "Mortal", quick: true, powers: [] }, { count: 1, rating: 2, notes: "", specializations: [] });
    const stats = { ...stock.stock!.stats, rating: 2, pool: 4, skill_pools: [], powers: [], health: 2, resource: { ...stock.stock!.stats.resource, size: 5, per_turn: 0 } };
    expect(plainBlock(blockOf({ ...stock, numbers: numbered({ "Health levels": 2 }, 0, ["Blood", 5, 0]), stock: { ...stock.stock!, stats } }))).toBe(
      ["Bouncer (Stock 2 Mortal)", "Health 🟥🟥   Blood 🔴🔴🔴🔴🔴", "Pools: 4", "Initiative 4. Attacks 4. Dodge 4."].join("\n"),
    );
  });

  it("sets out a sheeted NPC, its health in three parts and its attacks with their damage", () => {
    expect(plainBlock(blockOf(odile()))).toBe(
      [
        "Odile Marchetti (Toreador, 11th generation)",
        "Health   Healthy 🟩🟩🟩   Injured 🟨🟨🟨   Incapacitated 🟥🟥🟥",
        "Blood (2/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴/🔴🔴   Willpower 🔵🔵🔵🔵🔵/🔵",
        "Attributes: Physical 7 (Dexterity), Social 5, Mental 3",
        "Skills: Brawl 4, Lore 2 (Harbour)",
        "Disciplines: Celerity 2 (Alacrity, Swiftness)",
        "Techniques: Relentless Pursuit",
        "Merits: Ambidextrous",
        "Morality: Humanity 4",
        "Initiative 7 (9 with Celerity). Dodge 9.",
        "Brawl: 11, 1 damage (2 exceptional)",
        "Defences: Mental 9, at full Willpower",
      ].join("\n"),
    );
  });

  it("says whether damage is aggravated", () => {
    const source = odile();
    const melee = source.sheet!.pools.find((p) => p.key === "attack:Melee")!;
    melee.parts.push({ label: "Melee", value: 3 });
    melee.total = 10;
    expect(plainBlock(blockOf(source))).toContain("Melee: 10, 1 aggravated damage (2 exceptional)");
  });

  it("leaves staff's notes out unless they are asked for", () => {
    const block = blockOf(rats());
    expect(plainBlock(block)).not.toContain("harbourmaster");
    expect(plainBlock(block, true)).toContain("Staff notes: Paid by the harbourmaster.");
    expect(htmlBlocks([block])).not.toContain("harbourmaster");
  });

  it("shows staff's words for a line with the boxes kept, and says whether they are for good", () => {
    const horatio = said(blockOf(rats()).lines.find((l) => l.key === "member:1")!.own);
    const block = blockOf(rats({ changes: [change("member:1", "limps", { replaced: horatio }), change("damage", "2 (3 exceptional)", { label: "Damage", for_good: false })] }));
    const text = plainBlock(block);
    expect(text).toContain("Member 1   Health 🟥🟥🟥🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴   limps");
    expect(text).toContain("Damage: 2 (3 exceptional)");
    expect(block.lines.find((l) => l.key === "member:1")!.changed).toEqual({ forGood: true, since: false });
    expect(block.lines.find((l) => l.key === "damage")!.changed).toEqual({ forGood: false, since: false });
  });

  it("has the numbers staff set on a group, each member by its name with its own extra tracks", () => {
    const own = ratNumbers({
      health: { "Health levels": 6 }, willpower: 2, size: 5, perTurn: 3, members: { 2: "Nettle" },
      tracks: [{ id: "a", name: "Tarred coat", boxes: 3 }], heals: "1 normal a round", resists: "ignores 2 damage",
    });
    const knife = { id: "k", name: "Gutting knife", kind: "melee", qualities: [], modifiers: [], facts: {} } as unknown as StatBlockSourceOut["items"][number];
    const boxes = "Health 🟥🟥🟥🟥🟥/🟥   Blood (3/round) 🔴🔴🔴🔴🔴   Willpower 🔵🔵   Tarred coat ⬜⬜⬜";
    const text = plainBlock(blockOf(rats({ numbers: own, items: [knife] }, { item_members: { k: 2 } })));
    expect(text.split("\n").slice(0, 6)).toEqual([
      "Pier Rats × 2 (Stock 4 Vampire)",
      `Member 1   ${boxes}`,
      `Nettle   ${boxes}`,
      "Heals: 1 normal a round",
      "Resists: ignores 2 damage",
      "Specialisations: Potence, Brawl, Dodge",
    ]);
    expect(text).toMatch(/^Carries: Gutting knife.*, Nettle$/m);
  });

  it("names a member only as its own numbers do, whatever a changed line called it", () => {
    const block = blockOf(rats({ numbers: ratNumbers({ members: { 1: "Nettle" } }), changes: [change("member:1", "limps", { label: "Rusty" })] }));
    expect(plainBlock(block)).toContain("Nettle   Health");
    expect(plainBlock(block)).not.toContain("Rusty");
  });

  it("has the numbers staff set on a sheeted NPC, and its defences with that Willpower", () => {
    const own = odileNumbers({ health: { Healthy: 1, Injured: 0 }, willpower: 8, size: 4, tracks: [{ id: "h", name: "Hound's health", boxes: 6 }], resists: "fire" });
    const text = plainBlock(blockOf(odile({ numbers: own })));
    expect(text).toContain(
      [
        "Health   Healthy 🟩   Incapacitated 🟥🟥🟥",
        "Blood (2/round) 🔴🔴🔴🔴   Willpower 🔵🔵🔵🔵🔵/🔵🔵🔵   Hound's health ⬜⬜⬜⬜⬜/⬜",
        "Resists: fire",
        "Attributes: ",
      ].join("\n"),
    );
    expect(text).toContain("Defences: Mental 11, at full Willpower");
  });

  it("gives a sheeted NPC's resource its own name, and none to one with nothing to spend", () => {
    expect(plainBlock(blockOf(odile({ numbers: numbered({ Healthy: 3 }, 6, ["Rage", 10, 3]) })))).toContain("\nRage (3/round) 🔴");
    expect(plainBlock(blockOf(odile({ numbers: numbered({ Healthy: 3 }, 6, ["", 0, 0]) })))).toContain("\nWillpower 🔵");
  });

  it("breaks a very long row of boxes in the formatted copy, and keeps it on one line in the plain one", () => {
    const block = blockOf(rats({ numbers: ratNumbers({ tracks: [{ id: "a", name: "Hull", boxes: 100 }] }) }));
    expect(htmlBlocks([block])).toContain(`${"☐☐☐☐☐/".repeat(8)}<br>${"☐☐☐☐☐/".repeat(8)}<br>${"☐☐☐☐☐/".repeat(3)}☐☐☐☐☐</span>`);
    expect(plainBlock(block)).toContain(`Hull ${"⬜⬜⬜⬜⬜/".repeat(19)}⬜⬜⬜⬜⬜\n`);
  });

  it("escapes an extra track's name and the notes beside health in the formatted copy", () => {
    const own = ratNumbers({ tracks: [{ id: "a", name: "<i>Hide", boxes: 1 }], heals: "<b>fast" });
    const formatted = htmlBlocks([blockOf(rats({ numbers: own }))]);
    expect(formatted).toContain("&lt;i&gt;Hide");
    expect(formatted).toContain("&lt;b&gt;fast");
  });

  it("says when Horatio's line has changed since staff's words replaced it", () => {
    const changes = [change("pools", "8, but 15 with a cleaver", { label: "Pools", replaced: "Pools · 6, specialised 11" })];
    const line = blockOf(rats({ changes })).lines.find((l) => l.key === "pools")!;
    expect(line.changed!.since).toBe(true);
    expect(said(line.own)).toBe("Pools · 8, specialised 13");
  });

  it("keeps staff's words for a line Horatio no longer has, and leaves out one made blank", () => {
    const block = blockOf(rats({ changes: [change("attack:Firearms", "9 with the harpoon", { label: "Harpoon", replaced: "Firearms · 7" }), change("powers", "", { replaced: "Powers · Potence 2" })] }));
    expect(plainBlock(block)).toContain("Harpoon: 9 with the harpoon");
    expect(block.lines.find((l) => l.key === "attack:Firearms")!.changed!.since).toBe(true);
    expect(plainBlock(block)).not.toContain("Powers:");
  });

  it("names powers only, until one is explained or noted", () => {
    expect(shownLines(blockOf(odile())).some((l) => l.key.startsWith("power:"))).toBe(false);
    const text = plainBlock(
      blockOf(
        odile({
          changes: [
            change("power:Celerity/Alacrity", "Opens with it.", { explained: true, replaced: "Faster. (p. 122)" }),
            change("power:Relentless Pursuit", "Only on the pier."),
          ],
        }),
      ),
    );
    expect(text).toContain("Alacrity: Faster. (p. 122) Opens with it.");
    expect(text).toContain("Relentless Pursuit: Only on the pier.");
    expect(text).not.toContain("Runs them down");
  });
});

describe("an encounter sheet", () => {
  const turn = (id: string, name: string, more: Partial<TurnOut> = {}): TurnOut => ({
    character_id: id, name, kind: "npc", stock: false, pools: [], modifiers: [], equipped: [], attributes: {}, focused: [], celerity_rounds: 0, ...more,
  });
  const sheet = (more: Partial<EncounterSheetOut> = {}): EncounterSheetOut => ({
    scene_id: "s",
    scene_name: "Pier Nine",
    tactics: "Hit the lights,\nthen the exits.",
    turns: [
      turn("rats", "Pier Rats", { stock: true }),
      turn("agnes", "Agnes", {
        kind: "pc",
        pools: [pool("initiative", "Initiative", [["Mental", 8]]), pool("dodge", "Dodge", [["Physical", 5]]), pool("attack:Firearms", "Firearms attack", [["Physical", 9]])],
        attributes: { Physical: 5, Social: 2, Mental: 8 },
        focused: ["Mental"],
      }),
      turn("odile", "Odile Marchetti", { pools: odile().sheet!.pools, attributes: { Physical: 7, Social: 5, Mental: 3 }, focused: ["Physical"], celerity_rounds: 1 }),
    ],
    blocks: [rats(), odile()],
    ...more,
  });

  it("puts everyone in turn order, a tie with a Stock NPC going to a focus, and a block for each NPC", () => {
    const text = plainEncounter(encounterOf(sheet()));
    expect(text.split("\n\n").slice(0, 3)).toEqual([
      "Pier Nine",
      "Tactics\nHit the lights,\nthen the exits.",
      [
        "Turn order",
        "1. Agnes: Initiative 8. Firearms 9. Dodge 5",
        "2. Pier Rats × 2: Initiative 8. Brawl 13. Dodge 13",
        "3. Odile Marchetti: Initiative 7 (9 with Celerity, 1 Celerity round). Brawl 11. Dodge 9",
      ].join("\n"),
    ]);
    expect(text.split("\n\n").slice(3).map((b) => b.split("\n")[0])).toEqual(["Pier Rats × 2 (Stock 4 Vampire)", "Odile Marchetti (Toreador, 11th generation)"]);
  });

  it("has staff's words for an NPC's turn, and none to change for a player's character", () => {
    const shown = encounterOf(sheet({ blocks: [rats({ changes: [change("turn", "Rush the nearest", { for_good: false })] }), odile()] }));
    expect(shown.turns.map((t) => [t.name, t.npc, t.line.text])).toEqual([
      ["Agnes", false, "Firearms 9. Dodge 5"],
      ["Pier Rats × 2", true, "Rush the nearest"],
      ["Odile Marchetti", true, "Brawl 11. Dodge 9"],
    ]);
    // Said once: it is not a line of the block as well.
    expect(plainBlock(shown.blocks[0]!)).not.toContain("Rush");
  });

  it("copies the same lines formatted as plain, and staff's text as text", () => {
    const nasty = '<img src=x onerror="alert(1)"> & co';
    const shown = encounterOf(sheet({ tactics: nasty, blocks: [rats({ name: nasty, changes: [change("own", nasty, { label: "<b>Note" })] }), odile()] }));
    const formatted = htmlEncounter(shown);
    expect(formatted).not.toContain("<img");
    expect(formatted).not.toContain("<b>Note");
    const page = new DOMParser().parseFromString(formatted, "text/html");
    expect(page.querySelector("img")).toBeNull();
    const words = (text: string) => text.replace(/\s+/g, " ").trim();
    const cells = [...page.querySelectorAll("table")].slice(1);
    expect(cells).toHaveLength(2);
    // Line for line, with the boxes drawn another way.
    const boxes = (text: string) => words(text.replace(/🟥|🟩|🟨|🔴|🔵|⬜/gu, "☐"));
    shown.blocks.forEach((b, i) => expect([...cells[i]!.querySelectorAll("p")].map((p) => words(p.textContent!))).toEqual(plainBlock(b).split("\n").map(boxes)));
    // Labelled, not told apart by colour alone.
    expect(words(page.body.textContent!)).toContain("Healthy ☐☐☐ Injured ☐☐☐ Incapacitated ☐☐☐");
  });
});

it("counts boxes in fives", () => {
  expect([fives(0), fives(4), fives(5), fives(12)]).toEqual([[], [4], [5], [5, 5, 2]]);
});
