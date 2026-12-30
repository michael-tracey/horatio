import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, sentFor, unwrap } from "../../api/client";
import type { PlayView } from "../../api/types";
import { useLeaveWarning, useWho } from "../../hooks";
import { useLoaded } from "../../loaded";
import { rememberTaps, tapsOf } from "../../offline/keep";
import { surelyRefused } from "../../offline/store";
import { afterSending, ITEM, loadQueue, saveQueue, withPending, type makeTap, type Shown, type Tap } from "./tracker";
import { tapsFor } from "./flaws";
import { USE } from "../../production";

// How often to look for taps from other devices, and to retry sending.
const REFRESH = 15_000;
const RETRY = 10_000;

/** The taps waiting here, and whose they are: they are only ever sent as theirs (#1785). */
type Held = { who: string | null; taps: Tap[] };

/** Whether the taps the device keeps for a character are someone else's, who will send them. */
function keptForAnother(characterId: string, who: string | null): boolean {
  const of = tapsOf(characterId);
  return !!of && !!who && of.who !== who;
}

const heldFor = (characterId: string, who: string | null): Held => ({ who, taps: keptForAnother(characterId, who) ? [] : loadQueue(characterId) });

export type Sync = {
  online: boolean;
  /** Taps made here and not yet saved on the server. */
  waiting: number;
  sending: boolean;
  /** Taps the server refused (not a lost connection), so they were dropped. */
  error: string | null;
  /** When the Play View shown was last had from the server: what "as of" says offline. */
  asOf: number | null;
};

/**
 * A character's Play View with its taps: shown at once, kept on the device until
 * the server has them, and sent in the order they were made whenever there is a
 * connection. Other devices' taps arrive with each refresh.
 *
 * What it shows stays through a lost connection or a fault of the server's, and goes only
 * once the server says the character is gone or no longer theirs (#1717): `refused`, with
 * what to show `instead`. The taps go on being sent then, and `sync` says if they can't be.
 *
 * While someone else's taps for the character wait on the device, this person's are kept on the
 * page alone, and leaving it before they are sent asks first.
 */
export function usePlay(characterId: string) {
  const client = useQueryClient();
  const queryKey = useMemo(() => ["play", characterId], [characterId]);
  const asked = useQuery({
    queryKey,
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/play", { params: { path: { character_id: characterId } } })),
    refetchInterval: REFRESH,
    refetchOnWindowFocus: true,
  });
  const loaded = useLoaded(asked);
  const view = { data: loaded.data, isPending: asked.isPending, fetchStatus: asked.fetchStatus, error: asked.error };
  const refused = !loaded.data && asked.data !== undefined;
  const who = useWho();
  const [held, setHeld] = useState(() => heldFor(characterId, who));
  // Someone else has signed in since: the taps stay on the device for whoever made them.
  if (held.who !== who) setHeld(heldFor(characterId, who));
  const queue = held.taps;
  const setQueue = useCallback((next: (now: Tap[]) => Tap[]) => setHeld((now) => ({ ...now, taps: next(now.taps) })), []);
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The last send got no good answer: wait for the next retry rather than at once.
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const latest = useRef(held);
  latest.current = held;

  useEffect(() => {
    if (!keptForAnother(characterId, held.who)) saveQueue(characterId, held.taps);
  }, [characterId, held]);
  // Whose the taps are, and on whom, for as long as any wait: said if they can never be sent (#1747).
  const name = loaded.data?.character_name;
  const none = queue.length === 0;
  useEffect(() => {
    if (keptForAnother(characterId, who)) return;
    if (none) rememberTaps(characterId, null);
    else if (who && name) rememberTaps(characterId, { who, name });
  }, [characterId, none, who, name]);
  useLeaveWarning(!none && keptForAnother(characterId, who), { inApp: true });

  useEffect(() => {
    const up = () => {
      setOnline(true);
      setFailed(false);
    };
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  const accept = useCallback(
    async (data: PlayView) => {
      // A refresh started before this answer would bring back the old view.
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
    },
    [client, queryKey],
  );

  const flush = useCallback(async () => {
    const { who, taps: batch } = latest.current;
    if (busy.current || batch.length === 0) return;
    busy.current = true;
    setSending(true);
    try {
      const data = await unwrap(
        api.POST("/api/characters/{character_id}/play/taps", { params: { path: { character_id: characterId } }, body: { taps: batch }, ...sentFor(who ?? tapsOf(characterId)?.who ?? null) }),
      );
      setQueue((now) => afterSending(now, batch));
      setOnline(true);
      setFailed(false);
      setError(null);
      await accept(data);
      // An item given, discarded or used (#1374), or brought back by Undo: the Equipment tabs ask again.
      if (batch.some((t) => t.kind === "undo" || t.tracker.startsWith(ITEM) || t.tracker.startsWith(USE))) void client.invalidateQueries({ queryKey: ["character-equipment"] });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        // Signed out (the session ended while offline), or someone else is signed in: the taps wait, and go once their maker is again.
        setFailed(true);
      } else if (e instanceof ApiError && e.status === 403 && who && !(await surelyRefused(who, e))) {
        // Refused for want of two-step sign-in, say, not for the taps (#1747): they wait as well.
        setFailed(true);
      } else if (e instanceof ApiError && e.status < 500 && e.status !== 408 && e.status !== 429) {
        // The server will never take these; keeping them would block every later tap.
        setQueue((now) => afterSending(now, batch));
        setError(`Some taps could not be saved: ${e.message}`);
      } else {
        setFailed(true);
        if (!(e instanceof ApiError)) setOnline(false); // no answer at all: the connection is down
      }
    } finally {
      busy.current = false;
      setSending(false);
    }
  }, [accept, characterId, client, setQueue]);

  // Send whenever there is something to send, and keep trying while it waits.
  useEffect(() => {
    if (queue.length === 0 || sending) return;
    if (online && !failed) void flush();
    const timer = window.setInterval(() => void flush(), RETRY);
    return () => window.clearInterval(timer);
  }, [queue, online, failed, sending, flush]);

  const shown = useMemo(() => (view.data ? withPending(view.data, queue) : undefined), [view.data, queue]);
  const seen = useRef<Shown | undefined>(shown);
  seen.current = shown;
  // Gives the taps made, so Undo can name them: the one asked for, then the damage a
  // flaw does with it (#1617).
  const taps = useCallback(
    (what: Parameters<typeof makeTap>[0]): Tap[] => {
      const made = tapsFor(seen.current, what, view.data?.game?.id);
      setQueue((now) => [...now, ...made]);
      return made;
    },
    [setQueue, view.data?.game?.id],
  );
  const tap = useCallback((what: Parameters<typeof makeTap>[0]): Tap => taps(what)[0]!, [taps]);

  const sync: Sync = { online, waiting: queue.length, sending, error, asOf: asked.dataUpdatedAt || null };
  return { view, instead: loaded.instead, refused, shown, tap, taps, sync, accept };
}

/** What `usePlay` gives: a Play View, its taps and how they are syncing. */
export type Play = ReturnType<typeof usePlay>;
