import { waitingNotepads } from "../pages/play/notepad";
import { tapsWaiting } from "./keep";

/**
 * What signing out would lose, as words that end a sentence: "2 taps haven't been sent and what
 * you wrote in Rosa's notepad hasn't been saved" (#1770). Null for nothing. A notepad emptied
 * has no words to lose, and what someone else has waiting stays on the device.
 */
export function unsentHere(who: string | null): string | null {
  const taps = tapsWaiting(who);
  const notepads = waitingNotepads().filter((n) => (n.who === null || n.who === who) && n.text.trim());
  const [one] = notepads;
  const where = notepads.length > 1 ? `${notepads.length} notepads` : one?.name ? `${one.name}'s notepad` : "a notepad";
  const parts = [
    ...(taps ? [taps === 1 ? "1 tap hasn't been sent" : `${taps} taps haven't been sent`] : []),
    ...(one ? [`what you wrote in ${where} hasn't been saved`] : []),
  ];
  return parts.join(" and ") || null;
}
