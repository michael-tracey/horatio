import type { components } from "../../api/schema";
import { copiedRows } from "./boxes";
import {
  ATTACK, copiedSaid, drawnApart, drawnRows, healing, HITS, kindIn, labelled, lastBrackets, LINE_MAX, NOTE_MAX, perTurnIn, splitOutside, TRACK_NAME_MAX, TEXT_MAX, trackMeant, trimmed,
  type Block, type Book, type Part, type ReadNpc, type SaidRows, type SheetTrait,
} from "./reader";
import { ALSO, nameMeant, plain } from "./words";

/**
 * A pasted sheeted NPC, read into its sheet's traits (#1693): its clan and generation, its
 * attributes with their focuses, skills, disciplines and the rest, by the names the troupe's
 * rules have. What Copy gives reads back as the same sheet; one typed by hand is read as
 * forgivingly as a Stock NPC's (reader.ts). What isn't a trait of the rules is an extra.
 */

export type PastedTrait = components["schemas"]["PastedTraitIn"];

export const PARTS = ["Healthy", "Injured", "Incapacitated"] as const;
export const ATTRIBUTE_NAMES = ["Physical", "Social", "Mental"] as const;
export const FOCUS: Record<string, string> = { Physical: "focus_physicals", Social: "focus_socials", Mental: "focus_mentals" };
/** Categories a sheet has one of, or that the page sets apart from the rest. */
const APART = new Set(["clan", "sect", "archetype", "faction", "attributes", ...Object.values(FOCUS), "health_levels", "willpower_sources", "status_traits", "extra_in_clan_disciplines"]);
/** The traits listed one by one: all but the clan, sect, attributes and numbers. */
export const isListed = (category: string) => !APART.has(category);

/** What Copy draws each part of health in. */
const COLOURS = ["🟩", "🟨", "🟥"];

/** Rated categories a sheet has only one of. */
export const ONE_ONLY = new Set([...Object.values(FOCUS), "paths"]);

/** Each generation a sheet can have: its dots of Generation, and the flaw that weakens it (horatio.embrace.GENERATIONS). */
export const GENERATIONS: Record<number, [number, string | null]> = {
  6: [5, null], 7: [4, null], 8: [3, null], 9: [2, null], 10: [2, "Lesser Generation 1"], 11: [1, null], 12: [1, "Lesser Generation 1"], 13: [1, "Lesser Generation 2"],
};

/** Headings staff use for a category, beside its own name. */
const HEADINGS: Record<string, string> = {
  skills: "skills", skill: "skills", abilities: "skills", disciplines: "disciplines", discipline: "disciplines", powers: "disciplines", discs: "disciplines",
  backgrounds: "backgrounds", background: "backgrounds", merits: "merits", merit: "merits", flaws: "flaws", flaw: "flaws", rituals: "rituals", ritual: "rituals", techniques: "techniques", technique: "techniques",
  "elder powers": "elder_disciplines", "elder disciplines": "elder_disciplines", morality: "paths", path: "paths", clan: "clan", sect: "sect", archetype: "archetype", nature: "archetype", attributes: "attributes",
};
/** Where a name with no heading is looked for, the commonest first. Those that hold hundreds are matched only as they are spelt. */
const LOOSE = ["skills", "disciplines", "backgrounds", "paths", "clan", "sect"];
const EXACT = ["merits", "flaws", "techniques", "rituals", "elder_disciplines", "archetype"];

/** The most dots of a trait an NPC has, as the server has it (horatio.sheets.NPC_RATING_MAX). */
export const DOTS_MOST = 20;
/** Misspellings looked up in one paste: past that a name is matched only as it is spelt, so a long paste stays quick. */
const GUESSES_MAX = 3000;
const ITEM_MAX = 200;

type Found = { trait: SheetTrait; guess: boolean };

/** The troupe's traits by category, to look names up in. */
export class Traits {
  private readonly lists = new Map<string, { names: string[]; byName: Map<string, SheetTrait> }>();
  private readonly specialities = new Map<string, string>();
  private guesses = 0;

  constructor(readonly book: Book) {
    for (const t of book.traits) {
      let list = this.lists.get(t.category);
      if (!list) this.lists.set(t.category, (list = { names: [], byName: new Map() }));
      for (const name of new Set([t.shown, t.name])) {
        list.names.push(name);
        list.byName.set(plain(name), t);
        // A bloodline before its clan: "Noiad Gangrel" is "Gangrel: Noiad".
        const line = t.category === "clan" ? name.split(": ") : [];
        const turned = line.length === 2 ? plain(`${line[1]} ${line[0]}`) : "";
        if (turned && !list.byName.has(turned)) list.byName.set(turned, t);
      }
    }
    for (const c of book.categories) if (c.specializes) this.specialities.set(`${c.specializes.category}/${c.specializes.name}`, c.key);
  }

  /** The trait of a category some words name just as it is spelt, whatever the case. */
  exact(category: string, words: string): SheetTrait | null {
    return this.lists.get(category)?.byName.get(plain(words)) ?? null;
  }

  /** The trait they mean, through a short form or a slip. */
  meant(category: string, words: string): Found | null {
    const exact = this.exact(category, words);
    if (exact) return { trait: exact, guess: false };
    const list = this.lists.get(category);
    if (!list || !words || words.length > 60 || this.guesses++ > GUESSES_MAX) return null;
    const found = nameMeant(words, list.names, ALSO);
    return found && { trait: list.byName.get(plain(found.value))!, guess: found.guess };
  }

  /** The category of a trait's specialisations: Lore's is lore_specializations. */
  specialises(trait: SheetTrait): string | null {
    return this.specialities.get(`${trait.category}/${trait.name}`) ?? null;
  }
}

/** One item of a list, "Lore 2 (Harbour)", as a trait and what goes with it. */
type Item = { trait: SheetTrait; detail: string; n: number | null; inside: string; guess: boolean };

const NUMBER = /^(.*\S)(?: {0,3}[:=x×] {0,3}| {1,3})(\d{1,2})$/;
const PIPS = /^(.*?[^•● ]) {0,3}([•●]{1,20})$/u;

/** A list's item read as one of a category's traits; null if it is none of them. */
function itemOf(traits: Traits, category: string, said: string, guesses: boolean): Item | null {
  let text = trimmed(said);
  if (!text || text.length > ITEM_MAX) return null;
  const whole = PIPS.test(text) ? null : traits.exact(category, text);
  if (whole) return { trait: whole, detail: "", n: null, inside: "", guess: false };
  let n: number | null = null;
  let inside = "";
  const number = () => {
    const found = NUMBER.exec(text);
    const pips = found ? null : PIPS.exec(text);
    if (n !== null || !(found || pips)) return;
    n = found ? Number(found[2]) : pips![2]!.length;
    text = trimmed((found ?? pips)![1]!);
  };
  number();
  const last = traits.exact(category, text) ? null : lastBrackets(text);
  if (last?.outside) {
    if (/^\d{1,2}$/.test(last.inside) && n === null) n = Number(last.inside);
    else inside = last.inside;
    text = last.outside;
    number();
  }
  const exact = traits.exact(category, text);
  if (exact) return { trait: exact, detail: "", n, inside, guess: false };
  // "Crafts: Boats", "Retainers: Old Sal": the longest name it starts with, then its detail.
  for (let at = text.lastIndexOf(": "); at > 0; at = text.lastIndexOf(": ", at - 1)) {
    const named = traits.exact(category, text.slice(0, at));
    if (named) return { trait: named, detail: text.slice(at + 2).trim(), n, inside, guess: false };
  }
  const meant = guesses ? traits.meant(category, text) : null;
  return meant && { trait: meant.trait, detail: "", n, inside, guess: meant.guess };
}

const GEN = /(\d{1,2})(?:st|nd|rd|th)?[ -]{0,2}gen(?:eration|\.)?(?!\p{L})|(?<!\p{L})gen(?:eration|\.)? {0,2}:? {0,2}(\d{1,2})(?:st|nd|rd|th)(?!\p{L})/iu;
/** A block's own line of its initiative and Dodge, as Copy has it. */
const COMBAT = /^Initiative \d{1,3}(?: \(|\.)/;
/** A name with its number, and what is in brackets after it: "Mental 9 (Wits)", "HP 3/3/3". */
const NUMBERED = /^\p{L}[\p{L} :'’]{0,50}\d{1,3}(?: ?\/ ?\d{1,2}){0,2}(?: ?\([^()]{1,60}\))?$/u;
const POOLS = /\b(?:initiative|init|defen[cs]es?|attacks?)\b/i;

/** Read what a sheeted NPC's block says, into `npc`, which has its name. */
export function readSheet(npc: ReadNpc, block: Block, traits: Traits): ReadNpc {
  const { book } = traits;
  const sheet: PastedTrait[] = [];
  const parts: Record<string, number> = {};
  Object.assign(npc, { traits: sheet, parts });
  const guess = (part: Part, words: string) => {
    if (words && !npc.guesses[part]?.includes(words)) npc.guesses[part] = [npc.guesses[part], words].filter(Boolean).join(". ");
  };
  const extra = (text: string, to: "notes" | "block" = npc.copied ? "block" : "notes") => {
    if (text.trim()) npc.extras.push({ text: text.trim(), to: text.length > TEXT_MAX ? "notes" : to });
  };
  const line = (key: string, label: string, text: string): boolean => {
    if (text.length > TEXT_MAX || npc.lines.some((l) => l.key === key)) return false;
    npc.lines.push({ key, label, text });
    return true;
  };

  const add = (category: string, name: string, rating: number | null, detail = ""): boolean => {
    if (detail.length > ITEM_MAX || (rating !== null && (rating < 1 || rating > DOTS_MOST))) return false;
    if (sheet.some((t) => t.category === category && t.name === name && t.detail === detail)) return false;
    // It has one clan, one focus of an attribute and one Path: the server would let a second take the first's place.
    if ((rating === null || ONE_ONLY.has(category)) && sheet.some((t) => t.category === category)) return false;
    sheet.push({ category, name, detail, rating });
    return true;
  };

  /** Put an item on the sheet, with what is in its brackets. What of it has no place is an extra. */
  const place = (item: Item, said: string): void => {
    const { trait, inside } = item;
    if (item.guess) guess("traits", `“${trimmed(said)}” read as ${trait.shown}`);
    const named = inside ? splitOutside(inside, /[,;]/) : [];
    const special = traits.specialises(trait);
    let detail = item.detail;
    // "Lore: Harbour 2" is Lore 2, specialised in it.
    if (special && detail) {
      named.push(detail);
      detail = "";
    }
    let left: string[] = [];
    if (trait.category === "attributes") {
      for (const f of named) {
        const focus = traits.meant(FOCUS[trait.name]!, f.replace(/ focus$/i, ""));
        if (!focus || !add(focus.trait.category, focus.trait.name, 1)) left.push(`${f} focus`);
        else if (focus.guess) guess("traits", `“${f}” read as ${focus.trait.name}`);
      }
    } else if (special) {
      for (const s of named) {
        const listed = traits.exact(special, s);
        const custom = traits.exact(special, "Custom");
        if (!(listed ? add(special, listed.name, 1) : custom && add(special, custom.name, 1, s))) left.push(s);
      }
    } else if (trait.category === "disciplines") {
      // Its powers, which follow its dots: worth keeping only where they aren't those it has.
      if (named.length) npc.extras.push({ text: `${trait.shown}: ${named.join(", ")}`, to: npc.copied ? "block" : "notes", unless: { of: trait.name, powers: named } });
    } else if (inside && !detail) detail = inside;
    else left = named;
    // None of an attribute, as Copy says of one the sheet hasn't set.
    if (trait.category === "attributes" && item.n === 0) return void (left.length && extra(`${trait.shown}: ${left.join(", ")}`));
    const rating = trait.rated ? (trait.fixed ?? item.n ?? 1) : null;
    if (trait.rated && item.n === null && trait.fixed === null) guess("traits", `${trait.shown} has no number, so 1`);
    if (trait.fixed !== null && item.n !== null && item.n !== trait.fixed) guess("traits", `${trait.shown} is always rated ${trait.fixed}, not ${item.n}`);
    if (!add(trait.category, trait.name, rating, detail)) return extra(said);
    if (left.length) extra(`${trait.shown}: ${left.join(", ")}`);
  };

  /** A list under a category's heading. Gives back what isn't one of its traits. */
  const list = (category: string, text: string): string[] => {
    const items = splitOutside(text, npc.copied ? /[,]/ : /[,;|]| • (?=\p{L})/u);
    const missed: string[] = [];
    for (let i = 0; i < items.length; i++) {
      let said = items[i]!;
      let item = itemOf(traits, category, said, !npc.copied);
      // A name or a detail with a comma in it is one item: "Quick Hands, Quick Work".
      const next = items[i + 1];
      if (next !== undefined && (!item || item.detail || item.n === null) && !itemOf(traits, category, next, false)) {
        const joined = `${said}, ${next}`;
        const both = itemOf(traits, category, joined, false);
        if (both) [item, said, i] = [both, joined, i + 1];
      }
      if (item) place(item, said);
      else missed.push(...(!npc.copied && / and /.test(said) ? said.split(" and ").filter((s) => !tryItem(category, s)) : [said]));
    }
    return missed.filter((m) => m.trim());
  };
  const tryItem = (category: string, said: string): boolean => {
    const item = itemOf(traits, category, said, true);
    if (item) place(item, said);
    return !!item;
  };

  const generation = (n: number, said: string) => {
    // Its Generation background says the same, in dots, where the block has it.
    if (GENERATIONS[n] && (npc.generation ?? n) === n) npc.generation = n;
    else extra(said);
  };

  /** The words left once the longest runs of them that are just a clan or sect are taken: "Camarilla Noiad Gangrel" has both. */
  const exactly = (words: string[], take: (text: string) => boolean): string[] => {
    for (let size = words.length; size > 0; size--)
      for (let from = 0; from + size <= words.length; from++) {
        const run = words.slice(from, from + size).join(" ");
        if (!["clan", "sect"].some((c) => traits.exact(c, run)) || !take(run)) continue;
        return [...exactly(words.slice(0, from), take), ...exactly(words.slice(from + size), take)];
      }
    return words;
  };

  /** What it is, after its name: "Ghoul, Toreador, 11th generation". */
  const whatItIs = (words: string) => {
    let rest = words;
    const gen = GEN.exec(rest);
    if (gen) {
      generation(Number(gen[1] ?? gen[2]), gen[0]);
      rest = `${rest.slice(0, gen.index)} ${rest.slice(gen.index + gen[0].length)}`;
    }
    rest = rest.replace(/^ {0,3}clan {1,3}(?=\p{L})/iu, "");
    const left: string[] = [];
    const clanIn = (text: string): boolean => {
      for (const category of ["clan", "sect"]) {
        const found = traits.meant(category, text);
        if (!found) continue;
        if (found.guess) guess("traits", `“${text}” read as ${found.trait.shown}`);
        if (add(category, found.trait.name, null)) return true;
      }
      return false;
    };
    for (const said of splitOutside(rest, npc.copied ? /[,]/ : /[,;|/]/)) {
      const text = trimmed(said);
      if (!text || clanIn(text)) continue;
      const kind = kindIn(text, book);
      if (kind && kind.how !== "clan" && !npc.kind) {
        npc.kind = kind.key;
        if (kind.how === "near") guess("kind", `Read from “${kind.said}”`);
        for (const word of kind.rest ? [kind.rest] : []) if (!clanIn(word)) left.push(word);
        continue;
      }
      // "Camarilla Toreador", or a word that is neither.
      const words = text.split(" ");
      if (words.length > 6) left.push(text);
      else left.push(...exactly(words, clanIn).filter((w) => !clanIn(w)));
    }
    if (npc.copied && left.length && !npc.kind) {
      npc.kind = "custom";
      npc.custom = { name: left.shift()!.slice(0, 60), nature: "supernatural", resource: { name: "Blood", size: 10, per_turn: 1, regains: "" } };
      guess("kind", `No kind is called “${npc.custom.name}”, so a custom one: check whether it is mortal, and what it spends`);
    }
    if (left.length) extra(left.join(" "));
  };

  if (block.heading?.words) {
    if (npc.copied) line("kind", "", block.heading.words);
    whatItIs(block.heading.words);
  }

  /** Rows of boxes: health in its three parts, what it spends, Willpower, then tracks of its own. */
  const rows = (said: SaidRows) => {
    for (const r of said.rows) {
      const name = r.name || "Boxes";
      const part = PARTS.find((p) => plain(p) === plain(r.name));
      const parted = r.what === "health" && !Object.keys(parts).length ? coloured(r.each ?? []) : null;
      if (r.more) extra(`${name}: ${r.more}`);
      if (part && parts[part] === undefined) parts[part] = r.boxes;
      else if (parted) Object.assign(parts, parted);
      else if (r.what === "health" && !Object.keys(parts).length) shared(r.boxes);
      else if (r.what === "resource" && npc.resource === undefined) {
        npc.resource = r.boxes;
        npc.perTurn ??= r.perTurn;
        resourceName = r.name;
        if (r.guess) guess("resource", `Read from “${name}”`);
      } else if (r.what === "willpower" && npc.willpower === undefined) npc.willpower = r.boxes;
      // The rest of a ghoul's Blood, which follows from its vitae.
      else if (npc.copied && r.name === "Human Blood") npc.extras.push({ text: `Human Blood ${r.boxes}`, to: "block", unless: { track: { name: r.name, boxes: r.boxes } } });
      else if (!r.name || r.name.length > TRACK_NAME_MAX || r.what) extra(`${name} ${r.boxes}`);
      else (npc.tracks ??= []).push({ name: r.name, boxes: r.boxes });
      if (r.perTurn !== undefined && (r.what !== "resource" || npc.perTurn !== r.perTurn)) extra(`${name}: ${r.perTurn} a round`);
    }
  };
  let resourceName = "";
  /** Health drawn in its three colours, which say its three parts. */
  const coloured = (each: NonNullable<SaidRows["rows"][number]["each"]>) => {
    const found = COLOURS.map((c) => each.filter((e) => e.drawn === c));
    return each.length === 3 && found.every((f) => f.length === 1) ? Object.fromEntries(PARTS.map((p, i) => [p, found[i]![0]!.boxes])) : null;
  };
  /** Health given as one number, shared over its three parts. */
  const shared = (n: number) => {
    PARTS.forEach((p, i) => (parts[p] = Math.floor(n / 3) + (i < n % 3 ? 1 : 0)));
    guess("health", `${n} levels in all, shared out`);
  };
  const note = (key: "heals" | "resists", said: string, text: string) => {
    if (npc[key] !== undefined || !text || text.length > NOTE_MAX) extra(said);
    else npc[key] = text;
  };
  const byName = new Map(book.categories.filter((c) => isListed(c.key)).map((c) => [plain(c.name), c.key]));

  const copied = (l: string) => {
    const boxes = copiedRows(l);
    if (boxes) {
      const said = copiedSaid(boxes, book);
      const health = said.rows.some((r) => r.what === "sheet");
      rows(said);
      if (said.text || (said.label && !health)) line(health ? "health" : "tracks", said.label, said.text);
      return;
    }
    const at = l.indexOf(": ");
    const [label, text] = at < 0 ? ["", l] : [l.slice(0, at), l.slice(at + 2)];
    if (label === "Heals" || label === "Resists") return note(label === "Heals" ? "heals" : "resists", l, text);
    if (label === "Staff notes") {
      npc.notes = [npc.notes, text.replaceAll(" / ", "\n")].filter(Boolean).join("\n");
      return;
    }
    const category = label === "Attributes" ? "attributes" : label === "Morality" ? "paths" : byName.get(plain(label));
    if (category) {
      const key = label === "Attributes" ? "attributes" : label === "Morality" ? "morality" : `traits:${category}`;
      if (!line(key, label, text)) return extra(l);
      const missed = list(category, text);
      if (missed.length) guess("traits", `Not in the troupe’s rules, so only on its stat block: ${missed.join(", ")}`);
      return;
    }
    if (COMBAT.test(l) && line("combat", "", l)) return;
    if (label === "Defences" && line("defences", label, text)) return;
    if (label === "Carries" && line("items", label, text)) return;
    const skill = label === ATTACK ? "Athletics" : book.skills.find((s) => s === label);
    if (skill && /^\d/.test(text) && line(`attack:${skill}`, label, text)) return;
    extra(l);
  };

  /** One piece of a line typed by hand; false if it is nothing a sheet has. */
  const piece = (said: string): boolean => {
    const text = trimmed(said);
    const gen = GEN.exec(text);
    const besides = gen ? trimmed(text.replace(gen[0], " ")).replace(/ {2,}/g, " ") : "";
    if (gen && npc.generation === undefined) {
      if (!besides) {
        generation(Number(gen[1] ?? gen[2]), text);
        return true;
      }
      // "9th generation Noiad Gangrel".
      const words = besides.replace(/^clan /i, "").split(" ");
      if (words.length <= 6 && (exactly(words, () => true).length < words.length || kindIn(besides, book)?.rest === "")) {
        whatItIs(text);
        return true;
      }
    } else if (gen && !besides) return false;
    const three = /^(?:health(?: levels)?|hp)\D{0,5}(\d{1,2}) ?\/ ?(\d{1,2}) ?\/ ?(\d{1,2})$/i.exec(text);
    if (three && !Object.keys(parts).length) {
      PARTS.forEach((p, i) => (parts[p] = Number(three[i + 1])));
      return true;
    }
    const turn = perTurnIn(text);
    const counted = /^(.{1,40}?)[ :=]{1,3}(\d{1,3})$/.exec(trimmed(turn ? turn.rest : text));
    const track = counted && trackMeant(trimmed(counted[1]!), book);
    if (track) {
      const [name, n] = [trimmed(counted[1]!), Number(counted[2])];
      const row = { name, boxes: n, perTurn: turn?.perTurn, what: track.what, plainBox: false, guess: track.guess };
      const known = track.what === "sheet" ? parts[PARTS.find((p) => plain(p) === plain(name)) ?? ""] : track.what === "health" ? Object.keys(parts)[0] : npc[track.what];
      if (known !== undefined) return false;
      rows({ label: "", rows: [row], text: "" });
      return true;
    }
    if (turn) {
      if (trimmed(turn.rest) || npc.perTurn !== undefined) return false;
      npc.perTurn = turn.perTurn;
      return true;
    }
    if (POOLS.test(text)) {
      pooled = true;
      return false;
    }
    const clan = text.replace(/^clan {1,3}(?=\S)/i, "");
    const words = clan.split(" ");
    if (words.length <= 6 && !exactly(words, () => true).length && !sheet.some((t) => t.category === "clan")) {
      whatItIs(clan);
      return true;
    }
    // "Attributes 5/3/3", in the order a sheet has them.
    const all = /^(?:attributes?|attribs?|atts?)?[ :]{0,3}(\d{1,2}) ?\/ ?(\d{1,2}) ?\/ ?(\d{1,2})$/i.exec(text);
    if (all && !sheet.some((t) => t.category === "attributes")) {
      ATTRIBUTE_NAMES.forEach((name, i) => Number(all[i + 1]) && add("attributes", name, Number(all[i + 1])));
      guess("traits", `“${text}” read as ${ATTRIBUTE_NAMES.map((name, i) => `${name} ${all[i + 1]}`).join(", ")}`);
      return true;
    }
    const attribute = itemOf(traits, "attributes", text, false) ?? itemOf(traits, "attributes", text.replace(/^(physical|social|mental)s/i, "$1"), false);
    if (attribute) {
      if (attribute.n === null) return false;
      place(attribute, text);
      return true;
    }
    for (const category of [...LOOSE, ...EXACT]) {
      const item = itemOf(traits, category, text, false) ?? (LOOSE.includes(category) && /\d|[•●]$/u.test(text) ? itemOf(traits, category, text, true) : null);
      // "Initiative 4, Dodge 6" is what it rolls, not its dots.
      if (item && category === "skills" && pooled) return false;
      // More dots than a skill or discipline has is a pool: "Brawl 11".
      if (!item || (item.n !== null && item.n > (category === "paths" || category === "backgrounds" ? DOTS_MOST : 6))) continue;
      if (item.trait.rated && item.trait.fixed === null && item.n === null) return false;
      place(item, text);
      return true;
    }
    return false;
  };

  /** "Attributes Physical 8, Social 5": a category's heading with no colon, before a trait it has. */
  const headed = (l: string): { label: null; heading: string; text: string } | null => {
    const words = /^\p{L}+(?: \p{L}+){0,2}(?= )/u.exec(l.slice(0, 60))?.[0].split(" ") ?? [];
    for (let n = words.length; n > 0; n--) {
      const heading = words.slice(0, n).join(" ");
      const category = byName.get(plain(heading)) ?? (Object.hasOwn(HEADINGS, plain(heading)) ? HEADINGS[plain(heading)] : undefined);
      const text = l.slice(heading.length).trim();
      const first = category ? splitOutside(text.slice(0, LINE_MAX), /[,;|]/)[0] : undefined;
      if (first && itemOf(traits, category!, first, category !== "clan" && category !== "sect")) return { label: null, heading, text };
    }
    return null;
  };

  /** Whether the line has come to what it rolls. */
  let pooled = false;
  const loose = (l: string) => {
    pooled = false;
    // A heading on a line of its own says nothing by itself.
    if (Object.hasOwn(HEADINGS, plain(l)) || byName.has(plain(l))) return;
    const drawn = drawnRows(l, book);
    if (drawn) {
      rows(drawn);
      if (drawn.label && plain(drawn.label) !== "health") extra(drawn.label);
      const words = drawn.text.split(/(?<=\.) +/);
      if (words.length > 40) extra(drawn.text);
      else words.filter((w) => /[^\p{P} ]/u.test(w)).forEach(loose);
      return;
    }
    if (l.length > LINE_MAX) return extra(l);
    const said = headed(l) ?? labelled(l);
    const heading = said ? plain(said.heading) : "";
    const category = said && (byName.get(heading) ?? (Object.hasOwn(HEADINGS, heading) ? HEADINGS[heading] : undefined));
    if (said && category) {
      if (category === "clan" || category === "sect") return whatItIs(said.text);
      const missed = list(category, said.text).filter((m) => !piece(m));
      if (missed.length) extra(`${said.heading}: ${missed.join(", ")}`);
      return;
    }
    const heals = healing(l);
    if (heals) return heals.forEach((h) => note(h.key, h.said, h.text));
    if (said?.label === "heals" || said?.label === "resists") return note(said.label, l, said.text);
    if (said?.label === "notes") {
      npc.notes = [npc.notes, said.text].filter(Boolean).join("\n");
      return;
    }
    if (said?.label === "kind") return whatItIs(said.text);
    if (said?.label === "items" && line("items", "Carries", said.text)) return;
    if (said?.label === "attacks" || said?.label === "damage" || (HITS.test(l) && /\d/.test(l))) return extra(l, "block");
    let cut = splitOutside(l, /[,;|]| \/ | • (?=\p{L})|\.(?= |$)| {3}/u);
    // "Healthy 5 Injured 4", with nothing between them.
    const closer = cut.flatMap((p) => splitOutside(p, / {1,2}(?=\p{L}[^()]{0,40}[ :]\d{1,2}(?: |$))/u));
    if (closer.length > cut.length && closer.every((p) => /\d\)?$/.test(p))) cut = closer;
    // "Social 7 (Manipulation) Mental 9 (Wits)", the same with focuses.
    const nearer = cut.flatMap((p) => p.replace(/(\d|\)) {1,2}(?=\p{L})/gu, "$1\n").split("\n"));
    if (nearer.length > cut.length && nearer.every((p) => NUMBERED.test(p))) cut = nearer;
    if (cut.length > 80) return extra(l);
    // Prose may hold a trait's name: a line is a list only if most of it reads as one.
    const before = { sheet: sheet.length, extras: npc.extras.length };
    const missed = cut.filter((p) => !piece(p));
    if (!missed.length) return;
    if (missed.length === cut.length || (sheet.length === before.sheet && npc.extras.length === before.extras)) return extra(l, /\d/.test(l) && POOLS.test(l) ? "block" : "notes");
    extra(missed.join(", "), missed.some((m) => /\d/.test(m)) ? "block" : "notes");
  };

  for (const l of block.lines) {
    if (!l) continue;
    if (npc.copied) copied(l);
    else drawnApart(l).forEach(loose);
  }

  // Its generation, in dots, where it has no Generation background to say so.
  if (npc.generation !== undefined && !sheet.some((t) => t.category === "backgrounds" && t.name === "Generation")) {
    const [dots, flaw] = GENERATIONS[npc.generation]!;
    add("backgrounds", "Generation", dots);
    if (flaw) add("flaws", flaw, traits.exact("flaws", flaw)?.fixed ?? 1);
    guess("traits", `Generation ${dots}${flaw ? ` and ${flaw}` : ""}, from its generation`);
  }
  if (npc.kind === undefined) {
    const spent = book.kinds.find((k) => !k.custom && k.resource.name && k.resource.name !== "Blood" && plain(k.resource.name) === plain(resourceName));
    const vampire = npc.generation !== undefined || sheet.some((t) => ["clan", "disciplines"].includes(t.category) || t.name === "Generation");
    npc.kind = spent?.key ?? (vampire ? "vampire" : "mortal");
    // Copy names every kind but a vampire.
    if (!npc.copied || spent || !vampire) guess("kind", `Not said. Taken for a ${npc.kind === "mortal" ? "mortal" : npc.kind}`);
  }
  if (npc.copied) {
    if (npc.custom && resourceName) npc.custom.resource = { ...npc.custom.resource, name: resourceName.slice(0, TRACK_NAME_MAX), size: Math.min(50, Math.max(1, npc.resource ?? 10)), per_turn: Math.min(10, npc.perTurn ?? 0) };
    if (Object.keys(parts).length) for (const p of PARTS) parts[p] ??= 0;
    if (book.kinds.find((k) => k.key === npc.kind)?.resource.name) npc.resource ??= 0;
    if (npc.resource) npc.perTurn ??= 0;
    npc.willpower ??= 0;
    npc.tracks ??= [];
    npc.heals ??= "";
    npc.resists ??= "";
  }
  return npc;
}
