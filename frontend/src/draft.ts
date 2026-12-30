import { useState, type Dispatch, type SetStateAction } from "react";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What was typed since `was`, or with nothing typed, what the server has `now`. */
export const kept = <T>(mine: T, was: T, now: T): T => (same(mine, was) ? now : mine);

/**
 * What a box of words says once `sent` has gone from it: what was typed on after it, or in its
 * place. Set it inside the action, as soon as the server has answered: `mutate`'s own `onSuccess`
 * waits for the page to be read again, and takes the start of the next entry with it (#1718).
 */
export const sinceSent = (now: string, sent: string): string => (now.startsWith(sent) ? now.slice(sent.length).trimStart() : now);

/** What was typed over a record after `sent` was sent of it: only the fields changed since. */
export const since = <T extends object>(now: T, sent: T): T => Object.fromEntries(Object.entries(now).filter(([k, v]) => !same(v, sent[k as keyof T]))) as T;

/** `kept`, for each field of a form on its own; a list, or a form of one field, is kept or not as a whole. */
export function keepTyped<T>(draft: T, was: T, now: T): T {
  if (typeof now !== "object" || now === null || Array.isArray(now)) return kept(draft, was, now);
  return Object.fromEntries(Object.keys(now).map((k) => [k, kept(draft[k as keyof T], was[k as keyof T], now[k as keyof T])])) as T;
}

/**
 * A form's fields, starting as `saved`. When that is read again and has changed, after the
 * form's own save, an Undo or someone else's change, the form takes it in but for what was typed
 * since. Never make the form afresh instead, with a `key` or an effect: that loses the typing (#1706).
 *
 * Call `settle` with the fields that were sent once the server has them, before the page is read
 * again, so that typing back what was there before the save counts as typing too. `held` is what
 * the server was last known to have.
 */
export function useDraft<T>(saved: T, takeIn: (draft: T, was: T, now: T) => T = keepTyped): [draft: T, setDraft: Dispatch<SetStateAction<T>>, settle: (sent: T) => void, held: T] {
  const [draft, setDraft] = useState<T>(saved);
  const [held, setHeld] = useState<T>(saved);
  const [seen, setSeen] = useState<T>(saved);
  if (!same(saved, seen)) {
    setSeen(saved);
    setHeld(saved);
    setDraft(takeIn(draft, held, saved));
  }
  return [draft, setDraft, setHeld, held];
}
