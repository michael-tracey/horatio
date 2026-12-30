import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api, unwrap } from "../api/client";
import type { CharacterListOut, Me } from "../api/types";
import { keptTroupes, recordKey, scenesKey, setKeeping, setKeptFor, tapsWaiting } from "./keep";
import { useKeptOnDevice, useSendWaiting } from "./Offline";
import { memoryShelf } from "./shelf";
import { indexKey, keptScenesSummary, restore, save, saveScenes, type Kept, type KeptIndex, type KeptScenes } from "./store";

/**
 * A copy kept on the device goes once the device has heard that it is no longer theirs
 * (#1737), whatever becomes of the signal after that; never for a fault of the server's or
 * no answer, as at a game with a poor signal. The taps that wait stay, for the Play View to
 * say what became of them.
 */

const { shelf } = vi.hoisted(() => {
  const items = new Map<string, unknown>();
  return {
    shelf: {
      items,
      get: async (key: string) => structuredClone(items.get(key)),
      put: async (key: string, value: unknown) => void items.set(key, structuredClone(value)),
      remove: async (key: string) => void items.delete(key),
    },
  };
});
vi.mock(import("./shelf"), async (original) => ({ ...(await original()), indexedShelf: shelf as unknown as ReturnType<typeof memoryShelf> }));

const ME = "11111111-1111-4111-8111-111111111111";
const ROSA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BRAM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TROUPE = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CRYPT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const ATTIC = "99999999-9999-4999-8999-999999999999";
const NPC = "ffffffff-ffff-4fff-8fff-ffffffffffff";

const ofMine = (id: string, name: string) => ({ id, name, player_id: ME, kind: "pc", status: "active", creation_complete: true, home_troupe_id: null, building_troupe_id: null, play_view: true }) as unknown as CharacterListOut;
const me = { id: ME, display_name: "Wren", two_step_needed: false } as Me;

const PLAY = "/api/characters/{character_id}/play";
const SCENE = "/api/troupes/{troupe_id}/scenes/{scene_id}";
const SCENES = "/api/troupes/{troupe_id}/scenes";

type Fault = number | "no answer" | "waiting";
/** What the server says instead of its answer, by path; "rest" is every other path. */
let failing: Record<string, Fault>;
let person: Me;
let characters: CharacterListOut[];

beforeEach(() => {
  failing = {};
  person = me;
  characters = [ofMine(ROSA, "Rosa"), ofMine(BRAM, "Bram")];
  shelf.items.clear();
  localStorage.clear();
  setKeeping(ME, "on");
  setKeptFor(ME);
  vi.spyOn(api, "GET").mockImplementation((async (path: string) => {
    const fault = failing[path] ?? (path === "/api/auth/me" ? undefined : failing.rest);
    if (fault === "waiting") return new Promise(() => {});
    if (fault === "no answer") throw new TypeError("Failed to fetch");
    if (fault) return { error: { detail: `The server said ${fault}.` }, response: new Response(null, { status: fault }) };
    const data = path === "/api/auth/me" ? person : path === "/api/characters" ? characters : path === SCENES ? [{ id: CRYPT }, { id: ATTIC }] : { answered: path };
    return { data, response: new Response(null, { status: 200 }) };
  }) as never);
});

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Shown({ what, path, params }: { what: string[]; path: string; params: Record<string, string> }) {
  const query = useQuery({ queryKey: what, queryFn: () => unwrap(api.GET(path as "/api/characters", { params: { path: params } } as never)) });
  return <p>{query.error ? query.error.message : query.isSuccess ? "Shown" : "Loading"}</p>;
}

function Device({ children }: { children: React.ReactNode }) {
  useKeptOnDevice();
  return children;
}

function Waiting(): React.ReactNode {
  return useSendWaiting();
}

/** Rosa and Bram kept, and the troupe's two scenes with an NPC and Bram on their cards. */
async function kept() {
  const client = new QueryClient();
  client.setQueryData(["me"], me);
  client.setQueryData(["characters"], [ofMine(ROSA, "Rosa"), ofMine(BRAM, "Bram")]);
  for (const id of [ROSA, BRAM]) for (const what of ["character", "sheet", "play", "play-reference", "play-boons"]) client.setQueryData([what, id], { of: id });
  await save(client, ME);
  client.setQueryData(["troupe", TROUPE], { name: "Court of Ashes" });
  client.setQueryData(["scenes", TROUPE, false], [{ id: CRYPT }, { id: ATTIC }]);
  client.setQueryData(["scene", CRYPT], { id: CRYPT, characters: [NPC, BRAM] });
  client.setQueryData(["scene", ATTIC], { id: ATTIC, characters: [BRAM] });
  client.setQueryData(["play", NPC], { kind: "npc" });
  await saveScenes(client, ME, TROUPE);
}

/** The app opened on this device, with what is kept, and a page asking for one thing kept. */
async function open(what: string[], path: string, params: Record<string, string>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await restore(client);
  client.setQueryData(["me"], person);
  const page = (
    <QueryClientProvider client={client}>
      <Device>
        <Shown what={what} path={path} params={params} />
      </Device>
    </QueryClientProvider>
  );
  const drawn = render(page);
  return { client, leave: () => drawn.rerender(<QueryClientProvider client={client}><Device>Elsewhere</Device></QueryClientProvider>) };
}
const openPlay = () => open(["play", ROSA], PLAY, { character_id: ROSA });
const openScene = () => open(["scene", CRYPT], SCENE, { troupe_id: TROUPE, scene_id: CRYPT });

/** What another opening of the app, with no signal, would have to show. */
async function openedLater() {
  const client = new QueryClient();
  await restore(client);
  return (what: string, id: string) => client.getQueryData([what, id]) !== undefined;
}
const record = () => shelf.items.get(recordKey(ME)) as Kept;
/** Long enough for anything written a second after an answer. */
const settled = () => act(() => new Promise((done) => setTimeout(done, 1200)));

describe("a kept character", () => {
  it.each([403, 404, 410])("goes once its Play View is refused, though the signal goes straight after: %s", async (status) => {
    await kept();
    localStorage.setItem(`horatio.play.${ROSA}`, JSON.stringify([{ id: "a tap" }]));
    failing = { [PLAY]: status, rest: "no answer" };
    await openPlay();
    await screen.findByText(`The server said ${status}.`);
    await waitFor(() => expect(record().characters.map((c) => c.name)).toEqual(["Bram"]));
    const has = await openedLater();
    for (const what of ["character", "sheet", "play", "play-reference", "play-boons"]) {
      expect(has(what, ROSA), what).toBe(false);
      expect(has(what, BRAM), what).toBe(true);
    }
    expect((shelf.items.get(indexKey(ME)) as KeptIndex).characters.map((c) => c.name)).toEqual(["Bram"]);
    const list = record().queries.find((q) => q.queryKey[0] === "characters")?.state.data as CharacterListOut[];
    expect(list.map((c) => c.name)).toEqual(["Bram"]);
    // Its taps wait on, for the Play View to say what became of them.
    expect(tapsWaiting(ME)).toBe(1);
    // Nor does anything written later bring it back.
    await settled();
    expect((await openedLater())("play", ROSA)).toBe(false);
  });

  it("goes at once when the list of their characters comes without it, whatever is refused after", async () => {
    await kept();
    characters = [ofMine(BRAM, "Bram")];
    failing = { rest: "waiting", "/api/characters": 0 };
    await open(["characters"], "/api/characters", {});
    // Sooner than an answer is otherwise written.
    await waitFor(() => expect(record().characters.map((c) => c.name)).toEqual(["Bram"]), { timeout: 700 });
    expect((await openedLater())("play", ROSA)).toBe(false);
    expect((await openedLater())("play", BRAM)).toBe(true);
  });

  it.each([500, 503, "no answer"] as const)("stays through a refresh that fails: %s", async (fault) => {
    await kept();
    failing = { rest: fault };
    await openPlay();
    await screen.findByText(fault === "no answer" ? "Failed to fetch" : `The server said ${fault}.`);
    await settled();
    const has = await openedLater();
    for (const what of ["character", "sheet", "play", "play-reference", "play-boons"]) expect(has(what, ROSA), what).toBe(true);
    expect(record().characters.map((c) => c.name)).toEqual(["Rosa", "Bram"]);
    expect((await openedLater())("scene", CRYPT)).toBe(true);
  });

  it("stays when their session has ended, for when they sign in again", async () => {
    await kept();
    failing = { rest: 401 };
    await openPlay();
    await screen.findByText("The server said 401.");
    await settled();
    expect((await openedLater())("play", ROSA)).toBe(true);
  });

  it("stays when everything is refused until they set up two-step sign-in", async () => {
    await kept();
    person = { ...me, two_step_needed: true };
    failing = { rest: 403 };
    await openPlay();
    await screen.findByText("The server said 403.");
    await settled();
    expect((await openedLater())("play", ROSA)).toBe(true);
    expect(keptTroupes(ME)).toEqual([TROUPE]);
  });

  it("goes when the taps waiting for it are refused, from whatever page they are sent, and the taps stay to be told of", async () => {
    await kept();
    localStorage.setItem(`horatio.play.${ROSA}`, JSON.stringify([{ id: "a tap" }]));
    vi.spyOn(api, "POST").mockImplementation((async () => ({ error: { detail: "No such character." }, response: new Response(null, { status: 404 }) })) as never);
    failing = { [PLAY]: 404, rest: "waiting" };
    const client = new QueryClient();
    await restore(client);
    client.setQueryData(["me"], me);
    function Page() {
      useSendWaiting();
      return null;
    }
    render(
      <QueryClientProvider client={client}>
        <Device>
          <Page />
        </Device>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(record().characters.map((c) => c.name)).toEqual(["Bram"]));
    expect(tapsWaiting(ME)).toBe(1);
  });

  it("is said to have its taps lost though its copy goes from the device while that is asked (#1747)", async () => {
    await kept();
    localStorage.setItem(`horatio.play.${ROSA}`, JSON.stringify([{ id: "a tap" }]));
    const no = { error: { detail: "No such character." }, response: new Response(null, { status: 404 }) };
    vi.spyOn(api, "POST").mockImplementation((async () => no) as never);
    let refuse = () => {};
    const asked = new Promise<void>((go) => (refuse = go));
    const answer = vi.mocked(api.GET).getMockImplementation()!;
    let asking = false;
    vi.mocked(api.GET).mockImplementation((async (path: string, init: never) => {
      if (path !== PLAY) return answer(path as never, init);
      asking = true;
      await asked;
      return no;
    }) as never);
    characters = [ofMine(BRAM, "Bram")];
    const client = new QueryClient();
    await restore(client);
    client.setQueryData(["me"], me);
    render(
      <QueryClientProvider client={client}>
        <Device>
          <Waiting />
        </Device>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(asking).toBe(true));
    act(() => client.setQueryData(["characters"], characters));
    await waitFor(() => expect(record().characters.map((c) => c.name)).toEqual(["Bram"]));
    refuse();
    expect(await screen.findByText(/You can no longer open Rosa's Play View/)).toBeTruthy();
    expect(tapsWaiting(ME)).toBe(1);
  });

  it("keeps the rest when only one part of it is refused", async () => {
    await kept();
    failing = { "/api/characters/{character_id}/play-boons": 403, rest: "no answer" };
    await open(["play-boons", ROSA], "/api/characters/{character_id}/play-boons", { character_id: ROSA });
    await screen.findByText("The server said 403.");
    await settled();
    const has = await openedLater();
    expect(has("play-boons", ROSA)).toBe(false);
    expect(has("play", ROSA)).toBe(true);
  });

  it("doesn't come back on the same visit, once its page is left", async () => {
    await kept();
    failing = { [PLAY]: 404, rest: "no answer" };
    const { client, leave } = await openPlay();
    await screen.findByText("The server said 404.");
    leave();
    await waitFor(() => expect(client.getQueryData(["play", ROSA])).toBeUndefined());
    expect(client.getQueryData(["sheet", ROSA])).toBeUndefined();
    expect(client.getQueryData(["play", BRAM])).toBeDefined();
  });
});

describe("a troupe's kept scenes", () => {
  it("go once one is refused as no longer staff's to open", async () => {
    await kept();
    failing = { [SCENE]: 403, rest: "no answer" };
    const { client, leave } = await openScene();
    await screen.findByText("The server said 403.");
    await waitFor(() => expect(shelf.items.has(scenesKey(ME, TROUPE))).toBe(false));
    expect(keptTroupes(ME)).toEqual([]);
    expect(keptScenesSummary(TROUPE)).toBeNull();
    leave();
    await waitFor(() => expect(client.getQueryData(["scene", CRYPT])).toBeUndefined());
    expect(client.getQueryData(["play", NPC])).toBeUndefined();
    // Their own character on a card is still theirs.
    expect(client.getQueryData(["play", BRAM])).toBeDefined();
    await settled();
    const has = await openedLater();
    expect(has("scene", CRYPT) || has("scene", ATTIC) || has("play", NPC)).toBe(false);
    expect(has("play", BRAM)).toBe(true);
  });

  it("lose the one that is gone, and keep the others", async () => {
    await kept();
    failing = { [SCENE]: 404, rest: "no answer" };
    await openScene();
    await screen.findByText("The server said 404.");
    await waitFor(() => expect((shelf.items.get(scenesKey(ME, TROUPE)) as KeptScenes).sceneIds).toEqual([ATTIC]));
    await settled();
    const has = await openedLater();
    expect([has("scene", CRYPT), has("play", NPC), has("scene", ATTIC)]).toEqual([false, false, true]);
  });

  it("go when a gone scene turns out to be the whole troupe's", async () => {
    await kept();
    failing = { [SCENE]: 404, [SCENES]: 404, rest: "no answer" };
    await openScene();
    await waitFor(() => expect(shelf.items.has(scenesKey(ME, TROUPE))).toBe(false));
  });

  it("lose a card's Play View that is refused", async () => {
    await kept();
    failing = { [PLAY]: 404, rest: "no answer" };
    await open(["play", NPC], PLAY, { character_id: NPC });
    await waitFor(() => expect((shelf.items.get(scenesKey(ME, TROUPE)) as KeptScenes).npcs).toBe(0));
    const has = await openedLater();
    expect([has("play", NPC), has("scene", CRYPT)]).toEqual([false, true]);
  });

  it.each([500, 503, "no answer"] as const)("stay through a fault: %s", async (fault) => {
    await kept();
    failing = { rest: fault };
    await openScene();
    await screen.findByText(fault === "no answer" ? "Failed to fetch" : `The server said ${fault}.`);
    await settled();
    const has = await openedLater();
    expect([has("scene", CRYPT), has("scene", ATTIC), has("play", NPC)]).toEqual([true, true, true]);
  });
});
