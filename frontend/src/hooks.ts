import { hashKey, partialMatchKey, useIsMutating, useMutation, useQueries, useQuery, useQueryClient, type Query, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, sentFor, unwrap } from "./api/client";
import type { Me, Preferences } from "./api/types";
import type { components } from "./api/schema";

type RefusalOut = components["schemas"]["RefusalOut"];

/** Who is signed in, or null when no one is: useMe's answer, also asked by what's kept offline (#1462). */
export async function fetchMe(): Promise<Me | null> {
  try {
    return await unwrap(api.GET("/api/auth/me"));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

/** The signed-in user, or null when signed out. */
export function useMe() {
  return useQuery({
    queryKey: ["me"],
    queryFn: fetchMe,
    staleTime: 60_000,
    // A failed check is asked again by Try again (SessionCheckFailed), on focus or
    // reconnecting, not by each screen that opens on it: asking puts the query back to
    // loading, the layout swaps in its loading screen, and the page opening again
    // would ask again, for ever (#621).
    retryOnMount: false,
  });
}

/** The id of whoever is signed in, or was until their session ended: whose what is made on the page is. */
export function useWho(): string | null {
  const id = useMe().data?.id ?? null;
  const last = useRef(id);
  if (id) last.current = id;
  return last.current;
}

const signedIn = (client: QueryClient) => client.getQueryData<Me | null>(["me"])?.id ?? null;

/** The id of whoever opened the page, though someone else signs in while it is open: whose what a
 * page saves by itself is, to send with it (`sentFor`), so that it is never saved as theirs (#1791),
 * and whose what it keeps on the device is (#1789). */
export function useOpener(): string | null {
  const client = useQueryClient();
  const [who] = useState(() => signedIn(client));
  return who;
}

/** Whether someone other than `who` is known to be signed in now, in another tab say. */
export function someoneElse(client: QueryClient, who: string | null): boolean {
  const now = signedIn(client);
  return !!who && !!now && now !== who;
}

/** The forms on screen with changes that going elsewhere in the app would lose, each with
 * the ?query name that says what it is for, if one does, and how to save it first, if it saves itself. */
const unsavedForms = new Map<symbol, { query?: string; saved?: () => Promise<boolean> }>();

/** Save what is about to be left (#1740): whether nothing would be lost now. Never where a form is saved only by its button. */
export async function savedBeforeLeaving(): Promise<boolean> {
  const forms = [...unsavedForms.values()];
  if (!forms.every((form) => form.saved)) return false;
  return (await Promise.all(forms.map((form) => form.saved!()))).every(Boolean);
}

/** The router state of the move to the landing page as someone signs out (#1180). */
export const SIGNED_OUT = { signedOut: true } as const;

/** Whether going from one page to another in the app asks first (LeaveGuard). Not
 * within a page (only its ?query or #part changes, and the form stays, unless what
 * changes says what the form is for: useLeaveWarning's `query`), nor to sign in or on to
 * the landing page as they sign out: the session has ended, and the page can't stay. */
export function asksBeforeLeaving({
  currentLocation,
  nextLocation,
}: {
  currentLocation: { pathname: string; search: string };
  nextLocation: { pathname: string; search: string; state?: unknown };
}): boolean {
  const signedOut = (nextLocation.state as Partial<typeof SIGNED_OUT> | null | undefined)?.signedOut === true;
  if (unsavedForms.size === 0 || nextLocation.pathname === "/sign-in" || signedOut) return false;
  if (nextLocation.pathname !== currentLocation.pathname) return true;
  const [now, next] = [new URLSearchParams(currentLocation.search), new URLSearchParams(nextLocation.search)];
  return [...unsavedForms.values()].some(({ query }) => query !== undefined && (now.get(query) ?? "") !== (next.get(query) ?? ""));
}

/** Ask before leaving the page while `active`: there are changes not yet saved.
 * Closing the tab or reloading asks with the browser's own question, unless `closing` is off. Going to
 * another page in the app asks too, with LeaveGuard's dialog, when `inApp`: a form
 * saved with its button loses its changes when it goes. One that saves itself
 * saves as it goes, so it asks in the app only while its last save failed; or with `saved`,
 * which saves it and says whether all of it is, it is saved before the page goes, and
 * asks only if it can't be (#1740). A page whose
 * address says in its ?query what the form is for (a reply, which letter: #1670) names it
 * in `query`: a change to it starts the form again, so it asks as another page does. */
export function useLeaveWarning(
  active: boolean,
  { inApp = false, closing = true, query, saved }: { inApp?: boolean; closing?: boolean; query?: string; saved?: () => Promise<boolean> } = {},
) {
  const save = useRef(saved);
  useEffect(() => {
    save.current = saved;
  });
  const savesItself = !!saved;
  useEffect(() => {
    if (!active || !closing) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);
  useEffect(() => {
    if (!active || !inApp) return;
    const form = Symbol("unsaved form");
    unsavedForms.set(form, { query, saved: savesItself ? async () => (await save.current?.()) ?? false : undefined });
    return () => {
      unsavedForms.delete(form);
    };
  }, [active, inApp, query, savesItself]);
}

/** Every setting's default, as the server has them, for before anyone signs in. */
export const DEFAULT_PREFERENCES: Preferences = {
  ratings: "numbers",
  time_zone: null,
  date_format: "day_month",
  clock: "12",
  paper: "letter",
  badge_size: "3x5",
  quick_notes: true,
  keep_awake: true,
  play_tab: "tracker",
  text_size: "normal",
  theme: "dark",
  email_digest: "at_once",
  digest_hour: 8,
  digest_day: "monday",
  quiet_hours: false,
  quiet_start: "22:00",
  quiet_end: "08:00",
  whos_who_handle: false,
};

/** The signed-in person's settings (horatio.preferences), or the defaults. */
export function usePreferences(): Preferences {
  const me = useMe();
  return me.data?.preferences ?? DEFAULT_PREFERENCES;
}

const PREFERENCES = ["preferences"];

/** Whether a change to the settings is still on its way to the server. The
 * server merges each change into what it read, so two at once could lose one. */
export function useSavingPreferences(): boolean {
  return useIsMutating({ mutationKey: PREFERENCES }) > 0;
}

/** Change some settings. Takes effect at once: the page shows them before the
 * server answers, and goes back if it refuses, as it does anyone but who opened the page. */
export function useSetPreferences() {
  const client = useQueryClient();
  const who = useOpener();
  return useMutation({
    mutationKey: PREFERENCES,
    mutationFn: (changes: Partial<Preferences>) => unwrap(api.PATCH("/api/preferences", { body: changes, ...sentFor(who) })),
    onMutate: async (changes) => {
      await client.cancelQueries({ queryKey: ["me"] });
      const before = client.getQueryData<Me | null>(["me"]);
      if (before) client.setQueryData<Me>(["me"], { ...before, preferences: { ...before.preferences, ...changes } });
      return { before };
    },
    onError: (_error, _changes, context) => {
      if (context?.before) client.setQueryData(["me"], context.before);
    },
    onSuccess: (kept) => {
      const now = client.getQueryData<Me | null>(["me"]);
      if (now) client.setQueryData<Me>(["me"], { ...now, preferences: kept });
    },
  });
}

/** Marks a query of a troupe's rules (the catalogue, `/api/rules/{splat}`): a change
 * made in the app (useAction) asks it again only if it says it changes them (`rules`). A
 * trait bought or picked can't, and the catalogue is the biggest answer there is (#638). */
export const RULES_QUERY = { rules: true } as const;

/** Marks a query of what the rules refuse, which greys choices out, or of what a merit
 * opens past them: a change made while its first answer is on its way (useAction) doesn't
 * throw that answer away. */
const REFUSALS_QUERY = { refusals: true } as const;

/** For a query of what the rules refuse, or of what a merit opens past them: the last answer,
 * shown until the new one comes, if it was for the same list. Its key starts with what it asks,
 * the character, and two parts that say which list; what follows (ticks, the cart, the sheet) may
 * differ. Another category's or character's answer says nothing of this one (#1662). */
function lastOfSameList<T>(key: QueryKey) {
  const list = (k: QueryKey) => hashKey(k.slice(0, 4));
  return (previous: T | undefined, query: { queryKey: QueryKey } | undefined) => (query && list(query.queryKey) === list(key) ? previous : undefined);
}

/**
 * A change that, when it succeeds, refreshes everything on screen. Horatio's
 * data is small and interlinked (a purchase changes the sheet, the XP, the
 * approval queue), so refetching all of it is simpler and never stale.
 *
 * `first` names the queries that show the change itself (the sheet, after Spend
 * XP). They are asked again before the rest, on their own: the API is one process,
 * and an answer asked for alongside twenty others waits behind all of them.
 *
 * But for the rules (RULES_QUERY): those are asked again only by a change that says
 * it changes them, with `rules`: one to a troupe's house rules or settings, or to which
 * troupe's rules a character plays by. And `answered` names queries the change's own
 * answer has already put right (the sheet a trait change sends back): not asked again.
 * `key` names the change, for a page that reads its answer after a remount (useMutationState).
 *
 * `done` is what a form does once its save is answered, such as closing (#1757): called
 * after `first` and before the rest, which can take seconds and which `mutate`'s own
 * `onSuccess` and `mutateAsync` wait for. So a form that closes names in `first` what
 * shows its change behind it. Not called for a refused save, nor once the form has gone.
 */
export function useAction<TArgs, TResult>(
  fn: (args: TArgs) => Promise<TResult>,
  first: QueryKey[] = [],
  { rules = false, answered = [], key, done }: { rules?: boolean; answered?: QueryKey[]; key?: QueryKey; done?: (result: TResult, args: TArgs) => void } = {},
) {
  const client = useQueryClient();
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return useMutation({
    mutationKey: key,
    mutationFn: fn,
    onSuccess: async (result, args) => {
      // A query still on its first load is not restarted by invalidation alone: it
      // keeps the request it started before this change, and shows stale data. One
      // keyed by the sheet it is for (`of` in useUnavailable) is asked afresh under a
      // new key once the sheet changes: asking again under the old one is wasted.
      const settled = new Set(answered.map((key) => hashKey(key)));
      const changed = (q: Query) => !q.meta?.bySheet && (rules || !q.meta?.rules) && !settled.has(q.queryHash);
      const leading = (q: Query) => first.some((key) => partialMatchKey(q.queryKey, key));
      if (first.length) await client.invalidateQueries({ predicate: (q) => changed(q) && leading(q) });
      if (here.current) done?.(result, args);
      // What the rules refuse (REFUSALS_QUERY) is slow to work out, and a wizard step saves
      // itself while it is: the first answer on its way is shown when it comes, then asked
      // for again, rather than thrown away with nothing greyed until the next (#1648).
      const coming = new Set(
        client.getQueryCache().findAll({
          predicate: (q) => !!q.meta?.refusals && changed(q) && !leading(q) && q.state.data === undefined && q.state.fetchStatus === "fetching",
        }),
      );
      for (const q of coming) {
        const again = () => client.invalidateQueries({ queryKey: q.queryKey, exact: true });
        void q.promise?.then(again, again);
      }
      const rest = { predicate: (q: Query) => changed(q) && !leading(q) && !coming.has(q) };
      await client.cancelQueries(rest);
      await client.invalidateQueries(rest);
    },
  });
}

/** A change to the rules (useAction with `rules`): a troupe's house rules or settings,
 * or which troupe's rules a character plays by. The catalogue is asked again with the rest. */
export function useRulesAction<TArgs, TResult>(
  fn: (args: TArgs) => Promise<TResult>,
  first: QueryKey[] = [],
  { done }: { done?: (result: TResult, args: TArgs) => void } = {},
) {
  return useAction(fn, first, { rules: true, done });
}

/**
 * The signed-in person's bell: tasks waiting on them and their messages. Checked
 * every minute and whenever the window comes back into focus; any change made
 * in the app refreshes it at once (see useAction).
 */
export function useNotifications(enabled: boolean) {
  return useQuery({
    queryKey: ["notifications"],
    queryFn: () => unwrap(api.GET("/api/notifications")),
    enabled,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

/**
 * Traits in a category the character cannot take, and why (the rule set's checks).
 * `of` keys the answer to the sheet it is for (inClan's `sheetKey`, and the rules it
 * is built by): once either changes, the answer from before is only a placeholder
 * (`isPlaceholderData`) until the new one comes, never shown as now's from the cache.
 * A change made in the app (useAction) leaves it be: the new key asks again.
 */
export function useUnavailable(characterId: string, category: string, enabled = true, as?: UnavailableAs, of?: string) {
  const query = { category, as_if: as?.asIf, picks: as?.picks };
  const queryKey = ["unavailable", characterId, category, as?.asIf ?? "sheet", as?.picks ?? [], ...(of ? [of] : [])];
  return useQuery({
    queryKey,
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/unavailable", { params: { path: { character_id: characterId }, query } })),
    enabled: enabled && !!category,
    meta: of ? { bySheet: true } : REFUSALS_QUERY,
    // Keep showing the last answer while ticks change, rather than flashing everything open.
    placeholderData: lastOfSameList(queryKey),
  });
}

/** As useUnavailable, with the traits held elsewhere on the sheet that each refusal
 * is because of (Archaic: the Computer picked on Skills). */
export function useRefusals(characterId: string, category: string, enabled = true, as?: UnavailableAs) {
  const query = { category, as_if: as?.asIf, picks: as?.picks };
  const queryKey = ["refusals", characterId, category, as?.asIf ?? "sheet", as?.picks ?? []];
  return useQuery({
    queryKey,
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/refusals", { params: { path: { character_id: characterId }, query } })),
    enabled: enabled && !!category,
    meta: REFUSALS_QUERY,
    placeholderData: lastOfSameList(queryKey),
  });
}

/**
 * As useRefusals, for a pick at each of `ratings`: every trait of a rated category tried at
 * that many dots, those held too. Where a pick of one rating clashes and another does not
 * (Generation 3 for a Thin Blooded vampire; Physical 7 for a Childlike one). With `asIf`
 * "empty", each is tried alone in its category (a ghoul's discipline, against its domitor's).
 */
export function useRatingRefusals(characterId: string, category: string, ratings: number[], enabled = true, asIf?: "empty") {
  const results = useQueries({
    queries: ratings.map((rating) => ({
      queryKey: ["refusals", characterId, category, "rating", rating, ...(asIf ? [asIf] : [])],
      queryFn: () =>
        unwrap(api.GET("/api/characters/{character_id}/refusals", { params: { path: { character_id: characterId }, query: { category, rating, as_if: asIf } } })),
      enabled: enabled && !!category,
      meta: REFUSALS_QUERY,
      placeholderData: (previous: Record<string, RefusalOut> | undefined) => previous,
    })),
  });
  const key = JSON.stringify([ratings, results.map((r) => r.data)]);
  return useMemo(() => {
    const [asked, found] = JSON.parse(key) as [number[], (Record<string, RefusalOut> | null)[]];
    return Object.fromEntries(asked.map((rating, i) => [rating, found[i] ?? {}])) as Record<number, Record<string, RefusalOut>>;
  }, [key]);
}

/**
 * For each category, the traits the character cannot take and why, with the sheet
 * as the cart's changes would leave it: a discipline dot in the cart opens the
 * techniques that need it.
 */
export function usePlannedUnavailable(characterId: string, categories: string[], changes: components["schemas"]["CartIn"]["changes"], enabled = true) {
  const queryKey = ["unavailable", characterId, "planned", categories, changes];
  return useQuery({
    queryKey,
    queryFn: () =>
      unwrap(
        api.POST("/api/characters/{character_id}/unavailable", {
          params: { path: { character_id: characterId } },
          body: { categories, changes },
        }),
      ),
    enabled: enabled && categories.length > 0,
    meta: REFUSALS_QUERY,
    // While the cart changes, keep the last answer for the same categories rather than flashing everything open.
    placeholderData: lastOfSameList(queryKey),
  });
}

/**
 * For each category, the powers a merit opens past the character's Generation (Hard
 * as Steel), and what each costs through it ("Hard as Steel: 20 XP"), with the sheet
 * as the cart's changes would leave it.
 */
export function usePlannedOpened(characterId: string, categories: string[], changes: components["schemas"]["CartIn"]["changes"], enabled = true) {
  const queryKey = ["opened", characterId, "planned", categories, changes];
  return useQuery({
    queryKey,
    queryFn: () =>
      unwrap(
        api.POST("/api/characters/{character_id}/opened", {
          params: { path: { character_id: characterId } },
          body: { categories, changes },
        }),
      ),
    enabled: enabled && categories.length > 0,
    // Kept with the answer above, or a power opened would be listed without its price.
    meta: REFUSALS_QUERY,
    placeholderData: lastOfSameList(queryKey),
  });
}

/**
 * Work the list out as if the category held only `picks` (a wizard step's ticks
 * before they are saved), or nothing at all (what no choice there could allow).
 */
export type UnavailableAs = { asIf: "picks"; picks: string[] } | { asIf: "empty"; picks?: undefined };
