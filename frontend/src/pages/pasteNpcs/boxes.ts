import { EMOJI, fives } from "../statBlocks/copies";

/**
 * Rows of boxes in a line of a pasted stat block (#1693): "Health 🟥🟥🟥🟥🟥/🟥   Blood (1/round) 🔴🔴",
 * as Copy sets them out, or drawn some other way: ☐☐☐, [ ][ ], ( ) ( ), O O O, or any symbol over and over.
 */

/** Stands for one box, whatever it was drawn with. */
const BOX = "\u{e000}";
const HELD = "\u{e001}";
const DRAWN = /[\u{1F7E0}-\u{1F7EB}\u{1F534}\u{1F535}\u{1F532}\u{1F533}⬛⬜◻◼◽◾□■▪▫▢▣▤▥▦▧▨▩☐☑☒✅❎⭕○●◯◉◎◌⚪⚫🩸❤🖤🤍]/gu;
const ANY = new RegExp(`${HELD}([^${HELD}]+)${HELD}|${DRAWN.source}`, "gu");
/** Whether it is only ever drawn as a box, and never as a picture of something. */
export const isBox = (drawn: string) => !drawn.replace(DRAWN, "") || /^[[(OoXx]/.test(drawn);
/** Any other symbol there are two or more of together, with what joins or colours it: "⛪⛪⛪/⛪". */
const SYMBOL = /((?![©®°™¦])[\p{Extended_Pictographic}\p{So}](?:\p{EMod}|\u{200d}\p{Extended_Pictographic}){0,4})(?:[ ]{0,2}[/|]?[ ]{0,2}\1)+/gu;
const BRACKETS = /\[[ xX_/\\]?\]|\([ _]?\)/g;
/** Letters for boxes, three or more: "OOOOO/OOO", "O O X". Fewer count only after a track's name. */
const LETTERS = /(?<![\p{L}\d])[OoXx](?:[ /|]{0,2}[OoXx]){2,}(?![\p{L}\d])/gu;
const FEW_LETTERS = /[ :=][OX](?:[ /|]{0,2}[OX])?$/;
const RUN = /\u{e000}(?:[ ]{0,2}[/|]?[ ]{0,2}\u{e000})*/gu;
/** Letters and brackets are looked for only in a line this long: a longer one is prose, or Copy's. */
const LETTERS_MAX = 600;

/** A row as drawn: the words before it, how many boxes, and how many of each colour or symbol one after another. */
export type Row = { before: string; boxes: number; drawn: string; each: { drawn: string; boxes: number }[] };
export type Rows = { rows: Row[]; after: string };

/** The line's rows of boxes, and what comes after the last; null for a line with none.
 * `namesTrack` says whether some words end with the name of something that has boxes; without
 * `anySymbol`, only what is always a box counts as one. */
export function rowsIn(line: string, namesTrack: (words: string) => boolean = () => false, anySymbol = true): Rows | null {
  const drawn: string[] = [];
  const mark = (found: string) => {
    drawn.push(found);
    return BOX;
  };
  let marked = line.replace(/[\u{e000}\u{e001}]/gu, "").replace(/[\u{fe0e}\u{fe0f}]/gu, "");
  // Held first, then marked with the rest in their order along the line.
  if (anySymbol && line.length <= LETTERS_MAX) marked = marked.replace(BRACKETS, (one) => HELD + one + HELD);
  if (anySymbol) marked = marked.replace(SYMBOL, (run, one: string) => (one.replace(DRAWN, "") ? run.split(one).join(HELD + one + HELD) : run));
  marked = marked.replace(ANY, (found, one?: string) => mark(one ?? found));
  if (!drawn.length && line.length <= LETTERS_MAX) {
    marked = marked.replace(BRACKETS, mark);
    if (!drawn.length) marked = marked.replace(LETTERS, (run) => run.replace(/[OoXx]/g, mark));
    const few = drawn.length ? null : FEW_LETTERS.exec(marked);
    if (few && namesTrack(marked.slice(0, few.index))) marked = marked.slice(0, few.index) + few[0].replace(/[OX]/g, mark);
  }
  if (!drawn.length) return null;
  const rows: Row[] = [];
  let from = 0;
  let at = 0;
  for (const run of marked.matchAll(RUN)) {
    const boxes = run[0].split(BOX).length - 1;
    const each: Row["each"] = [];
    for (const one of drawn.slice(at, at + boxes)) {
      if (each.at(-1)?.drawn === one) each.at(-1)!.boxes++;
      else each.push({ drawn: one, boxes: 1 });
    }
    rows.push({ before: marked.slice(from, run.index), boxes, drawn: drawn[at]!, each });
    at += boxes;
    from = run.index + run[0].length;
  }
  return { rows, after: marked.slice(from) };
}

/** A line of boxes just as Copy writes it: its label, its rows by name, and the words after. */
export type CopiedRows = { label: string; tracks: { name: string; boxes: number; drawn: string }[]; text: string };

/** Between the parts of a line of boxes. */
export const GAP = "   ";

/** Read as Copy's own, if writing it out again gives the same line; else null. */
export function copiedRows(line: string): CopiedRows | null {
  const found = rowsIn(line, undefined, false);
  if (!found || !found.rows.every((r) => Object.values(EMOJI).includes(r.drawn))) return null;
  const [first, ...others] = found.rows;
  const cut = first!.before.lastIndexOf(GAP);
  const label = cut < 0 ? "" : first!.before.slice(0, cut);
  const names = [first!.before.slice(cut < 0 ? 0 : cut + GAP.length), ...others.map((r) => r.before.slice(GAP.length))];
  const tracks = found.rows.map((r, i) => ({ name: names[i]!.trim(), boxes: r.boxes, drawn: r.drawn }));
  const text = found.after.trim();
  const again = [label, ...tracks.map((t) => `${t.name} ${fives(t.boxes).map((n) => t.drawn.repeat(n)).join("/")}`), text].filter(Boolean).join(GAP);
  return again === line ? { label, tracks, text } : null;
}
