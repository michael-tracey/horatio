/**
 * The letter's first opening (#1477): its wax seal cracks and the letter unfolds, once, as one it
 * came to opens it for the first time. The recipient's side of the sending animation (#1475).
 */
import type { LetterOut } from "../../api/types";

/** Whether it plays, and whether the seal is already broken: then nothing cracks, it only unfolds. */
export type Opening = { kind: "none" } | { kind: "open"; broken: boolean };

/** How long it runs, in milliseconds. */
export const OPENING_MS = 1000;

type Opened = Pick<LetterOut, "id" | "unread"> & { seal_broken?: boolean | null };

/**
 * It plays only where the letter came unread to the viewer (so never for staff reading the
 * troupe's letters, nor for its sender), once: not again for a letter already opened on this
 * page, and never for someone who asked for less motion.
 */
export function openingFor(letter: Opened, reducedMotion: boolean, openedHere: ReadonlySet<string>): Opening {
  if (reducedMotion || !letter.unread || openedHere.has(letter.id)) return { kind: "none" };
  return { kind: "open", broken: !!letter.seal_broken };
}

/**
 * The letters opened since the page loaded. Opening one marks it read on the server, but the
 * answer that said "unread" can stay cached for a moment: going back to it must not play it again.
 */
export const openedHere = new Set<string>();
