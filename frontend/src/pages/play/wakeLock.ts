import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

/** The parts of the Screen Wake Lock API used here, so tests can stand in for the browser. */
type Sentinel = { released: boolean; release: () => Promise<void>; addEventListener: (type: "release", listener: () => void) => void };
export type Lockable = { wakeLock?: { request: (type: "screen") => Promise<Sentinel> } };
export type Visible = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

/**
 * Keep the screen from dimming or locking until the returned function is called.
 * The browser lets go of the lock whenever the page is hidden (another app, the
 * phone locked), so it is asked for again each time the page is shown; one let go
 * while the page stays shown (battery saver turned on, say) is asked for again at
 * once (#1296). Says whether the lock is held through `onChange`. Where the
 * browser has no wake lock, nothing happens; where it refuses one, `onChange(false)`.
 */
export function keepAwake(nav: Lockable, doc: Visible, onChange: (held: boolean) => void): () => void {
  const wakeLock = nav.wakeLock;
  if (!wakeLock) return () => {};
  let held: Sentinel | null = null;
  let asking = false;
  let stopped = false;

  const ask = async () => {
    if (stopped || asking || held || doc.visibilityState !== "visible") return;
    asking = true;
    try {
      const sentinel = await wakeLock.request("screen");
      if (stopped) {
        await sentinel.release();
        return;
      }
      held = sentinel;
      sentinel.addEventListener("release", () => {
        if (held !== sentinel) return;
        held = null;
        // Let go while still shown: ask again, which says whether it is held.
        if (!stopped && doc.visibilityState === "visible") void ask();
        else onChange(false);
      });
      onChange(true);
    } catch {
      onChange(false);
    } finally {
      asking = false;
    }
  };
  const shown = () => void ask();

  doc.addEventListener("visibilitychange", shown);
  void ask();
  return () => {
    stopped = true;
    doc.removeEventListener("visibilitychange", shown);
    if (held && !held.released) void held.release();
  };
}

/**
 * Keep the screen awake while `on` and the page is open; whether it is held now:
 * null until the browser first answers (or where it has no wake lock).
 */
export function useWakeLock(on: boolean): boolean | null {
  const [held, setHeld] = useState<boolean | null>(null);
  useEffect(() => {
    if (!on) return;
    const stop = keepAwake(navigator as Lockable, document, setHeld);
    return () => {
      stop();
      setHeld(null);
    };
  }, [on]);
  return held;
}

const AWAKE = "horatio.keepAwake";

/** This device's own choice from the Play View's switch, or null to follow the settings. */
export function loadAwake(storage: Storage | undefined = globalThis.localStorage): boolean | null {
  try {
    const raw = storage?.getItem(AWAKE);
    return raw === "on" ? true : raw === "off" ? false : null;
  } catch {
    return null;
  }
}

export function saveAwake(on: boolean | null, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    if (on === null) storage?.removeItem(AWAKE);
    else storage?.setItem(AWAKE, on ? "on" : "off");
  } catch {
    // Private windows keep nothing; the choice lasts the visit.
  }
}

// A phone or tablet: its main pointer is a finger.
const FINGER = "(pointer: coarse)";
type Media = (query: string) => Pick<MediaQueryList, "matches">;

/**
 * Whether this is a phone or tablet, whose main pointer is a finger (#1246). Only
 * there is the screen kept on: a computer's screen dims on its own terms, and has
 * no switch for it.
 */
export function touchScreen(media: Media | undefined = globalThis.matchMedia?.bind(globalThis)): boolean {
  try {
    return !!media?.(FINGER).matches;
  } catch {
    return false;
  }
}

function watchFinger(changed: () => void) {
  const query = typeof matchMedia === "function" ? matchMedia(FINGER) : null;
  query?.addEventListener?.("change", changed);
  return () => query?.removeEventListener?.("change", changed);
}

/** `touchScreen`, kept up to date (a tablet's keyboard and mouse attached, say). */
export function useTouchScreen(): boolean {
  return useSyncExternalStore(watchFinger, () => touchScreen(), () => false);
}

/**
 * Whether the Play View keeps the screen on (issue #358): the switch in its
 * header, remembered on this device, or until it is used, the "Keep the screen
 * on" setting, which is on unless turned off. Gives the choice, a way to change
 * it, whether the lock is held now, and whether the browser has refused it or let
 * it go (`refused`). Only on a phone or tablet (`touch`): on a computer the lock
 * isn't asked for, whatever the choice, and the switch isn't shown.
 */
export function useKeepAwake(setting: boolean): { on: boolean; set: (on: boolean) => void; held: boolean; refused: boolean; touch: boolean } {
  const [chosen, setChosen] = useState(loadAwake);
  const touch = useTouchScreen();
  const on = chosen ?? setting;
  const held = useWakeLock(on && touch);
  const set = useCallback((next: boolean) => {
    saveAwake(next);
    setChosen(next);
  }, []);
  return { on, set, held: held === true, refused: held === false, touch };
}
