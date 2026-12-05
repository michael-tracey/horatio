import type { PoolModifier, SwitchedPart, TestPool } from "../../api/types";

/**
 * A modifier to the pools: the player's own (issue #188), or one an equipped item's
 * quality makes (#306), which may count only in a situation the Pools tab can't tell
 * ("against firearms"): that one is shown on a line of its own under the pool, not
 * in its total.
 */
export type Modifier = Pick<PoolModifier, "id" | "label" | "amount" | "pools" | "when" | "on"> & { situational?: boolean };

/** A Mental, Social or Physical defence pool counts current Willpower, which the
 * tracker holds (never less than a merit like Quixotic allows). */
export function willpowerFor(pool: TestPool, current: number): number {
  return pool.adds_willpower ? Math.max(current, pool.willpower_floor ?? 0) : 0;
}

/** Whether a modifier changes a pool: all of them, every attack or defence, the
 * pools made on an attribute, or the one pool it names ("pool:dodge"). */
export function appliesTo(modifier: Pick<Modifier, "pools">, pool: TestPool): boolean {
  const which = modifier.pools;
  if (which === "all") return true;
  if (which === "attack") return pool.key.startsWith("attack:");
  if (which === "defense") return pool.key.startsWith("defense:");
  if (which.startsWith("pool:")) return pool.key === which.slice("pool:".length);
  return traitOf(pool.parts[0]?.label ?? "") === which;
}

/** The modifiers that are switched on and change this pool's total. */
export function changing(pool: TestPool, modifiers: Modifier[]): Modifier[] {
  return modifiers.filter((m) => m.on && !m.situational && appliesTo(m, pool));
}

/** Each situation an equipped item's modifier to this pool counts in ("against firearms"), with what it adds then. */
export function situations(pool: TestPool, modifiers: Modifier[]): { when: string; parts: { label: string; value: number }[] }[] {
  const found = new Map<string, { label: string; value: number }[]>();
  for (const m of modifiers.filter((m) => m.on && m.situational && appliesTo(m, pool))) {
    found.set(m.when, [...(found.get(m.when) ?? []), { label: m.label, value: m.amount }]);
  }
  return [...found].map(([when, parts]) => ({ when, parts }));
}

/**
 * Whether what a switch changes holds now: its switch is on, or another that gives
 * the same (the Strength focus from Horrid Form or the full moon, counted once,
 * #1284), and the switch it needs as well, if any (Celerity, for its +2 Dodge with
 * the new moon's Dexterity focus, #1286). A view kept on the phone from before has
 * neither.
 */
export function holds(part: { switch: string; others?: string[]; needs?: string | null }, on: readonly string[]): boolean {
  const given = on.includes(part.switch) || (part.others ?? []).some((o) => on.includes(o));
  return given && (!part.needs || on.includes(part.needs));
}

/** What the forms and powers on (issue #200) change in this pool: parts they add, and attribute changes. */
function switchedOn(pool: TestPool, on: readonly string[]): { adds: SwitchedPart[]; attributes: SwitchedPart[] } {
  const now = pool.switched.filter((s) => holds(s, on));
  return { adds: now.filter((s) => !s.attribute && s.value), attributes: now.filter((s) => s.attribute) };
}

/** The trait a part counts as: "Mental" for "Mental (Displacement Aura)". */
export function traitOf(label: string): string {
  return label.split(" (")[0]!;
}

type Part = { label: string; value: number };

/** A part as it counts with the attribute changes on: "Physical (flight form) 3". */
export function changed(p: Part, attributes: SwitchedPart[]): Part {
  const changes = attributes.filter((a) => a.attribute === traitOf(p.label));
  if (!changes.length) return p;
  let value = p.value + changes.reduce((sum, a) => sum + a.value, 0);
  for (const a of changes) if (a.most !== null && a.most !== undefined) value = Math.min(value, a.most);
  const labels = changes.map((a) => a.label);
  // A swapped part keeps saying why: "Mental (Displacement Aura), Mental (Horrid Form)".
  return { label: (p.label === traitOf(p.label) ? labels : [p.label, ...labels]).join(", "), value: Math.max(0, value) };
}

/**
 * The pool's own parts with the forms and powers on: an attribute a form changes
 * is shown as it counts now ("Physical (flight form) 3"), and what they add follows.
 * A part another trait may stand in for (Displacement Aura's Mental for Physical,
 * issue #1249) is the higher of the two as they count now, or the usual one while
 * the switch that rules it out is on (Grappled).
 */
export function partsOn(pool: TestPool, on: readonly string[] = []): Part[] {
  const { adds, attributes } = switchedOn(pool, on);
  const parts = pool.parts.map((p, i) => {
    // A Play View kept on the phone from before has no swaps.
    const swap = (pool.swaps ?? []).find((s) => s.part === i);
    if (!swap) return changed(p, attributes);
    const usual = changed(swap.usual, attributes);
    if (swap.unless && on.includes(swap.unless)) return usual;
    const other = changed(swap.other, attributes);
    return other.value > usual.value ? other : usual;
  });
  return [...parts, ...adds.map((a) => ({ label: a.label, value: a.value }))];
}

export function total(pool: TestPool, willpower: number, modifiers: Modifier[] = [], on: readonly string[] = []): number {
  const own = partsOn(pool, on).reduce((sum, p) => sum + p.value, 0) - pool.parts.reduce((sum, p) => sum + p.value, 0);
  return pool.total + own + willpowerFor(pool, willpower) + changing(pool, modifiers).reduce((sum, m) => sum + m.amount, 0);
}

const part = (label: string, value: number) => (value < 0 ? `− ${label} ${-value}` : `${label} ${value}`);

/** What the Play View's trackers hold that a pool can count (issue #602): Morality, Beast traits and Derangement traits (#820). */
export type Trackers = { morality: number; beast: number; derangements?: number; charges?: Record<string, number> };

export function trackersOf(view: {
  morality: { value: number } | null;
  beast: { value: number };
  derangements?: { value: number } | null;
  charges?: { key: string; value: number }[];
}): Trackers {
  return {
    morality: view.morality?.value ?? 0,
    beast: view.beast.value,
    derangements: view.derangements?.value ?? 0,
    charges: Object.fromEntries((view.charges ?? []).map((c) => [c.key, c.value])),
  };
}

type Variant = TestPool["variants"][number];
/** An equipment quality a variant gives besides its parts (Killer Instincts' Brutal, issue #613). */
export type VariantQuality = Variant["qualities"][number];
/** A variant as it counts now: what it adds, or the whole pool used instead, and the qualities it gives. */
export type VariantNow = { when: string; parts: { label: string; value: number }[]; total: number; instead?: boolean; qualities?: VariantQuality[] };

/**
 * The variants to show now: one a switch holds against someone (Killer Instincts'
 * hunted target, issue #613) only while that switch is on. A Play View kept on the
 * phone from before it has no `switch`, so shows them all.
 */
export function variantsOn(pool: TestPool, on: readonly string[]): Variant[] {
  return pool.variants.filter((v) => !v.switch || on.includes(v.switch));
}

/**
 * What a tracked part counts now: Rampart of Faith's current Morality minus current
 * Beast traits (Vol. 2 p. 244), never below 0; Manic Episode's current Derangement
 * traits (Vol. 2 Issue 1 p. 71); Reaper's Due's stack against its mark (Vol. 2
 * p. 118, #826).
 */
export function trackedValue(tracked: Variant["tracked"][number], trackers: Trackers | undefined): number {
  if (tracked.tracks === "derangements") return trackers?.derangements ?? 0;
  // A power's stack (#826): Reaper's Due's points against the mark.
  if (tracked.tracks.startsWith("charge:")) return trackers?.charges?.[tracked.tracks] ?? 0;
  return Math.max(0, (trackers?.morality ?? 0) - (trackers?.beast ?? 0));
}

/**
 * A variant as it counts now. One that adds to the pool counts what the pool does
 * with what is on, and what the trackers hold (Rampart of Faith). One used instead
 * (Rockheart's Physical + Survival) is its own parts without Willpower, with the
 * modifiers and powers on that change this pool or its attribute, its own attribute
 * as the switches on change it (Flesh of the Corpse's Physical, #1287).
 */
export function variantNow(pool: TestPool, v: Variant, willpower: number, modifiers: Modifier[] = [], on: readonly string[] = [], trackers?: Trackers): VariantNow {
  if (v.instead) {
    const alone: TestPool = { ...pool, parts: v.parts, total: v.total, adds_willpower: false, willpower_floor: 0, variants: [], swaps: [] };
    return { when: v.when, parts: partsOn(alone, on).slice(0, v.parts.length), total: total(alone, willpower, modifiers, on), instead: true };
  }
  const tracked = v.tracked.map((t) => ({ label: t.label, value: trackedValue(t, trackers) }));
  const more = tracked.reduce((sum, t) => sum + t.value, 0);
  return { when: v.when, parts: [...v.parts, ...tracked], total: v.total + total(pool, willpower, modifiers, on) - pool.total + more, qualities: v.qualities ?? [] };
}

/** What a variant adds, "+4 Alacrity, −2 Injured", or the pool it is, "Physical 5 + Survival 3". */
export function variantText(v: VariantNow): string {
  if (v.instead) return v.parts.map((p) => `${p.label} ${p.value}`).join(" + ");
  return v.parts.map((p) => `${p.value >= 0 ? "+" : "−"}${Math.abs(p.value)} ${p.label}`).join(", ");
}

/** What a quality a variant gives does: "Brutal: win on the larger pool: exceptional success (p. 516)". */
export function qualityText(q: VariantQuality): string {
  return `${q.name}: ${q.play.charAt(0).toLowerCase()}${q.play.slice(1)} (${q.page})`;
}

/**
 * "Physical 6 + Dodge 3 + Slippery Customer 3", with Willpower where it counts, then
 * what the forms and powers on add ("+ Shape of the Beast 2"), then each modifier that is on.
 */
export function breakdown(pool: TestPool, willpower: number, modifiers: Modifier[] = [], on: readonly string[] = []): string {
  const own = partsOn(pool, on);
  const parts = own.slice(0, pool.parts.length).map((p) => part(p.label, p.value));
  if (pool.adds_willpower) parts.push(`Willpower ${willpowerFor(pool, willpower)}`);
  for (const p of own.slice(pool.parts.length)) parts.push(part(p.label, p.value));
  for (const m of changing(pool, modifiers)) parts.push(part(m.label, m.amount));
  return parts.join(" + ").replaceAll("+ −", "−");
}

/** What a modifier applies to, in words: "Social pools", "every attack", "Dodge". */
export function describePools(which: string, pools: TestPool[]): string {
  if (which === "all") return "every pool";
  if (which === "attack") return "every attack";
  if (which === "defense") return "every defence";
  if (which === "purpose") return "the challenges it's for";
  if (which.startsWith("pool:")) return pools.find((p) => p.key === which.slice("pool:".length))?.name ?? which.slice("pool:".length);
  return `${which} pools`;
}

/** "+2 Social pools, against mortals"; "+1 for its purpose, with the skill" */
export function describe(m: Pick<Modifier, "amount" | "pools" | "when">, pools: TestPool[]): string {
  const sign = m.amount < 0 ? "−" : "+";
  // A piece of miscellaneous gear's bonus is on the challenges it's for, which its when says.
  if (m.pools === "purpose") return `${sign}${Math.abs(m.amount)} ${m.when}`;
  return `${sign}${Math.abs(m.amount)} ${describePools(m.pools, pools)}${m.when ? `, ${m.when}` : ""}`;
}

/**
 * The pools to show now: a power's own test that deals damage (Psychic Assault,
 * issue #600) shows only while its switch is on, which using the power does.
 */
export function showing(pools: TestPool[], on: readonly string[]): TestPool[] {
  return pools.filter((p) => !p.switch || on.includes(p.switch));
}

/** The pools in their groups, in the order the page shows them. */
export function grouped(pools: TestPool[]): [string, TestPool[]][] {
  const groups = new Map<string, TestPool[]>();
  for (const p of pools) groups.set(p.group, [...(groups.get(p.group) ?? []), p]);
  return [...groups];
}

type Damage = NonNullable<TestPool["damage"]>;
/**
 * More damage from elsewhere: what the forms and powers on do to an attack (issue
 * #200), and the seam for a pool modifier that adds damage (#188), which nothing
 * passes yet. `exceptional` adds to what an exceptional success adds; `type` can
 * make the damage aggravated (Feral Claws).
 */
export type ExtraDamage = { label: string; value: number; exceptional?: number; type?: "normal" | "aggravated" };

/** What the forms and powers on do to this attack's damage. */
export function switchedDamage(damage: Damage, on: readonly string[]): ExtraDamage[] {
  return damage.switched.filter((s) => holds(s, on)).map((s) => ({ label: s.label, value: s.amount, exceptional: s.exceptional, type: s.type }));
}

export function damageTotal(damage: Damage, extra: ExtraDamage[] = []): number {
  return damage.total + extra.reduce((sum, e) => sum + e.value, 0);
}

const exceptionalOf = (damage: Damage, extra: ExtraDamage[]) => damage.exceptional + extra.reduce((sum, e) => sum + (e.exceptional ?? 0), 0);

const kindOf = (damage: Damage, extra: ExtraDamage[]) =>
  damage.type === "aggravated" || extra.some((e) => e.type === "aggravated") ? "aggravated damage" : "damage";

/** Damage that armour and Fortitude can't reduce (Psychic Assault, issue #600). */
const UNREDUCIBLE = ", nothing reduces it";

/**
 * One line for what a hit does, then an exceptional success (issue #371): "Damage 1
 * (unarmed) · exceptional 2", "Damage 2 (1 melee + 1 Might) · exceptional 3",
 * "Aggravated damage 1 (unarmed) · …", or "…, aggravated by Feral Claws · …". A
 * power's own damage (issue #600) is the power's alone, so it isn't broken down:
 * "Damage 4, nothing reduces it · exceptional 5".
 */
export function damageText(damage: Damage, extra: ExtraDamage[] = []): string {
  const all = [...damage.parts, ...extra.filter((e) => e.value)];
  const parts = all.length === 1 ? all[0]!.label : all.map((p) => `${p.value} ${p.label}`).join(" + ");
  const by = extra.filter((e) => e.type === "aggravated").map((e) => e.label);
  const now = damageTotal(damage, extra);
  const kind = damage.type === "aggravated" ? "Aggravated damage" : "Damage";
  const shown = damage.kind === "power" && all.length === 1 ? "" : ` (${parts})`;
  const reduced = damage.reducible === false ? UNREDUCIBLE : "";
  return `${kind} ${now}${shown}${by.length && damage.type !== "aggravated" ? `, aggravated by ${by.join(" and ")}` : ""}${reduced} · exceptional ${now + exceptionalOf(damage, extra)}`;
}

/** The short form for the printed sheet: "2 damage (4 on an exceptional success)". */
export function damageShort(damage: Damage, extra: ExtraDamage[] = []): string {
  const reduced = damage.reducible === false ? UNREDUCIBLE : "";
  return `${damageTotal(damage, extra)} ${kindOf(damage, extra)}${reduced} (${damageTotal(damage, extra) + exceptionalOf(damage, extra)} exceptional)`;
}

/** Spending Blood for Physical, said once over the Combat pools rather than under each (MET: VtM core p. 294). */
export function bloodNote(perTurn: number): string {
  return `Spend Blood for +1 Physical each, up to ${perTurn} a turn.`;
}

export const OTHER_TESTS = "Other tests";

/**
 * An Other test made on another attribute (issue #371): the storyteller names the
 * attribute, so the pool's first part becomes that one. What a form does to it
 * comes with the pool for every attribute, and counts by the part's name: Horrid
 * Form's −3 Mental and Social, or Divine Image's +2 Social to these alone (#1273).
 * A variant that adds to the pool moves with it (Keeper of a Sacred Text's +5,
 * #1285); one used instead is a pool of its own, so stays.
 */
export function withAttribute(pool: TestPool, attribute: string, rating: number): TestPool {
  const [first, ...rest] = pool.parts;
  if (!first || !["Physical", "Social", "Mental"].includes(first.label) || first.label === attribute) return pool;
  const shift = rating - first.value;
  const variants = pool.variants.map((v) => (v.instead ? v : { ...v, total: v.total + shift }));
  return { ...pool, parts: [{ label: attribute, value: rating }, ...rest], total: pool.total + shift, variants };
}

/** The groups with the fight first (Combat, whose attacks and Dodge a scene needs, then Defence), then the rest as they came. */
export function fightFirst(groups: [string, TestPool[]][]): [string, TestPool[]][] {
  const rank = (group: string) => ["Combat", "Defence"].indexOf(group) + 1 || 3;
  return [...groups].sort((a, b) => rank(a[0]) - rank(b[0]));
}

const isAttack = (pool: TestPool) => pool.key.startsWith("attack:");

/** The attacks with the highest totals now, best first; equal totals keep the book's order. */
export function topAttacks(pools: TestPool[], willpower: number, modifiers: Modifier[] = [], on: readonly string[] = [], count = 3): TestPool[] {
  const now = (p: TestPool) => total(p, willpower, modifiers, on);
  return pools
    .filter(isAttack)
    .sort((a, b) => now(b) - now(a))
    .slice(0, count);
}

/** "Unarmed 9 (2 dmg)": an attack's total and its damage with the forms and powers on. */
export function attackGlance(pool: TestPool, willpower: number, modifiers: Modifier[] = [], on: readonly string[] = []): string {
  const dmg = pool.damage ? ` (${damageTotal(pool.damage, switchedDamage(pool.damage, on))} dmg)` : "";
  return `${pool.name.replace(/ attack$/, "")} ${total(pool, willpower, modifiers, on)}${dmg}`;
}

/**
 * "Dodge 8 · vs Social 7 · vs Mental 7": Dodge, then each defence against a power.
 * Where armour makes Dodge differ by attack (issue #599), each comes after it:
 * "Dodge 8 (11 against firearms, 9 against Brawl, Melee and thrown weapons)".
 */
export function defenceGlance(pools: TestPool[], willpower: number, modifiers: Modifier[] = [], on: readonly string[] = []): string[] {
  const now = (p: TestPool) => total(p, willpower, modifiers, on);
  const dodge = pools
    .filter((p) => p.key === "dodge")
    .map((p) => {
      const split = situations(p, modifiers).map((s) => `${now(p) + s.parts.reduce((sum, part) => sum + part.value, 0)} ${s.when}`);
      return split.length ? `Dodge ${now(p)} (${split.join(", ")})` : `Dodge ${now(p)}`;
    });
  const resisting = pools.filter((p) => p.key.startsWith("defense:")).map((p) => `vs ${p.key.slice("defense:".length)} ${now(p)}`);
  return [...dodge, ...resisting];
}
