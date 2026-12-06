import type { EquipmentItemOut, PlayItem, PlayView, PowerSwitch, TestPool } from "../../api/types";
import { applyEquip, equipmentModifiers } from "./equipped";
import { describe, situations, total, type Modifier } from "./pools";

/**
 * The pools to use each item an NPC carries, for its Scene card (#1326): a weapon's
 * attack with it, and what other gear changes. A weapon counts as equipped, with
 * what it puts away, the way the Pools tab counts what a character equips.
 */

type Stats = NonNullable<PlayView["stock"]>["stats"];

// How the Pools tab names each attack (horatio/reference.py's ATTACKS).
const ATTACKS: Record<string, string> = { Brawl: "Unarmed", Melee: "Melee", Firearms: "Firearms", Athletics: "Thrown or bow" };

const skillOf = (key: string) => key.slice("attack:".length);

/** A pool of one part, as a Stock NPC's are: its Physical counts as its test pool. */
function onePool(key: string, name: string, value: number, group = "Combat"): TestPool {
  return { key, name, group, parts: [{ label: "Physical", value }], total: value, adds_willpower: false, willpower_floor: 0, notes: [], swaps: [], switched: [], variants: [] };
}

/**
 * A Stock NPC's pools, as an item's pools count on them: each attack, the test pool or
 * the skill's specialised pool (MET: VTM p. 489), and Dodge and initiative likewise.
 * The book says nothing of what a weapon adds for a Stock NPC, so it adds as a sheeted
 * character's does.
 */
export function stockPools(stats: Stats): TestPool[] {
  const of = (skill: string) => stats.skill_pools.find((p) => p.name === skill)?.pool ?? stats.pool;
  return [
    onePool("initiative", "Initiative", stats.pool),
    onePool("dodge", "Dodge", of("Dodge")),
    ...Object.entries(ATTACKS).map(([skill, name]) => onePool(`attack:${skill}`, `${name} attack`, of(skill))),
  ];
}

/** "Melee 9", "Firearms 7 (9 against the hunted)": an attack's total with the modifiers, then each situation's. */
function attackText(pool: TestPool, willpower: number, modifiers: Modifier[], on: readonly string[]): string {
  const now = total(pool, willpower, modifiers, on);
  const split = situations(pool, modifiers).map((s) => `${now + s.parts.reduce((sum, p) => sum + p.value, 0)} ${s.when}`);
  const name = ATTACKS[skillOf(pool.key)] ?? pool.name;
  return split.length ? `${name} ${now} (${split.join(", ")})` : `${name} ${now}`;
}

/**
 * The pools to use an item, a line each: a weapon's attacks with it ("Melee 9"), or what
 * other gear changes ("+2 Dodge, against firearms"). Nothing for gear that changes no pool.
 * `pools` are the holder's; one it lacks (a Melee attack with no Melee) is its Physical alone.
 */
export function itemPools(
  item: EquipmentItemOut,
  { pools, physical, willpower = 0, own = [], on = [], held }: { pools: TestPool[]; physical: number; willpower?: number; own?: Modifier[]; on?: readonly string[]; held?: { equipment: PlayItem[]; equipped: string[]; powers: PowerSwitch[] } },
): string[] {
  if (!item.attacks?.length) return item.modifiers.map((m) => describe(m, pools));
  // With it in hand: a sheeted NPC's other items equipped, less what it puts away; a Stock NPC's, it alone.
  let counting: Modifier[];
  if (held) {
    const now = { equipment: held.equipment, equipped: [...held.equipped] };
    // One the Play View doesn't hold to equip counts on its own.
    const alone = applyEquip(now, item.id, 1) ? [] : equipmentModifiers([{ id: item.id, modifiers: item.modifiers }], [item.id]);
    counting = [...own, ...equipmentModifiers(held.equipment, now.equipped, held.powers), ...alone];
  } else {
    counting = [...own, ...equipmentModifiers([{ id: item.id, modifiers: item.modifiers }], [item.id])];
  }
  return item.attacks.map((key) => attackText(pools.find((p) => p.key === key) ?? onePool(key, `${ATTACKS[skillOf(key)] ?? skillOf(key)} attack`, physical), willpower, counting, on));
}
