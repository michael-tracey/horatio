import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { CharacterListOut } from "../api/types";
import { catalogueKey } from "../catalogue";
import { keepNotepad, waitingNotepads } from "../pages/play/notepad";
import { keeping, keepTaps, keptTroupes, recordKey, rememberTaps, scenesKey, setKeeping, setKeptFor, tapsWaiting, waitingTaps } from "./keep";
import { memoryShelf, type Shelf } from "./shelf";
import { BUILD } from "../build";
import {
  checkScenes,
  dropRestored,
  forget,
  heardRefusal,
  indexKey,
  keepScenes,
  keptIndex,
  keptOld,
  keptScenesSummary,
  keptSummary,
  OFFLINE_FORMAT,
  readIndex,
  refresh,
  removeKept,
  removeScenes,
  restore,
  save,
  saveScenes,
  scenesTouched,
  type Kept,
  type KeptIndex,
  type KeptScenes,
} from "./store";

/** The server, for refresh: each path answers with a little data, but those in `failing`, which answer with
 * that status (a 500 unless said), or never answer at all. */
const failing = new Map<string, number | "no answer">();
/** Paths whose answer waits until its promise settles. */
const held = new Map<string, Promise<void>>();
vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  api: {
    GET: async (path: string, options?: { params?: { query?: { kind?: string } } }) => {
      const asked = options?.params?.query?.kind ? `${path}?kind=${options.params.query.kind}` : path;
      await held.get(asked);
      const status = failing.get(asked);
      if (status === "no answer") throw new TypeError("Failed to fetch");
      if (status) return { error: { detail: "Down." }, response: new Response(null, { status }) };
      return { data: answers[path] ?? {}, response: new Response(null, { status: 200 }) };
    },
  } as never,
}));

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ROSA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BRAM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** What the server answers each path with, for refresh. */
const answers: Record<string, unknown> = { "/api/auth/me": { id: ME } };

const rosa = { id: ROSA, name: "Rosa", player_id: ME, kind: "pc", status: "active", creation_complete: true, home_troupe_id: null, building_troupe_id: null, play_view: true } as unknown as CharacterListOut;

function signedIn(id = ME) {
  const client = new QueryClient();
  client.setQueryData(["me"], { id });
  client.setQueryData(["characters"], [rosa]);
  return client;
}

beforeEach(() => {
  localStorage.clear();
  failing.clear();
  held.clear();
});

describe("keeping a person's answers", () => {
  it("writes their own characters' answers and never a staff screen's or another character's", async () => {
    const shelf = memoryShelf();
    const client = signedIn();
    client.setQueryData(["play", ROSA], { blood: 7 });
    client.setQueryData(["play", BRAM], { blood: 3 });
    client.setQueryData(["scenes", "troupe", false], [{ id: "scene" }]);
    const kept = await save(client, ME, shelf);
    expect(kept?.characters).toEqual([{ id: ROSA, name: "Rosa", play_view: true }]);
    const record = shelf.items.get(recordKey(ME)) as Kept;
    expect(record.queries.map((q) => q.queryKey)).toEqual(expect.arrayContaining([["me"], ["characters"], ["play", ROSA]]));
    expect(record.queries.map((q) => q.queryKey[0])).not.toContain("scenes");
    expect(record.queries.some((q) => q.queryKey[1] === BRAM)).toBe(false);
    expect(record.bytes).toBeGreaterThan(0);
  });

  it("writes nothing for someone who isn't the person signed in", async () => {
    const shelf = memoryShelf();
    expect(await save(signedIn(OTHER), ME, shelf)).toBeNull();
    expect(shelf.items.size).toBe(0);
  });

  it("keeps an answer no longer on screen until it is asked afresh", async () => {
    const shelf = memoryShelf();
    const client = signedIn();
    client.setQueryData(["sheet", ROSA], { traits: ["Brawl"] });
    await save(client, ME, shelf);
    client.removeQueries({ queryKey: ["sheet", ROSA] });
    client.setQueryData(["play", ROSA], { blood: 6 });
    await save(client, ME, shelf);
    const record = shelf.items.get(recordKey(ME)) as Kept;
    expect(record.queries.map((q) => q.queryKey)).toEqual(expect.arrayContaining([["sheet", ROSA], ["play", ROSA]]));
  });

  it("puts them back as the app opens, for the person last keeping them here", async () => {
    const shelf = memoryShelf();
    const before = signedIn();
    before.setQueryData(["play", ROSA], { blood: 7 });
    await save(before, ME, shelf);

    const opening = new QueryClient();
    expect(await restore(opening, shelf)).toBeNull(); // not loaded until their choice is on
    setKeeping(ME, "on");
    setKeptFor(ME);
    expect(await restore(opening, shelf)).toBe(ME);
    expect(opening.getQueryData(["play", ROSA])).toEqual({ blood: 7 });
    expect(opening.getQueryData(["me"])).toEqual({ id: ME });
  });

  it("puts back nothing kept in another format, nor from before builds were stamped, and doesn't carry it over (#1443, #1462)", async () => {
    const shelf = memoryShelf();
    const before = signedIn();
    before.setQueryData(["troupes", "page"], [{ id: "t", name: "Court" }]);
    await save(before, ME, shelf);
    const record = shelf.items.get(recordKey(ME)) as Kept;
    expect(record).toMatchObject({ build: BUILD, format: OFFLINE_FORMAT });
    setKeeping(ME, "on");
    setKeptFor(ME);
    for (const other of [
      { ...record, format: OFFLINE_FORMAT + 1 },
      // Kept before #1443, when a troupe had no `former_names` and nothing said so.
      { ...record, format: undefined, build: undefined },
    ]) {
      shelf.items.set(recordKey(ME), other);
      const opening = new QueryClient();
      await restore(opening, shelf);
      expect(opening.getQueryData(["troupes", "page"])).toBeUndefined();
      expect(opening.getQueryData(["me"])).toBeUndefined();
      // And keeping again doesn't carry its answers over.
      await save(signedIn(), ME, shelf);
      expect((shelf.items.get(recordKey(ME)) as Kept).queries.some((q) => q.queryKey[0] === "troupes")).toBe(false);
    }
  });

  it("puts back what an older build kept, marked old, and a refresh that all comes asks it afresh and lets go of what it didn't ask (#1462)", async () => {
    const shelf = memoryShelf();
    const before = signedIn();
    before.setQueryData(["troupes", "page"], [{ id: "t", name: "Court" }]);
    before.setQueryData(["play", ROSA], { blood: 7 });
    await save(before, ME, shelf);
    const record = shelf.items.get(recordKey(ME)) as Kept;
    setKeeping(ME, "on");
    setKeptFor(ME);
    shelf.items.set(recordKey(ME), { ...record, build: "an older build" });

    // Opening with no signal after the new version took over: who they are, their characters and the Play View are there.
    const opening = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    expect(await restore(opening, shelf)).toBe(ME);
    expect(opening.getQueryData(["me"])).toEqual({ id: ME });
    expect(opening.getQueryData(["characters"])).toEqual([rosa]);
    expect(opening.getQueryData(["play", ROSA])).toEqual({ blood: 7 });
    expect(keptOld()).toBe(true);
    expect(keptSummary()?.build).toBe("an older build");
    // Asked afresh the moment a screen opens them online.
    expect(opening.getQueryCache().find({ queryKey: ["play", ROSA] })!.state.isInvalidated).toBe(true);

    // A tap kept offline keeps the record marked old, with all it held.
    opening.setQueryData(["play", ROSA], { blood: 6 });
    await save(opening, ME, shelf);
    expect(shelf.items.get(recordKey(ME))).toMatchObject({ build: "an older build" });
    expect(keptOld()).toBe(true);

    // Online: a refresh brings everything afresh. The record is this build's, and what it
    // didn't ask for (a page of the troupe list, from before) goes, as #1443 dropped it.
    answers["/api/characters"] = [rosa];
    answers["/api/characters/{character_id}"] = { id: ROSA, splat: "vampire", home_troupe_id: null, building_troupe_id: null };
    answers["/api/characters/{character_id}/play"] = { blood: 5 };
    await refresh(opening, ME, shelf);
    const after = shelf.items.get(recordKey(ME)) as Kept;
    expect(after.build).toBe(BUILD);
    expect(keptOld()).toBe(false);
    expect(after.queries.some((q) => q.queryKey[0] === "troupes" && q.queryKey[1] === "page")).toBe(false);
    expect(after.queries.find((q) => q.queryKey[0] === "play")?.state.data).toEqual({ blood: 5 });
    expect(after.queries.map((q) => q.queryKey[0])).toContain("me");
    delete answers["/api/characters/{character_id}/play"];
  });

  it("a refresh that doesn't all come leaves what an older build kept marked old (#1462)", async () => {
    const shelf = memoryShelf();
    await save(signedIn(), ME, shelf);
    setKeeping(ME, "on");
    setKeptFor(ME);
    shelf.items.set(recordKey(ME), { ...(shelf.items.get(recordKey(ME)) as Kept), build: "an older build" });
    const opening = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await restore(opening, shelf);
    answers["/api/characters"] = [rosa];
    failing.set("/api/characters/{character_id}/sheet", 500);
    await refresh(opening, ME, shelf);
    expect(shelf.items.get(recordKey(ME))).toMatchObject({ build: "an older build" });
    expect(keptOld()).toBe(true);
  });

  it("puts back what a build since #1443 kept, before formats were numbered (#1462)", async () => {
    const shelf = memoryShelf();
    await save(signedIn(), ME, shelf);
    setKeeping(ME, "on");
    setKeptFor(ME);
    shelf.items.set(recordKey(ME), { ...(shelf.items.get(recordKey(ME)) as Kept), format: undefined, build: "a build from 12 December" });
    const opening = new QueryClient();
    await restore(opening, shelf);
    expect(opening.getQueryData(["characters"])).toEqual([rosa]);
    expect(keptOld()).toBe(true);
  });

  it("has the screens ask afresh for what it puts back, however recently it was kept (#528)", async () => {
    const shelf = memoryShelf();
    const before = signedIn();
    before.setQueryData(["me"], { id: ME, preferences: { ratings: "pips" } });
    await save(before, ME, shelf);
    setKeeping(ME, "on");
    setKeptFor(ME);
    const opening = new QueryClient();
    await restore(opening, shelf);
    // Shown until the server answers, but never taken for its answer, though useMe waits a minute before asking again.
    expect(opening.getQueryData(["me"])).toEqual({ id: ME, preferences: { ratings: "pips" } });
    for (const key of [["me"], ["characters"]]) expect(opening.getQueryCache().find({ queryKey: key })!.isStaleByTime(60_000)).toBe(true);
  });

  it("takes restored answers off screen once someone else is signed in, or no one", async () => {
    const shelf = memoryShelf();
    const before = signedIn();
    before.setQueryData(["play", ROSA], { blood: 7 });
    await save(before, ME, shelf);
    setKeeping(ME, "on");
    setKeptFor(ME);
    const opening = new QueryClient();
    await restore(opening, shelf);
    dropRestored(opening, ME);
    expect(opening.getQueryData(["play", ROSA])).toBeDefined();
    dropRestored(opening, null);
    expect(opening.getQueryData(["play", ROSA])).toBeUndefined();
    // Still kept on the device, for when they sign in again.
    expect(shelf.items.has(recordKey(ME))).toBe(true);
  });
});

describe("the list of kept characters (#1462)", () => {
  const PROSE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const prose = { ...rosa, id: PROSE, name: "Prose", play_view: false } as CharacterListOut;

  function keeper() {
    const client = signedIn();
    client.setQueryData(["me"], { id: ME, display_name: "Mina" });
    client.setQueryData(["characters"], [rosa, prose, { ...rosa, id: BRAM, name: "Bram", player_id: OTHER }]);
    return client;
  }

  it("is kept beside the answers: who the person is, and each of their kept characters, its Play View, and when it was kept", async () => {
    const shelf = memoryShelf();
    const client = keeper();
    vi.setSystemTime(5000);
    client.setQueryData(["play", ROSA], { blood: 7 });
    vi.setSystemTime(9000);
    await save(client, ME, shelf);
    vi.useRealTimers();
    const index = shelf.items.get(indexKey(ME)) as KeptIndex;
    expect(index).toEqual({
      person: { id: ME, display_name: "Mina" },
      characters: [
        { id: ROSA, name: "Rosa", play_view: true, keptAt: 5000 },
        // Nothing of its own kept yet: as of the record.
        { id: PROSE, name: "Prose", play_view: false, keptAt: 9000 },
      ],
      savedAt: 9000,
    });
    // Its shape doesn't depend on the build: nothing in it says which.
    expect(JSON.stringify(index)).not.toContain(BUILD);
    expect(keptIndex()).toEqual(index);
  });

  it("goes back as the app opens even when the answers can't, for the person keeping theirs here alone", async () => {
    const shelf = memoryShelf();
    await save(keeper(), ME, shelf);
    const record = shelf.items.get(recordKey(ME)) as Kept;
    shelf.items.set(recordKey(ME), { ...record, format: OFFLINE_FORMAT + 1 });
    const opening = new QueryClient();
    // Not until their choice here is on.
    await forget(new QueryClient(), OTHER, memoryShelf());
    expect(await restore(opening, shelf)).toBeNull();
    expect(keptIndex()).toBeNull();
    setKeeping(ME, "on");
    setKeptFor(ME);
    expect(await restore(opening, shelf)).toBe(ME);
    expect(opening.getQueryData(["me"])).toBeUndefined();
    expect(keptIndex()?.person).toEqual({ id: ME, display_name: "Mina" });
    expect(keptIndex()?.characters.map((c) => c.name)).toEqual(["Rosa", "Prose"]);
    // Once someone else signs in, it's off screen.
    dropRestored(opening, OTHER);
    expect(keptIndex()).toBeNull();
  });

  it("is read only whole and the person's own", () => {
    const good: KeptIndex = { person: { id: ME, display_name: "Mina" }, characters: [{ id: ROSA, name: "Rosa", play_view: true, keptAt: 1 }], savedAt: 1 };
    expect(readIndex(good, ME)).toEqual(good);
    expect(readIndex(good, OTHER)).toBeNull();
    expect(readIndex(null, ME)).toBeNull();
    expect(readIndex({ person: { id: ME } }, ME)).toBeNull();
    expect(readIndex({ ...good, characters: [...good.characters, { id: BRAM }] }, ME)?.characters).toEqual(good.characters);
  });

  it("goes with Remove and with signing out", async () => {
    const shelf = memoryShelf();
    await save(keeper(), ME, shelf);
    await removeKept(ME, shelf);
    expect(shelf.items.has(indexKey(ME))).toBe(false);
    expect(keptIndex()).toBeNull();
    await save(keeper(), ME, shelf);
    expect(keptIndex()).not.toBeNull();
    await forget(keeper(), ME, shelf);
    expect(shelf.items.has(indexKey(ME))).toBe(false);
    expect(keptIndex()).toBeNull();
  });
});

describe("refreshing what's kept (#619)", () => {
  const TROUPE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const inTroupe = { ...rosa, home_troupe_id: TROUPE };
  afterEach(() => vi.useRealTimers());

  function online() {
    answers["/api/characters"] = [inTroupe];
    answers["/api/characters/{character_id}"] = { id: ROSA, splat: "vampire", home_troupe_id: TROUPE };
    answers["/api/troupes/{troupe_id}/posts"] = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["me"], { id: ME });
    return client;
  }

  it("keeps each character's catalogue under the key the sheet and Play View ask by (#644)", async () => {
    const shelf = memoryShelf();
    const client = online();
    await refresh(client, ME, shelf);
    expect(client.getQueryData(catalogueKey("vampire", TROUPE))).toBeDefined();
    const record = shelf.items.get(recordKey(ME)) as Kept;
    expect(record.queries.map((q) => q.queryKey)).toContainEqual(catalogueKey("vampire", TROUPE));
  });

  it("keeps no Play View for a character whose troupe doesn't use it, only its sheet (#673)", async () => {
    const shelf = memoryShelf();
    const client = online();
    answers["/api/characters"] = [{ ...inTroupe, play_view: false }];
    await refresh(client, ME, shelf);
    expect(client.getQueryCache().find({ queryKey: ["play", ROSA], exact: true })).toBeUndefined();
    expect(client.getQueryCache().find({ queryKey: ["play-reference", ROSA], exact: true })).toBeUndefined();
    const record = shelf.items.get(recordKey(ME)) as Kept;
    expect(record.queries.map((q) => q.queryKey[0])).toEqual(expect.arrayContaining(["character", "sheet"]));
    expect(record.queries.map((q) => q.queryKey[0])).not.toContain("play");
  });

  it("keeps the book's catalogue for a character with no troupe, under the book's key", async () => {
    const client = online();
    answers["/api/characters"] = [rosa];
    answers["/api/characters/{character_id}"] = { id: ROSA, splat: "vampire", home_troupe_id: null, building_troupe_id: null };
    await refresh(client, ME, memoryShelf());
    expect(client.getQueryCache().find({ queryKey: ["catalogue", "vampire", null], exact: true })?.state.data).toBeDefined();
  });

  it("moves the time Updated when everything came", async () => {
    const shelf = memoryShelf();
    vi.setSystemTime(1000);
    const kept = await refresh(online(), ME, shelf);
    expect(kept).toMatchObject({ refreshedAt: 1000, partial: null });
  });

  it("keeps the time it last all came, and says how many didn't, when a sheet fails", async () => {
    const shelf = memoryShelf();
    const client = online();
    vi.setSystemTime(1000);
    await refresh(client, ME, shelf);
    client.setQueryData(["sheet", ROSA], { traits: ["Brawl"] });
    await save(client, ME, shelf);
    failing.set("/api/characters/{character_id}/sheet", 500);
    vi.setSystemTime(2000);
    const kept = await refresh(client, ME, shelf);
    expect(kept).toMatchObject({ refreshedAt: 1000, partial: { failed: 1, triedAt: 2000 } });
    // What was kept for it before stays.
    const record = shelf.items.get(recordKey(ME)) as Kept;
    expect(record.queries.find((q) => q.queryKey[0] === "sheet")?.state.data).toEqual({ traits: ["Brawl"] });
  });

  it("is partial when a troupe's news fails too", async () => {
    const shelf = memoryShelf();
    failing.set("/api/troupes/{troupe_id}/posts?kind=news", 500);
    vi.setSystemTime(2000);
    const kept = await refresh(online(), ME, shelf);
    expect(kept).toMatchObject({ refreshedAt: null, partial: { failed: 1, triedAt: 2000 } });
  });

  it("counts a character's catalogue and troupe as not refreshed when the character itself fails", async () => {
    failing.set("/api/characters/{character_id}", 500);
    const kept = await refresh(online(), ME, memoryShelf());
    expect(kept?.partial?.failed).toBe(3);
  });

  it("takes the server's word that there's nothing there, such as a troupe's agencies when the player isn't a member, as refreshed, and keeps nothing for it", async () => {
    const shelf = memoryShelf();
    const client = online();
    vi.setSystemTime(1000);
    await refresh(client, ME, shelf);
    expect((shelf.items.get(recordKey(ME)) as Kept).queries.some((q) => q.queryKey[0] === "agencies")).toBe(true);
    failing.set("/api/troupes/{troupe_id}/agencies", 404);
    vi.setSystemTime(2000);
    const kept = await refresh(client, ME, shelf);
    expect(kept).toMatchObject({ refreshedAt: 2000, partial: null });
    expect((shelf.items.get(recordKey(ME)) as Kept).queries.some((q) => q.queryKey[0] === "agencies")).toBe(false);
    expect(client.getQueryData(["agencies", TROUPE])).toBeUndefined();
  });

  it("is still partial when the same answers a 500, or never answers", async () => {
    vi.setSystemTime(2000);
    failing.set("/api/troupes/{troupe_id}/agencies", 500);
    expect(await refresh(online(), ME, memoryShelf())).toMatchObject({ refreshedAt: null, partial: { failed: 1, triedAt: 2000 } });
    failing.set("/api/troupes/{troupe_id}/agencies", "no answer");
    expect(await refresh(online(), ME, memoryShelf())).toMatchObject({ refreshedAt: null, partial: { failed: 1, triedAt: 2000 } });
  });

  it("doesn't ask a building troupe for news, which has none for a player not yet in it", async () => {
    const BUILDING = "99999999-9999-4999-8999-999999999999";
    const client = online();
    answers["/api/characters"] = [{ ...rosa, home_troupe_id: null, building_troupe_id: BUILDING }];
    // Were it asked, it would be the server's 404.
    failing.set("/api/troupes/{troupe_id}/agencies", 404);
    vi.setSystemTime(2000);
    expect(await refresh(client, ME, memoryShelf())).toMatchObject({ refreshedAt: 2000, partial: null });
    expect(client.getQueryCache().find({ queryKey: ["posts-glance", BUILDING] })).toBeUndefined();
  });

  it("clears the partial once a later refresh all comes", async () => {
    const shelf = memoryShelf();
    const client = online();
    failing.set("/api/characters/{character_id}/sheet", 500);
    vi.setSystemTime(2000);
    await refresh(client, ME, shelf);
    // Written again as answers arrive, it still says so.
    expect(await save(client, ME, shelf)).toMatchObject({ partial: { failed: 1, triedAt: 2000 } });
    failing.clear();
    vi.setSystemTime(3000);
    const kept = await refresh(client, ME, shelf);
    expect(kept).toMatchObject({ refreshedAt: 3000, partial: null });
  });
});

describe("removing and signing out", () => {
  it("Remove takes the person's answers off the device and turns keeping off", async () => {
    const shelf = memoryShelf();
    await save(signedIn(), ME, shelf);
    setKeeping(ME, "on");
    await removeKept(ME, shelf);
    expect(shelf.items.has(recordKey(ME))).toBe(false);
    expect(keeping(ME)).toBe("off");
  });

  it("signing out clears the person's answers, the taps waiting and the app's memory, and leaves another person's", async () => {
    const shelf = memoryShelf();
    await save(signedIn(), ME, shelf);
    await save(signedIn(OTHER), OTHER, shelf);
    localStorage.setItem(`horatio.play.${ROSA}`, JSON.stringify([{ id: "tap" }]));
    const client = signedIn();
    client.setQueryData(["play", ROSA], { blood: 7 });
    await forget(client, ME, shelf);
    expect(shelf.items.has(recordKey(ME))).toBe(false);
    expect(shelf.items.has(recordKey(OTHER))).toBe(true);
    expect(tapsWaiting(ME)).toBe(0);
    expect(client.getQueryData(["play", ROSA])).toBeUndefined();
    expect(client.getQueryData(["me"])).toBeNull();
  });

  it("signing out clears the person's own taps, and leaves those someone else has waiting (#1782)", async () => {
    keepTaps(ROSA, ME, [{ id: "mine" }]);
    rememberTaps(ROSA, ME, "Rosa");
    keepTaps(ROSA, OTHER, [{ id: "theirs" }]);
    rememberTaps(ROSA, OTHER, "Rosa");
    await forget(signedIn(), ME, memoryShelf());
    expect(waitingTaps(ME)).toEqual([]);
    expect(waitingTaps(OTHER)).toEqual([{ characterId: ROSA, name: "Rosa", taps: [{ id: "theirs" }] }]);
    expect(Object.keys(localStorage).filter((key) => key.includes(ME) && key.startsWith("horatio.play."))).toEqual([]);
  });

  it("signing out leaves someone else's taps kept as they were before each person had their own (#1782)", async () => {
    localStorage.setItem(`horatio.play.${ROSA}`, JSON.stringify([{ id: "theirs" }]));
    localStorage.setItem(`horatio.play.taps.${ROSA}`, JSON.stringify({ who: OTHER, name: "Rosa" }));
    expect(waitingTaps(ME)).toEqual([]);
    await forget(signedIn(), ME, memoryShelf());
    expect(waitingTaps(OTHER)).toEqual([{ characterId: ROSA, name: "Rosa", taps: [{ id: "theirs" }] }]);
    await forget(signedIn(OTHER), OTHER, memoryShelf());
    expect(Object.keys(localStorage).filter((key) => key.startsWith("horatio.play."))).toEqual([]);
  });

  it("signing out clears the person's own notepads, and leaves one someone else hasn't saved yet (#1770)", async () => {
    keepNotepad(ROSA, ME, { text: "Mine", name: "Rosa" });
    keepNotepad(ROSA, OTHER, { text: "Someone else's", name: "Rosa" });
    await forget(signedIn(), ME, memoryShelf());
    expect(waitingNotepads()).toEqual([{ characterId: ROSA, who: OTHER, name: "Rosa", text: "Someone else's" }]);
  });

  /** A shelf whose reads wait until `go` is called: a write caught between reading what was kept and
   * writing it back. `reading` settles once one has started. */
  function slowShelf() {
    const shelf = memoryShelf();
    const waiting: (() => void)[] = [];
    let started = () => {};
    const reading = new Promise<void>((resolve) => (started = resolve));
    const get = shelf.get;
    shelf.get = async <T,>(key: string) => {
      started();
      await new Promise<void>((resolve) => waiting.push(resolve));
      return get<T>(key);
    };
    return { shelf, reading, go: () => waiting.splice(0).forEach((resolve) => resolve()) };
  }

  it("a save on its way when the person signs out writes nothing after it (#799)", async () => {
    const { shelf, reading, go } = slowShelf();
    const client = signedIn();
    client.setQueryData(["play", ROSA], { blood: 7 });
    const saving = save(client, ME, shelf);
    await reading;
    await forget(client, ME, shelf);
    go();
    expect(await saving).toBeNull();
    expect(shelf.items.has(recordKey(ME))).toBe(false);
  });

  it("a refresh on its way when the person signs out writes nothing after it (#799)", async () => {
    const { shelf, reading, go } = slowShelf();
    const client = signedIn();
    const refreshing = refresh(client, ME, shelf);
    await reading;
    await forget(client, ME, shelf);
    go();
    expect(await refreshing).toBeNull();
    expect(shelf.items.has(recordKey(ME))).toBe(false);
  });

  it("who they are, asked by a refresh before signing out and answered after it, doesn't sign them back in (#1489)", async () => {
    let answer = () => {};
    held.set("/api/auth/me", new Promise<void>((resolve) => (answer = resolve)));
    const shelf = memoryShelf();
    const client = signedIn();
    const refreshing = refresh(client, ME, shelf);
    await vi.waitFor(() => expect(client.isFetching({ queryKey: ["me"] })).toBe(1));
    await forget(client, ME, shelf);
    answer();
    await refreshing.catch(() => undefined);
    expect(client.getQueryData(["me"])).toBeNull();
    expect(client.getQueryState(["me"])?.fetchStatus).toBe("idle");
  });

  it("a troupe's scenes being saved when the person signs out are not written after it (#799)", async () => {
    const { shelf, reading, go } = slowShelf();
    const client = signedIn();
    client.setQueryData(["scenes", "troupe", false], [{ id: "scene" }]);
    const saving = saveScenes(client, ME, "troupe", shelf);
    await reading;
    await forget(client, ME, shelf);
    go();
    expect(await saving).toBeNull();
    expect(shelf.items.has(scenesKey(ME, "troupe"))).toBe(false);
  });

  it("a save on its way when keeping is turned off writes nothing after it", async () => {
    const { shelf, reading, go } = slowShelf();
    const saving = save(signedIn(), ME, shelf);
    await reading;
    await removeKept(ME, shelf);
    go();
    expect(await saving).toBeNull();
    expect(shelf.items.has(recordKey(ME))).toBe(false);
  });
});

describe("a troupe's kept scenes", () => {
  const TROUPE = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const SCENE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const NPC = "ffffffff-ffff-4fff-8fff-ffffffffffff";

  function running() {
    const client = signedIn();
    client.setQueryData(["troupe", TROUPE], { name: "Court of Ashes" });
    client.setQueryData(["scenes", TROUPE, false], [{ id: SCENE }]);
    client.setQueryData(["scene", SCENE], { id: SCENE, characters: [NPC, BRAM] });
    client.setQueryData(["play", NPC], { kind: "npc", blood: 5 });
    client.setQueryData(["play", BRAM], { kind: "pc", blood: 3 });
    client.setQueryData(["roster", TROUPE], [{ id: NPC }]);
    return client;
  }

  it("keeps the scenes, each card's Play View, PCs too, and nothing else of the troupe", async () => {
    const shelf = memoryShelf();
    const kept = await saveScenes(running(), ME, TROUPE, shelf, 1000);
    expect(kept).toMatchObject({ troupeName: "Court of Ashes", keptAt: 1000, sceneIds: [SCENE], cards: [NPC, BRAM], npcs: 1, pcs: 1 });
    const record = shelf.items.get(scenesKey(ME, TROUPE)) as KeptScenes;
    expect(record.queries.map((q) => q.queryKey[0]).sort()).toEqual(["play", "play", "scene", "scenes", "troupe"]);
    expect(keptTroupes(ME)).toEqual([TROUPE]);
    // Its cards' answers, when they change, are written again.
    expect(scenesTouched(["play", NPC])).toEqual([TROUPE]);
    expect(scenesTouched(["play", ROSA])).toEqual([]);
  });

  it("follows the line-up: a card taken off the scene goes from what's kept", async () => {
    const shelf = memoryShelf();
    const client = running();
    await saveScenes(client, ME, TROUPE, shelf);
    client.setQueryData(["scene", SCENE], { id: SCENE, characters: [NPC] });
    await saveScenes(client, ME, TROUPE, shelf);
    const record = shelf.items.get(scenesKey(ME, TROUPE)) as KeptScenes;
    expect(record.cards).toEqual([NPC]);
    expect(record.queries.some((q) => q.queryKey[1] === BRAM)).toBe(false);
  });

  it("goes back in the app as it opens, and goes with Remove, the device's setting, or signing out", async () => {
    const shelf = memoryShelf();
    await save(signedIn(), ME, shelf);
    await saveScenes(running(), ME, TROUPE, shelf);
    setKeeping(ME, "on");
    setKeptFor(ME);
    const opening = new QueryClient();
    await restore(opening, shelf);
    expect(opening.getQueryData(["play", NPC])).toEqual({ kind: "npc", blood: 5 });

    await removeScenes(ME, TROUPE, shelf);
    expect(shelf.items.has(scenesKey(ME, TROUPE))).toBe(false);
    expect(keptScenesSummary(TROUPE)).toBeNull();

    await saveScenes(running(), ME, TROUPE, shelf);
    await removeKept(ME, shelf);
    expect(shelf.items.has(scenesKey(ME, TROUPE))).toBe(false);
    expect(keptTroupes(ME)).toEqual([]);

    await saveScenes(running(), ME, TROUPE, shelf);
    await forget(signedIn(), ME, shelf);
    expect(shelf.items.has(scenesKey(ME, TROUPE))).toBe(false);
    expect(keptTroupes(ME)).toEqual([]);
  });

  it.each([403, 404])("goes once Update, or the app as it opens, hears it is no longer theirs: %s (#1737)", async (status) => {
    for (const ask of [checkScenes, (client: QueryClient, id: string, shelf: Shelf) => keepScenes(client, id, TROUPE, shelf).catch(() => undefined)]) {
      const shelf = memoryShelf();
      const client = running();
      await saveScenes(client, ME, TROUPE, shelf);
      failing.set("/api/troupes/{troupe_id}/scenes", status);
      failing.set("/api/troupes/{troupe_id}/scenes/kept", status);
      await ask(client, ME, shelf);
      expect(shelf.items.has(scenesKey(ME, TROUPE))).toBe(false);
      expect(keptTroupes(ME)).toEqual([]);
      expect(client.getQueryData(["play", NPC])).toBeUndefined();
    }
  });

  it.each([500, 503, 401, "no answer"] as const)("stays when neither can say: %s (#1737)", async (fault) => {
    const shelf = memoryShelf();
    const client = running();
    await saveScenes(client, ME, TROUPE, shelf);
    failing.set("/api/troupes/{troupe_id}/scenes", fault);
    failing.set("/api/troupes/{troupe_id}/scenes/kept", fault);
    await checkScenes(client, ME, shelf);
    await keepScenes(client, ME, TROUPE, shelf).catch(() => undefined);
    expect(shelf.items.has(scenesKey(ME, TROUPE))).toBe(true);
    expect(client.getQueryData(["play", NPC])).toBeDefined();
  });

  it("isn't put back by a write on its way as it is removed (#1737)", async () => {
    const shelf = memoryShelf();
    const client = running();
    await saveScenes(client, ME, TROUPE, shelf);
    const writing = saveScenes(client, ME, TROUPE, shelf);
    await removeScenes(ME, TROUPE, shelf);
    await writing;
    expect(shelf.items.has(scenesKey(ME, TROUPE))).toBe(false);
    expect(keptTroupes(ME)).toEqual([]);
  });

  it("is never opened for someone else signed in here, nor taken off the device by what they are refused (#1737)", async () => {
    const shelf = memoryShelf();
    await save(signedIn(), ME, shelf);
    await saveScenes(running(), ME, TROUPE, shelf);
    setKeeping(ME, "on");
    setKeptFor(ME);
    const opening = new QueryClient();
    await restore(opening, shelf);
    opening.setQueryData(["me"], { id: OTHER });
    dropRestored(opening, OTHER);
    expect(opening.getQueryData(["scene", SCENE])).toBeUndefined();
    expect(opening.getQueryData(["play", NPC])).toBeUndefined();
    await heardRefusal(opening, OTHER, ["play", ROSA], new ApiError(404, "No such character."), shelf);
    await heardRefusal(opening, OTHER, ["scene", SCENE], new ApiError(403, "Not staff."), shelf);
    await checkScenes(opening, OTHER, shelf);
    expect((shelf.items.get(recordKey(ME)) as Kept).characters.map((c) => c.id)).toEqual([ROSA]);
    expect(shelf.items.has(scenesKey(ME, TROUPE))).toBe(true);
  });
});
