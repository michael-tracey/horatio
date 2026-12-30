import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, sentFor, unwrap } from "../api/client";
import type { CharacterListOut, Me, TapIn as Tap } from "../api/types";
import { Dialog } from "../components/Dialog";
import { Button, ErrorText, Textarea } from "../components/ui";
import { useDates } from "../dates";
import { SIGNED_OUT, useMe } from "../hooks";
import { isNoAnswer, useOnline } from "./connection";
import { dropSent, keeping, keepsQuery, markAsked, mineOf, setKeeping, setKeptFor, tapsOf, tapsWaiting, waitingTaps, wasAsked, type Keeping } from "./keep";
import { unsentHere } from "./unsent";
import { notepadSaved, waitingNotepads } from "../pages/play/notepad";
import { stopPushHere } from "./push";
import { checkScenes, choicesChanged, dropRestored, forget, heardAnswer, heardRefusal, keptIndex, keptOld, keptSummary, keptVersion, refresh, removeKept, save, saveScenes, scenesTouched, screenLeft, subscribe, surelyRefused, type KeptIndex, type KeptSummary } from "./store";

/** This person's choice on this device, kept up to date as it changes. */
export function useKeepChoice(userId: string | undefined): Keeping | null {
  useSyncExternalStore(subscribe, keptVersion);
  return userId ? keeping(userId) : null;
}

/** What is kept here for the signed-in person, as Account › This device shows it. */
export function useKept(): KeptSummary | null {
  useSyncExternalStore(subscribe, keptVersion);
  return keptSummary();
}

/** The list of kept characters the app opened with (#1462), for getting around when nothing else was put back. */
export function useKeptIndex(): KeptIndex | null {
  useSyncExternalStore(subscribe, keptVersion);
  return keptIndex();
}

/** Whether what's kept was kept by an older version of the app, and not yet asked afresh (#1462). */
export function useKeptOld(): boolean {
  useSyncExternalStore(subscribe, keptVersion);
  return keptOld();
}

/** Ask afresh at most this often on its own (Update now asks whenever pressed). */
const REFRESH_EVERY = 5 * 60_000;
let lastRefresh = 0;
/** Answers kept by an older version are asked afresh the moment there's a connection, once per page load. */
let oldRefreshed = false;

/**
 * Keeps the signed-in person's characters on the device while their choice here is
 * On (#502): each answer about them is written as it arrives, and every one is
 * asked for afresh as the app opens and when the connection comes back. Mounted
 * once, in App.
 */
export function useKeptOnDevice() {
  const client = useQueryClient();
  const me = useMe();
  const id = me.data?.id;
  const on = useKeepChoice(id) === "on";
  const online = useOnline();
  // A new version took over (#1462): what was kept is asked afresh straight away, so it's ready again.
  const old = useKeptOld();

  // Answers restored for someone whose session has since ended leave the screen (not the device).
  useEffect(() => {
    if (me.data !== undefined) dropRestored(client, me.data?.id ?? null);
  }, [client, me.data]);

  useEffect(() => {
    if (!id) return;
    setKeptFor(on ? id : null);
    if (!on) return;
    // Each record written a second after the last answer for it, not at every one.
    const timers = new Map<string, number>();
    const later = (record: string, write: () => Promise<unknown>) => {
      window.clearTimeout(timers.get(record));
      timers.set(
        record,
        window.setTimeout(() => void write().catch(() => undefined), 1000),
      );
    };
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      const key = event.query.queryKey;
      if (event.type === "observerRemoved") screenLeft(client, event.query);
      if (event.type !== "updated") return;
      // What is no longer theirs goes at once, before the signal can (#1737).
      if (event.action.type === "error") void heardRefusal(client, id, key, event.action.error).catch(() => undefined);
      if (event.action.type !== "success") return;
      heardAnswer(key);
      // A kept troupe's scenes follow what its staff see online: a new pin, a card's taps (#503).
      for (const troupeId of scenesTouched(key)) later(`scenes:${troupeId}`, () => saveScenes(client, id, troupeId));
      const list = client.getQueryData<CharacterListOut[]>(["characters"]);
      const mine = list && mineOf(list, id);
      if (mine && !keepsQuery(key, mine)) return;
      // A kept character isn't on their list any more: it goes now, before the signal can (#1737).
      if (mine && key[0] === "characters" && keptSummary()?.characters.some((c) => !mine.characters.has(c.id))) void save(client, id).catch(() => undefined);
      later("person", () => save(client, id));
    });
    return () => {
      unsubscribe();
      for (const timer of timers.values()) window.clearTimeout(timer);
    };
  }, [client, id, on]);

  useEffect(() => {
    if (!id || !on || !online) return;
    const now = old && !oldRefreshed;
    if (!now && Date.now() - lastRefresh < REFRESH_EVERY) return;
    lastRefresh = Date.now();
    if (now) oldRefreshed = true;
    // Whether the scenes kept here are still theirs to open: nothing else asks until one is opened (#1737).
    void checkScenes(client, id).catch(() => undefined);
    void refresh(client, id).catch(() => {
      // No answer at all (the connection dropped again): try again when it's back.
      if (now) oldRefreshed = false;
    });
  }, [client, id, on, online, old]);
}

/** Turn keeping on or off for a person on this device. On asks for everything at once. */
export function useSetKeeping() {
  const client = useQueryClient();
  return async (userId: string, value: Keeping) => {
    setKeeping(userId, value);
    markAsked();
    choicesChanged();
    if (value === "off") {
      await removeKept(userId);
      return;
    }
    // Ask the browser not to clear it when space runs short (Safari may still, after weeks unused).
    void navigator.storage?.persist?.().catch(() => false);
    lastRefresh = Date.now();
    await refresh(client, userId);
  };
}

/**
 * The first time someone signs in on a device, it asks once whether to keep their
 * characters on it. Until it is answered, nothing is kept; closing it asks again
 * next time the app opens.
 */
export function KeepQuestion() {
  const me = useMe();
  const set = useSetKeeping();
  useSyncExternalStore(subscribe, keptVersion);
  const [later, setLater] = useState(false);
  const id = me.data?.id;
  const open = !!id && !later && !wasAsked() && keeping(id) === null;
  const answer = (value: Keeping) => {
    if (id) void set(id, value).catch(() => undefined);
  };
  return (
    <Dialog title="Your own phone?" open={open} onClose={() => setLater(true)}>
      <p className="text-sm">Is this your own phone? If so, Horatio can keep your characters on it so they work at games with no signal.</p>
      <p className="mt-2 text-xs text-mist">You can change this in Your account › This device.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => answer("on")}>Yes, keep them here</Button>
        <Button variant="secondary" onClick={() => answer("off")}>
          No, online only
        </Button>
      </div>
    </Dialog>
  );
}

function tapsText(n: number): string {
  return n === 1 ? "1 tap waiting to send" : `${n} taps waiting to send`;
}

/** A quiet line under the header while offline: how old what's shown is, and the taps waiting. */
export function OfflineStrip() {
  const online = useOnline();
  const me = useMe();
  const kept = useKept();
  const on = useKeepChoice(me.data?.id) === "on";
  const dates = useDates();
  if (online) return null;
  const parts = ["Offline"];
  if (on && kept?.refreshedAt) parts.push(`your characters as of ${dates.time(new Date(kept.refreshedAt))}`);
  const waiting = tapsWaiting();
  if (waiting) parts.push(tapsText(waiting));
  return (
    <p aria-label="Connection" className="border-b border-blood/40 bg-blood/10 px-4 py-1.5 text-center text-xs text-parchment">
      {parts.join(" · ")}
    </p>
  );
}

/** What can never be saved for a character, by the name the person knew it by: taps, and the words of its notepad with whose they were kept as. */
type Lost = { characterId: string; name: string; taps: string[]; notepad: { who: string | null; text: string } | null };

/**
 * Taps left waiting when the Play View closed (the session ended offline, say) go
 * once the person is signed in with a connection, from whatever screen they are on.
 * The server skips a tap it already has, so one sent twice counts once. So does a
 * notepad left unsaved (#1410).
 *
 * Gives the dialog that says some couldn't be saved, as their character has left the person's
 * list (#1747). They go once it is closed, and not before, so closing the app loses nothing unsaid.
 * A notepad's words are the person's own (#1762): it shows them to copy, and they go only when
 * they say so. Closed any other way, it shows them again the next time the app opens.
 */
export function useSendWaiting(): ReactNode {
  const client = useQueryClient();
  const me = useMe();
  const online = useOnline();
  const id = me.data?.id;
  const [lost, setLost] = useState<{ who: string; all: Lost[] } | null>(null);
  const told = lost && lost.who === id ? lost.all : [];
  /** Whose words were shown and left waiting, by person and character: not shown again until the app next opens. */
  const leftWaiting = useRef(new Set<string>());
  useEffect(() => {
    if (!id || !online) return;
    let stopped = false;
    let busy = false;

    /** The name of a character that has certainly left the person's list, or null: refused both for itself and its Play View. */
    const leftThem = async (characterId: string, kept: string | null | undefined): Promise<string | null> => {
      // As they knew it, before what is kept of it goes (useKeptOnDevice).
      const known = [...(keptSummary()?.characters ?? []), ...(client.getQueryData<CharacterListOut[]>(["characters"]) ?? [])];
      const name = kept ?? known.find((c) => c.id === characterId)?.name;
      // Asked of the server itself, not through the app's answers: what is kept of the character can go
      // from those at any moment, as the list comes without it, and the question with it.
      const play = () => unwrap(api.GET("/api/characters/{character_id}/play", { params: { path: { character_id: characterId } } }));
      try {
        await play();
        return null;
      } catch (error) {
        // Then what is kept of it goes, if anything is (useKeptOnDevice).
        void client.prefetchQuery({ queryKey: ["play", characterId], queryFn: play });
        // With no name, there is no knowing that it was this person who made what waits.
        if (!name || !(await surelyRefused(id, error))) return null;
      }
      const list = await unwrap(api.GET("/api/characters")).catch(() => null);
      return list && !list.some((c) => c.id === characterId) ? name : null;
    };

    /** What is lost for a character, beside what else is said to be; null is nothing of that kind. */
    const say = (characterId: string, name: string, now: Partial<Pick<Lost, "taps" | "notepad">>) =>
      setLost((was) => {
        const all = was?.who === id ? was.all : [];
        const one = { characterId, name, taps: [], notepad: null, ...all.find((l) => l.characterId === characterId), ...now };
        return { who: id, all: [...all.filter((l) => l.characterId !== characterId), ...(one.taps.length || one.notepad ? [one] : [])] };
      });
    const refused = (error: unknown) => error instanceof ApiError && [403, 404, 410].includes(error.status);

    const send = async () => {
      for (const { characterId, taps } of waitingTaps()) {
        if (stopped) return;
        // Made by someone else signed in here before: they wait for them.
        const of = tapsOf(characterId);
        if (of && of.who !== id) continue;
        const ids = taps.map((t) => t.id);
        try {
          await unwrap(api.POST("/api/characters/{character_id}/play/taps", { params: { path: { character_id: characterId } }, body: { taps: taps as Tap[] }, ...sentFor(id) }));
          dropSent(characterId, ids);
          say(characterId, "", { taps: [] });
        } catch (error) {
          // Left for the Play View, which says what went wrong, unless there is none for them any more.
          if (!refused(error)) continue;
          const name = await leftThem(characterId, of?.name);
          if (name && !stopped) say(characterId, name, { taps: ids });
        }
      }
      for (const { characterId, who, name: kept, text } of waitingNotepads()) {
        if (stopped) return;
        if ((who && who !== id) || leftWaiting.current.has(`${id}.${characterId}`)) continue;
        try {
          await unwrap(api.PUT("/api/characters/{character_id}/play/notepad", { params: { path: { character_id: characterId } }, body: { text }, ...sentFor(id) }));
          notepadSaved(characterId, who, text);
          say(characterId, "", { notepad: null });
        } catch (error) {
          // Left for the Pools tab, which says what went wrong, unless there is none for them any more.
          if (!refused(error)) continue;
          const name = await leftThem(characterId, kept);
          if (!name || stopped) continue;
          // Emptied, there are no words to lose.
          if (text.trim()) say(characterId, name, { notepad: { who, text } });
          else notepadSaved(characterId, who, text);
        }
      }
    };
    const run = () => {
      if (busy) return;
      busy = true;
      void send().finally(() => {
        busy = false;
      });
    };
    run();
    // The list came without a character that has something waiting: what becomes of it is asked now.
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success" || event.query.queryKey[0] !== "characters") return;
      const list = client.getQueryData<CharacterListOut[]>(["characters"]);
      const mine = [...waitingTaps().filter((w) => tapsOf(w.characterId)?.who === id), ...waitingNotepads().filter((w) => w.who === id && !leftWaiting.current.has(`${id}.${w.characterId}`))];
      if (list && mine.some((w) => !list.some((c) => c.id === w.characterId))) run();
    });
    return () => {
      stopped = true;
      unsubscribe();
    };
  }, [client, id, online]);

  const words = told.some((l) => l.notepad);
  const read = (letGo: boolean) => {
    for (const l of told) {
      dropSent(l.characterId, l.taps);
      if (l.notepad && letGo) notepadSaved(l.characterId, l.notepad.who, l.notepad.text);
      else if (l.notepad) leftWaiting.current.add(`${id}.${l.characterId}`);
    }
    setLost(null);
  };
  return (
    <Dialog title={words ? "What couldn't be saved" : "Taps that couldn't be saved"} open={told.length > 0} onClose={() => read(false)}>
      <div className="flex flex-col gap-3 text-sm">
        {told.map((l) => (
          <Fragment key={l.characterId}>
            {l.taps.length > 0 && (
              <p>
                You can no longer open {l.name}&apos;s Play View, so {l.taps.length === 1 ? "1 tap" : `${l.taps.length} taps`} waiting on this device couldn&apos;t be saved.
              </p>
            )}
            {l.notepad && <LostWords name={l.name} text={l.notepad.text} />}
          </Fragment>
        ))}
        {words && <p className="text-mist">Copy anything you want to keep, then delete the words. If you only close this, they&apos;re shown again the next time you open Horatio.</p>}
      </div>
      <div className="mt-4">
        <Button onClick={() => read(true)}>{words ? "Delete the words from this device" : "OK"}</Button>
      </div>
    </Dialog>
  );
}

/** What someone wrote in a notepad that can't be saved any more, to copy (#1762). */
function LostWords({ name, text }: { name: string; text: string }) {
  const [said, setSaid] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setSaid("Copied.");
    } catch {
      // No clipboard here (an insecure page, or refused).
      setSaid("Couldn't copy it here: select the words and copy them.");
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <p>You can no longer open {name}&apos;s Play View, so what you last wrote in its notepad couldn&apos;t be saved:</p>
      <Textarea readOnly rows={6} aria-label={`${name}'s notepad`} value={text} />
      <span className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" onClick={() => void copy()}>
          Copy the words
        </Button>
        <span role="status" className="text-mist">
          {said}
        </span>
      </span>
    </div>
  );
}

/** Signing out clears what is kept here for the person, asking first if taps haven't been
 * sent or a notepad saved, and goes to the landing page. */
export function useSignOut() {
  const client = useQueryClient();
  const navigate = useNavigate();
  // What would be lost (unsentHere), while asking about it.
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  /** Sign out at once, with no asking: the error if it failed, or null. */
  const go = async (): Promise<unknown> => {
    setBusy(true);
    setError(null);
    try {
      const id = client.getQueryData<Me | null>(["me"])?.id;
      // Push stops here too (#1054): this device is no longer theirs to notify.
      await stopPushHere();
      await unwrap(api.POST("/api/auth/logout"));
      if (id) await forget(client, id);
      setAsking(null);
      // To the landing page (#1180), at once: in the usual transition, the page they
      // were on would see them signed out first and send them to sign in instead.
      navigate("/", { state: SIGNED_OUT, flushSync: true });
      return null;
    } catch (e) {
      const said = isNoAnswer(e) ? new Error("Signing out needs a connection.") : e;
      setError(said);
      return said;
    } finally {
      setBusy(false);
    }
  };
  const signOut = () => {
    const unsent = unsentHere(client.getQueryData<Me | null>(["me"])?.id ?? null);
    if (unsent) setAsking(unsent);
    else void go();
  };
  const dialog = (
    <Dialog title="Sign out?" open={asking !== null} onClose={() => setAsking(null)}>
      <p className="text-sm">{asking && `${asking[0]!.toUpperCase()}${asking.slice(1)} yet. Sign out anyway? ${asking.startsWith("what") ? "It'll" : "They'll"} be lost.`}</p>
      <div className="mt-4 flex flex-col gap-3">
        <ErrorText error={error} />
        <div className="flex flex-wrap gap-2">
          <Button variant="danger" disabled={busy} onClick={() => void go()}>
            Sign out anyway
          </Button>
          <Button variant="secondary" onClick={() => setAsking(null)}>
            Cancel
          </Button>
        </div>
      </div>
    </Dialog>
  );
  return { signOut, now: go, dialog, error: asking ? null : error };
}
