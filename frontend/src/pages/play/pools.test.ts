import { describe, expect, it } from "vitest";
import type { PoolModifier, TestPool } from "../../api/types";
import { appliesTo, attackGlance, breakdown, damageShort, damageText, damageTotal, describe as describeModifier, defenceGlance, describePools, fightFirst, grouped, qualityText, showing, switchedDamage, topAttacks, total, trackersOf, variantNow, variantsOn, variantText, withAttribute } from "./pools";

const pool = (over: Partial<TestPool>): TestPool => ({
  key: "dodge",
  name: "Dodge",
  group: "Combat",
  parts: [
    { label: "Physical", value: 6 },
    { label: "Dodge", value: 3 },
  ],
  total: 9,
  versus: null,
  adds_willpower: false,
  willpower_floor: 0,
  variants: [],
  notes: [],
  switched: [],
  swaps: [],
  ...over,
});

describe("pools", () => {
  it("adds current Willpower to defence pools only", () => {
    const mental = pool({ key: "defense:Mental", parts: [{ label: "Mental", value: 4 }], total: 4, adds_willpower: true });
    expect(total(mental, 5)).toBe(9);
    expect(breakdown(mental, 5)).toBe("Mental 4 + Willpower 5");
    expect(total(pool({}), 5)).toBe(9);
  });

  it("never counts Willpower below a floor", () => {
    const social = pool({ parts: [{ label: "Social", value: 3 }], total: 3, adds_willpower: true, willpower_floor: 3 });
    expect(total(social, 1)).toBe(6);
  });

  it("shows penalties as subtractions", () => {
    const initiative = pool({
      parts: [
        { label: "Physical", value: 6 },
        { label: "Slow Reactions", value: -5 },
      ],
      total: 1,
    });
    expect(breakdown(initiative, 0)).toBe("Physical 6 − Slow Reactions 5");
  });

  it("shows a power's own test only while its switch is on", () => {
    const assault = pool({ key: "power:Psychic Assault", name: "Psychic Assault", switch: "Psychic Assault" });
    const brawl = pool({ key: "attack:Brawl", name: "Unarmed attack" });
    expect(showing([brawl, assault], []).map((p) => p.key)).toEqual(["attack:Brawl"]);
    expect(showing([brawl, assault], ["Psychic Assault"]).map((p) => p.key)).toEqual(["attack:Brawl", "power:Psychic Assault"]);
  });

  it("keeps the groups in order", () => {
    const found = grouped([pool({ key: "a" }), pool({ key: "b", group: "Defence" }), pool({ key: "c" })]);
    expect(found.map(([g, ps]) => [g, ps.map((p) => p.key)])).toEqual([
      ["Combat", ["a", "c"]],
      ["Defence", ["b"]],
    ]);
  });
});

describe("pool modifiers", () => {
  const social = pool({ key: "defense:Social", name: "Resisting Social powers", group: "Defence", parts: [{ label: "Social", value: 4 }], total: 4, adds_willpower: true });
  const brawl = pool({ key: "attack:Brawl", name: "Unarmed attack", parts: [{ label: "Physical", value: 6 }, { label: "Brawl", value: 2 }], total: 8 });
  const mod = (over: Partial<PoolModifier>): PoolModifier => ({ id: "m", label: "Fame", amount: 2, pools: "Social", when: "", on: true, ...over });

  it("adds a modifier that is on to each pool it applies to, and names it in the breakdown", () => {
    expect(total(social, 3, [mod({})])).toBe(9);
    expect(breakdown(social, 3, [mod({})])).toBe("Social 4 + Willpower 3 + Fame 2");
    expect(total(brawl, 3, [mod({})])).toBe(8);
  });

  it("leaves a modifier that is off out of both", () => {
    expect(total(social, 3, [mod({ on: false })])).toBe(7);
    expect(breakdown(social, 3, [mod({ on: false })])).toBe("Social 4 + Willpower 3");
  });

  it("subtracts a penalty", () => {
    expect(breakdown(brawl, 0, [mod({ label: "Lame", amount: -2, pools: "Physical" })])).toBe("Physical 6 + Brawl 2 − Lame 2");
    expect(total(brawl, 0, [mod({ amount: -2, pools: "Physical" })])).toBe(6);
  });

  it("applies to one pool, a group or all", () => {
    expect(appliesTo(mod({ pools: "attack" }), brawl)).toBe(true);
    expect(appliesTo(mod({ pools: "attack" }), social)).toBe(false);
    expect(appliesTo(mod({ pools: "defense" }), social)).toBe(true);
    expect(appliesTo(mod({ pools: "pool:attack:Brawl" }), brawl)).toBe(true);
    expect(appliesTo(mod({ pools: "pool:dodge" }), brawl)).toBe(false);
    expect(appliesTo(mod({ pools: "all" }), brawl)).toBe(true);
    expect(describeModifier(mod({ when: "against mortals" }), [])).toBe("+2 Social pools, against mortals");
    expect(describePools("pool:attack:Brawl", [brawl])).toBe("Unarmed attack");
  });
});

describe("damage", () => {
  const melee = (over: Partial<NonNullable<TestPool["damage"]>> = {}): NonNullable<TestPool["damage"]> => ({
    kind: "melee",
    type: "normal",
    switched: [],
    parts: [{ label: "melee", value: 1 }],
    total: 1,
    exceptional: 1,
    notes: [],
    reducible: true,
    ...over,
  });

  it("shows the base for the attack type and its exceptional success", () => {
    expect(damageText(melee())).toBe("Damage 1 (melee) · exceptional 2");
    expect(damageText(melee({ kind: "firearms", parts: [{ label: "firearms", value: 2 }], total: 2 }))).toBe("Damage 2 (firearms) · exceptional 3");
  });

  it("shows what Potence adds, and aggravated damage where a power makes it so", () => {
    const might = melee({ total: 2, parts: [{ label: "melee", value: 1 }, { label: "Might", value: 1 }] });
    expect(damageText(might)).toBe("Damage 2 (1 melee + 1 Might) · exceptional 3");
    const intensity = { ...might, exceptional: 2 };
    expect(damageText(intensity)).toBe("Damage 2 (1 melee + 1 Might) · exceptional 4");
    expect(damageShort(intensity)).toBe("2 damage (4 exceptional)");
    expect(damageText(melee({ type: "aggravated" }))).toBe("Aggravated damage 1 (melee) · exceptional 2");
  });

  it("says a power's own damage plainly, and when nothing reduces it", () => {
    const assault = melee({ kind: "power", parts: [{ label: "Psychic Assault", value: 4 }], total: 4, reducible: false });
    expect(damageText(assault)).toBe("Damage 4, nothing reduces it · exceptional 5");
    expect(damageShort(assault)).toBe("4 damage, nothing reduces it (5 exceptional)");
    const bolt = melee({ kind: "power", type: "aggravated", parts: [{ label: "Chronoton Bolt", value: 2 }], total: 2 });
    expect(damageText(bolt)).toBe("Aggravated damage 2 · exceptional 3");
  });

  it("leaves a seam for damage a modifier adds", () => {
    expect(damageText(melee(), [{ label: "brass knuckles", value: 1 }])).toBe("Damage 2 (1 melee + 1 brass knuckles) · exceptional 3");
    expect(damageTotal(melee(), [{ label: "brass knuckles", value: 1 }])).toBe(2);
  });
});

describe("forms and powers switched on", () => {
  const brawl = pool({
    key: "attack:Brawl",
    name: "Unarmed attack",
    parts: [
      { label: "Physical", value: 5 },
      { label: "Brawl", value: 3 },
    ],
    total: 8,
    switched: [
      { switch: "fight form", label: "Shape of the Beast", value: 2, attribute: null, most: null, others: [] },
      { switch: "flight form", label: "Physical (flight form)", value: 0, attribute: "Physical", most: 3, others: [] },
      { switch: "Celerity", label: "Alacrity", value: 0, attribute: null, most: null, others: [] },
    ],
  });

  it("adds what a form gives only while it is on, with the reason", () => {
    expect(total(brawl, 0)).toBe(8);
    expect(total(brawl, 0, [], ["fight form"])).toBe(10);
    expect(breakdown(brawl, 0, [], ["fight form"])).toBe("Physical 5 + Brawl 3 + Shape of the Beast 2");
  });

  it("counts an attribute a form changes as it counts now", () => {
    expect(total(brawl, 0, [], ["flight form"])).toBe(6);
    expect(breakdown(brawl, 0, [], ["flight form"])).toBe("Physical (flight form) 3 + Brawl 3");
    const weak = pool({ ...brawl, parts: [{ label: "Physical", value: 2 }, { label: "Brawl", value: 3 }], total: 5 });
    expect(total(weak, 0, [], ["flight form"])).toBe(5); // reduced to 3, never raised
  });

  it("goes with the player's own modifiers", () => {
    const fame = { id: "m", label: "Rage", amount: 1, pools: "attack", when: "", on: true };
    expect(total(brawl, 0, [fame], ["fight form"])).toBe(11);
    expect(breakdown(brawl, 0, [fame], ["fight form"])).toBe("Physical 5 + Brawl 3 + Shape of the Beast 2 + Rage 1");
  });

  it("counts a focus two switches give once, with either or both on (#1284)", () => {
    const strength = { switch: "Horrid Form", label: "Potence, Strength focus", value: 2, attribute: null, most: null, others: ["Moon Bound/Full Moon"] };
    const potent = pool({ ...brawl, switched: [strength] });
    expect(total(potent, 0)).toBe(8);
    expect(total(potent, 0, [], ["Horrid Form"])).toBe(10);
    expect(total(potent, 0, [], ["Moon Bound/Full Moon"])).toBe(10);
    expect(total(potent, 0, [], ["Horrid Form", "Moon Bound/Full Moon"])).toBe(10);
    // A view kept on the phone from before has no `others`.
    expect(total(pool({ ...brawl, switched: [{ ...strength, others: undefined as unknown as string[] }] }), 0, [], ["Horrid Form"])).toBe(10);
    const damage = { kind: "unarmed", type: "normal" as const, parts: [{ label: "unarmed", value: 1 }], total: 1, exceptional: 1, notes: [], reducible: true, switched: [{ switch: "Horrid Form", label: "Potence, Strength focus", amount: 1, exceptional: 0, type: "normal" as const, others: ["Moon Bound/Full Moon"] }] };
    expect(damageTotal(damage, switchedDamage(damage, ["Moon Bound/Full Moon"]))).toBe(2);
  });

  it("counts what a focus from one switch gives with another only while both are on (#1286)", () => {
    // Celerity's +2 Dodge with the Dexterity focus, which Moon Bound's new moon gives.
    const legerity = { switch: "Moon Bound/New Moon", label: "Celerity, Dexterity focus", value: 2, attribute: null, most: null, others: [], needs: "Celerity" };
    const dodge = pool({ switched: [legerity] });
    expect(total(dodge, 0, [], ["Moon Bound/New Moon"])).toBe(9);
    expect(total(dodge, 0, [], ["Celerity"])).toBe(9);
    expect(total(dodge, 0, [], ["Celerity", "Moon Bound/New Moon"])).toBe(11);
    expect(breakdown(dodge, 0, [], ["Celerity", "Moon Bound/New Moon"])).toBe("Physical 6 + Dodge 3 + Celerity, Dexterity focus 2");
  });

  it("makes damage aggravated through the damage seam while a power is on", () => {
    const damage = {
      kind: "unarmed",
      type: "normal" as const,
      parts: [{ label: "unarmed", value: 1 }],
      total: 1,
      exceptional: 1,
      notes: [],
      reducible: true,
      switched: [
        { switch: "Feral Claws", label: "Feral Claws", amount: 0, exceptional: 0, type: "aggravated" as const, others: [] },
        { switch: "The Fourth Horseman", label: "The Fourth Horseman", amount: 1, exceptional: 0, type: "normal" as const, others: [] },
      ],
    };
    expect(damageText(damage, switchedDamage(damage, []))).toBe("Damage 1 (unarmed) · exceptional 2");
    expect(damageText(damage, switchedDamage(damage, ["Feral Claws"]))).toBe("Damage 1 (unarmed), aggravated by Feral Claws · exceptional 2");
    const both = switchedDamage(damage, ["Feral Claws", "The Fourth Horseman"]);
    expect(damageText(damage, both)).toBe("Damage 2 (1 unarmed + 1 The Fourth Horseman), aggravated by Feral Claws · exceptional 3");
  });
});

describe("a trait tested in a part's place (Displacement Aura, #1249)", () => {
  // Physical 3, Dodge 2, Mental 6, Stealth 4: the aura's Mental and Stealth are higher.
  const dodge = pool({
    parts: [
      { label: "Mental (Displacement Aura)", value: 6 },
      { label: "Stealth (Displacement Aura)", value: 4 },
    ],
    total: 10,
    switched: [
      { switch: "Celerity", label: "Legerity", value: 2, attribute: null, most: null, others: [] },
      { switch: "Horrid Form", label: "Mental (Horrid Form)", value: -4, attribute: "Mental", most: null, others: [] },
    ],
    swaps: [
      { part: 0, usual: { label: "Physical", value: 3 }, other: { label: "Mental (Displacement Aura)", value: 6 }, unless: "Grappled" },
      { part: 1, usual: { label: "Dodge", value: 2 }, other: { label: "Stealth (Displacement Aura)", value: 4 }, unless: "Grappled" },
    ],
  });

  it("defends with Mental + Stealth, saying why, and keeps what else adds to Dodge", () => {
    expect(total(dodge, 0)).toBe(10);
    expect(breakdown(dodge, 0)).toBe("Mental (Displacement Aura) 6 + Stealth (Displacement Aura) 4");
    expect(total(dodge, 0, [], ["Celerity"])).toBe(12);
    expect(breakdown(dodge, 0, [], ["Celerity"])).toBe("Mental (Displacement Aura) 6 + Stealth (Displacement Aura) 4 + Legerity 2");
  });

  it("goes back to Physical + Dodge while Grappled is on", () => {
    expect(total(dodge, 0, [], ["Grappled"])).toBe(5);
    expect(breakdown(dodge, 0, [], ["Grappled"])).toBe("Physical 3 + Dodge 2");
    expect(breakdown(dodge, 0, [], ["Grappled", "Celerity"])).toBe("Physical 3 + Dodge 2 + Legerity 2");
  });

  it("uses Physical again where a form leaves Mental lower", () => {
    expect(breakdown(dodge, 0, [], ["Horrid Form"])).toBe("Physical 3 + Stealth (Displacement Aura) 4");
    expect(total(dodge, 0, [], ["Horrid Form"])).toBe(7);
  });

  it("takes a modifier on the attribute it uses, and counts a Play View kept from before as it came", () => {
    const sharp = { id: "m", label: "Sharp", amount: 1, pools: "Mental", when: "", on: true };
    expect(total(dodge, 0, [sharp])).toBe(11);
    expect(total({ ...dodge, swaps: undefined as unknown as TestPool["swaps"] }, 0, [], ["Grappled"])).toBe(10);
  });
});

describe("initiative, the higher of Physical and Mental (core p. 276, #1281)", () => {
  // Physical 6, Mental 7, as the reference sends it.
  const initiative = pool({
    key: "initiative",
    name: "Initiative",
    parts: [{ label: "Mental", value: 7 }],
    total: 7,
    switched: [
      { switch: "Horrid Form", label: "Mental (Horrid Form)", value: -3, attribute: "Mental", most: null, others: [] },
      { switch: "Steal the Mind", label: "Mental (Steal the Mind)", value: 3, attribute: "Mental", most: null, others: [] },
      { switch: "Tough", label: "Physical (Tough)", value: -2, attribute: "Physical", most: null, others: [] },
    ],
    swaps: [{ part: 0, usual: { label: "Mental", value: 7 }, other: { label: "Physical", value: 6 }, unless: null }],
  });

  it("goes to Physical when a form leaves Mental lower", () => {
    expect(total(initiative, 0)).toBe(7);
    expect(total(initiative, 0, [], ["Horrid Form"])).toBe(6);
    expect(breakdown(initiative, 0, [], ["Horrid Form"])).toBe("Physical 6");
    expect(total(initiative, 0, [], ["Horrid Form", "Tough"])).toBe(4);
    expect(breakdown(initiative, 0, [], ["Horrid Form", "Tough"])).toBe("Mental (Horrid Form) 4");
  });

  it("goes to Mental when a power raises it past Physical", () => {
    const physical = { ...initiative, parts: [{ label: "Physical", value: 8 }], total: 8, swaps: [{ part: 0, usual: { label: "Physical", value: 8 }, other: { label: "Mental", value: 7 }, unless: null }] };
    expect(total(physical, 0, [], ["Steal the Mind"])).toBe(10);
    expect(total(physical, 0, [], ["Tough"])).toBe(7);
  });
});

describe("other tests", () => {
  const intimidation = pool({
    key: "skill:Intimidation",
    name: "Intimidation",
    group: "Other tests",
    parts: [
      { label: "Social", value: 6 },
      { label: "Intimidation", value: 3 },
      { label: "Executioner", value: 1 },
    ],
    total: 10,
    switched: [{ switch: "Horrid Form", label: "Mental (Horrid Form)", value: -3, attribute: "Mental", most: null, others: [] }],
  });

  it("computes attribute + skill + what changes it, with its arithmetic", () => {
    expect(total(intimidation, 4)).toBe(10);
    expect(breakdown(intimidation, 4)).toBe("Social 6 + Intimidation 3 + Executioner 1");
  });

  it("counts another attribute when the storyteller names one, with the modifiers on it", () => {
    const mental = withAttribute(intimidation, "Mental", 4);
    expect(total(mental, 0)).toBe(8);
    expect(breakdown(mental, 0)).toBe("Mental 4 + Intimidation 3 + Executioner 1");
    expect(total(mental, 0, [], ["Horrid Form"])).toBe(5);
    expect(total(mental, 0, [{ id: "m", label: "Sharp", amount: 2, pools: "Mental", when: "", on: true }])).toBe(10);
    expect(withAttribute(intimidation, "Social", 6)).toBe(intimidation);
  });

  it("moves a variant with the attribute named, but not one used instead (#1285)", () => {
    // Lore under Mental 5, Lore 3, Keeper of a Sacred Text's +5 with the text's specialization.
    const lore = pool({
      key: "skill:Lore",
      name: "Lore",
      group: "Other tests",
      parts: [
        { label: "Mental", value: 5 },
        { label: "Lore", value: 3 },
      ],
      total: 8,
      variants: [
        { when: "With the sacred text's Lore specialization", total: 13, parts: [{ label: "Keeper of a Sacred Text", value: 5 }], instead: false, tracked: [], qualities: [] },
        { when: "Instead, with To Catch A Killer", total: 9, parts: [{ label: "Mental", value: 5 }, { label: "Occult", value: 4 }], instead: true, tracked: [], qualities: [] },
      ],
    });
    const social = withAttribute(lore, "Social", 2);
    const [keeper, instead] = social.variants as [TestPool["variants"][number], TestPool["variants"][number]];
    expect(total(social, 0)).toBe(5);
    expect(variantNow(social, keeper, 0).total).toBe(10);
    expect(variantNow(social, instead, 0).total).toBe(9);
  });

  it("counts Divine Image's +2 Social while it's on, made on Social only (#1273)", () => {
    const divine = { ...intimidation, switched: [...intimidation.switched, { switch: "Divine Image", label: "Social (Divine Image)", value: 2, attribute: "Social", most: null, others: [] }] };
    expect(total(divine, 0)).toBe(10);
    expect(total(divine, 0, [], ["Divine Image"])).toBe(12);
    expect(breakdown(divine, 0, [], ["Divine Image"])).toBe("Social (Divine Image) 8 + Intimidation 3 + Executioner 1");
    // Named Mental by the storyteller, it isn't a Social pool.
    expect(total(withAttribute(divine, "Mental", 4), 0, [], ["Divine Image"])).toBe(8);
  });
});

describe("defences that aren't a flat bonus (issue #602)", () => {
  // Mental 3 + Willpower, with Rampart of Faith's variant and Rockheart's Physical 5 + Survival 2 instead.
  const mental = pool({
    key: "defense:Mental",
    name: "Resisting Mental powers",
    group: "Defence",
    parts: [{ label: "Mental", value: 3 }],
    total: 3,
    adds_willpower: true,
    variants: [
      { when: "For 1 Blood", total: 3, parts: [], instead: false, tracked: [{ label: "Rampart of Faith", tracks: "morality_less_beast" }], qualities: [] },
      {
        when: "Instead, with Rockheart",
        total: 7,
        parts: [
          { label: "Physical", value: 5 },
          { label: "Survival", value: 2 },
        ],
        instead: true,
        tracked: [],
        qualities: [],
      },
    ],
    switched: [
      { switch: "Horrid Form", label: "Mental (Horrid Form)", value: -3, attribute: "Mental", most: null, others: [] },
      { switch: "Ward", label: "Ward", value: 1, attribute: null, most: null, others: [] },
    ],
  });
  const [rampart, rockheart] = mental.variants as [TestPool["variants"][number], TestPool["variants"][number]];

  it("adds Morality minus Beast traits now to the pool with Willpower, for Rampart of Faith", () => {
    const now = variantNow(mental, rampart, 4, [], [], { morality: 5, beast: 2 });
    expect(now.total).toBe(3 + 4 + 3);
    expect(variantText(now)).toBe("+3 Rampart of Faith");
    // It follows the trackers, and never takes away.
    expect(variantNow(mental, rampart, 4, [], [], { morality: 4, beast: 0 }).total).toBe(11);
    expect(variantNow(mental, rampart, 4, [], [], { morality: 1, beast: 3 }).total).toBe(7);
    expect(variantNow(mental, rampart, 4).total).toBe(7);
    // And counts what is on, as the pool does.
    expect(variantNow(mental, rampart, 4, [], ["Horrid Form"], { morality: 5, beast: 2 }).total).toBe(0 + 4 + 3);
  });

  it("adds current Derangement traits for Manic Episode (#820, Vol. 2 Issue 1 p. 71)", () => {
    const initiative = pool({ key: "initiative", name: "Initiative", group: "Combat", parts: [{ label: "Physical", value: 4 }], total: 4, adds_willpower: false, variants: [] });
    const manic = { when: "With Celerity active", total: 4, parts: [], instead: false, tracked: [{ label: "Manic Episode", tracks: "derangements" as const }], qualities: [] };
    const now = variantNow(initiative, manic, 0, [], [], { morality: 5, beast: 2, derangements: 3 });
    expect(now.total).toBe(7);
    expect(variantText(now)).toBe("+3 Manic Episode");
    // A Play View kept from before has no Derangement traits to count.
    expect(variantNow(initiative, manic, 0, [], [], { morality: 5, beast: 2 }).total).toBe(4);
  });

  it("counts Physical + Survival without Willpower, for Rockheart", () => {
    const now = variantNow(mental, rockheart, 6);
    expect(now.total).toBe(7);
    expect(variantText(now)).toBe("Physical 5 + Survival 2");
    // A defence modifier or one on Physical counts; one on Mental, and Horrid Form's Mental, don't.
    const mods = [
      { id: "a", label: "Steady", amount: 1, pools: "defense", when: "", on: true },
      { id: "b", label: "Brawny", amount: 2, pools: "Physical", when: "", on: true },
      { id: "c", label: "Sharp", amount: 2, pools: "Mental", when: "", on: true },
    ];
    expect(variantNow(mental, rockheart, 6, mods, ["Horrid Form", "Ward"]).total).toBe(7 + 1 + 2 + 1);
  });

  it("counts its own attribute as a switch on changes it (#1287)", () => {
    const corpse = { switch: "Flesh of the Corpse/Physical lost: 3", label: "Physical (Flesh of the Corpse/Physical lost: 3)", value: -3, attribute: "Physical", most: null, others: [] };
    const worn = { ...mental, switched: [...mental.switched, corpse] };
    const now = variantNow(worn, rockheart, 6, [], [corpse.switch]);
    expect(now.total).toBe(4);
    expect(variantText(now)).toBe("Physical (Flesh of the Corpse/Physical lost: 3) 2 + Survival 2");
    // To Catch A Killer's Mental + Occult under Survival, with Horrid Form's −3 Mental.
    const horrid = { switch: "Horrid Form", label: "Mental (Horrid Form)", value: -3, attribute: "Mental", most: null, others: [] };
    const killer = { when: "Instead, with To Catch A Killer", total: 11, parts: [{ label: "Mental", value: 7 }, { label: "Occult", value: 4 }], instead: true, tracked: [], qualities: [] };
    const survival = pool({ key: "skill:Survival", name: "Survival", group: "Other tests", parts: [{ label: "Physical", value: 6 }, { label: "Survival", value: 3 }], total: 9, switched: [horrid], variants: [killer] });
    expect(variantNow(survival, killer, 0, [], ["Horrid Form"]).total).toBe(8);
  });

  it("reads Morality, Beast traits and Derangement traits from the Play View", () => {
    expect(trackersOf({ morality: { value: 4 }, beast: { value: 1 } })).toEqual({ morality: 4, beast: 1, derangements: 0, charges: {} });
    expect(trackersOf({ morality: null, beast: { value: 0 }, derangements: { value: 2 } })).toEqual({ morality: 0, beast: 0, derangements: 2, charges: {} });
  });
});

describe("an attack against your hunted target (issue #613)", () => {
  const brutal = { name: "Brutal", play: "Win on the larger pool: exceptional success", page: "p. 516" };
  // Physical 6 + Brawl 3, with Killer Instincts' line for the target it hunts, and Celerity's +2 while on.
  const brawl = pool({
    key: "attack:Brawl",
    name: "Unarmed attack",
    parts: [
      { label: "Physical", value: 6 },
      { label: "Brawl", value: 3 },
    ],
    variants: [{ when: "Against your hunted target", total: 11, parts: [{ label: "Accurate", value: 2 }], instead: false, tracked: [], switch: "Killer Instincts", qualities: [brutal] }],
    switched: [{ switch: "Celerity", label: "Celerity", value: 2, attribute: null, most: null, others: [] }],
  });
  const [hunted] = brawl.variants as [TestPool["variants"][number]];

  it("shows the line only while Killer Instincts is on, and leaves the attack's total alone", () => {
    expect(variantsOn(brawl, [])).toEqual([]);
    expect(variantsOn(brawl, ["Celerity"])).toEqual([]);
    expect(variantsOn(brawl, ["Killer Instincts"])).toEqual([hunted]);
    expect(total(brawl, 0, [], ["Killer Instincts"])).toBe(9);
  });

  it("counts +2 Accurate on what the attack counts now, and gives Brutal", () => {
    const now = variantNow(brawl, hunted, 0, [], ["Killer Instincts"]);
    expect([now.when, now.total, variantText(now)]).toEqual(["Against your hunted target", 11, "+2 Accurate"]);
    expect(now.qualities).toEqual([brutal]);
    expect(variantNow(brawl, hunted, 0, [{ id: "a", label: "Sharp", amount: 1, pools: "attack", when: "", on: true }], ["Killer Instincts", "Celerity"]).total).toBe(9 + 2 + 2 + 1);
    expect(qualityText(brutal)).toBe("Brutal: win on the larger pool: exceptional success (p. 516)");
  });

  it("shows every variant from a Play View kept from before, which has no switch", () => {
    const old = pool({ variants: [{ when: "For 1 Blood", total: 9, parts: [], instead: false, tracked: [] } as unknown as TestPool["variants"][number]] });
    expect(variantsOn(old, [])).toHaveLength(1);
    expect(variantNow(old, old.variants[0]!, 0).qualities).toEqual([]);
  });
});

describe("the Scene view's glance", () => {
  const attack = (name: string, value: number, over: Partial<TestPool> = {}) =>
    pool({
      key: `attack:${name}`,
      name: `${name} attack`,
      parts: [{ label: name, value }],
      total: value,
      ...over,
    });
  const names = (pools: TestPool[]) => pools.map((p) => p.key);

  it("picks the three highest attacks, equal totals in the book's order", () => {
    const pools = [pool({}), attack("Brawl", 7), attack("Melee", 9), attack("Firearms", 7), attack("Athletics", 7)];
    expect(names(topAttacks(pools, 0))).toEqual(["attack:Melee", "attack:Brawl", "attack:Firearms"]);
  });

  it("shows what there is when there are fewer than three, and nothing when there are none", () => {
    expect(names(topAttacks([attack("Brawl", 5), pool({})], 0))).toEqual(["attack:Brawl"]);
    expect(topAttacks([pool({})], 0)).toEqual([]);
  });

  it("follows a form that is on", () => {
    const brawl = attack("Brawl", 5, {
      switched: [
        {
          switch: "fight form",
          label: "Shape of the Beast",
          value: 3,
          attribute: null,
          most: null,
          others: [],
        },
      ],
    });
    const pools = [brawl, attack("Melee", 7)];
    expect(names(topAttacks(pools, 0))).toEqual(["attack:Melee", "attack:Brawl"]);
    expect(names(topAttacks(pools, 0, [], ["fight form"]))).toEqual(["attack:Brawl", "attack:Melee"]);
  });

  it("says an attack with its damage, and the defences in a line", () => {
    const damage = {
      kind: "unarmed",
      type: "normal" as const,
      parts: [{ label: "unarmed", value: 1 }],
      total: 1,
      exceptional: 1,
      notes: [],
      reducible: true,
      switched: [],
    };
    expect(attackGlance(attack("Unarmed", 9, { damage }), 0)).toBe("Unarmed 9 (1 dmg)");
    expect(attackGlance(attack("Thrown", 4), 0)).toBe("Thrown 4");
    const social = pool({
      key: "defense:Social",
      name: "Resisting Social powers",
      group: "Defence",
      parts: [{ label: "Social", value: 4 }],
      total: 4,
      adds_willpower: true,
    });
    expect(defenceGlance([pool({}), social], 3)).toEqual(["Dodge 9", "vs Social 7"]);
    // Armour that differs by attack (#599): each after Dodge.
    const marble = [
      { id: "a", label: "Flesh of Marble: Ballistic", amount: 3, pools: "pool:dodge", when: "against firearms", on: true, situational: true },
      { id: "b", label: "Flesh of Marble: Ballistic", amount: 1, pools: "pool:dodge", when: "against Brawl, Melee and thrown weapons", on: true, situational: true },
    ];
    expect(defenceGlance([pool({}), social], 3, marble)).toEqual(["Dodge 9 (12 against firearms, 10 against Brawl, Melee and thrown weapons)", "vs Social 7"]);
  });

  it("puts Combat and Defence before the other groups", () => {
    const groups: [string, TestPool[]][] = [
      ["Disciplines", []],
      ["Defence", []],
      ["Other", []],
      ["Combat", []],
    ];
    expect(fightFirst(groups).map(([g]) => g)).toEqual(["Combat", "Defence", "Disciplines", "Other"]);
  });
});
