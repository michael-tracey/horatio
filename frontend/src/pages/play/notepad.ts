import { ApiError } from "../../api/client";

/**
 * A notepad's text not yet saved on the server (#1410), kept on the device as
 * `horatio.play.notepad.<character id>` from the moment it is typed: at a game with
 * no signal it waits there, as taps do, and is sent once there is one. Signing out
 * clears it with the rest of what the Play View keeps (offline/keep.ts).
 */
const KEY = "horatio.play.notepad.";
const WAITING = /^horatio\.play\.notepad\.([0-9a-f-]{36})$/;

/** The most a notepad holds, as the server says (horatio.play_notepads). */
export const NOTEPAD_MOST = 10_000;

export function waitingNotepad(characterId: string, storage: Storage | undefined = globalThis.localStorage): string | null {
  try {
    return storage?.getItem(KEY + characterId) ?? null;
  } catch {
    return null;
  }
}

export function keepNotepad(characterId: string, text: string, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(KEY + characterId, text);
  } catch {
    // A private window or full storage keeps nothing: the text waits on the page alone.
  }
}

/** The text saved on the server: gone from the device, unless it was changed since. */
export function notepadSaved(characterId: string, sent: string, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    if (storage?.getItem(KEY + characterId) === sent) storage.removeItem(KEY + characterId);
  } catch {
    // Nothing kept to clear.
  }
}

/** Every notepad waiting on the device, by character. */
export function waitingNotepads(storage: Storage | undefined = globalThis.localStorage): { characterId: string; text: string }[] {
  try {
    if (!storage) return [];
    return Array.from({ length: storage.length }, (_, i) => storage.key(i))
      .map((k) => (k ? WAITING.exec(k) : null))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ characterId: m[1] ?? "", text: storage.getItem(m[0]) ?? "" }));
  } catch {
    return [];
  }
}

/** Whether a failed save is worth trying again: no answer, or the server busy or
 * the session ended (it goes once signed in again). Anything else it will never take. */
export function tryAgain(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 || error.status === 401 || error.status === 408 || error.status === 429;
}
