/**
 * The animation that plays as a letter is sent (#1475): which one, how it ends, and how long
 * it lasts. Only the moment of sending is animated, never the page letters are written on.
 */
import type { LetterOut, LetterTroupeOut } from "../../api/types";

/**
 * Which animation: the envelope; or, for a character with Computer 3 or more, the letter typed
 * in a terminal, fancier with each dot to 5; or none, for someone who asked for less motion.
 */
export type Sending = { kind: "none" } | { kind: "envelope" } | { kind: "terminal"; level: 3 | 4 | 5 };

export function sendingFor(computer: number, reducedMotion: boolean): Sending {
  if (reducedMotion) return { kind: "none" };
  if (computer >= 3)
    return {
      kind: "terminal",
      level: computer >= 5 ? 5 : computer === 4 ? 4 : 3,
    };
  return { kind: "envelope" };
}

/**
 * How the envelope leaves: it flies off where the letter goes out by itself (at once, or after
 * a delay); it drops into the post sack where it waits for a batch, a storyteller's hand or
 * their approval; and a courier (#1474) takes it away by hand.
 */
export type Ending = "fly" | "sack" | "courier";

export function endingFor(letter: Pick<LetterOut, "state"> & Partial<Pick<LetterOut, "hidden">>, delivery: LetterTroupeOut["delivery"], courier?: string | null): Ending {
  if (courier) return "courier";
  if (letter.state === "delivered") return "fly";
  // Hidden away (#1494): it waits, whatever the troupe's delivery.
  if (letter.hidden) return "sack";
  if (letter.state === "waiting") return "sack";
  return delivery === "at_once" || delivery === "delay" ? "fly" : "sack";
}

/** How long each runs, in milliseconds. */
export function durationOf(sending: Sending): number {
  if (sending.kind === "none") return 0;
  if (sending.kind === "envelope") return 2600;
  return sending.level === 5 ? 3500 : sending.level === 4 ? 3000 : 2600;
}

/** The letter's opening lines, as the terminal types them: formatting taken out, each line cut short. */
export function plainLines(body: string, most = 5, width = 46): string[] {
  const lines = body
    .replace(/\r/g, "")
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[*_~`]+/g, "")
        .trim(),
    )
    .filter(Boolean);
  const cut = lines.slice(0, most).map((line) => (line.length > width ? `${line.slice(0, width - 1)}…` : line));
  if (lines.length > most) cut.push("…");
  return cut;
}

/** A send command's argument, quoted for a shell. */
export function shellQuoted(text: string): string {
  return /^[\w.,-]+$/.test(text) ? text : `"${text.replace(/(["\\$`])/g, "\\$1")}"`;
}

/** Letters, digits and marks for ciphertext. */
const CIPHER = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";

export function ciphertext(length: number, random: () => number = Math.random): string {
  return Array.from({ length }, () => CIPHER[Math.floor(random() * CIPHER.length)]).join("");
}

/**
 * The relays a letter from a Computer 5 character goes through: made up, at addresses kept for
 * documentation (RFC 5737), so none is anybody's.
 */
export const RELAYS = [
  { name: "lantern", at: "192.0.2.17" },
  { name: "catacomb", at: "198.51.100.66" },
  { name: "belfry", at: "203.0.113.9" },
] as const;

/** The characters that draw darker parts of a glyph, lightest first. */
const SHADES = " .:-=+*#%@";

/**
 * A letter as ASCII art: the initial drawn on a canvas in the seal's face, each cell (twice as
 * tall as it is wide, as a terminal's are) read as one character by how much of it is lit. Null
 * where there is no canvas (in tests) or nothing was drawn.
 */
export function asciiInitial(initial: string, font: string, rows = 9): string[] | null {
  if (typeof document === "undefined") return null;
  const cell = 4;
  const cols = rows * 2;
  const width = cols * cell;
  const height = rows * cell * 2;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  let context: CanvasRenderingContext2D | null = null;
  try {
    context = canvas.getContext("2d", { willReadFrequently: true });
  } catch {
    return null;
  }
  if (!context) return null;
  context.fillStyle = "#000";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#fff";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = `700 ${Math.round(height * 0.9)}px ${font}`;
  context.fillText(initial, width / 2, height / 2 + height * 0.04);
  const { data } = context.getImageData(0, 0, width, height);
  const lines: string[] = [];
  for (let row = 0; row < rows; row++) {
    let line = "";
    for (let col = 0; col < cols; col++) {
      let lit = 0;
      for (let y = row * cell * 2; y < (row + 1) * cell * 2; y++) for (let x = col * cell; x < (col + 1) * cell; x++) lit += data[(y * width + x) * 4] ?? 0;
      const light = lit / (cell * cell * 2 * 255);
      line += SHADES[Math.min(SHADES.length - 1, Math.floor(light * SHADES.length))];
    }
    lines.push(line.replace(/\s+$/, ""));
  }
  while (lines.length && !lines[0]?.trim()) lines.shift();
  while (lines.length && !lines.at(-1)?.trim()) lines.pop();
  return lines.length ? lines : null;
}
