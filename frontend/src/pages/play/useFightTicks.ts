import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError, sentFor, unwrap } from "../../api/client";
import type { FightOut, SceneOut } from "../../api/types";
import { isNoAnswer, useOnline } from "../../offline/connection";
import type { CardChange } from "./fight";
import { addTick, dropTick, holdTicks, leaveTicks, subscribeTicks, ticksOf, tickSent, type Tick } from "./fightTicks";
import { someoneElse, useOpener } from "../../hooks";

/** How long a tick with no answer waits before it fails. */
const LEAVING = 1000;
/** How long a tick turned away as one of too many requests (#1601) waits before it is sent again. */
const TOO_MANY = 5000;
/** How long ticks refused as someone else's work, or for want of a session, wait before they are sent again. */
const REFUSED = 10_000;

/** Not sent, as whoever made it isn't signed in (#1789). */
class NotTheirs extends Error {}

/** Ticks already handed on to be sent, by this page. */
const going = new Set<string>();

/**
 * Tapping a fight's cards (#1369): each tick shows at once and goes one at a time, in
 * order, in the same queue as Next round (`scope`). Any left by a reload (#1597) go once
 * the scene has come from the server (`fresh`). They belong to whoever opened the
 * page, and wait while anyone else is signed in, or nobody is (#1789). Gives the ticks waiting, for `withTicks`.
 */
export function useFightTicks(troupeId: string, sceneId: string, fresh: boolean, scope: string) {
  const client = useQueryClient();
  const online = useOnline();
  const who = useOpener();
  const ticks = useSyncExternalStore(subscribeTicks, () => ticksOf(sceneId, who));
  const theirs = useSyncExternalStore(
    useCallback((changed: () => void) => client.getQueryCache().subscribe(changed), [client]),
    () => !someoneElse(client, who),
  );
  const [error, setError] = useState<unknown>(null);
  // The server said whoever made them isn't signed in, which the page may not have heard (#1785): all wait a while.
  const [refused, setRefused] = useState(false);
  const refusing = useRef(false);
  const refuse = (now: boolean) => {
    refusing.current = now;
    setRefused(now);
  };
  const { mutate } = useMutation({
    scope: { id: scope },
    mutationFn: async ({ id, character, change, fight, turn, round, was, again }: Tick) => {
      if (refusing.current || someoneElse(client, who)) throw new NotTheirs();
      const card = client.getQueryData<SceneOut>(["scene", sceneId])?.fight?.cards.find((c) => c.character_id === character);
      if (change.attacked && was === undefined && card) tickSent(sceneId, who, id, card[change.attacked]);
      for (;;) {
        try {
          return await unwrap(
            api.PATCH("/api/troupes/{troupe_id}/scenes/{scene_id}/fight/cards/{character_id}", {
              params: { path: { troupe_id: troupeId, scene_id: sceneId, character_id: character } },
              body: { by: 1, ...change, ...(again && { kept: { fight_id: fight, turn, round, was } }) },
              ...sentFor(who),
            }),
          );
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) {
            refuse(true);
            throw new NotTheirs();
          }
          // Too many requests at once (#1601): it was never looked at, so it isn't lost. It waits,
          // with those behind it, and goes again.
          if (e instanceof ApiError && e.status === 429) {
            await new Promise((done) => setTimeout(done, TOO_MANY));
            if (someoneElse(client, who)) throw new NotTheirs();
            continue;
          }
          // The browser calls off a page's requests as it is reloaded, which looks the same as no
          // connection. Wait to see: if the page is going, this tick and those behind it stay kept.
          if (isNoAnswer(e)) await new Promise((done) => setTimeout(done, LEAVING));
          throw e;
        }
      }
    },
    onSuccess: async (data, tick) => {
      // A refresh started before this answer would bring back the old counts.
      await client.cancelQueries({ queryKey: ["scene", sceneId] });
      client.setQueryData(["scene", sceneId], data);
      dropTick(sceneId, who, tick.id);
    },
    onError: (e, tick) => {
      if (e instanceof NotTheirs) return holdTicks(sceneId, who, tick);
      setError(e);
      dropTick(sceneId, who, tick.id);
      void client.invalidateQueries({ queryKey: ["scene", sceneId] });
    },
    onSettled: (_data, _error, tick) => void going.delete(tick.id),
  });

  useEffect(() => {
    if (!theirs || refused) return;
    for (const tick of ticks) {
      if (going.has(tick.id) || (tick.again && !(fresh && online))) continue;
      going.add(tick.id);
      mutate(tick);
    }
  }, [ticks, fresh, online, theirs, refused, mutate]);

  useEffect(() => {
    if (!refused) return;
    const timer = window.setTimeout(() => refuse(false), REFUSED);
    return () => window.clearTimeout(timer);
  }, [refused]);

  useEffect(() => () => leaveTicks(sceneId, who), [sceneId, who]);

  const tick = (fight: FightOut, character: string, change: CardChange) => {
    setError(null);
    addTick(sceneId, who, fight, character, change);
    if (!theirs || refusing.current) holdTicks(sceneId, who);
  };
  return { ticks, tick, error };
}
