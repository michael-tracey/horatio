import { describe, expect, it } from "vitest";
import type { EquipmentItemOut, PlayItem, PlayView, TestPool } from "../../api/types";
import { itemPools, stockPools } from "./carried";

type Stats = NonNullable<PlayView["stock"]>["stats"];
type Mod = EquipmentItemOut["modifiers"][number];

const stats = (over: Partial<Stats> = {}) => ({ rating: 2, pool: 4, skill_pools: [], powers: [], built_in: [], health: 2, ...over }) as unknown as Stats;
const mod = (over: Partial<Mod>): Mod => ({ quality: "Accurate", label: "Knife: Accurate", amount: 1, pools: "attack:Melee", when: "", situational: false, ...over });
const item = (over: Partial<EquipmentItemOut>) => ({ id: "knife", name: "Knife", kind: "melee", modifiers: [], attacks: ["attack:Melee"], ...over }) as EquipmentItemOut;

describe("a Stock NPC's items and their pools (#1326)", () => {
  it("attacks with its test pool, or the skill's specialised pool, plus what the weapon adds", () => {
    const pools = stockPools(stats({ skill_pools: [{ name: "Melee", pool: 9 }] }));
    expect(itemPools(item({ modifiers: [mod({ pools: "pool:attack:Melee", amount: 2 })] }), { pools, physical: 4 })).toEqual(["Melee 11"]);
    // A rifle with no Firearms specialisation: its test pool, and a bonus that counts only sometimes beside it.
    const rifle = item({ id: "rifle", kind: "ranged", attacks: ["attack:Firearms"], modifiers: [mod({ pools: "pool:attack:Firearms", amount: 2, when: "at long range", situational: true })] });
    expect(itemPools(rifle, { pools, physical: 4 })).toEqual(["Firearms 4 (6 at long range)"]);
  });

  it("gives a thrown weapon both its attacks, and counts a bonus to every attack on each", () => {
    const pools = stockPools(stats({ skill_pools: [{ name: "Athletics", pool: 9 }] }));
    const spear = item({ attacks: ["attack:Melee", "attack:Athletics"], modifiers: [mod({ pools: "attack", amount: 1 })] });
    expect(itemPools(spear, { pools, physical: 4 })).toEqual(["Melee 5", "Thrown or bow 10"]);
  });

  it("says what other gear changes, and nothing for gear that changes no pool", () => {
    const pools = stockPools(stats());
    const vest = item({ id: "vest", kind: "protective", attacks: [], modifiers: [mod({ pools: "pool:dodge", amount: 2, when: "against firearms", situational: true })] });
    expect(itemPools(vest, { pools, physical: 4 })).toEqual(["+2 Dodge, against firearms"]);
    expect(itemPools(item({ id: "rope", kind: "miscellaneous", attacks: [] }), { pools, physical: 4 })).toEqual([]);
  });
});

describe("a sheeted NPC's items and their pools (#1326)", () => {
  const melee: TestPool = { key: "attack:Melee", name: "Melee attack", group: "Combat", parts: [{ label: "Physical", value: 5 }, { label: "Melee", value: 3 }], total: 8, adds_willpower: false, willpower_floor: 0, notes: [], swaps: [], switched: [], variants: [] };
  const sword: PlayItem = { id: "sword", name: "Sword", kind: "melee", hands: 2, modifiers: [mod({ label: "Sword: Deadly", pools: "pool:attack:Melee", amount: 3, quality: "Deadly" })] };
  const knife: PlayItem = { id: "knife", name: "Knife", kind: "melee", hands: 1, modifiers: [mod({ pools: "pool:attack:Melee", amount: 1 })] };
  const ring: PlayItem = { id: "ring", name: "Ring", kind: "miscellaneous", hands: null, modifiers: [mod({ label: "Ring: Fine", quality: "Fine", pools: "Physical", amount: 1 })] };
  const held = { equipment: [sword, knife, ring], equipped: ["sword", "ring"], powers: [] };

  it("counts the weapon in hand, with what it puts away, and the rest equipped, as the Pools tab would", () => {
    // The knife puts the two-handed sword away; the ring stays on.
    expect(itemPools(item({ modifiers: knife.modifiers }), { pools: [melee], physical: 5, held })).toEqual(["Melee 10"]);
    expect(itemPools(item({ id: "sword", name: "Sword", modifiers: sword.modifiers }), { pools: [melee], physical: 5, held })).toEqual(["Melee 12"]);
  });

  it("makes an attack it has no pool for from its Physical alone", () => {
    const axe = item({ id: "axe", name: "Axe", attacks: ["attack:Athletics"] });
    expect(itemPools(axe, { pools: [melee], physical: 5, held })).toEqual(["Thrown or bow 6"]);
  });
});
