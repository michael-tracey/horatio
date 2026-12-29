import { describe, expect, it } from "vitest";
import { readPaste } from "./paste";
import { REAL_BOOK } from "./realBook";
import type { ReadNpc } from "./reader";
import { BOOK } from "./testBook";
import { unread } from "./unread";

// Blocks laid out as storytellers do, read against the rules' own names. Every NPC here is made up.

const HOUND = [
  "Marsh Hound (Stock 5 Black Spiral Dancer)",
  "Health: ⬜⬜⬜⬜⬜ Heals 1 normal per round. Resists two damage done.",
  "Rage (Spend up to 3 per round, regens 1 per 5 turns): ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜",
  "",
  "Specializations: Celerity, Brawl.",
  "Brawl :15 1/2 agg. Dodge 7+2.",
];
const TALLOW = [
  "Tallow Jack Stock 4",
  "Health 🟥🟥🟥🟥(Soak 1 if exceptional) Blood (1/round) 🔴🔴🔴🔴🔴🔴🔴🔴🔴🔴",
  "Specializations Potence, Brawl, Dodge (If Exceptional, Fortitude, Auspex)",
  "Initiative 8+5 celerity, Attack 13 +5 Exceptional, 2/4 agg.",
];
const AVEL = [
  "Sister Avel Thorne  (Harbour)",
  "Stock 6 - Lamp Warden",
  "Health 🟥🟥🟥🟥🟥🟥🟥🟥🟥",
  "Willpower ⬜⬜⬜⬜",
  "Faith (3/round) ⛪⛪⛪⛪⛪/⛪⛪⛪⛪⛪",
  "Specializations: Auspex, Investigate (Free Potence, Fortitude)",
  "Pools: 12 unspecialized, 17 specialized.",
];

const read = (...lines: string[]) => {
  const text = lines.join("\n");
  const found = readPaste(text, REAL_BOOK);
  expect(unread(text, found)).toEqual([]);
  return found.npcs;
};
const one = (...lines: string[]) => {
  const npcs = read(...lines);
  expect(npcs).toHaveLength(1);
  return npcs[0]!;
};
const skills = (...names: string[]) => names.map((name) => ({ type: "skill", name }));
const powers = (...names: string[]) => names.map((name) => ({ type: "power", name }));
const kept = (n: ReadNpc) => n.extras.map((e) => e.text);
const said = (n: ReadNpc) => n.lines.map((l) => l.text);

it("has the rules' own names to read against", () => {
  expect(REAL_BOOK.kinds.find((k) => k.key === "demon")!.resource).toMatchObject({ name: "Faith", size: 10, per_turn: 3 });
  expect(REAL_BOOK.kinds.find((k) => k.key === "vampire")!.resource.name).toBe("Blood");
  expect(REAL_BOOK.skills).toContain("Investigation");
  expect(REAL_BOOK.disciplines).toContain("Obeah");
  expect(REAL_BOOK.clans).toContain("Gangrel: Noiad");
  expect(REAL_BOOK.elders).toContain("Obeah: Rayzeel's Grace");
});

describe("two blocks with no blank line between them", () => {
  const [hound, tallow, ...others] = readPaste([...HOUND, ...TALLOW].join("\n"), REAL_BOOK).npcs;

  it("are two, and nothing of either is lost", () => {
    expect([hound?.name, tallow?.name, others.length]).toEqual(["Marsh Hound", "Tallow Jack", 0]);
    expect([hound!.count ?? 1, tallow!.count ?? 1]).toEqual([1, 1]);
    read(...HOUND, ...TALLOW);
  });

  it("have a werewolf by another name, with its Rage, and how it heals and what it resists", () => {
    expect(hound).toMatchObject({
      rating: 5, kind: "werewolf", health: 5, resource: 10, perTurn: 3, heals: "1 normal per round", resists: "two damage done",
      specializations: [...powers("Celerity"), ...skills("Brawl")],
    });
    expect(hound!.tracks ?? []).toEqual([]);
    expect(hound!.guesses.kind).toContain("Black Spiral Dancer");
    expect(kept(hound!)).toEqual(["Black Spiral Dancer", "Brawl :15 1/2 agg. Dodge 7+2."]);
    expect(said(hound!).join()).toContain("regens 1 per 5 turns");
  });

  it("have a remark in brackets after boxes as one, and one in a list kept whole", () => {
    expect(tallow).toMatchObject({ rating: 4, health: 4, resource: 10, perTurn: 1, specializations: [...powers("Potence"), ...skills("Brawl", "Dodge")] });
    expect(tallow!.members).toBeUndefined();
    expect(tallow!.resists).toBe("Soak 1 if exceptional");
    expect(kept(tallow!)).toEqual(["Dodge (If Exceptional, Fortitude, Auspex)", "Initiative 8+5 celerity, Attack 13 +5 Exceptional, 2/4 agg."]);
  });

  it("are two whatever comes first under the second's name", () => {
    const found = read("Finch (Stock 4 Vampire)", "Brawl 13", "Old Grusha - 3 Stock Mortal", "Never sleeps, and owes Tamsin 40 crowns.", "Health 3");
    expect(found.map((n) => [n.name, n.rating, n.kind, n.health])).toEqual([["Finch", 4, "vampire", undefined], ["Old Grusha", 3, "mortal", 3]]);
  });

  it("are two by a second health after other lines, even with no rating to say so", () => {
    const found = read("Finch", "Health 3", "Brawl 9", "Wren", "Health 2", "Stealth 7");
    expect(found.map((n) => [n.name, n.health])).toEqual([["Finch", 3], ["Wren", 2]]);
    expect(found[1]!.guesses.name).toContain("its health starts again");
    // With a blank line in it, and its rating on a line below its name.
    expect(read("Finch", "Health 3", "Brawl 9", "", "Wren", "Stock 2", "", "Health 2").map((n) => [n.name, n.health])).toEqual([["Finch", 3], ["Wren", 2]]);
    // Nothing to call it.
    expect(read("Finch", "Health 3", "Brawl 9", "Health 2").map((n) => n.name)).toEqual(["Finch", ""]);
  });

  it("are one where it is a group's members, or a group says how many", () => {
    expect(one("Guards", "Guard 1: ▢▢", "Guard 2: ▢▢", "Brawl 9").count).toBe(2);
    expect(one("2 x Guards (Stock 2 Mortal)", "Health ▢▢", "Brawl 9", "Health ▢▢").count).toBe(2);
  });
});

describe("boxes drawn with any symbol", () => {
  it("are a row, of what the kind it names spends", () => {
    const n = one(...AVEL);
    expect(n).toMatchObject({ name: "Sister Avel Thorne (Harbour)", rating: 6, kind: "demon", health: 9, willpower: 4, resource: 10, perTurn: 3, specializations: [...powers("Auspex"), ...skills("Investigation")] });
    expect(n.guesses.kind).toContain("Faith");
    expect(n.guesses.specializations).toContain("“Investigate” read as Investigation");
    expect(n.pools).toEqual([{ name: "", total: 12 }, { name: "specialised", total: 17 }]);
    expect(kept(n)).toEqual(["Lamp Warden", "Investigate (Free Potence, Fortitude)"]);
  });

  it.each(["⛪", "👻", "💧", "🔥", "⭐", "⭐\u{fe0f}", "🩸", "❤️", "◆", "★"])("such as %s", (symbol) => {
    expect(one("Rusty (Stock 4 Vampire)", `Health ${symbol.repeat(4)}`, `Blood (2/round): ${symbol.repeat(5)}/${symbol.repeat(3)}`, `Tarred coat ${symbol.repeat(2)}`)).toMatchObject({ health: 4, resource: 8, perTurn: 2, tracks: [{ name: "Tarred coat", boxes: 2 }] });
  });

  it("are one row whatever is ticked, and one health in several colours", () => {
    expect(one("Rusty (Stock 4 Vampire)", "Health ☑☑☐☐", "Blood 10").health).toBe(4);
    expect(one("Rusty (Stock 9 Vampire)", "Health 🟩🟩🟩🟨🟨🟨🟥🟥🟥", "Blood 10").health).toBe(9);
  });

  it("are none at the end of a sentence", () => {
    const n = one("Bram (Stock 2 Mortal)", "Health 2", "Owes the harbourmaster money 💰💰.");
    expect(n.tracks ?? []).toEqual([]);
    expect(kept(n)).toEqual(["Owes the harbourmaster money 💰💰."]);
  });

  it("are read beside numbers on one line", () => {
    expect(one("Rusty (Stock 4 Vampire)", "Health 5, Tarred coat □□□")).toMatchObject({ health: 5, tracks: [{ name: "Tarred coat", boxes: 3 }], extras: [] });
  });
});

describe("what it is and spends", () => {
  it.each([["Rage", "werewolf"], ["Pathos", "wraith"], ["Glamour", "fae"], ["Faith", "demon"], ["Essence", "mage"]])("%s says its kind, ahead of its disciplines", (spends, kind) => {
    for (const row of [`${spends} ⬜⬜⬜⬜⬜⬜`, `${spends} 6`]) {
      const n = one("Grim Oake, Stock 4", "Health 4", row, "Disciplines: Obfuscate, Presence");
      expect(n).toMatchObject({ kind, resource: 6 });
      expect(n.guesses.kind).toContain(spends);
    }
  });

  it("is the kind's own, whatever else it has", () => {
    for (const rows of [["Rage 10 (3/round)", "Blood 5"], ["Blood 5", "Rage 10 (3/round)"], ["Blood ☐☐☐☐☐", "Rage ☐☐☐☐☐☐☐☐☐☐ (3/round)"]])
      expect(one("Old Moss (Stock 3 Werewolf)", "Health 6", ...rows)).toMatchObject({ health: 6, resource: 10, perTurn: 3, tracks: [{ name: "Blood", boxes: 5 }], extras: [] });
    // True Faith is a hunter's, and no demon's Faith.
    expect(one("Osk (Stock 4 Mortal)", "Health 4", "True Faith ☐☐☐☐").tracks).toEqual([{ name: "True Faith", boxes: 4 }]);
  });

  it("says it ahead of a kind Horatio doesn't know, whose words are kept", () => {
    const n = one("Avel (Stock 4 Lamp Warden)", "Health 4", "Faith (3/round) 10");
    expect([n.kind, n.resource, n.perTurn]).toEqual(["demon", 10, 3]);
    expect(kept(n)).toEqual(["Lamp Warden"]);
  });

  it("is what a custom kind spends, with how it comes back", () => {
    for (const row of ["Brine (Spend up to 2 per turn, regains 1 per hour): ⬜⬜⬜⬜⬜⬜⬜", "Brine 7 (2 per turn, regains 1 per hour)"]) {
      const n = one("Undertow (Stock 3 Tide Spirit)", "Health 3", row);
      expect(n).toMatchObject({ kind: "custom", custom: { name: "Tide Spirit", resource: { name: "Brine", size: 7, per_turn: 2, regains: "regains 1 per hour" } }, resource: 7, perTurn: 2 });
      expect(n.tracks ?? []).toEqual([]);
    }
  });

  it.each([["Silver Fang", "werewolf"], ["Bone Gnawers", "werewolf"], ["Verbena", "mage"], ["Redcap", "fae"], ["Spectre", "wraith"]])("a %s is a guess at a %s, with the words kept", (called, kind) => {
    const n = one(`Moss (Stock 3 ${called})`, "Health 3");
    expect(n.kind).toBe(kind);
    expect(n.guesses.kind).toContain(called);
    expect(kept(n)).toEqual([called]);
  });

  it("knows skills by what they do", () => {
    const n = one("Moss (Stock 4 Mortal)", "Skills: Investigate, Computers, Intimidate");
    expect(n.specializations).toEqual(skills("Investigation", "Computer", "Intimidation"));
    for (const word of ["Investigate", "Computers", "Intimidate"]) expect(n.guesses.specializations).toContain(`“${word}” read as`);
  });

  it("keeps elder powers in words, as a Stock NPC has them only by the Elder specialisation", () => {
    const n = one("Moss (Stock 4 Vampire)", "Specialisations: Obeah, Rayzeel's Grace, Potence: Earth Shock");
    expect(n.specializations).toEqual(powers("Obeah"));
    expect(kept(n)).toEqual(["Elder powers: Rayzeel's Grace, Potence: Earth Shock"]);
    expect(n.guesses.specializations).toContain("Elder specialisation");
    // With it, they come with their disciplines.
    const elder = one("Moss (Stock 7 Vampire)", "Specialisations: Elder, Obeah, Potence, Rayzeel's Grace, Earth Shock");
    expect(elder.specializations).toEqual(powers("Elder", "Obeah", "Potence"));
    expect(kept(elder)).toEqual([]);
    expect(elder.guesses.specializations).toContain("Rayzeel's Grace");
  });

  it("matches a name without its small words, and a label without its colon", () => {
    expect(one("Moss (Stock 4 Vampire)", "Disciplines Path Blood, Movement of Mind", "Pools 8, specialised 13")).toMatchObject({ specializations: powers("Thaumaturgy: Path of Blood", "Thaumaturgy: Movement of the Mind"), pools: [{ name: "", total: 8 }, { name: "specialised", total: 13 }] });
  });
});

describe("a sheeted block", () => {
  const CORIN = [
    "Corin Vale",
    "9th generation Noiad Gangrel, Type-A Personality.",
    "Health 🟩🟩🟩🟨🟨🟨🟥🟥🟥",
    "Blood (2/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴/🔴🔴",
    "Attributes Physical 8 (Stamina), Social 5 (Charisma), Mental 6 (Wits),",
    "Skills:  Occult 3, Dodge 2",
    "Disciplines: Protean 3",
    "Rituals: Illuminate Trail of Prey",
  ];
  /** "skills/Brawl 4", "clan/Toreador". */
  const traits = (n: ReadNpc) => n.traits!.map((t) => `${t.category}/${t.name}${t.rating === null ? "" : ` ${t.rating}`}`);

  it("has every part of its sheet, with nothing left over", () => {
    const n = one(...CORIN);
    expect(n).toMatchObject({ name: "Corin Vale", sheeted: true, kind: "vampire", generation: 9, parts: { Healthy: 3, Injured: 3, Incapacitated: 3 }, resource: 12, perTurn: 2, extras: [] });
    expect(traits(n)).toEqual([
      "clan/Gangrel: Noiad", "archetype/Type-A Personality", "focus_physicals/Stamina 1", "attributes/Physical 8", "focus_socials/Charisma 1", "attributes/Social 5", "focus_mentals/Wits 1", "attributes/Mental 6",
      "skills/Occult 3", "skills/Dodge 2", "disciplines/Protean 3", "rituals/Thaumaturgy: Illuminate the Trail of Prey 1", "backgrounds/Generation 2",
    ]);
    expect(n.guesses.health).toBeUndefined();
  });

  it("is known by its clan and its dots, or by labels with no colon", () => {
    expect(one("Corin Vale - Noiad Gangrel", "Brawl 4, Dodge 3, Celerity 2")).toMatchObject({ sheeted: true, extras: [] });
    expect(one("Corin Vale", "Rituals Illuminate Trail of Prey", "Backgrounds Resources 3")).toMatchObject({ sheeted: true, extras: [] });
    // Two generations are one and a remark.
    expect(kept(one("Corin Vale (Gangrel, 9th generation)", "Clan: Toreador, 11th gen", "Physical 8, Social 5, Mental 6"))).toEqual(["11th gen", "Toreador"]);
  });

  it("is read with nothing between its numbers, or their focuses", () => {
    const n = one("Mother Pell, 8th gen Tremere", "Physical 4 Social 7 (Manipulation) Mental 9 (Wits)", "HP 3/4/5 WP 7 Blood 13 (3/turn)");
    expect(n).toMatchObject({ parts: { Healthy: 3, Injured: 4, Incapacitated: 5 }, willpower: 7, resource: 13, perTurn: 3, extras: [] });
    expect(traits(n)).toEqual(expect.arrayContaining(["attributes/Social 7", "focus_socials/Manipulation 1", "attributes/Mental 9", "focus_mentals/Wits 1"]));
  });

  it("has its parts of health by their colours, whatever their sizes", () => {
    for (const row of ["🟩🟩🟩🟩🟩/🟨🟨🟥🟥🟥🟥", "🟩🟩🟩🟩🟩 🟨🟨 🟥🟥🟥🟥", "🟥🟥🟥🟥🟨🟨🟩🟩🟩🟩🟩"]) {
      const n = one("Corin Vale (Gangrel)", "Physical 8, Social 5, Mental 6", `Health ${row}`);
      expect(n.parts).toEqual({ Healthy: 5, Injured: 2, Incapacitated: 4 });
      expect(n.guesses.health).toBeUndefined();
    }
  });

  it.each(["Noiad Gangrel", "Gangrel Noiad", "Gangrel (Noiad)", "Gangrel: Noiad", "Camarilla Noiad Gangrel", "Clan Noiad Gangrel"])("has its bloodline either side of its clan: %s", (clan) => {
    for (const lines of [[`Corin Vale - ${clan}, 9th gen`], ["Corin Vale", `${clan}, 9th generation`], ["Corin Vale", `9th gen ${clan}`]]) {
      const n = one(...lines, "Physical 8, Social 5, Mental 6");
      expect(traits(n)).toEqual(expect.arrayContaining(["clan/Gangrel: Noiad", "backgrounds/Generation 2"]));
      expect(n.extras).toEqual([]);
    }
  });

  it.each([
    ["Attributes Physical 8 (Stamina), Social 5, Mental 6", ["attributes/Physical 8", "focus_physicals/Stamina 1", "attributes/Mental 6"]],
    ["Backgrounds Resources 3, Generation 2", ["backgrounds/Resources 3", "backgrounds/Generation 2"]],
    ["Rituals Illuminate Trail of Prey", ["rituals/Thaumaturgy: Illuminate the Trail of Prey 1"]],
    ["Skills Occult 3, Dodge 2", ["skills/Occult 3", "skills/Dodge 2"]],
    ["Morality Humanity 4", ["paths/Humanity 4"]],
    ["Elder powers Earth Shock", ["elder_disciplines/Potence: Earth Shock 1"]],
  ])("reads a label with no colon: %s", (line, found) => {
    const n = one("Corin Vale (Gangrel)", ...(line.startsWith("Attributes") ? [] : ["Physical 8, Social 5, Mental 6"]), line);
    expect(traits(n)).toEqual(expect.arrayContaining(found));
    expect(n.extras).toEqual([]);
  });

  it("has what is said beside its boxes in its place", () => {
    const n = one("Corin Vale (Gangrel)", "Physical 8, Social 5, Mental 6", "Health 🟩🟩🟩🟨🟨🟨🟥🟥🟥 Heals 1 a round. Resists fire.", "Blood (2/round, regains 1 per night) 🔴🔴🔴🔴🔴 (never drinks)");
    expect(n).toMatchObject({ heals: "1 a round", resists: "fire", resource: 5, perTurn: 2 });
    expect(kept(n)).toEqual(["Blood: regains 1 per night", "never drinks"]);
  });
});

/** Numbers that look random but are the same each time. */
function dice(seed: number) {
  let n = seed;
  const roll = (most: number) => {
    n = (n * 1103515245 + 12345) % 2147483648;
    return Math.floor((n / 2147483648) * most);
  };
  return { roll, pick: <T,>(list: readonly T[]): T => list[roll(list.length)]! };
}

const SHEETED = [
  "9th generation Noiad Gangrel, Type-A Personality.", "Clan: Toreador, 11th gen", "Attributes Physical 8 (Stamina), Social 5 (Charm), Mental 6 (Wits),", "Physical 7, Social 3, Mental 5", "Physical 6 (Dexterity, Stamina) Social 4", "Attributes: 7/5/3",
  "Skills:  Occult 3, Dodge 2, Lore 2 (Harbour, Docks)", "Disciplines: Protean 3 (Gleam), Tidewalk 2", "Rituals: Illuminate Trail of Prey, Tide Ward", "Rituals Illuminate Trail of Prey", "Health 3/3/3, Willpower 6", "Healthy ☐☐☐ Injured ☐☐ Incapacitated ☐☐☐☐ (limps)",
  "Health 🟩🟩🟩🟨🟨🟨🟥🟥🟥 Heals 1 a round. Never tires.", "Backgrounds Resources 3, Allies 2 (Dock union)", "Merits: Lucky, Sea Legs; Flaws: Dark Secret", "Morality Humanity 4", "Elder powers: Earth Shock, Undertow", "Generation 3", "Brawl 4, Dodge 3, Celerity 2",
];
const NAMES = ["Marlow", "Old Wick", "Sister Quoin", "Bram Oake", "Pier Rats × 2", "3 x Wharfies", "Grusha (the elder)"];
const WHATS = [" (Stock 4 Vampire)", " Stock 3", ", Stock 5 ghoul", " (Stock 2 Bone Gnawer)", "\nStock 4 - Lamp Warden", " - 3 Stock Mortal", ""];
const BOXES = ["🟥", "⬜", "⛪", "👻", "☐", "◆", "❤️", "[ ]", "( )"];
const NAMED_ROWS = ["Health", "Health:", "Blood (1/round)", "Blood pool", "Willpower", "Rage (Spend up to 3 per round, regens 1 per 5 turns):", "Faith (3/round)", "Tarred coat", "Brine (2 per turn)", "Kevlar vest:"];
const AFTER = ["", "", " (soak 1 if grappled)", " Heals 2 per scene. Resists fire.", " limps badly", " (4/round)"];
const LINES = [
  "Specialisations: Potence, Brawl, Dodge (If cornered, Fortitude)", "Skills Stelth, Whittling 3, Investigate", "Disciplines: Obfuscate 2, Tidewalk; Celerity", "Brawl 13, Dodge 7+2", "Brawl 4, Dodge 3, Celerity 2", "Skills: Melee 3, Occult 2", "Brawl :15 1/2 agg.",
  "Initiative 8, Attack 13 (17 with a cleaver)", "Pools: 12 unspecialised, 17 specialised", "Health 5, Tarred coat □□□", "Health 6 Blood 10 Willpower 2", "Blood 10 (2 per turn), Willpower 3", "Heals 1 a round, resists silver",
  "Never sleeps, and owes Tamsin 40 crowns.", "Damage 2 (3 exceptional)", "Equipment: lantern 🔦, two knives", "Potence 🔥🔥🔥", "Earth Shock, Brawl", "Faith 7", "Armour 3", "Notes: hates 12 dogs", "Weakness = running water", "Size: Alpha, scaly", "Members: Pip, Tib",
];

it.each([["the rules' own names", REAL_BOOK], ["a few of them", BOOK]])("reads or lists every word and row of whatever is pasted, against %s", (_, book) => {
  for (let seed = 1; seed <= 400; seed++) {
    const { roll, pick } = dice(seed * 7919);
    const block = () => {
      const sheeted = !roll(3);
      const lines = [pick(NAMES) + pick(sheeted ? [" (Gangrel, 9th generation)", " - Noiad Gangrel", "", " (Toreador)"] : WHATS)];
      for (let i = roll(7) + 1; i > 0; i--)
        lines.push(roll(2) ? pick(sheeted ? SHEETED : LINES) : Array.from({ length: roll(3) + 1 }, () => `${pick(NAMED_ROWS)} ${pick(BOXES).repeat(roll(9) + 2)}${pick(AFTER)}`).join(pick([" ", "   ", ", "])));
      if (!roll(4)) lines.splice(roll(lines.length), 0, "");
      return lines.join("\n");
    };
    const text = Array.from({ length: roll(3) + 1 }, block).join(pick(["\n", "\n\n"]));
    expect(unread(text, readPaste(text, book)), `seed ${seed}\n${text}`).toEqual([]);
  }
}, 60_000);
