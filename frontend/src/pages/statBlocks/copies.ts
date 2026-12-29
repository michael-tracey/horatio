import { kindOf, shownLines, type Block, type BoxKind, type Encounter, type Turn, type Words } from "./blocks";

/**
 * An encounter sheet's or stat blocks' two copies (#1692), put on the clipboard together:
 * HTML, which a word processor pastes as bordered blocks, and plain text, for anywhere
 * else. Both are made from the lines the page shows (blocks.ts).
 *
 * The plain text's layout is kept steady, to be read back:
 * - a block is its lines with no blank line among them, and a blank line parts blocks;
 * - its first line is the name, " × n" for a group, and its kind in brackets;
 * - a line of boxes is its label, if any, then each row's name and boxes, all three
 *   spaces apart, five boxes to a group with "/" between;
 * - any other is "Label: text", or its text alone.
 *
 * What staff set on the NPC itself (#1691) comes in the same shapes:
 * - its extra tracks are the last rows of a line of boxes, always ⬜: the line with
 *   its resource and Willpower, or each member's in a group. Another ⬜ row comes
 *   before them: a kind's own pool, such as True Faith, or a ghoul's Human Blood;
 * - a member with a name has it as the line's label, in place of "Member 2";
 * - "Heals: …" and "Resists: …" follow the lines of boxes, for one that has them.
 *
 *     Pier Rats × 2 (Stock 4 Vampire)
 *     Member 1   Health 🟥🟥🟥🟥🟥/🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴   Tarred coat ⬜⬜⬜
 *     Nettle   Health 🟥🟥🟥🟥🟥/🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴   Tarred coat ⬜⬜⬜
 *     Heals: 1 normal a round
 *     Resists: ignores 2 damage
 */

export const EMOJI: Record<BoxKind, string> = { health: "🟥", healthy: "🟩", injured: "🟨", incapacitated: "🟥", blood: "🔴", willpower: "🔵", other: "⬜" };

/** Dark enough to read on white, and each row is named beside it. */
export const COLOURS: Record<BoxKind, string> = {
  health: "#b71c1c",
  healthy: "#2e7d32",
  injured: "#a65f00",
  incapacitated: "#b71c1c",
  blood: "#8b0000",
  willpower: "#1a4b8c",
  other: "#444444",
};

/** The boxes in fives: [5, 5, 2]. */
export function fives(boxes: number): number[] {
  return Array.from({ length: Math.ceil(boxes / 5) }, (_, i) => Math.min(5, boxes - i * 5));
}

const row = (boxes: number, box: string) =>
  fives(boxes)
    .map((n) => box.repeat(n))
    .join("/");

// --- plain text --------------------------------------------------------------------------------

/** On one line, whatever staff typed: a line break inside one would read as the next line. */
const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " / ").trim();

function plainLine(line: Words): string {
  const text = oneLine(line.text);
  if (line.tracks.length) return [line.label, ...line.tracks.map((t) => `${t.name} ${row(t.boxes, EMOJI[t.kind])}`), text].filter(Boolean).join("   ");
  return line.label ? `${line.label}: ${text}` : text;
}

const heading = (block: Block) => `${block.name}${kindOf(block) ? ` (${oneLine(kindOf(block))})` : ""}`;

export function plainBlock(block: Block, notes = false): string {
  return [heading(block), ...shownLines(block, notes).map(plainLine)].join("\n");
}

const rounds = (n: number) => `${n} Celerity round${n === 1 ? "" : "s"}`;

/** "18 with Celerity, 2 Celerity rounds". */
export const celerityText = (turn: Turn) => (turn.celerity ? `${turn.celerity.initiative} with Celerity, ${rounds(turn.celerity.rounds)}` : "");

function plainTurn(turn: Turn, at: number): string {
  const fast = celerityText(turn);
  const text = oneLine(turn.line.text);
  return `${at + 1}. ${turn.name}: Initiative ${turn.initiative}${fast && ` (${fast})`}${text && `. ${text}`}`;
}

export function plainBlocks(blocks: Block[], notes = false): string {
  return blocks.map((b) => plainBlock(b, notes)).join("\n\n") + "\n";
}

export function plainEncounter(sheet: Encounter, notes = false): string {
  const parts = [
    sheet.name,
    ...(sheet.tactics ? [`Tactics\n${sheet.tactics.trim()}`] : []),
    ...(sheet.turns.length ? [`Turn order\n${sheet.turns.map(plainTurn).join("\n")}`] : []),
    ...sheet.blocks.map((b) => plainBlock(b, notes)),
  ];
  return parts.join("\n\n") + "\n";
}

// --- formatted ---------------------------------------------------------------------------------

/** Staff's words as text, never as HTML. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const html = (text: string) => escapeHtml(text.trim()).replace(/\n/g, "<br>");
const bold = (text: string) => `<b>${html(text)}</b>`;
// Word processors keep styles written on each element, and drop a style sheet.
const P = '<p style="margin:0 0 3pt 0;font-family:Arial,sans-serif;font-size:10pt;color:#000000">';
const CELL = "border:1px solid #000000;padding:5pt;vertical-align:top";
const TABLE = '<table width="100%" style="border-collapse:collapse;width:100%;border:1px solid #000000" border="1" cellspacing="0" cellpadding="6">';

/** Its boxes, on a new line after each 40: LibreOffice widens the block past the page for a longer row, whatever else could break it. */
const htmlRow = (boxes: number) => row(boxes, "☐").replace(/(?:☐{5}\/){8}/g, "$&<br>");

function htmlLine(line: Words): string {
  const label = line.label ? bold(line.tracks.length ? line.label : `${line.label}:`) : "";
  // Spaces that hold, so a row of boxes stays apart from the name before it.
  const tracks = line.tracks.map((t) => `<b>${html(t.name)}</b>&nbsp;<span style="color:${COLOURS[t.kind]};font-family:'Segoe UI Symbol','DejaVu Sans',Arial,sans-serif">${htmlRow(t.boxes)}</span>`);
  return `${P}${[label, ...tracks, line.text && html(line.text)].filter(Boolean).join(line.tracks.length ? " &nbsp; " : " ")}</p>`;
}

export function htmlBlock(block: Block, notes = false): string {
  const kind = kindOf(block);
  const top = `<p style="margin:0 0 3pt 0;font-family:Arial,sans-serif;font-size:12pt;color:#000000">${bold(block.name)}${kind ? ` (${html(kind)})` : ""}</p>`;
  return `${TABLE}<tr><td style="${CELL}">${top}${shownLines(block, notes).map(htmlLine).join("")}</td></tr></table>`;
}

// A paragraph between tables, or a word processor joins them into one.
const GAP = `${P}&nbsp;</p>`;
const title = (text: string, size: number) => `<p style="margin:6pt 0 3pt 0;font-family:Arial,sans-serif;font-size:${size}pt;color:#000000">${bold(text)}</p>`;
const page = (body: string) => `<html><head><meta charset="utf-8"></head><body>${body}</body></html>`;

export function htmlBlocks(blocks: Block[], notes = false): string {
  return page(blocks.map((b) => htmlBlock(b, notes)).join(GAP) + GAP);
}

function htmlTurns(turns: Turn[]): string {
  // The widths keep "Initiative" on one line in a word processor.
  const widths = [6, 25, 14, 23, 32];
  const cell = (inner: string, column: number) => `<td width="${widths[column]}%" style="${CELL}">${P}${inner || "&nbsp;"}</p></td>`;
  const head = ["", "Name", "Initiative", "With Celerity", "Best attack and Dodge"].map((h, i) => cell(h && bold(h), i)).join("");
  const rows = turns.map(
    (t, i) => `<tr>${[String(i + 1), bold(t.name), String(t.initiative), t.celerity ? `${t.celerity.initiative}, ${rounds(t.celerity.rounds)}` : "", html(t.line.text)].map(cell).join("")}</tr>`,
  );
  return `${TABLE}<tr>${head}</tr>${rows.join("")}</table>`;
}

export function htmlEncounter(sheet: Encounter, notes = false): string {
  return page(
    title(sheet.name, 16) +
      (sheet.tactics ? title("Tactics", 12) + `${P}${html(sheet.tactics)}</p>` : "") +
      (sheet.turns.length ? title("Turn order", 12) + htmlTurns(sheet.turns) + GAP : "") +
      sheet.blocks.map((b) => htmlBlock(b, notes) + GAP).join(""),
  );
}

export type Copy = { html: string; plain: string };

/** Put both on the clipboard, for the place it's pasted to take the one it can. */
export async function putOnClipboard(copy: Copy): Promise<void> {
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/html": new Blob([copy.html], { type: "text/html" }),
      "text/plain": new Blob([copy.plain], { type: "text/plain" }),
    }),
  ]);
}
