import { describe, expect, it } from "vitest";
import type { FlawBeast, FlawHurt, FlawRetest, PlayView, PowerUse } from "../../api/types";
import { load } from "./challenge";
import { beastFrom, beastNotes, damageFrom, limitsNow, remindersAt, RETEST, retesting, tapsFor } from "./flaws";
import { beastOf, causeOf, latestUndoable, makeTap, resultOf, tapsToast, withPending, type Tap } from "./tracker";
import { onOtherTaps, usingTaps } from "./UsePower";
import { canPay, costText, effectTaps } from "./uses";

const ROT: FlawHurt = { name: "Blood Rot", page: "260", on: "blood", damage: "normal", each: true, note: "Each Blood." };
const BESTIAL: FlawHurt = { name: "Bestial Instinct", page: "260", on: "beast", damage: "aggravated", each: false, note: "Each gain." };
const SLOW = { name: "Slow Healing", page: "265", blood: 1 };
const TENUOUS: FlawRetest = { name: "Tenuous Loyalty", page: "454", by: "archetype", defending: false, first_willpower: 2, unsure: false, note: "Dear." };
const WEAK: FlawRetest = { name: "Weak-Willed", page: "266", by: "willpower", defending: true, unsure: false, note: "Not Dominate." };
const DULL: FlawRetest = { name: "Dull", page: "262", by: "archetype", defending: false, unsure: false, note: "No archetype." };

function view(flaws: Partial<PlayView["flaws"]> = {}, overrides: Partial<PlayView> = {}): PlayView {
  return {
    blood_name: "Blood",
    panels: { beast: true, frenzy: true, morality: true, generation: true, feed: true },
    blood: { value: 6, most: 10, start: 10 },
    willpower: { value: 4, most: 6, start: 6 },
    health: {
      levels: [
        { name: "Healthy", boxes: 3 },
        { name: "Injured", boxes: 3 },
        { name: "Incapacitated", boxes: 3 },
      ],
      marks: [],
      stamina_focus: false,
    },
    beast: { value: 0, most: 5, start: 0 },
    derangements: { value: 0, most: 3, start: 0, least: 0, flaws: [], weakness: [], temporary: [] },
    expendables: [],
    equipment: [],
    equipped: [],
    influence: [],
    powers: [],
    log: [],
    flaws: { hurts: [], healing: [], retests: [], reminders: [], beast: [], ...flaws },
    ...overrides,
  } as unknown as PlayView;
}

/** The view after a tap and what it brings, as the page shows it. */
function tapped(v: PlayView, what: Parameters<typeof makeTap>[0], pending: Tap[] = []) {
  const made = tapsFor(withPending(v, pending), what, "g1", new Date(Date.UTC(2026, 9, 17, 20, pending.length)));
  const all = [...pending, ...made];
  return { made, pending: all, shown: withPending(v, all) };
}

const spend = (amount: number, more = {}) => ({ kind: "change" as const, tracker: "blood", amount: -amount, ...more });

describe("damage a flaw does the character (#1617)", () => {
  it("is 1 normal for each Blood spent, no more than was left to spend", () => {
    expect(damageFrom(view({ hurts: [ROT] }), spend(3))).toMatchObject({ tracker: "health", amount: 3, damage: "normal", note: "Blood Rot" });
    expect(damageFrom(view({ hurts: [ROT] }, { blood: { value: 1, most: 10, start: 10 } }), spend(3))).toMatchObject({ amount: 1 });
  });

  it("isn't done for Blood healed with, lost, corrected or gained, nor without the flaw", () => {
    const rotten = view({ hurts: [ROT] });
    expect(damageFrom(rotten, spend(1, { unhurt: true }))).toBeNull();
    expect(damageFrom(rotten, spend(-2))).toBeNull();
    expect(damageFrom(rotten, { kind: "change", tracker: "willpower", amount: -1 })).toBeNull();
    expect(damageFrom(rotten, { kind: "change", tracker: "beast", amount: 1 })).toBeNull();
    expect(damageFrom(view(), spend(1))).toBeNull();
    // A view kept on the phone from before says nothing of flaws.
    expect(damageFrom({ ...view(), flaws: undefined }, spend(1))).toBeNull();
  });

  it("is 1 aggravated a gain of Beast traits, however many, and none for losing one or at the most", () => {
    const bestial = view({ hurts: [BESTIAL] });
    expect(damageFrom(bestial, { kind: "change", tracker: "beast", amount: 2 })).toMatchObject({ amount: 1, damage: "aggravated" });
    expect(damageFrom(bestial, { kind: "change", tracker: "beast", amount: -1 })).toBeNull();
    expect(damageFrom({ ...bestial, beast: { value: 5, most: 5, start: 0 } }, { kind: "change", tracker: "beast", amount: 1 })).toBeNull();
  });

  it("is said, and goes with the tap that caused it, whichever of the two is undone", () => {
    const v = view({ hurts: [ROT] });
    const { made, shown, pending } = tapped(v, spend(2, { note: "Awe" }));
    expect(made).toHaveLength(2);
    expect(causeOf(made[1]!.id)).toBe(made[0]!.id);
    expect(resultOf(made[0]!.id)).toBe(made[1]!.id);
    expect([shown.blood.value, shown.health.marks]).toEqual([4, ["normal", "normal"]]);
    expect(tapsToast(withPending(v, []), made)).toBe("Spent 2 Blood on Awe · 4/10 · Took 2 normal from Blood Rot · 2/9 marked");
    // The header's Undo names the spend, not its damage.
    expect(latestUndoable(shown.log)?.id).toBe(made[0]!.id);
    for (const id of [made[0]!.id, made[1]!.id]) {
      const back = tapped(v, { kind: "undo", undoes: id }, pending);
      expect(back.made).toHaveLength(2);
      expect([back.shown.blood.value, back.shown.health.marks]).toEqual([6, []]);
    }
  });

  it("follows a power's use, but not one that heals, on the character or another", () => {
    const v = view({ hurts: [ROT] }, { health: { ...view().health, marks: ["normal"] } });
    const [used] = usingTaps(v, { tracker: "blood", amount: 1 }, "Awe");
    expect(damageFrom(v, used!)).toMatchObject({ amount: 1 });
    const mends = use({ cost: { tracker: "blood", amount: 1 }, heal: { damage: "normal", amount: 1 } });
    expect(damageFrom(v, effectTaps(v, mends, "Mens Sana")[0]!)).toBeNull();
    const target = { id: "c2", name: "Bram" };
    expect(damageFrom(v, onOtherTaps(mends.cost, "Corpore Sano", target, { use: "Heal", heals: true })[0]!)).toBeNull();
    expect(damageFrom(v, onOtherTaps(mends.cost, "Fleshcraft", target, { switch: "x" })[0]!)).toMatchObject({ amount: 1 });
  });
});

function use(overrides: Partial<PowerUse>): PowerUse {
  return { label: "Use", cost: null, half: false, heal: null, convert: 0, convert_all: false, mend: 0, gains: [], over: false, beast: 0, retainer: 0, animal: false, when: null, once: null, note: null, page: null, target: "self", summon: null, summon_all: false, spends: false, ...overrides };
}

describe("Beast traits a flaw gives (#1620: Conspicuous Consumption)", () => {
  const EATER: FlawBeast = { name: "Conspicuous Consumption", page: "261", start: 1, feeding: 1, note: "Eats." };
  const began = [{ name: EATER.name, page: "261", traits: 1 }];
  const fed = { kind: "change" as const, tracker: "blood", amount: 2, note: "Fed (hunted)", fed: true };
  const at = (value: number, hurts: FlawHurt[] = []) => view({ beast: [EATER], hurts }, { beast: { value, most: 5, start: 1 }, beast_from: began });

  it("come with feeding's Blood, said in the same toast, and go with its Undo", () => {
    const { made, shown, pending } = tapped(at(1), fed);
    expect(made.map((t) => [t.tracker, t.amount])).toEqual([["blood", 2], ["beast", 1]]);
    expect([causeOf(made[1]!.id), beastOf(made[0]!.id)]).toEqual([made[0]!.id, made[1]!.id]);
    expect([shown.blood.value, shown.beast.value]).toEqual([8, 2]);
    expect(tapsToast(withPending(at(1), []), made)).toBe("Restored 2 Blood · 8/10 · Beast traits +1 from Conspicuous Consumption · 2/5");
    expect(latestUndoable(shown.log)?.id).toBe(made[0]!.id);
    for (const id of made.map((t) => t.id)) {
      const back = tapped(at(1), { kind: "undo", undoes: id }, pending);
      expect(back.made).toHaveLength(2);
      expect([back.shown.blood.value, back.shown.beast.value]).toEqual([6, 1]);
    }
  });

  it("bring Bestial Instinct's damage, and one Undo takes back all three", () => {
    const { made, shown, pending } = tapped(at(1, [BESTIAL, ROT]), fed);
    expect(made.map((t) => [t.tracker, t.amount])).toEqual([["blood", 2], ["beast", 1], ["health", 1]]);
    expect(new Set(made.map((t) => t.id)).size).toBe(3);
    expect(shown.health.marks).toEqual(["aggravated"]);
    for (const id of made.map((t) => t.id)) {
      const back = tapped(at(1, [BESTIAL, ROT]), { kind: "undo", undoes: id }, pending);
      expect([back.shown.blood.value, back.shown.beast.value, back.shown.health.marks]).toEqual([6, 1, []]);
    }
  });

  it("don't come at five, with Blood restored by hand, with no Beast, or without the flaw", () => {
    expect(tapped(at(5, [BESTIAL]), fed).made).toHaveLength(1);
    expect(beastFrom(at(1), { ...fed, fed: false })).toBeNull();
    expect(beastFrom({ ...at(1), panels: { ...at(1).panels, beast: false } }, fed)).toBeNull();
    expect(beastFrom(view(), fed)).toBeNull();
    expect(beastFrom({ ...view(), flaws: undefined }, fed)).toBeNull();
    // Fed when full, the character still ate.
    expect(tapped({ ...at(1), blood: { value: 10, most: 10, start: 10 } }, fed).made).toHaveLength(2);
  });

  it("are explained: this evening's counted, still to come, or from a flaw since gone", () => {
    expect(beastNotes(at(1)).map((n) => n.note)).toEqual(["Eats. This evening's first is counted."]);
    expect(beastNotes(view({ beast: [EATER] }, { beast_from: [] }))[0]!.note).toContain("comes with the next game");
    expect(beastNotes(view({ beast: [] }, { beast_from: began }))[0]!.note).toMatch(/^1 Beast trait as this evening began\. The flaw has gone/);
    expect(beastNotes({ flaws: undefined })).toEqual([]);
  });
});

describe("dearer healing (#1617: Slow Healing)", () => {
  const hurt = (marks: string[], blood = 6) => view({ healing: [SLOW] }, { health: { ...view().health, marks }, blood: { value: blood, most: 10, start: 10 } } as Partial<PlayView>);

  it("takes 1 more Blood for each point really healed", () => {
    const two = use({ cost: { tracker: "blood", amount: 1 }, heal: { damage: "normal", amount: 2 } });
    expect(effectTaps(hurt(["normal", "normal", "normal"]), two, "Moment")[0]).toMatchObject({ amount: -3 });
    expect(effectTaps(hurt(["normal"]), two, "Moment")[0]).toMatchObject({ amount: -2 });
    expect(costText(hurt(["normal"]), two)).toBe("2 Blood");
  });

  it("can't be paid for with only the usual Blood left", () => {
    const one = use({ cost: { tracker: "blood", amount: 1 }, heal: { damage: "normal", amount: 1 } });
    expect(canPay(hurt(["normal"], 1), one)).toBe(false);
    expect(effectTaps(hurt(["normal"], 1), one, "Mens Sana")).toEqual([]);
  });

  it("counts what the player says to undo, over half the Blood held", () => {
    const undoes = use({ cost: { tracker: "blood", amount: 0 }, half: true, heal: { damage: "asked", amount: 0 } });
    const asked = { normal: 1, aggravated: 1 };
    expect(effectTaps(hurt(["normal", "aggravated"]), undoes, "Indestructible", { asked })[0]).toMatchObject({ amount: -5 });
    expect(costText(hurt(["normal", "aggravated"]), undoes, asked)).toBe("half your Blood (3) and 2 more");
  });

  it("is no dearer for healing someone else, turning damage to normal, or healing without Blood", () => {
    const v = hurt(["aggravated"]);
    expect(costText(v, use({ target: "other", cost: { tracker: "blood", amount: 1 }, heal: { damage: "aggravated", amount: 1 } }))).toBe("1 Blood");
    expect(effectTaps(v, use({ cost: { tracker: "blood", amount: 1 }, convert_all: true }), "Second Wind")[0]).toMatchObject({ amount: -1 });
    expect(effectTaps(v, use({ heal: { damage: "aggravated", amount: 1 } }), "Will to Survive")).toHaveLength(1);
  });
});

describe("retests a flaw changes (#1617)", () => {
  const willpower = [{ by: "willpower", side: "me" }, { by: "merit", side: "me" }];
  const attack = { ...load({ key: "attack:Brawl", name: "Brawl", parts: [], versus: null }, 5, ""), theirs: 4 };
  const defend = { ...load({ key: "defense:Mental", name: "Resisting", parts: [], versus: null }, 5, ""), theirs: 4 };

  it("are said when this player can retest, and those about resisting only when defending", () => {
    expect(limitsNow([DULL, WEAK], attack, willpower)).toEqual([DULL]);
    expect(limitsNow([DULL, WEAK], defend, willpower)).toEqual([DULL, WEAK]);
    // Willpower is spent in this challenge already, or it's the other side's retest.
    expect(limitsNow([DULL, WEAK], defend, [{ by: "merit", side: "me" }])).toEqual([DULL]);
    expect(limitsNow([DULL, WEAK], defend, [{ by: "willpower", side: "them" }])).toEqual([]);
  });

  it("cost more for the game's first with Willpower, until one is spent, and again if that is undone", () => {
    const v = view({ retests: [TENUOUS] });
    expect(retesting(withPending(v, [])).first).toEqual({ willpower: 2, unsure: false });
    // Willpower spent on something else is no retest.
    const other = tapped(v, { kind: "change", tracker: "willpower", amount: -1 });
    expect(retesting(other.shown).first).not.toBeNull();
    const retest = tapped(v, { kind: "change", tracker: "willpower", amount: -2, note: RETEST });
    expect(retesting(retest.shown).first).toBeNull();
    const undone = tapped(v, { kind: "undo", undoes: retest.made[0]!.id }, retest.pending);
    expect(retesting(undone.shown).first).toEqual({ willpower: 2, unsure: false });
  });
});

describe("reminders (#1617)", () => {
  it("say what holds while Incapacitated only then (Soul Shard)", () => {
    const shard = { reminders: [{ name: "Soul Shard", page: "454", at: "willpower" as const, when: "incapacitated" as const, note: "No Willpower." }] };
    expect(remindersAt(view(shard), "willpower")).toEqual([]);
    const down = view(shard, { health: { ...view().health, marks: Array(7).fill("normal") } });
    expect(remindersAt(down, "willpower").map((r) => r.name)).toEqual(["Soul Shard"]);
    expect(remindersAt(down, "health")).toEqual([]);
  });
});
