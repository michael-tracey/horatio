import { ApiError } from "../../api/client";

/**
 * A notepad's text not yet saved on the server (#1410), kept on the device from the moment it is
 * typed: at a game with no signal it waits there, as taps do, and is sent once there is one.
 * Signing out clears it with the rest of what the Play View keeps (offline/keep.ts).
 *
 * It is kept as `horatio.play.notepad.<character id>.<person's id>`, with the character's name as they
 * knew it: whoever else signs in on the device has their own, and never sees or sends this one (#1762).
 * One kept before that is under the character alone, as text, and nobody can say whose it is.
 */
const KEY = "horatio.play.notepad.";
const WAITING = /^horatio\.play\.notepad\.([0-9a-f-]{36})(?:\.([0-9a-f-]{36}))?$/;

/** The most a notepad holds, as the server says (horatio.play_notepads). */
export const NOTEPAD_MOST = 10_000;

const keyOf = (characterId: string, who: string | null) => KEY + characterId + (who ? `.${who}` : "");

/** What is kept under a key: its text, and the character's name if that was kept too. */
function read(storage: Storage | undefined, key: string, who: string | null): { text: string; name: string | null } | null {
  try {
    const raw = storage?.getItem(key) ?? null;
    if (raw === null || !who) return raw === null ? null : { text: raw, name: null };
    const { text, name } = (JSON.parse(raw) ?? {}) as { text?: unknown; name?: unknown };
    return typeof text === "string" ? { text, name: typeof name === "string" ? name : null } : null;
  } catch {
    return null;
  }
}

/** What this person has waiting for a character, or null for nothing. */
export function waitingNotepad(characterId: string, who: string | null, storage: Storage | undefined = globalThis.localStorage): string | null {
  return ((who && read(storage, keyOf(characterId, who), who)) || read(storage, keyOf(characterId, null), null))?.text ?? null;
}

export function keepNotepad(characterId: string, who: string | null, { text, name }: { text: string; name: string }, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(keyOf(characterId, who), who ? JSON.stringify({ text, name }) : text);
    // One from before was what they began from.
    if (who) storage?.removeItem(keyOf(characterId, null));
  } catch {
    // A private window or full storage keeps nothing: the text waits on the page alone.
  }
}

/** The text saved on the server, or let go of: gone from the device, unless it was changed since. */
export function notepadSaved(characterId: string, who: string | null, sent: string, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    for (const of of who ? [who, null] : [null]) if (read(storage, keyOf(characterId, of), of)?.text === sent) storage?.removeItem(keyOf(characterId, of));
  } catch {
    // Nothing kept to clear.
  }
}

/** A notepad waiting on the device: whose it is and the character's name, where those were kept. */
export type WaitingNotepad = { characterId: string; who: string | null; name: string | null; text: string };

/** Every notepad waiting on the device, by character and whose it is. */
export function waitingNotepads(storage: Storage | undefined = globalThis.localStorage): WaitingNotepad[] {
  try {
    if (!storage) return [];
    return Array.from({ length: storage.length }, (_, i) => storage.key(i)).flatMap((key) => {
      const [, characterId, who = null] = (key && WAITING.exec(key)) || [];
      const kept = key && characterId ? read(storage, key, who) : null;
      return kept && characterId ? [{ characterId, who, ...kept }] : [];
    });
  } catch {
    return [];
  }
}

/** Whether a failed save is worth trying again: no answer, or the server busy or
 * the session ended or someone else's now (it goes once they are signed in again). Anything else it will never take. */
export function tryAgain(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 || error.status === 401 || error.status === 408 || error.status === 429;
}
