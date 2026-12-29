import type { components } from "../../api/schema";
import type { StatBlockSourceOut } from "../../api/types";
import type { PastedTrait } from "./sheetReader";
import { blockOf, isBlank, isMember, said, type Block, type Words } from "../statBlocks/blocks";
import { HEALTH, TEXT_MAX, type Extra, type CustomKind, type Giant, type Place, type ReadNpc, type SaidLine, type Specialization, type Track } from "./reader";

/**
 * A pasted NPC as staff leave it (#1693): what was read (reader.ts), what they changed, and
 * for one that updates an NPC, what the paste doesn't say, from that NPC. And its lines set
 * beside those Horatio works out, for staff to say whose each is to be.
 */

type Schemas = components["schemas"];
export type PastedNpcIn = Schemas["PastedNpcIn"];
export type Reviewed = Schemas["PastedReviewOut"];
export type SameName = Schemas["SameNameOut"];

/** A number of its own; null for Horatio's. */
type Own = number | null;

/** All that is made of it. */
export type Whole = {
  name: string;
  kind: string;
  custom: CustomKind | null;
  rating: number | null;
  count: number;
  giant: Giant;
  specializations: Specialization[];
  health: Own;
  willpower: Own;
  resource: Own;
  perTurn: Own;
  tracks: Track[];
  heals: string;
  resists: string;
  members: Record<number, string>;
  notes: string;
  /** A sheeted NPC's traits, and its health in its three parts. */
  traits: PastedTrait[];
  parts: Record<string, Own>;
};

/** A trait or clan as the troupe calls it (useClanName). */
type Named = (text: string) => string;
const asIs: Named = (text) => text;

/** What to do with one whose name the troupe has: an NPC's id is the one it updates. */
export type Clash = "skip" | "another" | { update: string };
export type Whose = "pasted" | "horatio";

/** What staff changed on one, and chose. */
export type Changes = {
  edits: Partial<Whole>;
  clash?: Clash;
  /** Left out of what is made. */
  out?: boolean;
  /** For each line that differs, by its key. */
  lines: Record<string, Whose>;
  /** Where each of its extras goes, by its place in the list, if not where it was put. */
  places: Record<number, Place>;
};
export const UNCHANGED: Changes = { edits: {}, lines: {}, places: {} };

export const NOTES_MAX = 10_000;
/** The most of them its notes can be: a sheeted NPC's are a line of its stat block, as it has no notes of its own. */
const notesMost = (npc: ReadNpc) => (npc.sheeted ? TEXT_MAX : NOTES_MAX);

export const updates = (changes: Changes) => (typeof changes.clash === "object" ? changes.clash.update : null);
/** Whether it is among those to be made. */
export const isIn = (changes: Changes) => !changes.out && changes.clash !== "skip";

/** What is made of it: staff's changes, then the paste, then the NPC it updates, then Horatio's. */
export function wholeOf(npc: ReadNpc, changes: Changes, same: SameName[] = []): Whole {
  const id = updates(changes);
  const now = (id && same.find((s) => s.character_id === id)?.stock) || null;
  const own = now?.numbers;
  // A guess at what the paste doesn't say gives way to what the NPC is.
  const guessed = (part: "kind" | "rating") => !!now && npc.unsaid.includes(part);
  const kindIsNow = guessed("kind");
  const read: Whole = {
    name: npc.name,
    kind: (kindIsNow ? now!.npc_kind : npc.kind) ?? "mortal",
    custom: (kindIsNow ? now!.custom_kind : npc.custom) ?? null,
    rating: (guessed("rating") ? now!.rating : npc.rating) ?? null,
    count: npc.count ?? now?.count ?? 1,
    giant: npc.giant ?? (now?.stats.size?.key as Giant | undefined) ?? "",
    specializations: npc.specializations ?? now?.specializations ?? [],
    health: npc.health ?? own?.health[0]?.own ?? null,
    willpower: npc.willpower ?? own?.willpower.own ?? null,
    resource: npc.resource ?? own?.resource_size.own ?? null,
    perTurn: npc.perTurn ?? own?.resource_per_turn.own ?? null,
    tracks: npc.tracks ?? own?.tracks.map((t) => ({ name: t.name, boxes: t.boxes })) ?? [],
    heals: npc.heals ?? own?.heals ?? "",
    resists: npc.resists ?? own?.resists ?? "",
    members: npc.members ?? own?.members ?? {},
    notes: npc.notes,
    traits: npc.traits ?? [],
    parts: npc.parts ?? {},
  };
  return { ...read, ...changes.edits };
}

const placeOf = (npc: ReadNpc, changes: Changes, i: number): Place => changes.places[i] ?? npc.extras[i]!.to;

/** Whether its stat block has this already, so there is nothing to keep. */
export function isMoot({ unless }: Extra, block: Block | null): boolean {
  if (!unless || !block) return false;
  if ("track" in unless) return block.lines.some((l) => l.own.tracks.some((t) => t.name === unless.track.name && t.boxes === unless.track.boxes));
  const has = new Set(block.powers.filter((p) => p.of === unless.of).map((p) => p.name.toLowerCase()));
  return unless.powers.every((p) => has.has(p.toLowerCase()));
}

/** Its stat block as Horatio has it, given what the server says it would be. */
export const ownBlock = (source: StatBlockSourceOut, named: Named = asIs) => blockOf({ ...source, changes: [] }, named);

/** Staff's notes on it, with what is to be kept there after them. */
export function notesOf(npc: ReadNpc, changes: Changes, whole: Whole, block: Block | null = null): string {
  const extras = npc.extras.filter((e, i) => placeOf(npc, changes, i) === "notes" && !isMoot(e, block)).map((e) => e.text);
  return [whole.notes.trim(), ...extras].filter(Boolean).join("\n");
}

/** The server's limits (api/pasted_npcs.py, api/npcs.py): past one it would refuse to look any of them over. */
const MOST = { name: 200, rating: 20, boxes: 100, tracks: 10, specializations: 20, traits: 200, kind: 60, resource: 40 };
const within = (n: Own) => (n === null ? null : Math.min(n, MOST.boxes));

/** Its custom kind, whole enough for the server while staff are still filling it in. */
const customOf = (c: CustomKind | null): CustomKind | null =>
  c && { ...c, name: c.name.trim().slice(0, MOST.kind) || "Unnamed", resource: { ...c.resource, name: c.resource.name.trim().slice(0, MOST.resource) || "Unnamed" } };

/**
 * What the server is sent for one, but for its lines, to say what it would be. What is still to
 * be filled in, or is past a limit, is sent as something the server takes: problemOf says what
 * is wrong, and it isn't made until that is put right.
 */
export function requestOf(npc: ReadNpc, changes: Changes, same?: SameName[]): PastedNpcIn {
  const w = wholeOf(npc, changes, same);
  return {
    name: w.name.trim().slice(0, MOST.name) || "Unnamed",
    npc_kind: w.kind,
    custom_kind: w.kind === "custom" ? customOf(w.custom) : null,
    rating: Math.min(MOST.rating, Math.max(1, w.rating ?? 1)),
    traits: npc.sheeted ? w.traits.slice(0, MOST.traits) : null,
    count: npc.sheeted ? 1 : w.count,
    size: w.giant || null,
    specializations: w.specializations.slice(0, MOST.specializations),
    // A sheeted NPC's go with its lines (linesOf).
    notes: npc.sheeted ? "" : notesOf(npc, changes, w).slice(0, NOTES_MAX),
    numbers: {
      health: npc.sheeted
        ? Object.fromEntries(Object.entries(w.parts).flatMap(([part, n]) => (n === null ? [] : [[part, within(n)!]])))
        : w.health === null
          ? {}
          : { [HEALTH]: within(w.health)! },
      willpower: within(w.willpower),
      resource_size: within(w.resource),
      resource_per_turn: within(w.perTurn),
      // One it has already, by name, keeps what is marked on it (the server finds it).
      tracks: w.tracks
        .filter((t) => t.name.trim())
        .slice(0, MOST.tracks)
        .map((t) => ({ id: "", name: t.name.trim(), boxes: within(t.boxes)! })),
      heals: w.heals.trim(),
      resists: w.resists.trim(),
      members: Object.fromEntries(Object.entries(w.members).filter(([n, name]) => Number(n) <= w.count && name.trim())),
    },
    lines: [],
    put_back: [],
    update: updates(changes),
    another: changes.clash === "another",
  };
}

// --- its lines -----------------------------------------------------------------------------------

/** Lines Horatio works out from its kind, rating, specialisations and traits: with those changed here, the paste's are out of date. */
const WORKED_OUT = new Set(["kind", "specialisations", "powers", "pools", "combat", "size", "attributes", "morality", "defences"]);
const isWorkedOut = (key: string) => WORKED_OUT.has(key) || key.startsWith("traits:") || key.startsWith("attack:");
const DECIDING = ["kind", "custom", "rating", "specializations", "giant", "traits"] as const;

/** A line of the paste that isn't what Horatio works out. */
export type Difference = {
  key: string;
  /** What the line is, where staff choose. */
  about: string;
  pasted: SaidLine & { explained?: boolean };
  /** Horatio's own line. */
  own: Words;
  whose: Whose;
};

const POOL = /^(.*) (\d{1,3})$/;

/** Horatio's "Initiative 8. Brawl 13. Dodge 13." with the pools typed by hand in it; null if they are the same. */
function combatSaid(npc: ReadNpc, own: Words, stats: NonNullable<StatBlockSourceOut["stock"]>["stats"]): string | null {
  const now = own.text.replace(/\.$/, "").split(". ").flatMap((p) => {
    const m = POOL.exec(p);
    return m ? [{ name: m[1]!, total: Number(m[2]) }] : [];
  });
  let differs = false;
  for (const p of npc.pools) {
    if (!p.name || p.name === "specialised") continue;
    const name = p.name === "Athletics" ? "Thrown or bow" : p.name;
    const here = now.find((x) => x.name === name);
    const usual = here?.total ?? stats.skill_pools.find((s) => s.name === p.name)?.pool ?? stats.pool;
    if (usual === p.total) continue;
    differs = true;
    if (here) here.total = p.total;
    else now.splice(Math.max(1, now.length - 1), 0, { name, total: p.total });
  }
  return differs ? now.map((p) => `${p.name} ${p.total}`).join(". ") + "." : null;
}

/** The lines a paste typed by hand says otherwise than Horatio. */
function looseLines(npc: ReadNpc, block: Block, source: StatBlockSourceOut): SaidLine[] {
  const stats = source.stock?.stats;
  const own = (key: string) => block.lines.find((l) => l.key === key)?.own;
  if (!stats) return [];
  const found: SaidLine[] = [];
  const combat = own("combat") && combatSaid(npc, own("combat")!, stats);
  if (combat) found.push({ key: "combat", label: "", text: combat });
  const pool = npc.pools.find((p) => !p.name)?.total;
  if (pool !== undefined) {
    const specialised = npc.pools.find((p) => p.name === "specialised")?.total ?? stats.skill_pools[0]?.pool;
    found.push({ key: "pools", label: "Pools", text: `${pool}${specialised ? `, specialised ${specialised}` : ""}` });
  }
  const powers = [...stats.powers.map((p) => ({ name: p.name, text: `${p.name} ${p.dots}` })), ...stats.built_in.map((p) => ({ name: p.name, text: p.name }))];
  let differs = false;
  for (const p of npc.powers) {
    const text = p.dots === null ? p.name : `${p.name} ${p.dots}`;
    const here = powers.find((x) => x.name === p.name);
    if (here ? p.dots === null || here.text === text : false) continue;
    differs = true;
    if (here) here.text = text;
    else powers.push({ name: p.name, text });
  }
  if (differs) found.push({ key: "powers", label: "Powers", text: powers.map((p) => p.text).join(", ") });
  return found;
}

/** What is on its stat block now, for one it updates; else nothing. */
const changedNow = (source: StatBlockSourceOut, key: string) => source.changes.some((c) => c.line === key);

const LABELLED = /^([^:\n]{1,80}): (.*)$/s;

/** Its lines that aren't as Horatio has them, given what the server says it would be. */
export function differences(npc: ReadNpc, changes: Changes, source: StatBlockSourceOut, named: Named = asIs): Difference[] {
  // Horatio's own lines, without what staff changed on the NPC it updates.
  const block = ownBlock(source, named);
  const edited = DECIDING.some((k) => changes.edits[k] !== undefined);
  const found: Difference[] = [];
  const add = (pasted: Difference["pasted"], about: string, own: Words) =>
    found.push({ key: pasted.key, about, pasted, own, whose: changes.lines[pasted.key] ?? (edited && isWorkedOut(pasted.key) ? "horatio" : "pasted") });
  const count = source.stock?.count ?? 1;
  for (const line of [...npc.lines, ...(npc.copied ? [] : looseLines(npc, block, source))]) {
    if (isMember(line.key) && Number(line.key.slice("member:".length)) > count) continue;
    const mine = block.lines.find((l) => l.key === line.key);
    if (!mine) {
      // An attack that isn't among those Horatio works out.
      if (line.text) add(line, line.label, { label: "", text: "", tracks: [] });
      continue;
    }
    const boxes = isMember(line.key) || line.key === "tracks" || line.key === "health";
    const same = boxes ? !line.text.trim() && !(line.key === "tracks" && line.label) : said({ ...line, tracks: [] }) === said(mine.own);
    if (!same) add(line, mine.about, mine.own);
  }
  // Copy leaves out only what staff did.
  if (npc.copied)
    for (const l of block.lines)
      if (!isBlank(l.own) && !l.own.tracks.length && !l.staffOnly && !["heals", "resists", "own"].includes(l.key) && !npc.lines.some((x) => x.key === l.key))
        add({ key: l.key, label: "", text: "" }, l.about, l.own);
  return found;
}

/** The lines sent with it: the paste's where staff chose them, and its extras kept on its stat block. */
export function linesOf(npc: ReadNpc, changes: Changes, source: StatBlockSourceOut, named: Named = asIs): Pick<PastedNpcIn, "lines" | "put_back"> {
  const block = ownBlock(source, named);
  const lines: PastedNpcIn["lines"] = [];
  const differing = differences(npc, changes, source, named);
  const notes = npc.sheeted ? notesOf(npc, changes, wholeOf(npc, changes), block) : "";
  if (notes) lines.push({ line: "notes", label: "Staff notes", text: notes, explained: false, replaced: "" });
  for (const d of differing) if (d.whose === "pasted") lines.push({ line: d.key, label: d.pasted.label, text: d.pasted.text, explained: false, replaced: said(d.own) });
  const taken = new Set([...source.changes.map((c) => c.line), ...lines.map((l) => l.line)]);
  let n = 1;
  npc.extras.forEach((e, i) => {
    if (placeOf(npc, changes, i) !== "block" || e.text.length > TEXT_MAX || isMoot(e, block)) return;
    const m = LABELLED.exec(e.text);
    const [label, text] = m ? [m[1]!, m[2]!] : ["", e.text];
    // What one of its powers does, as Copy has it after its other lines.
    const power = m && block.powers.find((p) => p.name === label);
    if (power && !lines.some((l) => l.line === power.key)) {
      const explained = !!power.summary && text.startsWith(power.summary);
      lines.push({ line: power.key, label: "", text: explained ? text.slice(power.summary.length).trim() : text, explained, replaced: power.summary });
      return;
    }
    // The same line, already there on the NPC it updates.
    if (source.changes.some((c) => c.label === label && c.text === text)) return;
    let key = "own";
    while (taken.has(key)) key = `pasted:${n++}`;
    taken.add(key);
    lines.push({ line: key, label, text, explained: false, replaced: "" });
  });
  // Lines the paste has as Horatio does, or that staff want so, go back to his on one it updates.
  const mine = [...npc.lines.map((l) => l.key), ...differing.map((d) => d.key)].filter((key) => !lines.some((l) => l.line === key));
  return { lines, put_back: [...new Set(mine)].filter((key) => changedNow(source, key)) };
}

// --- what stops one being made ---------------------------------------------------------------------

/** Why it can't be made yet, for staff to put right; null when it can. */
export function problemOf(npc: ReadNpc, changes: Changes, review: Reviewed | undefined): string | null {
  const w = wholeOf(npc, changes, review?.same_name);
  if (!w.name.trim()) return "Give it a name.";
  if (w.name.trim().length > MOST.name) return `Its name is over ${MOST.name} letters: shorten it.`;
  if (!npc.sheeted && w.rating === null) return "Choose its rating.";
  if (!npc.sheeted && (w.rating! < 1 || w.rating! > MOST.rating)) return "Choose another rating.";
  if (w.traits.length > MOST.traits) return `A sheet can have ${MOST.traits} traits at most: remove some.`;
  if ([...Object.values(w.parts), w.health, w.willpower, w.resource, w.perTurn, ...w.tracks.map((t) => t.boxes)].some((n) => (n ?? 0) > MOST.boxes)) return `It can have ${MOST.boxes} boxes of anything at most.`;
  if (w.tracks.length > MOST.tracks) return `It can have ${MOST.tracks} extra tracks at most: remove some.`;
  if (w.specializations.length > MOST.specializations) return `It can have ${MOST.specializations} specialisations at most: remove some.`;
  if (w.tracks.some((t) => !t.name.trim())) return "Give each extra track a name, or remove it.";
  if (w.kind === "custom" && !w.custom?.name.trim()) return "Say what kind it is.";
  if (w.kind === "custom" && !w.custom?.resource.name.trim()) return "Say what it spends.";
  const block = review?.source ? ownBlock(review.source) : null;
  if (notesOf(npc, changes, w, block).length > notesMost(npc)) return `Its staff notes pass ${notesMost(npc).toLocaleString("en-GB")} letters: leave some of it out.`;
  if (review?.same_name.length && changes.clash === undefined) return "Choose what to do with its name, which the troupe has already.";
  if (review?.refused.length) return "Take off each trait the troupe’s rules don’t let it have, marked above.";
  return review?.error ?? null;
}
