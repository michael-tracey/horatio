import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api/client";
import type { BackstoryOut, CharacterOut, Me, PlayerOut, QuestOut, TroupeOut } from "./api/types";
import { routes } from "./App";
import { DEFAULT_PREFERENCES } from "./hooks";
import { OfflineError } from "./offline/connection";

/**
 * Going straight from one character, player or troupe to another, both loaded already
 * (#1666): nothing typed or opened for the first shows on the second, or is saved to it.
 */

type Path = Record<string, string>;
type Init = { params?: { path?: Path }; body?: unknown } | undefined;
type Sent = { method: string; path: string; ids: Path; body: unknown };

let me: Me;
let backstories: Record<string, BackstoryOut>;
let asked: { path: string; ids: Path }[];
let sent: Sent[];
/** Holds the answers to PUTs until let go, when set. */
let held: Promise<void> | null;
/** Whether the server refuses drafts. */
let refusing: boolean;

const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
const none = () => ({ error: { detail: "No such thing." }, response: new Response(null, { status: 404 }) });

const character = (id: string, name: string) =>
  ({ id, name, kind: "pc", splat: "vampire", status: "active", creation_complete: true, player_id: "u1", play_view: true, assamite_name: "Banu Haqim" }) as CharacterOut;
const characters: Record<string, CharacterOut> = { mara: character("mara", "Mara"), nils: character("nils", "Nils") };
const story = (over: Partial<BackstoryOut> = {}): BackstoryOut => ({
  approved: false,
  changed_since_approval: false,
  edited_sets: [],
  length: 0,
  mode: "free",
  read: true,
  required: false,
  review: false,
  state: "none",
  text: "",
  thread: [],
  version: 1,
  write: true,
  written: true,
  ...over,
});
const troupe = (id: string, name: string) =>
  ({ id, name, abbreviation: name, my_role: "lead_storyteller", my_characters: [], play_tabs_off: [], former_names: [], quests_enabled: true, feeding: "off" }) as unknown as TroupeOut;
const player = (id: string, name: string) =>
  ({ id, handle: id, display_name: name, characters: [], deleted_characters: [], links: [], member_since: "2026-01-01T00:00:00Z" }) as unknown as PlayerOut;
const quest = (id: string, name: string) =>
  ({
    id,
    name,
    objective: "",
    status: "active",
    category: "simple",
    difficulty: 1,
    offer: "troupe",
    can_send: true,
    guidance: { requirements: 1, scenarios: 1 },
    ...Object.fromEntries(["answers", "consequences", "deliveries", "finished_by", "log", "members", "read_by", "requirements", "run_party", "scenarios", "tags", "warnings"].map((k) => [k, []])),
  }) as unknown as QuestOut;

function answer(path: string, ids: Path) {
  const id = ids.character_id ?? "";
  switch (path) {
    case "/api/auth/me":
      return ok(me);
    case "/api/characters/{character_id}":
      return ok(characters[id]);
    case "/api/characters/{character_id}/backstory":
    case "/api/characters/{character_id}/backstory/standing":
      return ok(backstories[id]);
    case "/api/troupes/{troupe_id}":
      return ok(troupe(ids.troupe_id!, ids.troupe_id === "leeds" ? "Leeds" : "York"));
    case "/api/troupes/{troupe_id}/quest-characters":
    case "/api/troupes/{troupe_id}/staff":
      return ok([]);
    case "/api/quests/{quest_id}":
      return ok(quest(ids.quest_id!, ids.quest_id === "q1" ? "The lost journal" : "The cellar key"));
    case "/api/players/{user_id}":
      return ok(player(ids.user_id!, ids.user_id === "agnes" ? "Agnes" : "Bram"));
    default:
      return none();
  }
}

beforeAll(() => {
  // jsdom has no modal dialogs, and no media queries.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  me = { id: "u1", handle: "wren", display_name: "Wren", email: "", is_custodian: false, next_handle_change: null, two_step_needed: false, preferences: DEFAULT_PREFERENCES };
  backstories = { mara: story({ text: "Mara's story." }), nils: story({ text: "Nils's story." }) };
  asked = [];
  sent = [];
  held = null;
  refusing = false;
  localStorage.clear();
  // The Markdown view: jsdom can't type in the formatted editor.
  localStorage.setItem("horatio.backstory.view", "markdown");
  vi.spyOn(api, "GET").mockImplementation((async (path: string, init: Init) => {
    const ids = init?.params?.path ?? {};
    asked.push({ path, ids });
    return answer(path, ids);
  }) as never);
  const change = (method: string) =>
    (async (path: string, init: Init) => {
      const ids = init?.params?.path ?? {};
      sent.push({ method, path, ids, body: init?.body });
      if (path.endsWith("/play/taps")) throw new OfflineError();
      if (path.endsWith("/password-reset")) return ok({ url: `https://horatio.test/reset/${ids.user_id}`, expires_at: "2026-12-27T00:00:00Z", emailed_to: null, email_error: null });
      if (path.endsWith("/backstory/draft")) {
        if (held) await held;
        if (refusing) return none();
        const { text, based_on } = init!.body as { text: string; based_on: number };
        const draft = { text, based_on, behind: false, saved_at: "2026-12-26T00:00:00Z" } as unknown as BackstoryOut["draft"];
        backstories[ids.character_id!] = { ...backstories[ids.character_id!]!, draft };
        return ok({ version: 1, draft });
      }
      return none();
    }) as never;
  vi.spyOn(api, "PUT").mockImplementation(change("PUT"));
  vi.spyOn(api, "POST").mockImplementation(change("POST"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Horatio itself, at `first`; `go` moves within it, as a link or Back does. */
async function open(first: string) {
  const router = createMemoryRouter(routes, { initialEntries: [first] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { networkMode: "always" } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { go: (to: string | number) => act(() => router.navigate(to as never)) };
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const heading = (name: string) => screen.findByRole("heading", { level: 1, name: new RegExp(name) }, { timeout: 5000 });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const box = (label: string) => screen.getByLabelText(label) as HTMLTextAreaElement;
const type = (label: string, value: string) => fireEvent.change(box(label), { target: { value } });
const EDITOR = "Your backstory, in Markdown";
const drafts = () => sent.filter((s) => s.path.endsWith("/backstory/draft")).map((s) => [s.ids.character_id, (s.body as { text: string }).text]);

describe("from one character to another", () => {
  /** Mara's editor open, with Nils's backstory looked at first, so that it is loaded. */
  async function writing() {
    const app = await open("/characters/nils/backstory");
    await screen.findByText("Nils's story.", {}, { timeout: 5000 });
    await app.go("/characters/mara/backstory");
    await screen.findByText("Mara's story.");
    click("Edit the backstory");
    return app;
  }

  it("saves backstory text typed just before leaving to the character it was typed for, once", async () => {
    const app = await writing();
    type(EDITOR, "Mara fled to Cork.");
    await app.go(-1);
    await heading("Nils");
    expect(screen.getByText("Nils's story.")).toBeTruthy();
    expect(screen.queryByLabelText(EDITOR)).toBeNull();
    await pass(10_000);
    expect(drafts()).toEqual([["mara", "Mara fled to Cork."]]);
    expect(backstories.nils!.draft).toBeUndefined();

    // Back with Mara, it opens where it was left.
    await app.go("/characters/mara/backstory");
    await waitFor(() => expect(box(EDITOR).value).toBe("Mara fled to Cork."));
  });

  it("loses nothing typed while a save was on its way", async () => {
    let letGo = () => {};
    held = new Promise((done) => (letGo = done));
    const app = await writing();
    type(EDITOR, "Mara fled");
    await pass(2_100);
    expect(drafts()).toEqual([["mara", "Mara fled"]]);
    type(EDITOR, "Mara fled to Cork.");
    // The page waits for them to be saved (#1748).
    await app.go("/characters/nils/backstory");
    await heading("Mara");
    letGo();
    await heading("Nils");
    await pass(10_000);
    expect(drafts()).toEqual([
      ["mara", "Mara fled"],
      ["mara", "Mara fled to Cork."],
    ]);
    // The answers were Mara's: nothing of them shows as Nils's draft.
    expect(screen.getByText("Nils's story.")).toBeTruthy();
    expect(screen.queryByText("Draft, not yet submitted")).toBeNull();
    expect(screen.queryByLabelText(EDITOR)).toBeNull();
  });

  it("still asks first when the text couldn't be saved", async () => {
    refusing = true;
    const app = await writing();
    type(EDITOR, "Mara fled to Cork.");
    await pass(2_100);
    await app.go("/characters/nils/backstory");
    const question = screen.getByText("Your changes here aren't saved. Leave anyway? They'll be lost.").closest("dialog")!;
    await heading("Mara");
    expect(box(EDITOR).value).toBe("Mara fled to Cork.");
    await act(async () => fireEvent.click(within(question).getByRole("button", { name: "Leave" })));
    await heading("Nils");
    await pass(10_000);
    expect(new Set(drafts().map(([id]) => id))).toEqual(new Set(["mara"]));
  });

  it("empties staff's half-written feedback", async () => {
    backstories = { mara: story({ text: "Mara's story.", write: false, review: true }), nils: story({ text: "Nils's story.", write: false, review: true }) };
    const app = await open("/characters/nils/backstory");
    await screen.findByText("Nils's story.", {}, { timeout: 5000 });
    await app.go("/characters/mara/backstory");
    await screen.findByText("Mara's story.");
    type("Feedback for the player", "Say more of her sire.");
    await app.go("/characters/nils/backstory");
    await heading("Nils");
    expect(box("Feedback for the player").value).toBe("");
  });

  it("keeps the page between one character's tabs, asking for nothing about it again", async () => {
    const app = await writing();
    const page = await heading("Mara");
    const about = () => asked.filter((a) => a.ids.character_id === "mara" && /\{character_id\}(\/backstory\/standing)?$/.test(a.path)).length;
    const before = about();
    await app.go("/characters/mara/log");
    await app.go("/characters/mara/backstory");
    await screen.findByText("Mara's story.");
    expect(await heading("Mara")).toBe(page);
    expect(about()).toBe(before);
  });

  it("never sends one character's Play View taps to another, or loses either's", async () => {
    const queue = (id: string) => JSON.parse(localStorage.getItem(`horatio.play.${id}`) ?? "[]").map((t: { id: string }) => t.id);
    const tap = (id: string) => JSON.stringify([{ id, kind: "change", tracker: "blood", amount: -1, at: "2026-12-26T00:00:00Z" }]);
    localStorage.setItem("horatio.play.mara", tap("mara-tap"));
    localStorage.setItem("horatio.play.nils", tap("nils-tap"));
    const app = await open("/play/characters/nils");
    await waitFor(() => expect(sent.length).toBeGreaterThan(0), { timeout: 5000 });
    await app.go("/play/characters/mara");
    await pass(11_000);
    const taps = sent.flatMap((s) => (s.body as { taps: { id: string }[] }).taps.map((t) => `${s.ids.character_id}: ${t.id}`));
    expect(new Set(taps)).toEqual(new Set(["nils: nils-tap", "mara: mara-tap"]));
    expect(queue("mara")).toEqual(["mara-tap"]);
    expect(queue("nils")).toEqual(["nils-tap"]);
  });
});

describe("from one of anything else to another", () => {
  it("never shows one player's reset link on another's page", async () => {
    me = { ...me, is_custodian: true };
    const app = await open("/players/bram");
    await heading("Bram");
    await app.go("/players/agnes");
    await heading("Agnes");
    click("Make a reset link");
    expect(((await screen.findByLabelText("Reset link")) as HTMLInputElement).value).toContain("agnes");
    await app.go("/players/bram");
    await heading("Bram");
    expect(screen.queryByLabelText("Reset link")).toBeNull();
  });

  // Building a quest is the slowest page here: 4.3 of the usual 5 seconds on CI's runner.
  it("empties a form half filled in for another troupe", { timeout: 15_000 }, async () => {
    const app = await open("/troupes/york/quests/new");
    await screen.findByRole("form", { name: "Build a quest" }, { timeout: 5000 });
    await app.go("/troupes/leeds/quests/new");
    const form = () => within(screen.getByRole("form", { name: "Build a quest" }));
    const objective = () => form().getByLabelText("Objective") as HTMLTextAreaElement;
    await waitFor(() => objective());
    fireEvent.change(objective(), { target: { value: "Find the journal" } });
    await app.go("/troupes/york/quests/new");
    await waitFor(() => expect(objective().value).toBe(""));
  });

  it("empties why a quest is closed, for another quest", async () => {
    const app = await open("/troupes/leeds/quests/q2");
    await screen.findByText("The cellar key", {}, { timeout: 5000 });
    await app.go("/troupes/leeds/quests/q1");
    await screen.findByText("The lost journal");
    click("Close quest");
    type("Why it is closed", "Found already");
    await app.go("/troupes/leeds/quests/q2");
    await screen.findByText("The cellar key");
    expect(screen.queryByLabelText("Why it is closed")).toBeNull();
  });
});
