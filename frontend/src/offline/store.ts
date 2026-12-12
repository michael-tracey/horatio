import { dehydrate, hashKey, hydrate, type DehydratedState, type QueryClient } from "@tanstack/react-query";
import { api, ApiError, unwrap } from "../api/client";
import type { CharacterListOut, Me, PlayView, SceneOut } from "../api/types";
import { BUILD } from "../build";
import { catalogueKey, fetchCatalogue } from "../catalogue";
import { rulesTroupe } from "../pages/character/rules";
import { fetchThrowImages, THROW_IMAGES } from "../pages/play/chosenThrows";
import {
  clearDevice,
  keepsQuery,
  keepsSceneQuery,
  keptCharacters,
  keptFor,
  keptTroupes,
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
  characters: { id: string; name: string }[];
  troupes: string[];
  queries: Queries;
  /** The build of the app that kept it (#1443); none before builds were stamped. */
  build?: string;
  /** Roughly how much space it takes. */
  bytes: number;
};

/** A refresh that left some kept screens as they were: how many, and when it was tried. */
export type PartialRefresh = { failed: number; triedAt: number };

/** What Account › This device shows: a person's kept answers, without the answers. */
export type KeptSummary = Omit<Kept, "queries">;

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
/** The answers a record holds, if this build of the app kept them (#1443). One kept by
 * another build may lack a field added since (a troupe's `former_names`), and a page
 * reading it would break before the fresh answer came: those are asked for afresh. */
function keptQueries(record: { build?: string; queries: Queries } | null | undefined): Queries {
  return record && record.build === BUILD ? record.queries : [];
}

function askAfresh(queries: Queries): Queries {
  return queries.map((q) => ({ ...q, state: { ...q.state, isInvalidated: true } }));
}

/** As the app opens: put back the answers kept for whoever last kept theirs here. */
export async function restore(client: QueryClient, shelf: Shelf = indexedShelf, storage: Storage | undefined = globalThis.localStorage): Promise<string | null> {
  const who = keptFor(storage);
  if (!who) return null;
  const kept = await shelf.get<Kept>(recordKey(who));
  if (!kept) return null;
  // Kept answers stay in memory while the app is open, whether a screen shows them or not.
  const options = { defaultOptions: { queries: { gcTime: Infinity } } };
  hydrate(client, { queries: askAfresh(keptQueries(kept)), mutations: [] }, options);
  for (const troupeId of keptTroupes(who, storage)) {
    const scenes = await shelf.get<KeptScenes>(scenesKey(who, troupeId));
    if (!scenes) continue;
    hydrate(client, { queries: askAfresh(keptQueries(scenes)), mutations: [] }, options);
    sceneSummaries.set(troupeId, summariseScenes(scenes));
  }
  restored = who;
  told(summarise(kept));
  return who;
}

/** The person signed in is not whose answers were restored (their session ended): take them off screen. */
export function dropRestored(client: QueryClient, signedIn: string | null): void {
  if (!restored || restored === signedIn) return;
  restored = null;
  client.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
}

/** Read a person's kept answers, for Account › This device. */
export async function loadSummary(userId: string, shelf: Shelf = indexedShelf): Promise<KeptSummary | null> {
  const kept = await shelf.get<Kept>(recordKey(userId));
  const found = kept ? summarise(kept) : null;
  sceneSummaries.clear();
  for (const troupeId of keptTroupes(userId)) {
    const scenes = await shelf.get<KeptScenes>(scenesKey(userId, troupeId));
    if (scenes) sceneSummaries.set(troupeId, summariseScenes(scenes));
  }
  told(found);
  return found;
}

/** What a refresh found: when, how many fetches failed, and the answers the server says are no longer there. */
type Refreshed = { at: number; failed: number; gone: unknown[][] };

/**
 * The server's own answer that there's nothing there for the person: a troupe archived,
 * one they aren't a member of (a character's building troupe), a character gone. Not a
 * failure to refresh, and nothing to keep for it; only no answer, or a 5xx, is.
 */
function nothingThere(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 403);
}

/** Write what the app has now for a person's own characters, keeping what it had before for those not on screen. */
export async function save(client: QueryClient, userId: string, shelf: Shelf = indexedShelf, refreshed?: Refreshed): Promise<KeptSummary | null> {
  // Only ever the signed-in person's own answers, under their own key.
  if (client.getQueryData<Me | null>(["me"])?.id !== userId) return null;
  const begun = clearedAt;
  const before = await shelf.get<Kept>(recordKey(userId));
  const list = client.getQueryData<CharacterListOut[]>(["characters"]);
  const ids = new Set(before?.characters.map((c) => c.id));
  const mine: Mine = list ? mineOf(list, userId) : { characters: ids, plays: ids, troupes: new Set(before?.troupes) };
  const now = dehydrate(client, { shouldDehydrateQuery: (q) => q.state.status === "success" && keepsQuery(q.queryKey, mine) }).queries;
  const queries = new Map<string, Queries[number]>();
  const gone = new Set(refreshed?.gone.map((key) => hashKey(key)));
  for (const q of keptQueries(before)) if (keepsQuery(q.queryKey, mine) && !gone.has(q.queryHash)) queries.set(q.queryHash, q);
  for (const q of now) queries.set(q.queryHash, { ...q, promise: undefined });
  const kept: Omit<Kept, "bytes"> = {
    savedAt: Date.now(),
    // Updated only when all of it came; otherwise the time it last did, and what didn't.
    refreshedAt: refreshed && !refreshed.failed ? refreshed.at : (before?.refreshedAt ?? null),
    partial: refreshed ? (refreshed.failed ? { failed: refreshed.failed, triedAt: refreshed.at } : null) : (before?.partial ?? null),
    characters: list ? keptCharacters(list, userId).map((c) => ({ id: c.id, name: c.name })) : (before?.characters ?? []),
    troupes: [...mine.troupes],
    queries: [...queries.values()],
    build: BUILD,
  };
  const record: Kept = { ...kept, bytes: new Blob([JSON.stringify(kept)]).size };
  if (!(await keep(client, userId, begun, shelf, recordKey(userId), record))) return null;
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
  // Kept scenes need the device's setting: they go with it.
  await removeAllScenes(userId, shelf, storage);
  told(null);
}

/** Signing out: everything kept for the person on this device goes, unsent taps too, and the app forgets every answer it has. */
export async function forget(client: QueryClient, userId: string, shelf: Shelf = indexedShelf, storage: Storage | undefined = globalThis.localStorage): Promise<void> {
  clearDevice(storage);
  await stopWriting();
  await shelf.remove(recordKey(userId));
  await removeAllScenes(userId, shelf, storage);
  restored = null;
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
  /** The build of the app that kept it (#1443). */
  build?: string;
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
  const before = await shelf.get<KeptScenes>(scenesKey(userId, troupeId));
  // Every scene, as the All list last said, and any of the person's own made since.
  const all = client.getQueryData<{ id: string }[]>(["scenes", troupeId, false]);
  const mine = client.getQueryData<{ id: string }[]>(["scenes", troupeId, true]) ?? [];
  const sceneIds = [...new Set([...(all ? all.map((s) => s.id) : (before?.sceneIds ?? [])), ...mine.map((s) => s.id)])];
  const cards = [
    ...new Set(sceneIds.flatMap((id) => client.getQueryData<SceneOut>(["scene", id])?.characters ?? (before?.queries.find((q) => q.queryKey[0] === "scene" && q.queryKey[1] === id)?.state.data as SceneOut | undefined)?.characters ?? [])),
  ];
  const kept = setOf({ troupeId, sceneIds, cards });
  const now = dehydrate(client, { shouldDehydrateQuery: (q) => q.state.status === "success" && keepsSceneQuery(q.queryKey, kept) }).queries;
  const queries = new Map<string, Queries[number]>();
  for (const q of keptQueries(before)) if (keepsSceneQuery(q.queryKey, kept)) queries.set(q.queryHash, q);
  for (const q of now) queries.set(q.queryHash, { ...q, promise: undefined });
  const plays = [...queries.values()].filter((q) => q.queryKey[0] === "play").map((q) => q.state.data as PlayView | undefined);
  const record: Omit<KeptScenes, "bytes"> = {
    troupeId,
    troupeName: client.getQueryData<{ name: string }>(["troupe", troupeId])?.name ?? before?.troupeName ?? "",
    keptAt: keptAt ?? before?.keptAt ?? Date.now(),
    savedAt: Date.now(),
    sceneIds,
    cards,
    npcs: plays.filter((p) => p?.kind === "npc").length,
    pcs: plays.filter((p) => p?.kind === "pc").length,
    queries: [...queries.values()],
    build: BUILD,
  };
  const full: KeptScenes = { ...record, bytes: new Blob([JSON.stringify(record)]).size };
  if (!(await keep(client, userId, begun, shelf, scenesKey(userId, troupeId), full))) return null;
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
  ]);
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

/** A troupe's kept scenes off the device. */
export async function removeScenes(userId: string, troupeId: string, shelf: Shelf = indexedShelf, storage: Storage | undefined = globalThis.localStorage): Promise<void> {
  setKeptTroupes(
    userId,
    keptTroupes(userId, storage).filter((t) => t !== troupeId),
    storage,
  );
  await shelf.remove(scenesKey(userId, troupeId));
  sceneSummaries.delete(troupeId);
  told(undefined);
}

async function removeAllScenes(userId: string, shelf: Shelf, storage: Storage | undefined) {
  for (const troupeId of keptTroupes(userId, storage)) await shelf.remove(scenesKey(userId, troupeId));
  setKeptTroupes(userId, [], storage);
  sceneSummaries.clear();
}
