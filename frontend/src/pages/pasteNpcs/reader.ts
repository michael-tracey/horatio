import type { components } from "../../api/schema";
import type { NpcKind } from "../troupe/npcKinds";
import { ELDER, GROUP_MAX, INFERNAL_INVESTMENT, SIZES } from "../troupe/stockNpcs";
import { copiedRows, GAP, isBox, rowsIn, type CopiedRows, type Row, type Rows } from "./boxes";
import { ALSO, apart, KIND_WITHIN, KINDS_ALSO, nameMeant, plain, type Match } from "./words";

/**
 * Pasted stat blocks, read (#1693): what Copy gives (statBlocks/copies.ts describes it), which
 * reads back as the same NPC, and looser ones staff typed by hand. By plain rules, on this page:
 * nothing is sent anywhere to be read.
 *
 * What is uncertain is a guess, with what it was read from, for staff to check. What has no
 * place is never dropped: it is an `Extra` of its NPC, or `leftOut` of them all, with the text.
 *
 * Every pattern here matches in one pass, or on a piece held to a short length first, so no
 * text can keep the page reading.
 */

export type Specialization = components["schemas"]["Specialization"];
export type CustomKind = components["schemas"]["CustomKind"];
export type Giant = (typeof SIZES)[number]["key"] | "";

/** What names are read against: the troupe's kinds, and its rules' skills, disciplines, clans and elder powers. */
export type Book = {
  kinds: NpcKind[];
  skills: string[];
  disciplines: string[];
  clans: string[];
  elders: string[];
  /** Every trait of its rules, and their categories, for a sheeted NPC. */
  traits: SheetTrait[];
  categories: SheetCategory[];
};

/** A trait of the rules: its name there and as the troupe calls it, and its rating if it only has one. */
export type SheetTrait = { category: string; name: string; shown: string; rated: boolean; fixed: number | null };
/** A category of them, and the trait whose specialisations it holds, if it does. */
export type SheetCategory = { key: string; name: string; specializes: { category: string; name: string } | null };

/** What staff look over on an NPC, each of which may be a guess. */
export type Part = "name" | "kind" | "rating" | "count" | "specializations" | "health" | "willpower" | "resource" | "perTurn" | "tracks" | "members" | "giant" | "traits";

/** A line that has a place on a stat block, in the paste's words, by its key there (blocks.ts). */
export type SaidLine = { key: string; label: string; text: string };

/** Where text with no place of its own goes. */
export type Place = "notes" | "block" | "out";
/** `unless` its stat block has the same anyway, which the server's answer says: its powers by their dots, or a row of boxes. */
export type Extra = { text: string; to: Place; unless?: { of: string; powers: string[] } | { track: Track } };

export type Track = { name: string; boxes: number };

/** An NPC as the paste has it. What it doesn't say is left out. */
export type ReadNpc = {
  id: number;
  /** Its text, as pasted. */
  source: string;
  /** A block with attributes, skills and disciplines, which makes a full sheet. */
  sheeted: boolean;
  /** Laid out as Copy has it, so that what it leaves out it leaves out on purpose. */
  copied: boolean;
  name: string;
  kind?: string;
  custom?: CustomKind;
  rating?: number;
  count?: number;
  giant?: Giant;
  specializations?: Specialization[];
  health?: number;
  willpower?: number;
  resource?: number;
  perTurn?: number;
  tracks?: Track[];
  heals?: string;
  resists?: string;
  members?: Record<number, string>;
  notes: string;
  lines: SaidLine[];
  /** Pools and powers typed by hand, to set beside Horatio's: "Brawl 15", "Potence 4". */
  pools: { name: string; total: number }[];
  powers: { name: string; dots: number | null }[];
  extras: Extra[];
  /** A sheeted NPC's traits, its health in its three parts, and its generation if said by number. */
  traits?: components["schemas"]["PastedTraitIn"][];
  parts?: Record<string, number>;
  generation?: number;
  guesses: Partial<Record<Part, string>>;
  /** Parts it doesn't say, which are only Horatio's best guess. */
  unsaid: Part[];
};

export type LeftOut = { what: "title" | "tactics" | "turns" | "text"; text: string };
export type Reading = { npcs: ReadNpc[]; leftOut: LeftOut[]; refused: string | null };

/** The most letters read in one paste, and the most NPCs, as the server has it (api/pasted_npcs.py). */
export const PASTE_MAX = 200_000;
export const NPCS_MAX = 40;
/** A line longer than this is prose: it is kept, but not searched for numbers. */
export const LINE_MAX = 600;
const HEADING_MAX = 260;
export const NOTE_MAX = 200;
export const TRACK_NAME_MAX = 40;
/** The longest a line on a stat block is, as the server has it. */
export const TEXT_MAX = 2000;
export const HEALTH = "Health levels";
/** What a stat block calls an attack with Athletics (blocks.ts). */
export const ATTACK = "Thrown or bow";

// --- tidying -----------------------------------------------------------------------------------

const BULLET = /^[•◦▪‣·●○*–—-][ ]{1,8}(?=[\p{L}\d"“*_(])/u;

/** Its lines, without the bold marks, bullets, tabs and odd spaces a word processor leaves. */
export function tidyLines(text: string): string[] {
  return text
    .replace(/\r\n?|[\u{2028}\u{2029}\v\f]/gu, "\n")
    .replace(/[\u{200b}\u{2060}\u{feff}\u{ad}]/gu, "")
    .replace(/\t/g, GAP)
    .replace(/[\u{a0}\u{2000}-\u{200a}\u{202f}\u{3000}]/gu, " ")
    // A long row of boxes the formatted copy broke, on one line again.
    .replace(/☐\/\n(?=☐)/g, "☐/")
    .split("\n")
    .map((line) => {
      const found = line.replaceAll("**", "").replaceAll("__", "").trim().replace(/^#{1,6} /, "").replace(BULLET, "").trim();
      const wrapped = /^([*_])[^*_]+\1$/.test(found) && found.length > 2;
      return wrapped ? found.slice(1, -1).trim() : found;
    });
}

const SEPARATORS = " ,;:|–—-()[]";
/** Without the punctuation left at its ends once a part of it is read. */
export function trimmed(text: string): string {
  let from = 0;
  let to = text.length;
  while (from < to && SEPARATORS.includes(text[from]!)) from++;
  while (to > from && SEPARATORS.includes(text[to - 1]!)) to--;
  // A bracket it opens is its own to close: "Old Tom (the elder)".
  const kept = text.slice(from, to);
  return text[to] === ")" && kept.lastIndexOf("(") > kept.lastIndexOf(")") ? `${kept})` : kept;
}

/** Cut at commas, semicolons, full stops, bars, dashes and wide gaps, but not inside brackets. */
export function pieces(line: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let from = 0;
  const cut = (at: number, next: number) => {
    found.push(line.slice(from, at));
    from = next;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    else if (depth) continue;
    else if (",;|•".includes(c)) cut(i, i + 1);
    else if (c === "." && (i === line.length - 1 || line[i + 1] === " ")) cut(i, i + 1);
    else if ("–—-".includes(c) && line[i - 1] === " " && line[i + 1] === " ") cut(i, i + 1);
    else if (line.startsWith(GAP, i)) cut(i, i + GAP.length);
  }
  cut(line.length, line.length);
  return found.map((p) => p.trim()).filter(Boolean);
}

/** Cut wherever `at` matches outside brackets: "Lore 2 (Harbour, Docks), Brawl 4" is two. */
export function splitOutside(text: string, at: RegExp): string[] {
  const here = new RegExp(at.source, "yu");
  const found: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    else if (!depth) {
      here.lastIndex = i;
      const cut = here.exec(text);
      if (!cut) continue;
      found.push(text.slice(from, i));
      from = i + Math.max(1, cut[0].length);
      i = from - 1;
    }
  }
  found.push(text.slice(from));
  return found.map((p) => p.trim()).filter(Boolean);
}

// --- labels ------------------------------------------------------------------------------------

type Label = "name" | "rating" | "kind" | "count" | "members" | "specializations" | "powers" | "pools" | "damage" | "attacks" | "items" | "heals" | "resists" | "notes" | "giant" | "sheet";

const LABELS: Record<string, Label> = {
  name: "name", npc: "name", "npc name": "name",
  rating: "rating", "npc rating": "rating", stock: "rating", "stock rating": "rating", "stock npc": "rating",
  kind: "kind", type: "kind", creature: "kind", "npc kind": "kind",
  "how many": "count", number: "count", quantity: "count", "group size": "count", count: "count",
  members: "members", names: "members",
  specialisations: "specializations", specialisation: "specializations", specializations: "specializations", specialization: "specializations", specialties: "specializations", specialities: "specializations", specialty: "specializations", specs: "specializations", skills: "specializations", abilities: "specializations",
  powers: "powers", disciplines: "powers", discipline: "powers", discs: "powers", disc: "powers",
  pools: "pools", pool: "pools", "test pool": "pools", "test pools": "pools",
  damage: "damage", dmg: "damage",
  attacks: "attacks", attack: "attacks", weapon: "attacks", weapons: "attacks", combat: "attacks",
  carries: "items", equipment: "items", gear: "items", items: "items", carrying: "items",
  regens: "heals", heals: "heals", heal: "heals", healing: "heals", regenerates: "heals", regeneration: "heals", regen: "heals",
  resists: "resists", resist: "resists", resistance: "resists", resistances: "resists", soak: "resists", soaks: "resists",
  "staff notes": "notes", notes: "notes", note: "notes",
  size: "giant",
  attributes: "sheet", backgrounds: "sheet", merits: "sheet", flaws: "sheet", morality: "sheet", techniques: "sheet", rituals: "sheet", generation: "sheet", "elder disciplines": "sheet", "health levels in parts": "sheet",
};
/** Labels known with nothing between them and their words: "Heals 1 a round". */
const LEADS: Label[] = ["specializations", "powers", "heals", "resists", "items", "damage", "pools"];

type Labelled = { label: Label | null; heading: string; text: string };

function labelMeant(words: string): Label | null {
  const said = plain(words);
  if (Object.hasOwn(LABELS, said)) return LABELS[said]!;
  if (said.length < 6 || said.length > 24) return null;
  const near = Object.keys(LABELS).filter((l) => l.length >= 6 && apart(said, l, said.length >= 9 ? 2 : 1) <= (said.length >= 9 ? 2 : 1));
  return new Set(near.map((l) => LABELS[l])).size === 1 ? LABELS[near[0]!]! : null;
}

/** "Carries: a cleaver" cut into its heading and its words; null for a line with no heading. */
export function labelled(line: string): Labelled | null {
  const at = line.slice(0, 80).search(/[:=]/);
  if (at > 0) {
    const heading = line.slice(0, at).trim();
    return { label: labelMeant(heading), heading, text: line.slice(at + 1).trim() };
  }
  const dash = /^([\p{L}][\p{L} ]{1,30}) [–—-] /u.exec(line);
  const word = /^\p{L}{4,16}(?= )/u.exec(line);
  for (const found of [dash?.[1], word?.[0]]) {
    const label = found ? labelMeant(found) : null;
    if (label === "damage" && found !== dash?.[1] && !/^damage {1,2}\d/i.test(line)) continue;
    if (label && (found === dash?.[1] || (LEADS.includes(label) && Object.hasOwn(LABELS, plain(found!)))))
      return { label, heading: found!, text: trimmed(line.slice(found!.length)) };
  }
  return null;
}

// --- kinds, names and ratings --------------------------------------------------------------------

type KindFound = { key: string; how: "name" | "also" | "within" | "near" | "clan"; said: string; rest: string };

const FILLER = new Set(["stock", "npc", "npcs", "rating", "rated", "a", "an", "the", "of", "kind", "type"]);

/** The kind some words name, the longest name first, and the words that are left. */
export function kindIn(text: string, book: Book): KindFound | null {
  const tokens = [...text.slice(0, HEADING_MAX).matchAll(/[\p{L}\d][\p{L}\d'’]*/gu)].slice(0, 14).map((m) => ({ word: m[0], at: m.index, end: m.index + m[0].length }));
  const names = book.kinds.filter((k) => !k.custom).flatMap((k) => [k.name, ...(k.vol2 ? [k.vol2.name] : [])].map((name) => ({ key: k.key, said: plain(name) })));
  const restOf = (from: number, to: number) => {
    const out = `${text.slice(0, tokens[from]!.at)} ${text.slice(tokens[to]!.end)}`;
    return trimmed(out.split(/\s+/).filter((w) => !FILLER.has(plain(w))).join(" "));
  };
  const spans: [number, number, string][] = [];
  for (let size = Math.min(5, tokens.length); size > 0; size--)
    for (let from = 0; from + size <= tokens.length; from++) spans.push([from, from + size - 1, tokens.slice(from, from + size).map((t) => plain(t.word)).join(" ")]);
  const words = ([from, to]: [number, number, string]) => text.slice(tokens[from]!.at, tokens[to]!.end);
  for (const span of spans) {
    const named = names.find((n) => n.said === span[2]);
    if (named) return { key: named.key, how: "name", said: words(span), rest: restOf(span[0], span[1]) };
  }
  for (const span of spans) {
    const key = Object.hasOwn(KINDS_ALSO, span[2]) ? KINDS_ALSO[span[2]]! : null;
    if (key && book.kinds.some((k) => k.key === key)) return { key, how: "also", said: words(span), rest: restOf(span[0], span[1]) };
  }
  // What only says which of a kind it is says more than the kind, so its words are left too.
  const all = () => trimmed(text.split(/\s+/).filter((w) => !FILLER.has(plain(w))).join(" "));
  for (const span of spans) {
    const key = Object.hasOwn(KIND_WITHIN, span[2]) ? KIND_WITHIN[span[2]]! : null;
    if (key && book.kinds.some((k) => k.key === key)) return { key, how: "within", said: words(span), rest: all() };
  }
  for (const span of spans) {
    if (book.clans.some((c) => plain(c) === span[2])) return { key: "vampire", how: "clan", said: words(span), rest: all() };
  }
  for (const span of spans.filter(([from, to, said]) => from === to && said.length >= 5)) {
    const near = names.filter((n) => !n.said.includes(" ") && apart(n.said, span[2], 1) <= 1);
    if (near.length === 1) return { key: near[0]!.key, how: "near", said: words(span), rest: restOf(span[0], span[1]) };
  }
  return null;
}

const RATING = /(?<![\p{L}\d])(?:stock(?: {1,3}npc)?(?: {1,3}rating)?|npc {1,3}rating|rating|rated) {0,3}[:=#–—-]? {0,3}(\d{1,2})(?!\d)|(?<!\d)(\d{1,2}) {0,2}-? {0,2}(?:stock|rating)(?!\p{L})/iu;

type RatingFound = { rating: number; stock: boolean; before: string; after: string };

function ratingIn(text: string): RatingFound | null {
  const found = RATING.exec(text.slice(0, HEADING_MAX));
  if (!found) return null;
  return { rating: Number(found[1] ?? found[2]), stock: /stock/i.test(found[0]), before: text.slice(0, found.index), after: text.slice(found.index + found[0].length) };
}

/** "Pier Rats × 2", "3 x Thugs", "Thugs (group of 3)": how many, and the name alone. */
export function countIn(name: string): { name: string; count?: number; guess?: boolean } {
  const after = /^(.*\S)(?: {0,3}×| {1,3}[xX*]) {0,2}(\d{1,2})$/.exec(name) ?? /^(.*\S) {0,3}\((?:group of|×|x)? {0,2}(\d{1,2})\)$/i.exec(name) ?? /^(.*\S),? {1,3}group of (\d{1,2})$/i.exec(name);
  if (after && Number(after[2]) > 0) return { name: trimmed(after[1]!), count: Number(after[2]) };
  const before = /^(\d{1,2}) {0,2}([×xX])? {1,3}(\S.*)$/.exec(name);
  if (before && Number(before[1]) > 0) return { name: trimmed(before[3]!), count: Number(before[1]), guess: !before[2] };
  return { name };
}

/** A line's words before its last brackets, and those in them: "Tom (the elder) (Stock 4 Vampire)". */
export function lastBrackets(line: string): { outside: string; inside: string } | null {
  const close = line.at(-1);
  if (close !== ")" && close !== "]") return null;
  const open = close === ")" ? "(" : "[";
  let depth = 0;
  for (let i = line.length - 1; i >= 0; i--) {
    if (line[i] === close) depth++;
    else if (line[i] === open && --depth === 0) return { outside: line.slice(0, i).trim(), inside: line.slice(i + 1, -1).trim() };
  }
  return null;
}

type Heading = {
  /** With " × 2" still on it. */
  name: string;
  /** What is said of it beside its name: "Stock 4 Vampire". */
  words: string;
  rating?: number;
  stock: boolean;
  /** Clear enough to start a block by itself, with nothing of a stat block under it. */
  sure: boolean;
};

const GENERATION = /\bgen(?:eration|\.)?(?![\p{L}])/iu;

/** The first line of a block, if this line reads as one: a name with its rating or kind. */
function headingOf(line: string, book: Book): Heading | null {
  if (!line || line.length > HEADING_MAX) return null;
  const l = labelled(line);
  if (l?.label === "name" && l.text) {
    const more = headingOf(l.text, book);
    return more ?? { name: l.text, words: "", stock: false, sure: true };
  }
  if (l?.label) return null;
  const last = lastBrackets(line);
  if (last?.outside && !rowsIn(line)) {
    const rated = ratingIn(last.inside);
    const kind = kindIn(last.inside, book);
    if (rated || (kind && kind.how !== "near") || (GENERATION.test(last.inside) && /\d/.test(last.inside)))
      return { name: last.outside, words: last.inside, rating: rated?.rating, stock: !!rated?.stock || /^stock\b/i.test(last.inside), sure: !!rated };
  }
  const rated = ratingIn(line);
  if (!rated) {
    // "Odile Marchetti - Toreador, 11th gen".
    const cut = line.search(/,| [–—|-] /);
    const [name, words] = cut > 0 ? [trimmed(line.slice(0, cut)), trimmed(line.slice(cut + (line[cut] === "," ? 1 : 3)))] : ["", ""];
    if (!words || name.length > 100 || words.split(" ").length > 8 || /\d$/.test(name) || kindIn(name, book)?.rest === "") return null;
    const kind = kindIn(words, book);
    return (GENERATION.test(words) && /\d/.test(words)) || (kind && kind.how !== "near") ? { name, words, stock: false, sure: false } : null;
  }
  const before = trimmed(rated.before);
  const after = trimmed(rated.after);
  if (before) {
    if (before.length > 100 || FILLER.has(plain(before))) return null;
    const cut = before.search(/,| [–—|-] |:/);
    const aside = cut > 0 ? trimmed(before.slice(cut + 1)) : "";
    const split = aside && kindIn(aside, book);
    const name = split ? trimmed(before.slice(0, cut)) : before;
    const words = [split ? aside : "", after].filter(Boolean).join(" ");
    const kind = kindIn(words, book);
    if (!split && !words) {
      // "Vampire, Stock 5" has no name in it.
      const only = kindIn(before, book);
      if (only && !only.rest) return null;
    }
    if (words && !kind && (!rated.stock || words.split(" ").length > 4)) return null;
    return { name, words, rating: rated.rating, stock: rated.stock, sure: !words || !!kind };
  }
  // "Stock 5 Vampire: Grusha".
  const kind = kindIn(after, book);
  if (kind) return kind.how !== "clan" && kind.how !== "within" && kind.rest ? { name: kind.rest, words: kind.said, rating: rated.rating, stock: rated.stock, sure: true } : null;
  return null;
}

// --- numbers -------------------------------------------------------------------------------------

type TrackKind = "health" | "resource" | "willpower" | "sheet";

const TRACKS: Record<string, TrackKind> = {
  health: "health", "health levels": "health", "health level": "health", "health boxes": "health", hp: "health", hl: "health", "hit points": "health", wounds: "health",
  blood: "resource", "blood pool": "resource", "blood points": "resource", "blood traits": "resource", bp: "resource", vitae: "resource",
  willpower: "willpower", wp: "willpower", "will power": "willpower",
  healthy: "sheet", injured: "sheet", incapacitated: "sheet",
};
const ARMOUR = new Set(["armour", "armor", "body armour", "body armor"]);

/** What a row or a number counts, by its name; null for one with a name of its own. */
export function trackMeant(name: string, book: Book): { what: TrackKind; guess: boolean } | null {
  const said = plain(name);
  if (Object.hasOwn(TRACKS, said)) return { what: TRACKS[said]!, guess: false };
  if (book.kinds.some((k) => k.resource.name && plain(k.resource.name) === said)) return { what: "resource", guess: false };
  if (said.length < 5) return null;
  const near = Object.keys(TRACKS).filter((t) => t.length >= 5 && apart(said, t, 1) <= 1);
  return new Set(near.map((t) => TRACKS[t])).size === 1 ? { what: TRACKS[near[0]!]!, guess: true } : null;
}

const PER_TURN = /[([]? {0,2}(?:(?:max|maximum|spends?|up to) {1,2}){0,2}(\d{1,2}) {0,2}(?:\/|per|a|an|each|every) {0,2}(?:round|rnd|rd|turn|trn)(?!\p{L}) {0,2}[)\]]?/iu;
const EACH_TURN = new RegExp(PER_TURN.source, "giu");
/** Words for how it comes back, which "1 per turn" after them is, and not what is spent. */
const RECOVERS = /\b(?:re-?gen|regain|recover|refill|heal)/i;

/** Where the brackets opened at `from` close; -1 if they don't. */
function closing(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

type PerTurn = {
  perTurn: number;
  /** The words without it. */
  rest: string;
  /** What else is said in the same brackets: "(2 per turn, regains 1 an hour)". */
  more: string;
  at: number;
};

/** How much of it is spent a turn, "(2/round)" or "2 per turn". */
export function perTurnIn(text: string): PerTurn | null {
  const near = text.slice(0, LINE_MAX);
  for (const found of near.matchAll(EACH_TURN)) {
    const [from, to] = [found.index, found.index + found[0].length];
    if (/(?:re-?gen|regain|recover|refill|heal)\p{L}{0,6} {0,2}$/iu.test(near.slice(Math.max(0, from - 20), from))) continue;
    const perTurn = Number(found[1]);
    const open = near.lastIndexOf("(", from);
    const close = open < 0 ? -1 : closing(near, open);
    if (close >= to) {
      const more = trimmed(`${trimmed(near.slice(open + 1, from))} ${trimmed(near.slice(to, close))}`);
      return { perTurn, rest: `${text.slice(0, open)} ${text.slice(close + 1)}`.trim(), more, at: open };
    }
    return { perTurn, rest: `${text.slice(0, from)} ${text.slice(to)}`.trim(), more: "", at: from };
  }
  return null;
}

type Piece =
  | { is: "track"; what: TrackKind; name: string; n: number; perTurn?: number; more: string; guess: boolean }
  | { is: "spent"; name: string; n: number; perTurn: number; more: string }
  | { is: "armour"; name: string; n: number }
  | { is: "perTurn"; name: string; n: number; more: string }
  | { is: "rating"; n: number; stock: boolean; words: string; guess?: string }
  | { is: "kind"; words: string }
  | { is: "attribute"; name: string; n: number }
  | { is: "pool"; name: string; n: number; guess: string }
  | { is: "trait"; type: Specialization["type"]; name: string; n: number | null; guess: string };

const POOL_NAMES: Record<string, string> = { initiative: "Initiative", init: "Initiative", dodge: "Dodge", attack: "Attacks", attacks: "Attacks", pool: "", "test pool": "", pools: "" };
const ATTRIBUTES = ["physical", "social", "mental"];
/** Most ratings are 5 at most, and a pool is more than that: "Brawl 4" is dots, "Brawl 13" its pool. */
const DOTS_MAX = 5;
const RATING_MAX = 10;

/** A skill or a power by name, as a specialisation has it. */
function traitMeant(text: string, book: Book): { type: Specialization["type"]; name: string; guess: boolean } | null {
  const powers = [...book.disciplines, ...new Set(book.kinds.flatMap((k) => k.numina.map((n) => n.name))), ELDER, INFERNAL_INVESTMENT];
  const found = nameMeant(text, [...book.skills, ...powers], ALSO);
  return found && { type: book.skills.includes(found.value) ? "skill" : "power", name: found.value, guess: found.guess };
}

/** An elder power by its name, or without its discipline: "Earth Shock" for "Potence: Earth Shock". */
const elderMeant = (text: string, book: Book): Match<string> | null => {
  const found = plain(text).includes(" ") || text.includes(":") ? nameMeant(text, book.elders) : null;
  return found && (!found.guess || plain(text).length >= 9) ? found : null;
};

const guessed = (said: string, name: string, guess: boolean) => (guess ? `“${trimmed(said)}” read as ${name}` : "");

const SYMBOLS = /[\p{Extended_Pictographic}\p{So}]/u;

/** Pieces read already, as a line is looked at more than once: to find where blocks start, and to read them. */
const piecesRead = new WeakMap<Book, Map<string, Piece | null>>();

/** One piece of a line typed by hand: "Blood 10 (2/turn)", "Brawl: 15", "Stock 5 vampire". */
function pieceOf(piece: string, book: Book): Piece | null {
  // Symbols are no part of any name: what has them is kept as it is.
  if (piece.length > 120 || SYMBOLS.test(piece)) return null;
  let known = piecesRead.get(book);
  if (!known || known.size > 5000) piecesRead.set(book, (known = new Map()));
  let found = known.get(piece);
  if (found === undefined) known.set(piece, (found = readPiece(piece, book)));
  return found;
}

function readPiece(piece: string, book: Book): Piece | null {
  const turn = perTurnIn(piece);
  const text = trimmed(turn ? turn.rest : piece);
  if (turn && (!text || trackMeant(text, book)?.what === "resource" || /^(?:can )?spends?$/i.test(text))) return { is: "perTurn", name: text, n: turn.perTurn, more: turn.more };
  const after = /^(.{0,60}[^\d ]) {0,3}[:=–—(+-]{0,2} {0,3}(\d{1,3})(?: ?\/ ?(\d{1,3}))?\)?(?: {1,2}(?:boxes|levels|points|traits|pts|dots))?$/iu.exec(text);
  const before = /^(\d{1,3}) {1,3}(\D{2,60})$/u.exec(text);
  const [name, n] = after ? [trimmed(after[1]!), Number(after[2])] : before ? [trimmed(before[2]!), Number(before[1])] : [text, null];
  if (n !== null) {
    const track = trackMeant(name, book);
    // "Blood 10/2": ten, two a turn. "Health 8/8" is eight.
    const second = after?.[3] ? Number(after[3]) : null;
    const spent = !turn && track?.what === "resource" && second !== null && second < n && second <= 10;
    if (second !== null && second !== n && !spent) return null;
    if (track) {
      const perTurn = turn?.perTurn ?? (spent ? second! : undefined);
      return { is: "track", what: track.what, name, n, perTurn, more: turn?.more ?? "", guess: track.guess || spent };
    }
    if (turn) return name.length <= TRACK_NAME_MAX && !HITS.test(name) && !traitMeant(name, book) ? { is: "spent", name, n, perTurn: turn.perTurn, more: turn.more } : null;
    if (ARMOUR.has(plain(name))) return { is: "armour", name: name[0]!.toUpperCase() + name.slice(1), n };
    if (ATTRIBUTES.includes(plain(name))) return { is: "attribute", name: plain(name), n };
    // "Werewolf 4".
    const kind = after && n >= 1 && n <= RATING_MAX ? kindIn(name, book) : null;
    if (kind && !kind.rest && (kind.how === "name" || kind.how === "also")) return { is: "rating", n, stock: false, words: name, guess: `Read from “${text}”` };
  }
  if (turn) return null;
  const rated = ratingIn(text);
  if (rated) {
    const words = trimmed(`${trimmed(rated.before)} ${trimmed(rated.after)}`);
    const kind = words ? kindIn(words, book) : null;
    return !words || (kind && !kind.rest) ? { is: "rating", n: rated.rating, stock: rated.stock, words } : null;
  }
  if (n !== null && after) {
    const said = plain(name);
    if (Object.hasOwn(POOL_NAMES, said) && n > DOTS_MAX - 4) return { is: "pool", name: POOL_NAMES[said]!, n, guess: "" };
    const trait = traitMeant(name, book);
    if (trait) {
      const guess = guessed(name, trait.name, trait.guess);
      return trait.type === "skill" && n > DOTS_MAX ? { is: "pool", name: trait.name, n, guess } : { is: "trait", type: trait.type, name: trait.name, n, guess };
    }
    return null;
  }
  const kind = kindIn(text, book);
  return kind && !kind.rest && kind.how !== "near" && kind.how !== "clan" ? { is: "kind", words: text } : null;
}

/** A line's pieces, read; those that say nothing of a stat block are null. Null for the line if none do. */
function looseLine(line: string, book: Book): { said: string; piece: Piece | null }[] | null {
  if (line.length > LINE_MAX) return null;
  const read = (parts: string[]) => parts.map((said) => ({ said, piece: pieceOf(said, book) }));
  const cut = pieces(line).slice(0, 40);
  const found = read(cut);
  if (found.every((f) => f.piece)) return found.length ? found : null;
  // "Health 5 Blood 10 Willpower 2", with nothing between them.
  const closer = read(cut.flatMap((p) => p.replace(/(\d\)?) {1,2}(?:and |& )?(?=[\p{L}(])/gu, "$1\n").split("\n")));
  if (closer.length > found.length && closer.every((f) => f.piece)) return closer;
  const known = found.filter((f) => f.piece).length;
  return known && known * 2 >= found.length ? found : null;
}

// --- blocks ----------------------------------------------------------------------------------------

export type Block = {
  heading: Heading | null;
  lines: string[];
  source: string[];
  named: "clear" | "guess" | "none";
  /** Taken for another NPC's only because its health starts again. */
  again?: boolean;
};

/** A sheet's label with no colon after it: "Rituals Ward, Watch". */
const isSheetLine = (line: string) => /^(?:attributes|backgrounds?|merits?|flaws?|morality|techniques?|rituals?|generation) {1,3}\S/i.test(line) && /^\p{L}+ +[\p{Lu}\d]/u.test(line);

/** Whether a line is part of a stat block by itself: boxes, a known heading, or numbers it knows. */
function isStat(line: string, book: Book): boolean {
  if (!line) return false;
  return !!rowsIn(line, (w) => !!trackAtEnd(w, book)) || !!labelled(line)?.label || isSheetLine(line) || !!looseLine(line, book);
}

/** Headings within a block, not names: "Stats", "Combat". */
const SECTIONS = new Set(["stats", "statistics", "combat", "attacks", "equipment", "gear", "skills", "disciplines", "powers", "notes", "health", "description", "background", "tactics", "abilities", "specialisations", "specializations"]);

/** The text's stat blocks, each with its first line read, and what is part of none. */
export function blocksIn(lines: string[], book: Book): { blocks: Block[]; leftOut: LeftOut[] } {
  const paragraphs: string[][] = [[]];
  for (const line of lines) {
    if (line) paragraphs.at(-1)!.push(line);
    else if (paragraphs.at(-1)!.length) paragraphs.push([]);
  }
  if (!paragraphs.at(-1)!.length) paragraphs.pop();
  const blocks: Block[] = [];
  const leftOut: LeftOut[] = [];
  const leave = (what: LeftOut["what"], text: string[]) => {
    const last = leftOut.at(-1);
    if (last?.what === what && what !== "title") last.text += `\n\n${text.join("\n")}`;
    else leftOut.push({ what, text: text.join("\n") });
  };
  const start = (heading: Heading | null, source: string[], rest: string[], named: Block["named"]) => blocks.push({ heading, lines: [...rest], source: [...source, ...rest], named });
  /** Whether a block's lines are at `at`: the next is one, or one further on is, before any other first line. */
  const beginsBlock = (p: string[], at: number, further: boolean) => {
    for (let i = at; i < p.length && (i === at || further); i++) {
      if (headingOf(p[i]!, book)) return false;
      if (isStat(p[i]!, book)) return true;
    }
    return false;
  };
  /** A paragraph's lines, to `first`; and another block where one starts partway down, with no blank line before it. */
  const cutUp = (p: string[], first: (lines: string[]) => void) => {
    let at = 0;
    let begin = first;
    for (let j = 1; j <= p.length; j++) {
      const next = j < p.length ? headingOf(p[j]!, book) : null;
      const starts = !!next?.name && (next.sure || next.stock) && beginsBlock(p, j + 1, next.sure && next.stock);
      if (!starts && j < p.length) continue;
      begin(p.slice(at, j));
      if (!starts) return;
      at = j;
      begin = ([line, ...rest]) => start(next, [line!], rest, "clear");
    }
  };
  const stats = (from: string[]) => from.some((l) => isStat(l, book));
  const opens = (p: string[], next: string[] | undefined): { heading: Heading; named: Block["named"] } | null => {
    const heading = headingOf(p[0]!, book);
    if (heading && (heading.sure || stats(p.slice(1)) || (p.length === 1 && next && !headingOf(next[0]!, book) && stats(next)))) return { heading, named: "clear" };
    if (p.length > 1 && p[0]!.length <= 80 && !isStat(p[0]!, book) && !SECTIONS.has(plain(p[0]!)) && !p[0]!.endsWith(":") && !p[0]!.includes("=") && stats(p.slice(1)))
      return { heading: { name: p[0]!, words: "", stock: false, sure: false }, named: "guess" };
    return null;
  };
  const part = (p: string[]): "tactics" | "turns" | null => {
    const said = plain(p[0]!);
    return said === "tactics" ? "tactics" : said === "turn order" ? "turns" : null;
  };
  // An encounter sheet: its title, tactics and turn order come before its blocks.
  const sheetAt = paragraphs.findIndex((p) => part(p) && (p.length > 1 || paragraphs.length > 1));
  let within: "tactics" | "turns" | null = null;
  let waiting: string[] | null = null;
  paragraphs.forEach((p, i) => {
    const here = part(p);
    if (here && !(blocks.length && here === "tactics")) {
      if (waiting) leave("title", waiting);
      waiting = null;
      within = here;
      return leave(here, p);
    }
    const found = opens(p, paragraphs[i + 1]);
    // Tactics run on to the turn order, whatever they say; either ends at a block with lines of its own.
    const more = within === "tactics" && paragraphs.slice(i + 1).some((q) => part(q) === "turns");
    if (within && (more || found?.named !== "clear" || !stats(p.length > 1 ? p.slice(1) : (paragraphs[i + 1] ?? [])))) return leave(within, p);
    if (sheetAt > i && i === 0 && p.length === 1) return leave("title", p);
    within = null;
    if (found) {
      if (waiting) leave("title", waiting);
      waiting = null;
      return cutUp(p, ([line, ...rest]) => start(found.heading, [line!], rest, found.named));
    }
    const current = blocks.at(-1);
    if (stats(p) && (waiting || !current)) {
      const above = waiting ?? [];
      const name = above[0];
      waiting = null;
      return cutUp(p, (lines) => start(name ? { name, words: "", stock: false, sure: false } : null, above, lines, name ? "guess" : "none"));
    }
    if (current)
      return cutUp(p, (lines) => {
        for (const l of lines) current.lines.push(l);
        current.source.push("");
        for (const l of lines) current.source.push(l);
      });
    if (waiting) leave("text", waiting);
    waiting = null;
    if (p.length === 1 && p[0]!.length <= 80) waiting = p;
    else leave("text", p);
  });
  if (waiting) leave("text", waiting);
  return { blocks: blocks.flatMap((b) => healthAgain(b, book)), leftOut };
}

/** Laid out as Copy has it, line by line. */
const isCopied = (block: Block) => !!block.heading?.words && !!block.lines[0] && !!copiedRows(block.lines[0]) && block.lines.every((l) => copiedRows(l) || !rowsIn(l, undefined, false));

/** What a line says of health: the block's own, or that of a member by number, "Guard 2: ☐☐". */
function healthIn(line: string, book: Book): "own" | "member" | null {
  for (const part of drawnApart(line)) {
    const drawn = drawnRows(part, book);
    if (drawn?.rows.some((r) => r.what === "health")) return /\d$/.test(drawn.label) ? "member" : "own";
    if (!drawn && looseLine(part, book)?.some(({ piece: p }) => p?.is === "track" && p.what === "health")) return "own";
  }
  return null;
}

/**
 * Two blocks run together: a second health, after lines that say other things than what is
 * counted, is another NPC's. Its name is the clear first line before it, or else the line just
 * above, which staff are asked to check. A group has one health line for each of them.
 */
function healthAgain(block: Block, book: Book): Block[] {
  if (isCopied(block) || (countIn(block.heading?.name ?? "").count ?? 1) > 1) return [block];
  if (block.lines.some((l) => ["count", "members"].includes(labelled(l)?.label ?? ""))) return [block];
  const says = (l: string, what: Piece["is"][]) => !!looseLine(l, book)?.every((f) => f.piece && what.includes(f.piece.is));
  const found: Block[] = [];
  let { heading, named, again } = block;
  let from = 0;
  let last = -1;
  let others = false;
  // Its lines within its source, which has the blank ones and those before them too.
  const at = block.source.flatMap((l, i) => (l ? [i] : [])).slice(-block.lines.length);
  const end = (to: number) => {
    const sourceFrom = found.length ? at[from]! : 0;
    const lines = block.lines.slice(from, to);
    found.push({ heading, named, again, lines: found.length && heading ? lines.slice(1) : lines, source: block.source.slice(sourceFrom, to < block.lines.length ? at[to] : undefined) });
  };
  block.lines.forEach((l, i) => {
    const health = healthIn(l, book);
    if (health !== "own" || !others) {
      if (health) [last, others] = [i, false];
      else if (last >= 0 && !drawnRows(l, book) && !says(l, ["track", "spent", "armour", "perTurn"])) others = true;
      return;
    }
    const between = block.lines.slice(last + 1, i).findIndex((x) => !!headingOf(x, book)?.sure);
    const clear = between < 0 ? -1 : last + 1 + between;
    let first = i;
    while (first - 1 > last && says(block.lines[first - 1]!, ["rating", "kind"])) first--;
    const above = first - 1 > last ? block.lines[first - 1]! : "";
    const isName = above && above.length <= 80 && !isStat(above, book) && !SECTIONS.has(plain(above)) && !/[:.!?;,]$/.test(above) && !pieces(above).every((p) => traitMeant(p, book));
    const to = clear >= 0 ? clear : isName ? first - 1 : first;
    end(to);
    from = to;
    heading = clear >= 0 ? headingOf(block.lines[to]!, book) : isName ? { name: above, words: "", stock: false, sure: false } : null;
    named = clear >= 0 ? "clear" : isName ? "guess" : "none";
    again = clear < 0;
    [last, others] = [i, false];
  });
  end(block.lines.length);
  return found;
}

// --- a block -----------------------------------------------------------------------------------------

/** Whether it is a kind's numina, or a pool of its own. */
const isKindsOwn = (name: string, book: Book) => book.kinds.some((k) => [...k.numina, ...(k.pools ?? [])].some((x) => plain(x.name) === plain(name)));

/** A track's name at the end of some words, "Member 1 Health", and those before it. */
function trackAtEnd(words: string, book: Book): { name: string; before: string } | null {
  const tokens = trimmed(words.replace(PER_TURN, " ")).split(/\s+/);
  for (let n = Math.min(3, tokens.length); n > 0; n--) {
    const name = tokens.slice(-n).join(" ");
    // "True Faith" has a name of its own, whoever spends Faith.
    if (n > 1 && isKindsOwn(name, book)) return null;
    if (trackMeant(name, book) && !trackMeant(name, book)!.guess) return { name, before: trimmed(tokens.slice(0, -n).join(" ")) };
  }
  return null;
}

type SaidRow = { name: string; boxes: number; perTurn?: number; more?: string; what: TrackKind | null; plainBox: boolean; guess: boolean; each?: Row["each"] };
export type SaidRows = { label: string; rows: SaidRow[]; text: string };

const COPIED_TURN = /^(.*\S) \((\d{1,3})\/round\)$/;

/** What each row of a line in Copy's layout counts: a box of its own colour, or ⬜ for the rest. */
export function copiedSaid(copied: CopiedRows, book: Book): SaidRows {
  const seen = new Set<TrackKind>();
  const rows = copied.tracks.map((t, i): SaidRow => {
    const turn = COPIED_TURN.exec(t.name);
    const name = turn ? turn[1]! : t.name;
    const known = trackMeant(name, book);
    let what: TrackKind | null = null;
    if (t.drawn === "🔴") what = "resource";
    else if (t.drawn !== "⬜" && known && !known.guess) what = known.what;
    else if (t.drawn === "☐" && turn && i === 1) what = "resource";
    if (what && what !== "sheet" && seen.has(what)) what = null;
    if (what) seen.add(what);
    return { name: what ? name : t.name, boxes: t.boxes, perTurn: what === "resource" && turn ? Number(turn[2]) : undefined, what, plainBox: !what, guess: false };
  });
  return { label: copied.label, rows, text: copied.text };
}

/** "Health 5, Tarred coat ☐☐☐" as two lines: what is said in numbers, and what is drawn. */
export function drawnApart(line: string): string[] {
  if (line.length > LINE_MAX || !rowsIn(line)) return [line];
  const parts = splitOutside(line, /[,;]/);
  const said = parts.filter((p) => !rowsIn(p));
  return said.length && said.length < parts.length && said.every((p) => /\d\)?$/.test(p)) ? [said.join(", "), ...parts.filter((p) => rowsIn(p))] : [line];
}

const NUMBERED = /^#?\d{1,2}[.):]?$/;

/** "☐☐☐ health  ☐☐ blood": names that come after their boxes, put before them. */
function nameAfter(found: Rows, book: Book) {
  if (trimmed(found.rows[0]!.before)) return;
  const after = [...found.rows.slice(1).map((r) => r.before), found.after];
  const names = after.map((words) => {
    const parts = words.split(GAP).map(trimmed).filter(Boolean);
    const name = (parts[0] ?? "").replace(PER_TURN, "").trim();
    return name.length <= TRACK_NAME_MAX && trackMeant(name, book) ? words : null;
  });
  if (names.some((n) => n === null)) return;
  found.rows.forEach((r, i) => (r.before = names[i]!));
  found.after = "";
}

/** The rows of a line drawn by hand: which member's they are, each one's name, and what else is said there. */
export function drawnRows(line: string, book: Book): SaidRows | null {
  const found = rowsIn(line, (w) => !!trackAtEnd(w, book));
  if (!found) return null;
  // "They owe Wren money 💰💰" is no row of boxes.
  if (found.rows.length === 1 && !isBox(found.rows[0]!.drawn) && !/[:)] *$/.test(found.rows[0]!.before) && trimmed(found.rows[0]!.before).split(" ").length > 3 && !trackAtEnd(found.rows[0]!.before, book)) return null;
  nameAfter(found, book);
  const rows: SaidRow[] = [];
  const before: string[] = [];
  const words: string[] = [];
  /** Words straight after a row that are about it: "(2/round)", its number of boxes again, or a remark in brackets. */
  const about = (text: string): string => {
    const last = rows.at(-1);
    if (!last) return text;
    let rest = text;
    const turn = last.perTurn === undefined ? perTurnIn(rest) : null;
    if (turn && !trimmed(rest.slice(0, turn.at))) {
      last.perTurn = turn.perTurn;
      last.more = turn.more;
      rest = turn.rest;
    }
    const again = /^ {0,3}[=([]{0,2} {0,2}(\d{1,3})(?![\p{L}\d]) {0,2}[)\]]?/u.exec(rest);
    if (again && Number(again[1]) === last.boxes) rest = rest.slice(again[0].length);
    const open = rest.search(/\S/);
    const close = rest[open] === "(" ? closing(rest, open) : -1;
    if (close < 0) return rest;
    const aside = trimmed(rest.slice(open + 1, close));
    words.push(perTurnIn(aside) ? `${last.name || "Boxes"}: ${aside}` : aside);
    return rest.slice(close + 1);
  };
  for (const r of found.rows) {
    const parts = splitOutside(about(r.before), /[,;]| {3}|\. /).map(trimmed).filter(Boolean);
    let name = parts.pop() ?? "";
    let turn = perTurnIn(name);
    // "Blood, 2 a turn: ☐☐".
    if (turn && !trimmed(turn.rest) && parts.length) turn = { ...turn, rest: parts.pop()! };
    if (turn) name = trimmed(turn.rest);
    const last = rows.at(-1);
    if (NUMBERED.test(name)) name = last ? name : "";
    const aside = lastBrackets(name);
    if (aside && trackAtEnd(aside.outside, book)) {
      words.push(aside.inside);
      name = aside.outside;
    }
    const end = name ? trackAtEnd(name, book) : null;
    if (end?.before) {
      parts.push(end.before);
      name = end.name;
    } else if (/^.{1,40}: ./.test(name)) {
      parts.push(trimmed(name.slice(0, name.indexOf(":"))));
      name = trimmed(name.slice(name.indexOf(":") + 1));
    }
    // "Guard 1: ☐☐", a member's by number.
    if (!parts.length && /^\p{L}.{0,30} #?\d{1,2}$/u.test(name) && !trackMeant(name, book)) {
      parts.push(name);
      name = "Health";
    }
    // What comes before the first row says whose it is; between two, it is more about them.
    (last ? words : before).push(...parts);
    if (!name && last) {
      last.boxes += r.boxes;
      last.each!.push(...r.each);
      last.perTurn ??= turn?.perTurn;
      continue;
    }
    const known = trackMeant(name, book);
    const coloured: TrackKind | null = r.drawn === "🟥" ? "health" : r.drawn === "🔴" ? "resource" : r.drawn === "🔵" ? "willpower" : null;
    rows.push({ name, boxes: r.boxes, perTurn: turn?.perTurn, more: turn?.more, what: known?.what ?? (name ? null : coloured), plainBox: false, guess: known?.guess ?? !name, each: [...r.each] });
  }
  words.push(trimmed(about(found.after)));
  const label = before.join(" ");
  return { label: NUMBERED.test(label) ? "" : label, rows, text: words.filter(Boolean).join(". ") };
}

const COMBAT = /^Initiative \d{1,3}\..*\bDodge \d{1,3}/;
const GIANT = /^(alpha|beta|delta|omega)\b/i;
export const HITS = /\b(?:damage|dmg|agg|aggravated|lethal)\b/i;
/** Copy's headings, and each line's key on a stat block. */
const COPIED: Record<string, string> = { Specialisations: "specialisations", Powers: "powers", Pools: "pools", Damage: "damage", Carries: "items" };

/** Where `at` first matches, but not inside brackets that close: "Dodge (with a cleaver, or a hook), Brawl". */
function cutOutside(text: string, at: RegExp): number {
  let from = 0;
  for (;;) {
    const cut = text.slice(from).search(at);
    const open = text.indexOf("(", from);
    if (cut < 0 || open < 0 || from + cut < open) return cut < 0 ? -1 : from + cut;
    const close = closing(text, open);
    if (close < 0) return from + cut;
    from = close + 1;
  }
}

/** Names in a list, "Potence, Brawl and Dodge", each with a number if it has one. */
function listed(text: string, names: readonly string[]): { said: string; n: number | null }[] {
  const found: { said: string; n: number | null }[] = [];
  let rest = text.trim();
  const byLength = [...names].sort((a, b) => b.length - a.length);
  while (rest && found.length < 60) {
    // A name with a comma or "and" in it is one name.
    const whole = byLength.find((n) => rest.toLowerCase().startsWith(n.toLowerCase()) && !/^[\p{L}\d]/u.test(rest.slice(n.length)));
    const tail = whole ? rest.slice(whole.length) : rest;
    const cut = cutOutside(tail, /[,;/&•]| {3}| and |\. |\.$/);
    const said = (whole ?? "") + (cut < 0 ? tail : tail.slice(0, cut));
    rest = cut < 0 ? "" : tail.slice(cut).replace(/^(?:[,;/&•.]| {3}| and )/, "").trim().replace(/^and /, "");
    const number = /^(.{1,100}?)[ :(+x–-]{0,4}(\d{1,2})\)?$/.exec(said.trim().slice(0, 110));
    const dots = /^(.{1,100}?) {0,2}([•●]{1,10})$/u.exec(said.trim().slice(0, 110));
    const one = number && !open(number[1]!) ? { said: trimmed(number[1]!), n: Number(number[2]) } : dots ? { said: trimmed(dots[1]!), n: dots[2]!.length } : { said: trimmed(said), n: null };
    if (one.said) found.push(one);
  }
  if (rest) found.push({ said: rest, n: null });
  return found;
}

/** "Heals 1 a round, resists silver": either, or both, as said and without its heading. Null if it is neither. */
export function healing(l: string): { key: "heals" | "resists"; said: string; text: string }[] | null {
  const each = l.slice(0, LINE_MAX).split(/[,;.] {1,3}(?:and )?(?=(?:heals?|resists?|soaks?|regen(?:erate)?s?)[ :])/i);
  const parts = [...each.slice(0, -1), each.at(-1)! + l.slice(LINE_MAX)].map((p) => {
    const said = labelled(p);
    if (said?.label !== "heals" && said?.label !== "resists") return null;
    // "Soak 1 if grappled" says more than "1 if grappled" does.
    const whole = !/^(?:heal|resist)|[:=]$/i.test(said.heading + (p[said.heading.length] ?? ""));
    return { key: said.label, said: p, text: (whole ? p : said.text).replace(/\.$/, "") };
  });
  return parts.every((p) => p !== null) ? parts : null;
}

/** Whether it ends inside brackets. */
const open = (text: string) => text.lastIndexOf("(") > text.lastIndexOf(")");

/** The kind's pools of its own that a Stock NPC of this rating has, as the server works them out (rules/npc_kinds.py). */
export function kindPools(kind: NpcKind, rating: number, specializations: Specialization[]): Track[] {
  const amount = (a: string | number) => (a === "rating" ? rating : a === "half_rating" ? Math.ceil(rating / 2) : a === "twice_rating" ? rating * 2 : Number(a));
  const powers = specializations.filter((s) => s.type === "power").map((s) => s.name);
  return (kind.pools ?? [])
    .filter((p) => (p.from_rating ?? 0) <= rating && (!p.needs.length || p.needs.some((n) => powers.some((s) => (n.endsWith(": *") ? s.startsWith(n.slice(0, -1)) : s === n)))))
    .map((p) => ({ name: p.name, boxes: amount(p.most) }));
}

const joined = (...parts: string[]) => parts.filter(Boolean).map((p, i, all) => (i < all.length - 1 && !/[.!?]$/.test(p) ? `${p}.` : p)).join(" ");

/** Signs of a full sheet: what a Stock NPC has none of. */
function looksSheeted(block: Block, book: Book, stock: boolean): boolean {
  if (stock) return false;
  if (block.heading && GENERATION.test(block.heading.words)) return true;
  let weak = 0;
  const attributes = new Set<string>();
  const dots = { skills: 0, disciplines: 0 };
  const isClan = !!block.heading?.words && kindIn(block.heading.words, book)?.how === "clan";
  for (const line of block.lines) {
    const l = labelled(line);
    if (!l && isSheetLine(line)) weak++;
    // "Brawl 4, Celerity 2", of a clan and with no rating.
    if (!l && isClan)
      for (const { piece } of looseLine(line, book) ?? []) if (piece?.is === "trait" && piece.n !== null) dots[piece.type === "skill" ? "skills" : "disciplines"]++;
    if (l?.label === "sheet") weak += plain(l.heading) === "generation" ? 2 : 1;
    const text = l && (l.label === "sheet" || l.label === "specializations" || l.label === "powers" || l.label === "attacks") ? l.text : line;
    if (text.length > LINE_MAX) continue;
    for (const m of text.matchAll(/\b(physical|social|mental)s?(?: {0,2}\([^()]{0,40}\))? {0,2}[:=]? {0,2}\d/gi)) attributes.add(m[1]!.toLowerCase());
    if (/\b(?:healthy|injured|incapacitated)\b/i.test(line) && (rowsIn(line) || /\d/.test(line))) return true;
    if (l?.label === "specializations" && /\d/.test(l.text)) dots.skills++;
    if (l?.label === "powers" && /\d/.test(l.text)) dots.disciplines++;
  }
  const rated = block.heading?.rating !== undefined || block.lines.some((l) => labelled(l)?.label === "rating" || looseLine(l, book)?.some((p) => p.piece?.is === "rating"));
  return attributes.size >= 2 || weak >= 2 || (!rated && dots.skills > 0 && dots.disciplines > 0);
}

/** A Stock NPC's block, or only the name of a sheeted one, whose sheet sheetReader.ts reads. */
export function readBlock(block: Block, id: number, book: Book): ReadNpc {
  const { heading } = block;
  const saysStock = !!heading?.stock || block.lines.some((l) => l.length <= HEADING_MAX && ratingIn(l)?.stock && !headingOf(l, book));
  const npc: ReadNpc = {
    id, source: block.source.join("\n"), sheeted: looksSheeted(block, book, saysStock), copied: false,
    name: heading?.name ?? "", notes: "", lines: [], pools: [], powers: [], extras: [], guesses: {}, unsaid: [],
  };
  const guess = (part: Part, words: string) => {
    if (!npc.guesses[part]?.includes(words)) npc.guesses[part] = [npc.guesses[part], words].filter(Boolean).join(". ");
  };
  const copies = block.lines.map((l) => copiedRows(l));
  npc.copied = isCopied(block);
  // A list's own number is not its name: "2. Wren".
  const counted = countIn((heading?.name ?? "").replace(npc.copied ? /^$/ : /^\d{1,2}[.)] {1,3}(?=\S)/, ""));
  npc.name = (counted.count === undefined ? counted.name : npc.name).replace(npc.copied ? /^$/ : / {2,}/g, " ");
  if (npc.sheeted) {
    npc.name = counted.name.replace(/ {2,}/g, " ");
    if (counted.count !== undefined) npc.extras.push({ text: `${counted.count} of them`, to: "notes" });
    if (block.named === "none") npc.guesses.name = "No name found: give it one";
    else if (block.named === "guess") npc.guesses.name = "Its first line, taken for its name";
    return npc;
  }
  if (block.named === "none") guess("name", "No name found: give it one");
  else if (block.named === "guess") guess("name", "Its first line, taken for its name");
  if (block.again) guess("name", "Taken for another NPC, as its health starts again: check that it is one");

  const extra = (text: string, to: Place = npc.copied ? "block" : "notes") => {
    if (text.trim()) npc.extras.push({ text: text.trim(), to: text.length > TEXT_MAX ? "notes" : to });
  };
  const boxLines: SaidRows[] = [];
  const kindWords: string[] = [];
  let kindSaid: KindFound | null = null;
  const sayKind = (words: string, all: boolean) => {
    const found = kindIn(words, book);
    if (found && !kindSaid) kindSaid = found;
    else if (found && found.key !== (kindSaid as KindFound | null)?.key && found.how !== "clan" && found.how !== "within") extra(found.said);
    const rest = found ? found.rest : trimmed(words.split(/\s+/).filter((w) => !FILLER.has(plain(w))).join(" "));
    if (rest && all) kindWords.push(rest);
  };
  if (heading) {
    npc.rating = heading.rating;
    const rated = ratingIn(heading.words);
    const words = rated ? `${rated.before} ${rated.after}`.trim() : heading.words;
    if (words) sayKind(words, true);
    if (npc.copied) npc.lines.push({ key: "kind", label: "", text: heading.words });
  }
  const seen = new Set<string>();
  const line = (key: string, label: string, text: string): boolean => {
    if (seen.has(key) || text.length > TEXT_MAX) return false;
    seen.add(key);
    npc.lines.push({ key, label, text });
    return true;
  };
  const specialise = (type: Specialization["type"], name: string, words: string) => {
    npc.specializations ??= [];
    if (!npc.specializations.some((s) => s.type === type && s.name === name)) npc.specializations.push({ type, name });
    if (words) guess("specializations", words);
  };
  const traits = (heading: string, text: string, isPowers: boolean) => {
    const missed: string[] = [];
    for (const { said, n } of listed(text, [...book.disciplines, ...book.skills])) {
      let found = traitMeant(said, book);
      const aside = lastBrackets(said);
      if (aside?.outside && (!found || found.guess)) {
        // "Dodge (if cornered, Fortitude)": what is in the brackets is for staff to place.
        found = traitMeant(aside.outside, book);
        if (found) extra(n === null ? said : `${said} ${n}`);
      }
      if (!found || found.guess) {
        const elder = elderMeant(said, book);
        if (elder) {
          elders.push({ said, power: elder.value });
          continue;
        }
      }
      if (found?.type === "skill" && n !== null && n > DOTS_MAX) npc.pools.push({ name: found.name, total: n });
      else if (found?.type === "skill" && n !== null) guess("specializations", `${found.name} ${n} taken for one it specialises in`);
      if (found) {
        specialise(found.type, found.name, guessed(aside?.outside || said, found.name, found.guess));
        if (found.type === "power") npc.powers.push({ name: found.name, dots: n });
      } else if (isPowers) npc.powers.push({ name: said, dots: n });
      else missed.push(n === null ? said : `${said} ${n}`);
    }
    if (missed.length) extra(`${heading}: ${missed.join(", ")}`);
  };
  const elders: { said: string; power: string }[] = [];
  const note = (key: "heals" | "resists", heading: string, text: string) => {
    if (npc[key] !== undefined || text.length > NOTE_MAX || !text) return extra(`${heading}: ${text}`);
    npc[key] = text;
  };
  const heals = (l: string): boolean => {
    const each = healing(l);
    each?.forEach(({ key, said, text }) => {
      if (text === said && npc[key] !== undefined) extra(said);
      else note(key, labelled(said)!.heading, text);
    });
    return !!each;
  };
  /** Words beside a row of boxes: how it heals, what it resists and numbers are read, and what is left is given back. */
  const beside = (text: string): string => {
    const parts = text.split(/(?<=\.) +/);
    if (parts.length > 40) return text;
    return parts
      .filter((p) => {
        if (!/[^\p{P} ]/u.test(p) || heals(p)) return false;
        const found = looseLine(p.replace(/\.$/, ""), book);
        return !found?.every((f) => f.piece && piece(f.piece));
      })
      .join(" ");
  };

  /** Copy's own line, by its heading; false for one that isn't. */
  const copiedLine = (l: string): boolean => {
    const at = l.indexOf(": ");
    const [label, text] = at < 0 ? ["", l] : [l.slice(0, at), l.slice(at + 2)];
    if (label === "Heals" || label === "Resists") {
      const key = label === "Heals" ? "heals" : "resists";
      if (npc[key] !== undefined || text.length > NOTE_MAX) return false;
      npc[key] = text;
      return true;
    }
    if (label === "Staff notes") {
      npc.notes = [npc.notes, text.replaceAll(" / ", "\n")].filter(Boolean).join("\n");
      return true;
    }
    if (label === "Specialisations") {
      if (!line("specialisations", label, text)) return false;
      npc.specializations = [];
      for (const { said, n } of listed(text, [...book.disciplines, ...book.skills])) {
        const found = traitMeant(said, book);
        if (found) specialise(found.type, found.name, guessed(said, found.name, found.guess));
        else guess("specializations", `No specialisation is called “${said}${n === null ? "" : ` ${n}`}”`);
      }
      return true;
    }
    if (Object.hasOwn(COPIED, label)) return line(COPIED[label]!, label, text);
    if (COMBAT.test(l)) return line("combat", "", l);
    const giant = /^(Alpha|Beta|Delta|Omega)\. Takes /.exec(l);
    if (giant && line("size", "", l)) {
      npc.giant = giant[1]!.toLowerCase() as Giant;
      return true;
    }
    return false;
  };

  const piece = (p: Piece) => {
    if (p.is === "track") {
      if (p.what === "sheet") return false;
      // Which of a kind's own it is may not be what this one spends.
      if (p.what === "resource" && !Object.hasOwn(TRACKS, plain(p.name)) && !p.guess) {
        boxLines.push({ label: "", rows: [{ name: p.name, boxes: p.n, perTurn: p.perTurn, more: p.more, what: "resource", plainBox: false, guess: false }], text: "" });
        return true;
      }
      const part = p.what;
      if (npc[part] !== undefined) return false;
      npc[part] = p.n;
      if (p.perTurn !== undefined) {
        if (npc.perTurn !== undefined && npc.perTurn !== p.perTurn) mores.push({ name: p.name, more: `${npc.perTurn} a round` });
        npc.perTurn = p.perTurn;
      }
      if (p.guess) guess(part, `Read from “${p.name} ${p.n}”`);
      if (part === "resource") resourceNames.push(p.name);
      if (p.more) mores.push({ name: p.name, more: p.more });
    } else if (p.is === "spent") {
      boxLines.push({ label: "", rows: [{ name: p.name, boxes: p.n, perTurn: p.perTurn, more: p.more, what: null, plainBox: false, guess: false }], text: "" });
    } else if (p.is === "armour") {
      npc.tracks = [...(npc.tracks ?? []), { name: p.name, boxes: p.n }];
      guess("tracks", `“${p.name} ${p.n}” read as a track of its own`);
    } else if (p.is === "perTurn") {
      if (npc.perTurn !== undefined) return false;
      npc.perTurn = p.n;
      if (p.more) mores.push({ name: p.name, more: p.more });
    } else if (p.is === "rating") {
      if (npc.rating !== undefined && npc.rating !== p.n) return false;
      npc.rating = p.n;
      if (p.guess) guess("rating", p.guess);
      if (p.words) sayKind(p.words, true);
    } else if (p.is === "kind") {
      if (kindSaid) return false;
      sayKind(p.words, true);
    } else if (p.is === "attribute") return false;
    else if (p.is === "pool") {
      npc.pools.push({ name: p.name, total: p.n });
      if (p.guess) guess("specializations", p.guess);
    } else {
      specialise(p.type, p.name, p.guess);
      if (p.type === "power") npc.powers.push({ name: p.name, dots: p.n });
      else if (p.n !== null) guess("specializations", `${p.name} ${p.n} taken for one it specialises in`);
    }
    return true;
  };
  const resourceNames: string[] = [];
  /** What else is said of what it spends, by its name. */
  const mores: { name: string; more: string }[] = [];

  /** A line typed by hand. */
  const looser = (l: string) => {
    const said = labelled(l);
    const text = said?.text ?? "";
    switch (said?.label) {
      case "specializations":
      case "powers":
        return traits(said.heading, text, said.label === "powers");
      case "heals":
      case "resists":
        if (heals(l)) return;
        return note(said.label, said.heading, text);
      case "notes":
        npc.notes = [npc.notes, text].filter(Boolean).join("\n");
        return;
      case "damage":
        return line("damage", "Damage", text) ? undefined : extra(l, "block");
      case "items":
        return line("items", "Carries", text) ? undefined : extra(l);
      case "kind":
        return sayKind(text, true);
      case "rating": {
        const n = /^\d{1,2}(?!\d)/.exec(text);
        if (!n || npc.rating !== undefined) return extra(l);
        npc.rating = Number(n[0]);
        const words = trimmed(text.slice(n[0].length));
        if (words) sayKind(words, true);
        return;
      }
      case "count": {
        const n = /^\d{1,2}$/.exec(text);
        if (!n || !Number(text) || npc.count !== undefined) return extra(l);
        npc.count = Number(text);
        return;
      }
      case "members": {
        if (/^\d{1,2}$/.test(text) && Number(text)) {
          npc.count = Number(text);
          return;
        }
        const names = text.split(/[,;]/).map((n) => n.trim()).filter(Boolean);
        if (!names.length || names.length > GROUP_MAX || names.some((n) => n.length > TRACK_NAME_MAX) || npc.members) return extra(l);
        npc.members = Object.fromEntries(names.map((n, i) => [i + 1, n]));
        return;
      }
      case "giant": {
        const found = GIANT.exec(text);
        if (!found) return extra(l);
        npc.giant = found[1]!.toLowerCase() as Giant;
        if (trimmed(text.slice(found[0].length)).replace(".", "")) extra(l);
        return;
      }
      case "pools": {
        const all = /^(\d{1,3})(?: un-?speciali[sz]ed)?(?: ?[,;/]? ?(?:(?:speciali[sz]ed|specialty|specialties) ?:? ?(\d{1,3})|(\d{1,3}) speciali[sz]ed))?\.?$/i.exec(text);
        if (all) {
          npc.pools.push({ name: "", total: Number(all[1]) });
          if (all[2] ?? all[3]) npc.pools.push({ name: "specialised", total: Number(all[2] ?? all[3]) });
          return;
        }
        break;
      }
      case "sheet":
        return extra(l);
    }
    // "Obfuscate, Stealth, Brawl", or one alone on its line.
    const named = said || l.length > LINE_MAX ? [] : pieces(l).map((p) => ({ p, trait: traitMeant(p, book), elder: elderMeant(p, book) }));
    if (named.length && named.every(({ trait, elder }) => (trait && !trait.guess) || elder))
      return named.forEach(({ p, trait, elder }) => (elder ? elders.push({ said: p, power: elder.value }) : specialise(trait!.type, trait!.name, "A line of names alone, taken for these")));
    const labelledPools = said?.label === "pools" || said?.label === "attacks";
    const found = looseLine(labelledPools ? text : l, book);
    // An attack with its damage is kept as it was written, whatever else it says.
    if (said?.label === "attacks" ? !found?.every((f) => f.piece) : HITS.test(l) && /\d/.test(l) && l.length <= 240) return extra(l, "block");
    if (!found) return extra(l);
    const missed = found.filter((f) => !f.piece || !piece(f.piece)).map((f) => f.said);
    if (missed.length) extra(missed.length === found.length ? l : missed.join(", "));
  };

  block.lines.forEach((l, i) => {
    if (!l) return;
    const copied = copies[i];
    if (npc.copied) {
      if (copied) boxLines.push(copiedSaid(copied, book));
      else if (!copiedLine(l)) extra(l);
      return;
    }
    for (const part of drawnApart(l)) {
      const drawn = drawnRows(part, book);
      if (drawn) boxLines.push({ ...drawn, text: beside(drawn.text) });
      else looser(part);
    }
  });

  // Its kind: what it is called, what it spends, or what it can do.
  const plainKind = (key: string) => {
    npc.kind = key;
  };
  /** The words beside its kind, listed before the lines under them. */
  const sayRest = () => {
    const under = npc.extras.splice(0);
    kindWords.forEach(looser);
    for (const e of under) npc.extras.push(e);
  };
  const rowsAll = boxLines.flatMap((b) => b.rows);
  const spends = [...rowsAll.filter((r) => r.what === "resource").map((r) => r.name), ...resourceNames].map(plain);
  const spent = npc.copied ? undefined : book.kinds.find((k) => !k.custom && k.resource.name && k.resource.name !== "Blood" && spends.includes(plain(k.resource.name)));
  let own: SaidRow | undefined;
  const found = kindSaid as KindFound | null;
  if (found) {
    plainKind(found.key);
    if (found.how === "near") guess("kind", `Read from “${found.said}”`);
    if (found.how === "clan") guess("kind", `“${found.said}” is a clan, so a vampire`);
    if (found.how === "within") guess("kind", `“${found.said}” taken for a ${book.kinds.find((k) => k.key === found.key)!.name}`);
    // Copy's own words for its kind are kept as that line.
    if (!npc.copied) sayRest();
  } else if (spent) {
    plainKind(spent.key);
    guess("kind", `${kindWords.length ? `No kind is called “${kindWords[0]}”, but it` : "Not said: it"} spends ${spent.resource.name}`);
    if (kindWords.length) sayRest();
    else npc.unsaid.push("kind");
  } else if (kindWords.length) {
    npc.kind = "custom";
    own = rowsAll.find((r) => r.what === "resource") ?? (npc.copied || npc.resource !== undefined ? undefined : rowsAll.find((r) => !r.what && r.perTurn !== undefined));
    const row = own;
    const said = row?.more ? row : mores[0];
    const regains = said?.more && said.more.length <= NOTE_MAX && RECOVERS.test(said.more) ? said.more : "";
    if (regains) said!.more = "";
    const size = row?.boxes ?? npc.resource;
    npc.custom = {
      name: kindWords[0]!.slice(0, 60),
      nature: "supernatural",
      resource: { name: (row?.name || resourceNames[0] || "Blood").slice(0, TRACK_NAME_MAX), size: Math.min(50, Math.max(1, size ?? 10)), per_turn: Math.min(10, row?.perTurn ?? npc.perTurn ?? (npc.copied ? 0 : 1)), regains },
    };
    guess("kind", `No kind is called “${kindWords[0]}”, so a custom one: check whether it is mortal, and what it spends`);
    kindWords.slice(1).forEach((w) => extra(w));
  } else {
    guess("kind", "Not said");
    npc.unsaid.push("kind");
  }
  const kindOf = book.kinds.find((k) => k.key === npc.kind);

  // "Rage 10, Blood 5": what this kind spends is Rage, whichever is said in numbers.
  if (npc.resource !== undefined && !npc.copied && kindOf && !kindOf.custom && resourceNames[0] && plain(resourceNames[0]) !== plain(kindOf.resource.name) && rowsAll.some((r) => plain(r.name) === plain(kindOf.resource.name))) {
    npc.tracks = [...(npc.tracks ?? []), { name: resourceNames[0], boxes: npc.resource }];
    if (npc.perTurn !== undefined) mores.push({ name: resourceNames[0], more: `${npc.perTurn} a round` });
    npc.resource = npc.perTurn = undefined;
  }
  for (const b of boxLines) for (const r of b.rows) if (r.more) b.text = joined(b.text, `${r.name}: ${r.more}`);

  // Its rows of boxes: one line of them, or one for each member of a group.
  const members: SaidRows[] = [];
  for (const b of boxLines) {
    const last = members.at(-1);
    // Rage and Blood are two things of one NPC's; two of either are two NPCs'.
    const again = b.rows.some((r) => r.what && last?.rows.some((x) => x.what === r.what && (r.what !== "resource" || plain(x.name) === plain(r.name))));
    if (!last || again || (npc.copied && b.label)) members.push({ ...b, rows: [...b.rows] });
    else {
      last.rows.push(...b.rows);
      last.label ||= b.label;
      last.text = joined(last.text, b.text);
    }
  }
  if (counted.count !== undefined && !(npc.copied && members.length < 2 && counted.count > 1)) {
    npc.name = counted.name;
    npc.count = Math.min(counted.count, GROUP_MAX);
    if (counted.guess) guess("count", `Read from “${heading!.name}”`);
    if (counted.count > GROUP_MAX) guess("count", `The paste says ${counted.count}: a group has ${GROUP_MAX} at most`);
  }
  if (members.length > 1 && (npc.count ?? 1) < members.length) {
    if (npc.count !== undefined) guess("count", `It has boxes for ${members.length}`);
    npc.count = Math.min(members.length, GROUP_MAX);
  }
  if (npc.members && npc.count === undefined) {
    npc.count = Object.keys(npc.members).length;
    guess("count", "As many as it names");
  }
  if (npc.copied) npc.count ??= 1;
  const group = (npc.count ?? 1) > 1;

  const rowSaid = (r: SaidRow) => `${r.name || "Boxes"} ${r.boxes}${r.perTurn === undefined ? "" : ` (${r.perTurn} a round)`}`;
  const unnamed: SaidRow[] = [];
  const [first, ...others] = members;
  const tracks: Track[] = [];
  const pools = kindOf && npc.rating !== undefined && !group ? kindPools(kindOf, npc.rating, npc.specializations ?? []) : [];
  /** Things said of its boxes that have no other place. */
  const besides: string[] = [];
  const isOwn = (r: SaidRow) => plain(r.name) === plain(kindOf!.resource.name);
  const hasOwn = !!kindOf?.resource.name && !kindOf.custom && !npc.copied && !!first?.rows.some(isOwn);
  for (const r of first?.rows ?? []) {
    const other = r.what === "resource" && !!kindOf?.resource.name && !kindOf.custom && !npc.copied && !isOwn(r) && (hasOwn || !Object.hasOwn(TRACKS, plain(r.name)));
    const what = r === own ? "resource" : other ? null : r.what;
    const fills = !!what && what !== "sheet" && npc[what] === undefined;
    if (r.perTurn !== undefined && !npc.copied) {
      if (fills && what === "resource") npc.perTurn ??= r.perTurn;
      if (!fills || what !== "resource" || npc.perTurn !== r.perTurn) besides.push(`${r.name || "Boxes"}: ${r.perTurn} a round`);
    }
    if (fills) {
      npc[what] = r.boxes;
      if (npc.copied && what === "resource" && r.perTurn !== undefined) npc.perTurn = r.perTurn;
      if (r.guess) guess(what, r.name ? `Read from “${r.name}”` : "Its boxes have no name");
    } else if (!r.name) unnamed.push(r);
    else {
      const own = pools.findIndex((p) => p.name === r.name);
      if (own >= 0) {
        const [pool] = pools.splice(own, 1);
        if (pool!.boxes !== r.boxes) extra(`${r.name} ${r.boxes}, where Horatio gives it ${pool!.boxes}`, "notes");
      } else if (r.name.length > TRACK_NAME_MAX) extra(rowSaid(r));
      else tracks.push({ name: r.name, boxes: r.boxes });
    }
  }
  for (const r of unnamed) {
    const part = (["health", "resource", "willpower"] as const).find((p) => npc[p] === undefined);
    if (part) {
      npc[part] = r.boxes;
      guess(part, "Its boxes have no name");
    } else extra(rowSaid(r));
  }
  if (tracks.length || npc.copied) npc.tracks = [...(npc.tracks ?? []), ...tracks];
  if (npc.copied) {
    // Copy leaves out only what is none.
    if (!kindOf || kindOf.resource.name) npc.resource ??= 0;
    npc.willpower ??= 0;
    if (npc.resource) npc.perTurn ??= 0;
    npc.giant ??= "";
    npc.specializations ??= [];
    npc.heals ??= "";
    npc.resists ??= "";
  }
  const rowsOf = (m: SaidRows) => m.rows.map((r) => `${r.what ?? r.name}:${r.boxes}`).join("|");
  if (!npc.copied) {
    for (const { name, more } of mores) if (more) besides.push(name ? `${name}: ${more}` : more);
    if (besides.length && !first) extra(besides.join(". "));
    else if (first) first.text = joined(first.text, ...besides);
  }
  if (!group && !npc.copied && members.length > 1) {
    first!.text = joined(...members.map((m) => m.text));
    others.forEach((m) => (m.text = ""));
  }
  members.forEach((m, i) => {
    const n = i + 1;
    if (group) {
      const name = m.label && plain(m.label) !== `member ${n}` ? m.label : "";
      const taken = npc.members?.[n] ?? name;
      if (name && name.length <= TRACK_NAME_MAX && taken === name) npc.members = { ...npc.members, [n]: name };
      else if (name) extra(name);
      if (m.text) npc.lines.push({ key: `member:${n}`, label: "", text: m.text });
    } else if (npc.copied) {
      if (m.text || m.label) npc.lines.push({ key: "tracks", label: m.label, text: m.text });
    } else {
      if (m.label && plain(m.label) !== plain(npc.name)) extra(m.label);
      if (m.text) npc.lines.push({ key: "tracks", label: "", text: m.text });
    }
  });
  others.forEach((m, i) => {
    if (rowsOf(m) === rowsOf(first!) && m.rows.every((r, j) => r.perTurn === undefined || r.perTurn === first!.rows[j]!.perTurn)) return;
    const name = m.label || `Member ${i + 2}`;
    extra(`${name}: ${m.rows.map(rowSaid).join(", ")}`, "notes");
    guess("health", `${name}'s boxes differ: a group's members share one number, here the first's`);
  });

  if (npc.rating === undefined) {
    npc.unsaid.push("rating");
    guessRating(npc, kindOf, guess);
  }
  specialisedPools(npc, guess);
  if (elders.length) {
    const has = (name: string) => npc.specializations?.some((s) => s.name === name);
    const given = elders.filter((e) => has(ELDER) && has(e.power.slice(0, e.power.indexOf(": "))));
    const kept = elders.filter((e) => !given.includes(e)).map((e) => e.said);
    if (given.length) guess("specializations", `The Elder specialisation gives ${given.map((e) => e.said).join(", ")}, from rating 4`);
    if (kept.length) {
      extra(`Elder powers: ${kept.join(", ")}`);
      guess("specializations", `${kept.join(", ")}: kept in words, as a Stock NPC has elder powers only by the Elder specialisation and that discipline`);
    }
  }
  if (npc.kind === undefined) {
    npc.kind = npc.specializations?.some((s) => s.type === "power") ? "vampire" : "mortal";
    guess("kind", npc.kind === "vampire" ? "It has disciplines, so a vampire" : "Taken for a mortal");
  }
  return npc;
}

/** A rating the paste doesn't say, from its pools, or else its health. */
function guessRating(npc: ReadNpc, kind: NpcKind | undefined, guess: (part: Part, words: string) => void) {
  const pool = npc.pools.find((p) => ["", "Initiative", "Attacks"].includes(p.name) && p.total % 2 === 0);
  const special = npc.pools.find((p) => !["", "Initiative", "Attacks"].includes(p.name) && p.total % 2 === 1 && p.total > 5);
  const each = kind?.health_per_rating ?? 1;
  if (pool) npc.rating = pool.total / 2;
  else if (special) npc.rating = (special.total - 5) / 2;
  else if (npc.health && npc.health % each === 0 && npc.health / each <= (kind?.rating_max ?? 5)) npc.rating = npc.health / each;
  if (npc.rating !== undefined) guess("rating", `Not said: worked out from its ${pool || special ? "pools" : "health"}`);
  else guess("rating", "Not said: choose one");
}

/** A skill whose pool is 5 above its test pool is one it specialises in (MET: VTM p. 489). */
function specialisedPools(npc: ReadNpc, guess: (part: Part, words: string) => void) {
  if (npc.rating === undefined || npc.copied) return;
  for (const p of npc.pools) {
    if (["", "Initiative", "Attacks", "specialised"].includes(p.name) || p.total !== npc.rating * 2 + 5) continue;
    if (npc.specializations?.some((s) => s.name === p.name)) continue;
    npc.specializations = [...(npc.specializations ?? []), { type: "skill", name: p.name }];
    guess("specializations", `${p.name} ${p.total} is a specialised pool`);
  }
}
