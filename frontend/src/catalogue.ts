import { type QueryKey, useQuery } from "@tanstack/react-query";
import { api, unwrap } from "./api/client";
import type { CharacterOut } from "./api/types";
import { rulesTroupe } from "./pages/character/rules";
import { RULES_QUERY } from "./hooks";

/** How long the catalogue is used as it came before a screen opening on it, or the
 * window coming back into focus, asks again: five minutes, so another person's change
 * to the rules shows within minutes. Asking again is nearly free: the browser keeps
 * the catalogue and the API answers 304 Not Modified while its ETag holds (#643). A
 * change to the rules made here (useRulesAction) asks for it again at once. */
export const CATALOGUE_STALE_MS = 5 * 60_000;

/** How long it is kept once no screen shows it: an hour, as the rules browser. */
export const CATALOGUE_MS = 60 * 60_000;

/**
 * The key of a rule set's catalogue (`/api/rules/{splat}`) as played in a troupe: one
 * shape for every screen, so screens showing the same rules share one answer (#644).
 * No troupe (null, undefined or "") is the rule set as written. With `category`, only
 * that category's traits: its own answer, under the whole one's key. With `sect`, the
 * troupe's with that sect's traits too, for an NPC of a sect the troupe does not take
 * (#1238): its own answer, under the troupe's key.
 */
export function catalogueKey(splat: string, troupeId: string | null | undefined, category?: string, sect?: string | null) {
  return ["catalogue", splat, troupeId || null, ...(category ? [category] : []), ...(sect ? [{ sect }] : [])] as const;
}

/** Ask for a rule set's catalogue, as catalogueKey names it. */
export function fetchCatalogue(splat: string, troupeId: string | null | undefined, category?: string, sect?: string | null) {
  return unwrap(
    api.GET("/api/rules/{splat}", { params: { path: { splat }, query: { troupe_id: troupeId || undefined, category, sect: sect || undefined } } }),
  );
}

/**
 * A rule set's categories and traits, with `troupeId`'s house rules; without one, as the
 * book has them (what a troupe's own prices and settings are set against). Asked for once
 * and kept: a change in the app asks for it again only if it changes the rules
 * (RULES_QUERY, useRulesAction). `category` asks for that category's traits alone:
 * only for a screen that needs nothing else and is seldom beside one that needs it all.
 * `sect` adds that sect's traits to a troupe's that leaves them out (useCharacterCatalogue).
 */
export function useCatalogue(
  splat: string,
  troupeId: string | null | undefined,
  options: { category?: string; enabled?: boolean; sect?: string | null } = {},
) {
  const { category, enabled, sect } = options;
  const key = catalogueKey(splat, troupeId, category);
  return useQuery({
    queryKey: catalogueKey(splat, troupeId, category, sect),
    queryFn: () => fetchCatalogue(splat, troupeId, category, sect),
    meta: RULES_QUERY,
    staleTime: CATALOGUE_STALE_MS,
    gcTime: CATALOGUE_MS,
    // An NPC whose sect changed keeps showing the catalogue it had until its new one
    // comes, rather than a moment of loading: they differ by a sect's traits alone.
    placeholderData: (previous, query) => (query && sameRules(query.queryKey, key) ? previous : undefined),
    // Left to the client's default unless said: `enabled: undefined` would override it.
    ...(enabled === undefined ? {} : { enabled }),
  });
}

/** Whether a catalogue's key is for the same rules as `key`, whatever sect it adds. */
function sameRules(other: QueryKey, key: readonly unknown[]): boolean {
  const rules = other.filter((part) => typeof part !== "object" || part === null);
  return rules.length === key.length && rules.every((part, i) => part === key[i]);
}

/**
 * The catalogue a character's sheet is built from: its troupe's (rulesTroupe), and for
 * an NPC of a sect its troupe does not take, that sect's traits too, such as a Sabbat
 * NPC's Ritae in a Camarilla troupe (CharacterOut.rules_sect, #1238). A player's
 * character plays by its troupe's sects alone.
 */
export function useCharacterCatalogue(character: CharacterOut, options: { enabled?: boolean } = {}) {
  return useCatalogue(character.splat, rulesTroupe(character), { ...options, sect: character.rules_sect });
}
