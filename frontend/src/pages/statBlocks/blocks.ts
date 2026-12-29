import type { EncounterSheetOut, StatBlockSourceOut, TestPool, TurnOut } from "../../api/types";
import { ordinal } from "../character/embrace";
import { itemPools, stockPools } from "../play/carried";
import { equipmentModifiers } from "../play/equipped";
import { damageShort, situations, switchedDamage, topAttacks, total, variantNow, variantsOn, type Modifier } from "../play/pools";
import { byInitiative, stockRank, type Rank } from "../play/scene";
import { bracketed, specialtiesByParent, specialtyName } from "../printSpecialties";
import { attacksText } from "../troupe/stockNpcs";
import { pageText } from "../troupe/bookPage";

/**
 * NPCs' stat blocks, and a scene's encounter sheet (#1692), as lines: the page, both
 * copies (copies.ts) and the printed sheet all show these, so they can't disagree. Each
 * line has a key that stays the same, which staff's own words for it are kept by, and
 * says what Horatio works out as well as what shows.
 */

/** What a row of boxes counts, which gives its colour. Each row is named too, as colours don't print in black and white. */
export type BoxKind = "health" | "healthy" | "injured" | "incapacitated" | "blood" | "willpower" | "other";

/** A row of boxes to tick: "Blood (1/round)", 10. */
export type Track = { name: string; boxes: number; kind: BoxKind };

/** What a line says: "Pools: 8, specialised 13", or boxes, after a member's name. */
export type Words = { label: string; text: string; tracks: Track[] };

export type Line = Words & {
  key: string;
  /** What it is called where staff change it. */
  about: string;
  /** Horatio's own, which a changed line can be put back to. */
  own: Words;
  /** In staff's words: for good or for this scene, and whether Horatio's has changed since. */
  changed: { forGood: boolean; since: boolean } | null;
  /** Staff's notes on the NPC, left out unless asked for. */
  staffOnly?: boolean;
};

/** One of its powers: a name, with what it does or staff's note only where they ask. */
export type BlockPower = { key: string; of: string; name: string; summary: string; explained: boolean; note: string; since: boolean; replaced: string };

export type Block = {
  id: string;
  /** "Dockside Bruisers × 2". */
  name: string;
  lines: Line[];
  powers: BlockPower[];
};

/** Someone's line in the turn order. */
export type Turn = {
  id: string;
  name: string;
  initiative: number;
  /** With Celerity active, for one whose sheet has it. */
  celerity: { initiative: number; rounds: number } | null;
  /** Their best attack and Dodge: "Brawl 13. Dodge 13". An NPC's can be changed. */
  line: Line;
  npc: boolean;
};

export type Encounter = { name: string; tactics: string; turns: Turn[]; blocks: Block[] };

/** A trait or clan as the troupe calls it. */
type Named = (text: string) => string;

/** The turn order's words for an NPC, kept with its stat block but shown only there. */
export const TURN = "turn";

const CELERITY = ["Celerity"];

const words = (label: string, text: string, tracks: Track[] = []): Words => ({ label, text, tracks });

/** The words of a line on their own, to compare it by: "Rusty · Health 4 · Blood (1/round) 10". Nothing for one that is only a heading. */
export function said(w: Words): string {
  if (isBlank(w)) return "";
  return [w.label, ...w.tracks.map((t) => `${t.name} ${t.boxes}`), w.text].filter(Boolean).join(" · ");
}

export const isBlank = (w: Words) => !w.text && !w.tracks.length;

type Drafted = { key: string; about: string; own: Words; staffOnly?: boolean };

const draft = (key: string, about: string, own: Words): Drafted => ({ key, about, own });

/** A member of a group's line of boxes. Its name is set with the NPC's own numbers (#1691), and only there, so the Play View, scenes and this call it the same. */
export const isMember = (key: string) => key.startsWith("member:");

/** A line with staff's words in place of Horatio's; its boxes, and a member's name, stay the NPC's own. */
function withChange(d: Drafted, source: Pick<StatBlockSourceOut, "changes">): Line {
  const change = source.changes.find((c) => c.line === d.key);
  if (!change) return { ...d, ...d.own, changed: null };
  return { ...d, label: isMember(d.key) ? d.own.label : change.label, text: change.text, tracks: d.own.tracks, changed: { forGood: change.for_good, since: change.replaced !== said(d.own) } };
}

const attackName = (pool: TestPool) => {
  const skill = pool.key.slice("attack:".length);
  return skill === "Athletics" ? "Thrown or bow" : skill;
};

type Counting = { willpower: number; modifiers: Modifier[] };

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** "13 (18 with Celerity active, 15 against firearms)": a pool's total, then each total that holds only sometimes. */
function poolText(pool: TestPool, { willpower, modifiers }: Counting): string {
  const now = total(pool, willpower, modifiers);
  const celerity = total(pool, willpower, modifiers, CELERITY);
  const sometimes = [
    ...(celerity !== now ? [`${celerity} with Celerity`] : []),
    ...variantsOn(pool, [])
      .filter((v) => !v.tracked.length)
      .map((v) => `${variantNow(pool, v, willpower, modifiers).total} ${lowerFirst(v.when)}`),
    ...situations(pool, modifiers).map((s) => `${now + s.parts.reduce((sum, p) => sum + p.value, 0)} ${s.when}`),
  ];
  return `${now}${sometimes.length ? ` (${sometimes.join(", ")})` : ""}`;
}

/** "Brawl 17, 2 damage (3 exceptional)", as Horatio works damage out; what Celerity does to it after. */
function attackWords(pool: TestPool, counting: Counting): string {
  if (!pool.damage) return poolText(pool, counting);
  const fast = switchedDamage(pool.damage, CELERITY);
  const usual = damageShort(pool.damage);
  return `${poolText(pool, counting)}, ${usual}${fast.length ? `; with Celerity ${damageShort(pool.damage, fast)}` : ""}`;
}

type Numbers = StatBlockSourceOut["numbers"];

/** A row of boxes for what it spends, "Blood (1/round)"; none for one with nothing to spend. */
const resourceTrack = (n: Numbers): Track => ({
  name: `${n.resource_name}${n.resource_per_turn.now ? ` (${n.resource_per_turn.now}/round)` : ""}`,
  boxes: n.resource_name ? n.resource_size.now : 0,
  kind: "blood",
});
const willpowerTrack = (n: Numbers): Track => ({ name: "Willpower", boxes: n.willpower.now, kind: "willpower" });
/** Those staff gave it, such as armour. */
const extraTracks = (n: Numbers): Track[] => n.tracks.map((t) => ({ name: t.name, boxes: t.boxes, kind: "other" }));

/** Staff's reminders beside its health, for one that has them. */
const besideHealth = (n: Numbers): Drafted[] => [
  ...(n.heals ? [draft("heals", "How it heals", words("Heals", n.heals))] : []),
  ...(n.resists ? [draft("resists", "What it resists", words("Resists", n.resists))] : []),
];

const HEALTH: Record<string, BoxKind> = { Healthy: "healthy", Injured: "injured", Incapacitated: "incapacitated" };

/** Lines staff write if they like, blank until then. */
const OWN = [draft("own", "A line of your own", words("", ""))];

// --- a Stock NPC's -----------------------------------------------------------------------------

type Stock = NonNullable<StatBlockSourceOut["stock"]>;

/** Its best attacks: each skill it specialises in, or one pool for them all. */
function stockAttacks(stock: Stock): string[] {
  const best = topAttacks(stockPools(stock.stats), 0, [], [], 9).filter((p) => p.total > stock.stats.pool);
  return best.length ? best.map((p) => `${attackName(p)} ${p.total}`) : [`Attacks ${stock.stats.pool}`];
}

function stockLines(source: StatBlockSourceOut, stock: Stock): Drafted[] {
  const { stats, count } = stock;
  const { numbers } = source;
  const memberName = (n: number) => numbers.members[n] ?? `Member ${n}`;
  const tracks: Track[] = [
    { name: "Health", boxes: numbers.health.reduce((sum, h) => sum + h.now, 0), kind: "health" as const },
    resourceTrack(numbers),
    willpowerTrack(numbers),
    // Its kind's own counters (True Faith), kept for a single Stock NPC only.
    ...(count > 1 ? [] : stats.pools.map((p) => ({ name: p.name, boxes: p.most, kind: "other" as const }))),
    ...extraTracks(numbers),
  ].filter((t) => t.boxes > 0);
  const members = Array.from({ length: count }, (_, i) => i + 1);
  const skill = stats.skill_pools[0]?.pool;
  const dodge = stockPools(stats).find((p) => p.key === "dodge")!;
  const holder = stock.item_members ?? {};
  const pools = stockPools(stats);
  const items = source.items.map((item) => {
    const uses = itemPools(item, { pools, physical: stats.pool });
    const by = holder[item.id];
    return `${item.name}${uses.length ? ` (${uses.join("; ")})` : ""}${by ? `, ${memberName(by)}` : ""}`;
  });
  return [
    draft("kind", "Its kind, after its name", words("", `Stock ${stats.rating} ${source.npc_kind_name ?? stock.kind.name}`)),
    ...(count > 1
      ? members.map((n) => draft(`member:${n}`, memberName(n), words(memberName(n), "", tracks)))
      : [draft("tracks", "Health and resources", words("", "", tracks))]),
    ...besideHealth(numbers),
    draft(
      "specialisations",
      "Specialisations",
      words("Specialisations", stock.specializations.map((s) => s.name).join(", ")),
    ),
    draft("powers", "Powers", words("Powers", [...stats.powers.map((p) => `${p.name} ${p.dots}`), ...stats.built_in.map((p) => p.name)].join(", "))),
    draft("pools", "Pools", words("Pools", `${stats.pool}${skill ? `, specialised ${skill}` : ""}`)),
    draft("combat", "Initiative, attacks and Dodge", words("", [`Initiative ${stats.pool}`, ...stockAttacks(stock), `Dodge ${dodge.total}`].join(". ") + ".")),
    // The book gives a Stock NPC's damage nowhere Horatio works out, so staff write it.
    draft("damage", "Damage, which Horatio doesn't work out for a Stock NPC", words("Damage", "")),
    draft("size", "Size", words("", stats.size ? `${stats.size.name}. ${attacksText(stats.attacks)}.` : "")),
    draft("items", "What it carries", words("Carries", items.join(", "))),
    { ...draft("notes", "Staff notes", words("Staff notes", stock.notes.trim())), staffOnly: true },
  ];
}

// --- a sheeted NPC's ---------------------------------------------------------------------------

type Sheet = NonNullable<StatBlockSourceOut["sheet"]>;
type Trait = Sheet["traits"][number];

/** Categories with a line of their own below, or nothing to say on a stat block. */
const APART = new Set([
  "clan", "archetype", "sect", "faction", "attributes", "focus_physicals", "focus_mentals", "focus_socials",
  "health_levels", "willpower_sources", "status_traits", "extra_in_clan_disciplines", "paths",
]);

const FOCUS: Record<string, string> = { Physical: "focus_physicals", Social: "focus_socials", Mental: "focus_mentals" };

const of = (sheet: Sheet, category: string) => sheet.traits.filter((t) => t.category === category);

const traitName = (t: Trait) => (t.specializes ? specialtyName(t) : t.detail ? `${t.name}: ${t.detail}` : t.name);

function sheetLines(source: StatBlockSourceOut, sheet: Sheet, named: Named): Drafted[] {
  const { numbers } = source;
  const willpower = numbers.willpower.now;
  const modifiers: Modifier[] = [...sheet.modifiers, ...equipmentModifiers(sheet.equipment, sheet.equipped)];
  const counting = { willpower, modifiers };
  // A power's own test is on the Play View only while the power is.
  const pools = sheet.pools.filter((p) => !p.switch);
  const pool = (key: string) => pools.find((p) => p.key === key);
  const physical = of(sheet, "attributes").find((t) => t.name === "Physical")?.rating ?? 0;
  const clan = named(of(sheet, "clan")[0]?.name ?? "");
  const vampire = source.npc_kind_name === "Vampire";
  const kind = [!vampire && source.npc_kind_name, clan, source.generation && `${ordinal(source.generation)} generation`].filter(Boolean).join(", ");
  const { blood } = sheet;
  const specialties = specialtiesByParent(sheet.traits);
  const rest = new Map<string, { name: string; traits: Trait[] }>();
  for (const t of sheet.traits) {
    if (APART.has(t.category) || (t.specializes && !specialties.orphans.includes(t))) continue;
    rest.set(t.category, { name: t.category_name, traits: [...(rest.get(t.category)?.traits ?? []), t] });
  }
  const powers = (name: string) => source.powers.filter((p) => p.of === name).map((p) => p.name);
  const traitText = (t: Trait) => {
    const more = bracketed(t.category === "disciplines" ? powers(t.name) : specialties.of(t));
    return `${named(traitName(t))}${t.rating !== null && t.category !== "merits" && t.category !== "flaws" ? ` ${t.rating}` : ""}${more && ` ${more}`}`;
  };
  // Its best attack, and any other of its best it has the skill for.
  const attacks = topAttacks(pools, willpower, modifiers).filter((p, i) => i === 0 || p.parts.slice(1).some((part) => part.value > 0));
  const resisting = pools.filter((p) => p.key.startsWith("defense:"));
  const [initiative, dodge] = [pool("initiative"), pool("dodge")];
  const held = { equipment: sheet.equipment.map((i) => ({ ...i, hands: i.facts.hands ?? null })), equipped: sheet.equipped, powers: [] };
  const items = sheet.equipment.map((item) => {
    const uses = itemPools(item, { pools, physical, willpower, own: sheet.modifiers, held });
    return `${item.name}${uses.length ? ` (${uses.join("; ")})` : ""}`;
  });
  return [
    draft("kind", "Its kind, after its name", words("", kind)),
    draft(
      "health",
      "Health",
      words("Health", "", numbers.health.filter((h) => h.now > 0).map((h) => ({ name: h.name, boxes: h.now, kind: HEALTH[h.name] ?? "health" }))),
    ),
    draft(
      "tracks",
      "Resources and extra tracks",
      words(
        "",
        "",
        [
          resourceTrack(numbers),
          // A ghoul's resource is its vitae; the rest is human Blood it can't spend (MET: VtM core p. 297).
          ...(blood.pool ? [{ name: "Human Blood", boxes: blood.pool - numbers.resource_size.now, kind: "other" as const }] : []),
          willpowerTrack(numbers),
          ...extraTracks(numbers),
        ].filter((t) => t.boxes > 0),
      ),
    ),
    ...besideHealth(numbers),
    draft(
      "attributes",
      "Attributes",
      words(
        "Attributes",
        ["Physical", "Social", "Mental"]
          .map((name) => `${name} ${of(sheet, "attributes").find((t) => t.name === name)?.rating ?? 0} ${bracketed(of(sheet, FOCUS[name]!).map((f) => f.name))}`.trim())
          .join(", "),
      ),
    ),
    ...[...rest].map(([category, { name, traits }]) => draft(`traits:${category}`, name, words(name, traits.map(traitText).join(", ")))),
    draft("morality", "Morality", words("Morality", of(sheet, "paths").map((t) => `${t.name} ${t.rating ?? ""}`.trim()).join(", "))),
    draft(
      "combat",
      "Initiative and Dodge",
      words("", [initiative && `Initiative ${poolText(initiative, counting)}`, dodge && `Dodge ${poolText(dodge, counting)}`].filter(Boolean).map((t) => `${t}.`).join(" ")),
    ),
    ...attacks.map((p) => draft(p.key, `${attackName(p)} attack`, words(attackName(p), attackWords(p, counting)))),
    draft(
      "defences",
      "Defences",
      words("Defences", resisting.map((p) => `${p.key.slice("defense:".length)} ${poolText(p, counting)}`).join(", ") + (willpower && resisting.some((p) => p.adds_willpower) ? ", at full Willpower" : "")),
    ),
    draft("items", "What it carries", words("Carries", items.join(", "))),
    // It has no notes of its own, as a Stock NPC does, so staff's are only here.
    { ...draft("notes", "Staff notes", words("Staff notes", "")), staffOnly: true },
  ];
}

// --- blocks and sheets -------------------------------------------------------------------------

const summaryOf = (p: { note: string; page?: string | null }) => `${p.note}${p.page ? ` (${pageText(p.page)})` : ""}`;

/** An NPC's stat block, with staff's changes in it. */
export function blockOf(source: StatBlockSourceOut, named: Named = (t) => t): Block {
  const { stock, sheet } = source;
  const drafted = [...(stock ? stockLines(source, stock) : sheet ? sheetLines(source, sheet, named) : []), ...OWN];
  // Staff's words for a line Horatio no longer has (an attack no longer among its best)
  // stay, saying so, rather than vanish. A member who is gone from the group goes.
  const known = new Set([...drafted.map((d) => d.key), TURN]);
  const left = source.changes
    .filter((c) => !known.has(c.line) && !c.line.startsWith("power:") && !isMember(c.line) && c.text)
    .map((c) => draft(c.line, c.label || "A line Horatio no longer has", words("", "")));
  return {
    id: source.character_id,
    name: `${source.name}${stock && stock.count > 1 ? ` × ${stock.count}` : ""}`,
    lines: [...drafted, ...left].map((d) => withChange(d, source)),
    powers: source.powers.map((p) => {
      const change = source.changes.find((c) => c.line === p.key);
      const summary = summaryOf(p);
      return {
        key: p.key,
        of: p.of,
        name: p.name,
        summary,
        explained: !!change?.explained,
        note: change?.text ?? "",
        since: !!change?.explained && change.replaced !== summary,
        replaced: change?.replaced ?? "",
      };
    }),
  };
}

/** Whether staff have notes on it, to leave in a copy or out. */
export const hasNotes = (block: Block) => block.lines.some((l) => l.staffOnly && !isBlank(l));

/** The words after its name: "Stock 4 Vampire". */
export const kindOf = (block: Block) => block.lines.find((l) => l.key === "kind")?.text ?? "";

/** The lines a block shows, copied and printed, after its name: none that is blank, staff's notes only if asked for, then the powers to explain. */
export function shownLines(block: Block, notes = false): (Words & { key: string })[] {
  return [
    ...block.lines.filter((l) => l.key !== "kind" && !isBlank(l) && (notes || !l.staffOnly)),
    ...block.powers
      .filter((p) => p.explained || p.note)
      .map((p) => ({ key: p.key, ...words(p.name, [p.explained && p.summary, p.note].filter(Boolean).join(" ")) })),
  ];
}

function rankOf(turn: TurnOut, stock: Stock | undefined, initiative: number): Rank {
  if (stock) return stockRank(stock.stats.pool);
  const { Mental = 0, Physical = 0, Social = 0 } = turn.attributes;
  const from = turn.pools.find((p) => p.key === "initiative")?.parts[0]?.label ?? "";
  return { initiative, mental: Mental, physical: Physical, social: Social, focus: turn.focused.includes(from) };
}

/** A scene's encounter sheet: everyone in turn order (as the scene sorts them), then a block for each NPC. */
export function encounterOf(sheet: EncounterSheetOut, named: Named = (t) => t): Encounter {
  const sources = new Map(sheet.blocks.map((b) => [b.character_id, b]));
  const turns = sheet.turns.map((t): { turn: Turn; rank: Rank } => {
    const source = sources.get(t.character_id);
    const stock = source?.stock ?? undefined;
    const pools = stock ? stockPools(stock.stats) : t.pools;
    const modifiers: Modifier[] = [...t.modifiers, ...equipmentModifiers(t.equipped, t.equipped.map((i) => i.id))];
    const sum = (key: string, on: readonly string[] = []) => {
      const found = pools.find((p) => p.key === key);
      return found ? total(found, 0, modifiers, on) : 0;
    };
    const initiative = sum("initiative");
    const [best] = topAttacks(pools, 0, modifiers, [], 1);
    // With no specialisation a Stock NPC's attacks are all its test pool.
    const attack = stock ? stockAttacks(stock)[0] : best && `${attackName(best)} ${total(best, 0, modifiers)}`;
    const own = words("", [attack, `Dodge ${sum("dodge")}`].filter(Boolean).join(". "));
    const line = withChange(draft(TURN, "Best attack and Dodge", own), source ?? { changes: [] });
    return {
      turn: {
        id: t.character_id,
        name: source ? blockOf(source, named).name : t.name,
        initiative,
        celerity: t.celerity_rounds ? { initiative: sum("initiative", CELERITY), rounds: t.celerity_rounds } : null,
        line,
        npc: !!source,
      },
      rank: rankOf(t, stock, initiative),
    };
  });
  const ranks = Object.fromEntries(turns.map((t) => [t.turn.id, t.rank]));
  const by = new Map(turns.map((t) => [t.turn.id, t.turn]));
  const order = byInitiative(sheet.turns.map((t) => t.character_id), ranks);
  return {
    name: sheet.scene_name,
    tactics: sheet.tactics,
    turns: order.map((id) => by.get(id)!),
    // In turn order too, so the block to look at next is the next one down.
    blocks: order.flatMap((id) => (sources.has(id) ? [blockOf(sources.get(id)!, named)] : [])),
  };
}
