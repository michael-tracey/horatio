import { dehydrate, hashKey, hydrate, type DehydratedState, type Query, type QueryClient } from "@tanstack/react-query";
import { api, ApiError, unwrap } from "../api/client";
import type { CharacterListOut, Me, PlayView, SceneOut } from "../api/types";
import { BUILD } from "../build";
import { catalogueKey, fetchCatalogue } from "../catalogue";
import { fetchMe } from "../hooks";
import { rulesTroupe } from "../pages/character/rules";
import { fetchThrowImages, THROW_IMAGES } from "../pages/play/chosenThrows";
import {
  aboutCharacter,
  clearDevice,
  keepsQuery,
  keepsSceneQuery,
  keptCharacters,
  keptFor,
  keptTroupes,
  lostWith,
  mineOf,
  recordKey,
  scenesKey,
  setKeeping,
  setKeptFor,
  setKeptTroupes,
  type Mine,
  type SceneSet,
} from "./keep";
import { indexedShelf, type Shelf } from "./shelf";

/**
 * A person's kept answers (#502): what the app had for their own characters, put
 * back in its cache as it opens, so the screens that use them work with no signal.
 * The rules for what is kept are keep.ts's.
 */

type Queries = DehydratedState["queries"];

export type Kept = {
  /** When it was last written. */
  savedAt: number;
  /** When everything kept was last asked for afresh and all of it came (Update now, or opening the app). */
  refreshedAt: number | null;
  /** The last time it was asked for afresh, if some of it didn't come (#619): those screens keep what was kept before. */
  partial?: PartialRefresh | null;
  /** Whether each uses the Play View (#1462): none on those kept before it was. */
  characters: { id: string; name: string; play_view?: boolean }[];
  troupes: string[];
  queries: Queries;
  /** The build of the app whose answers it holds (#1443); none before builds were stamped. Another
   * build's are put back but asked afresh at once, and the screens that use them say so if they break. */
  build?: string;
  /** The shape it is kept in (OFFLINE_FORMAT): none before #1462. */
  format?: number;
  /** Roughly how much space it takes. */
  bytes: number;
};

/** A refresh that left some kept screens as they were: how many, and when it was tried. */
export type PartialRefresh = { failed: number; triedAt: number };

/** What Account › This device shows: a person's kept answers, without the answers. */
export type KeptSummary = Omit<Kept, "queries">;

/**
 * The shape kept answers are in (#1462). Bump it only when a kept shape changes in a
 * way the app can't read at all: records in another format are dropped, not put back.
 * A new build of the app is not such a change. Answers kept by an older build in this
 * format are put back, marked old (their `build`), and asked afresh the moment the
 * device is online; a screen that breaks on them says so (OldKeptBoundary).
 */
export const OFFLINE_FORMAT = 1;

type Stamped = { build?: string; format?: number };

/** The format a record is in. Those kept before formats were numbered are format 1 if a
 * build stamped them (#1443, after #1405's `former_names`), and older still if none did. */
function formatOf(record: Stamped): number {
  return record.format ?? (record.build ? 1 : 0);
}

/** A record, if it is in the format this app reads. */
function usable<T extends Stamped>(record: T | null | undefined): T | null {
  return record && formatOf(record) === OFFLINE_FORMAT ? record : null;
}

/** Whether a record's answers were kept by another build of the app (#1462). */
export function keptByOlder(record: Stamped | null | undefined): boolean {
  return !!record && record.build !== BUILD;
}

// --- Telling the screens ------------------------------------------------------

let summary: KeptSummary | null = null;
let version = 0;
const listeners = new Set<() => void>();

function told(next: KeptSummary | null | undefined) {
  if (next !== undefined) summary = next;
  version += 1;
  for (const listener of listeners) listener();
}

/** Something kept, or a choice about it, changed. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Changes whenever `subscribe` tells: for screens that read the device's choices. */
export function keptVersion(): number {
  return version;
}

export function keptSummary(): KeptSummary | null {
  return summary;
}

/** The person's kept answers on screen were kept by an older build, and not yet asked afresh. */
export function keptOld(): boolean {
  return keptByOlder(summary);
}

/** The device's choices changed (a setting turned on or off): screens read them again. */
export function choicesChanged(): void {
  told(undefined);
}

function summarise({ queries: _, ...rest }: Kept): KeptSummary {
  return rest;
}

// --- Opening, keeping and clearing --------------------------------------------

/** Who the answers restored as the app opened belong to, until they are on screen for them. */
let restored: string | null = null;

/**
 * Moves on the moment a person signs out or turns keeping off. A write begun before
 * it (an answer kept a second after it came, a refresh still fetching) is dropped
 * rather than putting back on the device what was just cleared from it (#799).
 */
let clearedAt = 0;
/** Writes on their way to the shelf, which clearing waits for before it removes anything. */
const writing = new Set<Promise<void>>();

/** Write a record, unless the device was cleared since `begun` or someone else is now signed in. */
async function keep(client: QueryClient, userId: string, begun: number, shelf: Shelf, key: string, value: unknown): Promise<boolean> {
  if (begun !== clearedAt || client.getQueryData<Me | null>(["me"])?.id !== userId) return false;
  const put = shelf.put(key, value);
  writing.add(put);
  try {
    await put;
  } finally {
    writing.delete(put);
  }
  return true;
}

/** Clearing begins: no write begun before now lands, and those already landing finish first. */
async function stopWriting(): Promise<void> {
  clearedAt += 1;
  await Promise.allSettled([...writing]);
}

/**
 * Kept answers, to show until the server's own arrive and never to be taken for them:
 * each is asked for afresh as a screen opens it, however recently it was kept. Kept a
 * moment ago, before a change on another device or one made just before closing, the
 * person's settings would otherwise stand for a minute (#528).
 */
function askAfresh(queries: Queries): Queries {
  return queries.map((q) => ({ ...q, state: { ...q.state, isInvalidated: true } }));
}

/** As the app opens: put back the answers kept for whoever last kept theirs here, and the
 * list of their kept characters, which is there to show even if the answers aren't. */
export async function restore(client: QueryClient, shelf: Shelf = indexedShelf, storage: Storage | undefined = globalThis.localStorage): Promise<string | null> {
  const who = keptFor(storage);
  if (!who) return null;
  const list = readIndex(await shelf.get(indexKey(who)), who);
  const kept = usable(await shelf.get<Kept>(recordKey(who)));
  if (!kept && !list) return null;
  // Kept answers stay in memory while the app is open, whether a screen shows them or not.
  const options = { defaultOptions: { queries: { gcTime: Infinity } } };
  if (kept) hydrate(client, { queries: askAfresh(kept.queries), mutations: [] }, options);
  for (const troupeId of keptTroupes(who, storage)) {
    const scenes = usable(await shelf.get<KeptScenes>(scenesKey(who, troupeId)));
    if (!scenes) continue;
    hydrate(client, { queries: askAfresh(scenes.queries), mutations: [] }, options);
    sceneSummaries.set(troupeId, summariseScenes(scenes));
  }
  restored = who;
  index = list;
  told(kept ? summarise(kept) : null);
  return who;
}

/** The person signed in is not whose answers were restored (their session ended): take them off screen. */
export function dropRestored(client: QueryClient, signedIn: string | null): void {
  if (!restored || restored === signedIn) return;
  restored = null;
  index = null;
  client.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
  // Nor what it says about them.
  told(null);
}

/** Read a person's kept answers, for Account › This device. */
export async function loadSummary(userId: string, shelf: Shelf = indexedShelf): Promise<KeptSummary | null> {
  const kept = usable(await shelf.get<Kept>(recordKey(userId)));
  const found = kept ? summarise(kept) : null;
  sceneSummaries.clear();
  for (const troupeId of keptTroupes(userId)) {
    const scenes = usable(await shelf.get<KeptScenes>(scenesKey(userId, troupeId)));
    if (scenes) sceneSummaries.set(troupeId, summariseScenes(scenes));
  }
  told(found);
  return found;
}

// --- Heard to be no longer theirs (#1737) ----------------------------------------

/** Answers the server has refused since it last gave them: never written again until it does. */
const refused = new Set<string>();
/** Answers to forget once no screen has them: what a screen shows of a refusal is its own (loaded.tsx). */
const leaving = new Set<string>();

/** Forget the answers the app has under these keys: at once, or as the screen on them is left. */
function letGo(client: QueryClient, which: (key: readonly unknown[]) => boolean): void {
  const cache = client.getQueryCache();
  for (const query of cache.findAll({ predicate: (q) => which(q.queryKey) })) {
    if (query.getObserversCount() === 0) cache.remove(query);
    else leaving.add(query.queryHash);
  }
}

/** A screen let go of an answer: it goes from the app if it was only waiting for that. */
export function screenLeft(client: QueryClient, query: Query): void {
  if (query.getObserversCount() === 0 && leaving.delete(query.queryHash)) client.getQueryCache().remove(query);
}

/** Whether the server's last word on an answer was a refusal. */
function isRefused(client: QueryClient, hash: string): boolean {
  if (refused.has(hash) && client.getQueryCache().get(hash)?.state.status === "success") refused.delete(hash);
  return refused.has(hash);
}

/** The server gave an answer: it is theirs, whatever was said before. */
export function heardAnswer(key: readonly unknown[]): void {
  refused.delete(hashKey(key));
  leaving.delete(hashKey(key));
}

/**
 * Whether an error is the server's word that something isn't theirs. Not one for want of two-step
 * sign-in, which refuses them everything until they set it up, their own characters too.
 */
async function isRefusal(client: QueryClient, error: unknown): Promise<boolean> {
  if (!nothingThere(error)) return false;
  if ((error as ApiError).status !== 403) return true;
  try {
    const me = client.getQueryData<Me | null>(["me"])?.two_step_needed ? null : await fetchMe();
    return !!me && !me.two_step_needed;
  } catch {
    return true;
  }
}

/**
 * Whether an error is certainly the server's word that a character isn't there for this person, for
 * letting go of taps, which nothing can bring back (#1747): not while who they are can't be had,
 * they are signed out, someone else is signed in, or two-step sign-in is needed.
 */
export async function surelyRefused(userId: string, error: unknown): Promise<boolean> {
  if (!nothingThere(error)) return false;
  if ((error as ApiError).status !== 403) return true;
  const me = await fetchMe().catch(() => null);
  return me?.id === userId && !me.two_step_needed;
}

/**
 * The server refused an answer. If it is kept here it goes from the device at once, before the
 * signal can: a character no longer theirs with all that is kept of it, a scene that is gone, or
 * all of a troupe's scenes for someone no longer on its staff. A fault of the server's or no
 * answer takes nothing. Nor does this take taps waiting to be sent: the Play View says what
 * becomes of those.
 */
export async function heardRefusal(client: QueryClient, userId: string, key: readonly unknown[], error: unknown, shelf: Shelf = indexedShelf): Promise<void> {
  const lost = lostWith(key);
  const id = key[1] as string;
  if (!lost || !nothingThere(error) || client.getQueryData<Me | null>(["me"])?.id !== userId) return;
  const list = client.getQueryData<CharacterListOut[]>(["characters"]) ?? (usable(await shelf.get<Kept>(recordKey(userId)))?.queries.find((q) => q.queryHash === hashKey(["characters"]))?.state.data as CharacterListOut[] | undefined);
  // Or still kept, though the list has just come without it.
  const theirs = keepsQuery(key, mineOf(list, userId)) || !!summary?.characters.some((c) => aboutCharacter(key, c.id));
  const inScenes = scenesTouched(key);
  if ((theirs || inScenes.length > 0) && !(await isRefusal(client, error))) return;
  refused.add(hashKey(key));
  letGo(client, (k) => hashKey(k) === hashKey(key));
  if (theirs) {
    // Off their list too, and with it everything kept of the character (`save`).
    if (lost === "character") client.setQueryData<CharacterListOut[]>(["characters"], (now) => (now ?? list)?.filter((c) => c.id !== id));
    await save(client, userId, shelf);
  }
  for (const troupeId of inScenes) {
    if (key[0] === "troupe" || key[0] === "scenes" || (key[0] === "scene" && (error as ApiError).status === 403)) await loseScenes(client, userId, troupeId, shelf);
    else await saveScenes(client, userId, troupeId, shelf);
  }
  // Then what is theirs now, while there is a connection: the rest may have gone with it.
  if (theirs && lost === "character") await client.fetchQuery({ queryKey: ["characters"], queryFn: () => unwrap(api.GET("/api/characters")), staleTime: 0 }).catch(() => undefined);
  if (key[0] === "scene" && inScenes.length > 0) await checkScenes(client, userId, shelf);
}

/** Whether the person may still open the scenes kept here: a troupe's go once the server says not. */
export async function checkScenes(client: QueryClient, userId: string, shelf: Shelf = indexedShelf): Promise<void> {
  for (const troupeId of keptTroupes(userId)) {
    try {
      await unwrap(api.GET("/api/troupes/{troupe_id}/scenes", { params: { path: { troupe_id: troupeId } } }));
    } catch (error) {
      if (await isRefusal(client, error)) await loseScenes(client, userId, troupeId, shelf);
    }
  }
}

/** A troupe's scenes are no longer theirs to open: off the device, and out of the app but for their own characters. */
async function loseScenes(client: QueryClient, userId: string, troupeId: string, shelf: Shelf): Promise<void> {
  const kept = sceneSummaries.get(troupeId);
  if (kept) {
    const set = setOf(kept);
    const mine = mineOf(client.getQueryData<CharacterListOut[]>(["characters"]), userId);
    letGo(client, (key) => key[0] !== "troupe" && keepsSceneQuery(key, set) && !keepsQuery(key, mine));
  }
  await removeScenes(userId, troupeId, shelf);
}

// --- The list of kept characters (#1462) ---------------------------------------

/**
 * Which characters are kept here for a person, kept beside their answers: enough to
 * get around with no signal when the answers can't be put back (a format the app
 * no longer reads, a write that didn't land). Its shape never changes and doesn't
 * depend on the build, so any version of the app can read it.
 */
export type KeptIndex = {
  person: { id: string; display_name: string };
  characters: { id: string; name: string; play_view: boolean; keptAt: number }[];
  savedAt: number;
};

let index: KeptIndex | null = null;

/** The key a person's list of kept characters is stored under, beside their answers. */
export function indexKey(userId: string): string {
  return `index:${userId}`;
}

/** The kept characters' list for the person whose answers the app opened with, if any. */
export function keptIndex(): KeptIndex | null {
  return index;
}

/** A list read from the shelf, if it is whole and the person's own. */
export function readIndex(value: unknown, userId: string): KeptIndex | null {
  if (!value || typeof value !== "object") return null;
  const { person, characters, savedAt } = value as Partial<KeptIndex>;
  if (!person || person.id !== userId || typeof person.display_name !== "string" || !Array.isArray(characters)) return null;
  const valid = characters.filter(
    (c): c is KeptIndex["characters"][number] => !!c && typeof c.id === "string" && typeof c.name === "string" && typeof c.play_view === "boolean" && typeof c.keptAt === "number",
  );
  return { person: { id: person.id, display_name: person.display_name }, characters: valid, savedAt: typeof savedAt === "number" ? savedAt : 0 };
}

/** The list, from a record just written: each character kept when its own answers last were. */
function indexOf(me: Me, record: Omit<Kept, "bytes">): KeptIndex {
  const at = new Map<string, number>();
  for (const q of record.queries) {
    const of = q.queryKey[1];
    if (typeof of === "string") at.set(of, Math.max(at.get(of) ?? 0, q.state.dataUpdatedAt));
  }
  return {
    person: { id: me.id, display_name: me.display_name ?? "" },
    characters: record.characters.map((c) => ({ id: c.id, name: c.name, play_view: c.play_view ?? true, keptAt: at.get(c.id) || record.savedAt })),
    savedAt: record.savedAt,
  };
}

/** What a refresh found: when, how many fetches failed, and the answers the server says are no longer there. */
type Refreshed = { at: number; failed: number; gone: unknown[][] };

/**
 * The server's own answer that there's nothing there for the person: a troupe archived,
 * one they aren't a member of (a character's building troupe), a character gone. Not a
 * failure to refresh, and nothing to keep for it; only no answer, or a 5xx, is.
 */
function nothingThere(error: unknown): boolean {
  return error instanceof ApiError && [403, 404, 410].includes(error.status);
}

/**
 * What a record holds after a write: the answers it held (those still wanted) and those
 * the app has now, newer winning. A record of an older build's answers stays marked with
 * that build until everything is asked afresh and all of it comes (`allCame`); then what
 * wasn't asked afresh goes, as #1443 dropped it, and the record is this build's.
 */
function merge(before: (Stamped & { queries: Queries }) | null, now: Queries, wanted: (q: Queries[number]) => boolean, allCame: boolean): { queries: Queries; build: string } {
  const old = keptByOlder(before);
  const keptAt = new Map(before?.queries.map((q) => [q.queryHash, q.state.dataUpdatedAt]));
  // Still as the older build kept it: put back as the app opened, and not asked afresh since.
  const unchanged = (q: Queries[number]) => keptAt.has(q.queryHash) && q.state.dataUpdatedAt <= keptAt.get(q.queryHash)!;
  const clean = old && allCame;
  const queries = new Map<string, Queries[number]>();
  if (!clean) for (const q of before?.queries ?? []) if (wanted(q)) queries.set(q.queryHash, q);
  for (const q of now) if (!(clean && unchanged(q))) queries.set(q.queryHash, { ...q, promise: undefined });
  return { queries: [...queries.values()], build: old && !clean ? before!.build! : BUILD };
}

/** Write what the app has now for a person's own characters, keeping what it had before for those not on screen. */
export async function save(client: QueryClient, userId: string, shelf: Shelf = indexedShelf, refreshed?: Refreshed): Promise<KeptSummary | null> {
  // Only ever the signed-in person's own answers, under their own key.
  const me = client.getQueryData<Me | null>(["me"]);
  if (me?.id !== userId) return null;
  const begun = clearedAt;
  const before = usable(await shelf.get<Kept>(recordKey(userId)));
  const list = client.getQueryData<CharacterListOut[]>(["characters"]);
  const ids = new Set(before?.characters.map((c) => c.id));
  const mine: Mine = list ? mineOf(list, userId) : { characters: ids, plays: ids, troupes: new Set(before?.troupes) };
  // Nor does the app go on having what was kept of a character no longer theirs, but for its card in a kept scene.
  for (const id of ids) if (!mine.characters.has(id)) letGo(client, (key) => aboutCharacter(key, id) && scenesTouched(key).length === 0);
  const now = dehydrate(client, { shouldDehydrateQuery: (q) => q.state.status === "success" && keepsQuery(q.queryKey, mine) }).queries;
  const gone = new Set(refreshed?.gone.map((key) => hashKey(key)));
  const merged = merge(
    before,
    now,
    (q) => keepsQuery(q.queryKey, mine) && !gone.has(q.queryHash) && !isRefused(client, q.queryHash),
    !!refreshed && !refreshed.failed,
  );
  const kept: Omit<Kept, "bytes"> = {
    savedAt: Date.now(),
    // Updated only when all of it came; otherwise the time it last did, and what didn't.
    refreshedAt: refreshed && !refreshed.failed ? refreshed.at : (before?.refreshedAt ?? null),
    partial: refreshed ? (refreshed.failed ? { failed: refreshed.failed, triedAt: refreshed.at } : null) : (before?.partial ?? null),
    characters: list ? keptCharacters(list, userId).map((c) => ({ id: c.id, name: c.name, play_view: !!c.play_view })) : (before?.characters ?? []),
    troupes: [...mine.troupes],
    ...merged,
    format: OFFLINE_FORMAT,
  };
  const record: Kept = { ...kept, bytes: new Blob([JSON.stringify(kept)]).size };
  if (!(await keep(client, userId, begun, shelf, recordKey(userId), record))) return null;
  // Beside it, the list to get around by if it can't be put back (#1462).
  const listed = indexOf(me, kept);
  if (!(await keep(client, userId, begun, shelf, indexKey(userId), listed))) return null;
  index = listed;
  const found = summarise(record);
  told(found);
  return found;
}

/**
 * Ask afresh for everything kept for each of the person's characters, then keep it. Needs a connection.
 * Whatever doesn't come keeps what was kept before, and is counted, so the refresh says it was partial.
 */
export async function refresh(client: QueryClient, userId: string, shelf: Shelf = indexedShelf): Promise<KeptSummary | null> {
  const gone: unknown[][] = [];
  const fetch = <T>(queryKey: unknown[], queryFn: () => Promise<T>) =>
    client.fetchQuery({ queryKey, queryFn, staleTime: 0 }).catch((error: unknown) => {
      if (nothingThere(error)) {
        gone.push(queryKey);
        client.removeQueries({ queryKey, exact: true });
      }
      throw error;
    });
  let failed = 0;
  const settled = async <T extends readonly unknown[] | []>(fetches: T) => {
    const results = await Promise.allSettled(fetches);
    failed += results.filter((r) => r.status === "rejected" && !nothingThere(r.reason)).length;
    return results;
  };
  const list = await fetch(["characters"], () => unwrap(api.GET("/api/characters")));
  await settled([
    // Who they are too: an older version's answer for it goes once everything has come (#1462).
    fetch(["me"], fetchMe),
    fetch(["troupes"], () => unwrap(api.GET("/api/troupes"))),
    fetch(["splats"], () => unwrap(api.GET("/api/rules"))),
    // The throw pictures the person chose (#671), the pictures themselves with them.
    fetch([...THROW_IMAGES], () => fetchThrowImages()),
  ]);
  // One character at a time: the API is one process, and this is not what anyone is waiting on.
  for (const c of keptCharacters(list, userId)) {
    const path = { params: { path: { character_id: c.id } } };
    const [character] = await settled([
      fetch(["character", c.id], () => unwrap(api.GET("/api/characters/{character_id}", path))),
      fetch(["sheet", c.id], () => unwrap(api.GET("/api/characters/{character_id}/sheet", path))),
      // Not the Play View where its troupe doesn't use one (#673).
      ...(c.play_view
        ? [
            fetch(["play", c.id], () => unwrap(api.GET("/api/characters/{character_id}/play", path))),
            fetch(["play-reference", c.id], () => unwrap(api.GET("/api/characters/{character_id}/play/reference", path))),
          ]
        : []),
      fetch(["character-equipment", c.id], () => unwrap(api.GET("/api/characters/{character_id}/equipment", path))),
    ]);
    if (character.status !== "fulfilled") {
      // Its catalogue and troupe aren't asked for either.
      if (!nothingThere(character.reason)) failed += c.home_troupe_id ? 2 : 1;
      continue;
    }
    const troupeId = rulesTroupe(character.value);
    const { splat, rules_sect: sect } = character.value;
    await settled([
      // Under the key the sheet and the Play View ask for it by (useCharacterCatalogue), so they find it.
      fetch([...catalogueKey(splat, troupeId, undefined, sect)], () => fetchCatalogue(splat, troupeId, undefined, sect)),
      ...(c.home_troupe_id ? [fetch(["troupe", c.home_troupe_id], () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: c.home_troupe_id! } } })))] : []),
    ]);
  }
  // Each home troupe's latest news (#510), to read at a game with no signal. Not a building
  // troupe's: the player isn't a member of it, so it has no news for them.
  const homes = new Set(keptCharacters(list, userId).flatMap((c) => (c.home_troupe_id ? [c.home_troupe_id] : [])));
  for (const troupeId of homes) {
    const path = { params: { path: { troupe_id: troupeId } } };
    await settled([
      fetch(["agencies", troupeId], () => unwrap(api.GET("/api/troupes/{troupe_id}/agencies", path))),
      fetch(["posts", troupeId, "news"], () => unwrap(api.GET("/api/troupes/{troupe_id}/posts", { params: { path: { troupe_id: troupeId }, query: { kind: "news" } } }))),
      // Its announcements, pinned ones first (#511).
      fetch(["posts", troupeId, "announcement"], () => unwrap(api.GET("/api/troupes/{troupe_id}/posts", { params: { path: { troupe_id: troupeId }, query: { kind: "announcement" } } }))),
      fetch(["posts-glance", troupeId], () => unwrap(api.GET("/api/troupes/{troupe_id}/posts/glance", path))),
    ]);
  }
  return save(client, userId, shelf, { at: Date.now(), failed, gone });
}

/** Account › This device's Remove: the person's kept answers go, and nothing more is kept here until they turn it on again. */
export async function removeKept(userId: string, shelf: Shelf = indexedShelf, storage: Storage | undefined = globalThis.localStorage): Promise<void> {
  setKeeping(userId, "off", storage);
  setKeptFor(null, storage);
  await stopWriting();
  await shelf.remove(recordKey(userId));
  await shelf.remove(indexKey(userId));
  index = null;
  // Kept scenes need the device's setting: they go with it.
  await removeAllScenes(userId, shelf, storage);
  told(null);
}

/** Signing out: everything kept for the person on this device goes, unsent taps too, and the app forgets every answer it has. */
export async function forget(client: QueryClient, userId: string, shelf: Shelf = indexedShelf, storage: Storage | undefined = globalThis.localStorage): Promise<void> {
  clearDevice(storage, userId);
  await stopWriting();
  await shelf.remove(recordKey(userId));
  await shelf.remove(indexKey(userId));
  await removeAllScenes(userId, shelf, storage);
  restored = null;
  index = null;
  refused.clear();
  leaving.clear();
  // Answers on their way were asked for while still signed in: a refresh of what's kept
  // asks who they are, and the server may have answered before the sign-out ended the
  // session. Landing now, that would sign them back in on screen (#1489).
  await client.cancelQueries();
  client.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
  client.setQueryData(["me"], null);
  told(null);
}

// --- A troupe's scenes, kept by its running staff (#503) ---------------------------

export type KeptScenes = {
  troupeId: string;
  troupeName: string;
  /** When the whole troupe's scenes were last asked for afresh (Keep, or Update). */
  keptAt: number;
  savedAt: number;
  sceneIds: string[];
  cards: string[];
  /** The cards' characters, as "3 scenes, 14 NPCs" counts them. */
  npcs: number;
  pcs: number;
  queries: Queries;
  /** The build of the app whose answers it holds (#1443), as a person's own record's. */
  build?: string;
  format?: number;
  bytes: number;
};

export type KeptScenesSummary = Omit<KeptScenes, "queries">;

const sceneSummaries = new Map<string, KeptScenesSummary>();

function summariseScenes({ queries: _, ...rest }: KeptScenes): KeptScenesSummary {
  return rest;
}

/** A troupe's kept scenes, as its Scenes page and Account › This device say them. */
export function keptScenesSummary(troupeId: string): KeptScenesSummary | null {
  return sceneSummaries.get(troupeId) ?? null;
}

export function keptScenesSummaries(): KeptScenesSummary[] {
  return [...sceneSummaries.values()];
}

/** The troupes whose kept scenes a query's answer belongs with: written again when it changes. */
export function scenesTouched(key: readonly unknown[]): string[] {
  return [...sceneSummaries.values()].filter((k) => keepsSceneQuery(key, setOf(k))).map((k) => k.troupeId);
}

function setOf(k: Pick<KeptScenes, "troupeId" | "sceneIds" | "cards">): SceneSet {
  return { troupe: k.troupeId, scenes: new Set(k.sceneIds), cards: new Set(k.cards) };
}

/** Write what the app has now for a troupe's scenes, keeping what it had for those not on screen.
 * The scenes are the troupe's list's, and the cards those scenes hold, as the server last said. */
export async function saveScenes(client: QueryClient, userId: string, troupeId: string, shelf: Shelf = indexedShelf, keptAt?: number): Promise<KeptScenesSummary | null> {
  if (client.getQueryData<Me | null>(["me"])?.id !== userId) return null;
  const begun = clearedAt;
  const removed = scenesRemoved.get(troupeId);
  const before = usable(await shelf.get<KeptScenes>(scenesKey(userId, troupeId)));
  // Every scene, as the All list last said, and any of the person's own made since.
  const all = client.getQueryData<{ id: string }[]>(["scenes", troupeId, false]);
  const mine = client.getQueryData<{ id: string }[]>(["scenes", troupeId, true]) ?? [];
  const sceneIds = [...new Set([...(all ? all.map((s) => s.id) : (before?.sceneIds ?? [])), ...mine.map((s) => s.id)])].filter((id) => !isRefused(client, hashKey(["scene", id])));
  const cards = [
    ...new Set(sceneIds.flatMap((id) => client.getQueryData<SceneOut>(["scene", id])?.characters ?? (before?.queries.find((q) => q.queryKey[0] === "scene" && q.queryKey[1] === id)?.state.data as SceneOut | undefined)?.characters ?? [])),
  ];
  const kept = setOf({ troupeId, sceneIds, cards });
  const now = dehydrate(client, { shouldDehydrateQuery: (q) => q.state.status === "success" && keepsSceneQuery(q.queryKey, kept) }).queries;
  // Keep (and Update) ask for all of it afresh.
  const merged = merge(before, now, (q) => keepsSceneQuery(q.queryKey, kept) && !isRefused(client, q.queryHash), keptAt !== undefined);
  const plays = merged.queries.filter((q) => q.queryKey[0] === "play").map((q) => q.state.data as PlayView | undefined);
  const record: Omit<KeptScenes, "bytes"> = {
    troupeId,
    troupeName: client.getQueryData<{ name: string }>(["troupe", troupeId])?.name ?? before?.troupeName ?? "",
    keptAt: keptAt ?? before?.keptAt ?? Date.now(),
    savedAt: Date.now(),
    sceneIds,
    cards,
    npcs: plays.filter((p) => p?.kind === "npc").length,
    pcs: plays.filter((p) => p?.kind === "pc").length,
    ...merged,
    format: OFFLINE_FORMAT,
  };
  const full: KeptScenes = { ...record, bytes: new Blob([JSON.stringify(record)]).size };
  // Taken off the device while this was on its way: not put back (#1737).
  const taken = () => scenesRemoved.get(troupeId) !== removed;
  if (taken() || !(await keep(client, userId, begun, shelf, scenesKey(userId, troupeId), full)) || taken()) return null;
  setKeptTroupes(userId, [...keptTroupes(userId), troupeId]);
  const found = summariseScenes(full);
  sceneSummaries.set(troupeId, found);
  told(undefined);
  return found;
}

/** Keep (or update) a troupe's scenes on this device: one request for all of them, then
 * each scene, card and stat block is put in the app's cache as its screen asks for it. */
export async function keepScenes(client: QueryClient, userId: string, troupeId: string, shelf: Shelf = indexedShelf): Promise<KeptScenesSummary | null> {
  const path = { params: { path: { troupe_id: troupeId } } };
  const [bundle] = await Promise.all([
    unwrap(api.GET("/api/troupes/{troupe_id}/scenes/kept", path)),
    client.fetchQuery({ queryKey: ["troupe", troupeId], queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", path)), staleTime: 0 }),
  ]).catch(async (error: unknown) => {
    if (await isRefusal(client, error)) await loseScenes(client, userId, troupeId, shelf);
    throw error;
  });
  client.setQueryData(["scenes", troupeId, false], bundle.scenes);
  client.setQueryData(
    ["scenes", troupeId, true],
    bundle.scenes.filter((s) => s.mine),
  );
  for (const scene of bundle.scenes) client.setQueryData(["scene", scene.id], scene);
  for (const card of bundle.cards) {
    client.setQueryData(["play", card.character_id], card.play);
    if (card.reference) client.setQueryData(["play-reference", card.character_id], card.reference);
  }
  return saveScenes(client, userId, troupeId, shelf, Date.now());
}

/** Moves on, by troupe, as its scenes are taken off the device, so that a write already on its way doesn't put them back. */
const scenesRemoved = new Map<string, number>();

/** A troupe's kept scenes off the device. */
export async function removeScenes(userId: string, troupeId: string, shelf: Shelf = indexedShelf, storage: Storage | undefined = globalThis.localStorage): Promise<void> {
  setKeptTroupes(
    userId,
    keptTroupes(userId, storage).filter((t) => t !== troupeId),
    storage,
  );
  scenesRemoved.set(troupeId, (scenesRemoved.get(troupeId) ?? 0) + 1);
  await Promise.allSettled([...writing]);
  await shelf.remove(scenesKey(userId, troupeId));
  sceneSummaries.delete(troupeId);
  told(undefined);
}

async function removeAllScenes(userId: string, shelf: Shelf, storage: Storage | undefined) {
  for (const troupeId of keptTroupes(userId, storage)) await shelf.remove(scenesKey(userId, troupeId));
  setKeptTroupes(userId, [], storage);
  sceneSummaries.clear();
}
