import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { AnsweredQuestionOut, BackstoryOut, CharacterOut, Me } from "../../api/types";
import { routes } from "../../App";
import { DEFAULT_PREFERENCES } from "../../hooks";
import { OfflineError } from "../../offline/connection";

/** Leaving the troupe's questions while still typing an answer (#1669): it is saved, once, or the player is told. */

type Path = Record<string, string>;
type Init = { params?: { path?: Path }; body?: unknown } | undefined;

/** Each character's answers as the server has them, by question. */
let answers: Record<string, Record<string, string>>;
/** Every answer sent: whose, to which question, and the words. */
let sent: string[][];
let built: string[];
/** Lets each save waiting on the server go, in the order they were sent, when holding. */
let waiting: (() => void)[] | null;
let failing: "offline" | "refused" | null;

const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
const none = (detail = "No such thing.") => ({ error: { detail }, response: new Response(null, { status: 422 }) });

const me: Me = {
  id: "u1",
  handle: "wren",
  display_name: "Wren",
  email: "",
  is_custodian: false,
  next_handle_change: null,
  two_step_needed: false,
  preferences: DEFAULT_PREFERENCES,
};
const character = (id: string, name: string) =>
  ({ id, name, kind: "pc", splat: "vampire", status: "active", creation_complete: true, player_id: "u1", play_view: true }) as CharacterOut;
const characters: Record<string, CharacterOut> = { mara: character("mara", "Mara"), nils: character("nils", "Nils") };
const story: BackstoryOut = {
  approved: false,
  changed_since_approval: false,
  edited_sets: [],
  length: 0,
  mode: "wizard",
  read: true,
  required: false,
  review: false,
  state: "none",
  text: "An old story.",
  thread: [],
  version: 1,
  write: true,
  written: true,
};
const question = (id: string, text: string, who: string): AnsweredQuestionOut => {
  const answer = answers[who]![id] ?? "";
  return { id, text, title: "", hint: "", kind: id === "life" ? "long" : "short", optional: false, options: [], archived: false, answer, answer_text: answer };
};

function answer(path: string, id: string) {
  switch (path) {
    case "/api/auth/me":
      return ok(me);
    case "/api/characters/{character_id}":
      return ok(characters[id]);
    case "/api/characters/{character_id}/backstory":
    case "/api/characters/{character_id}/backstory/standing":
      return ok(story);
    case "/api/characters/{character_id}/backstory/questions":
      return ok({ mode: "wizard", troupe_name: "York", sets: [{ id: "basics", name: "Basics", built: false, questions: [question("life", LIFE, id), question("sire", SIRE, id)] }] });
    default:
      return none();
  }
}

const LIFE = "What was your mortal life?";
const SIRE = "Who was your sire?";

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
  answers = { mara: {}, nils: {} };
  sent = [];
  built = [];
  waiting = null;
  failing = null;
  localStorage.clear();
  vi.spyOn(api, "GET").mockImplementation((async (path: string, init: Init) => answer(path, init?.params?.path?.character_id ?? "")) as never);
  vi.spyOn(api, "PUT").mockImplementation((async (path: string, init: Init) => {
    if (!path.includes("/backstory/answers/")) return none();
    const { character_id: who, question_id: id } = init!.params!.path as { character_id: string; question_id: string };
    const { answer: words } = init!.body as { answer: string };
    sent.push([who, id, words]);
    const fails = failing;
    if (waiting) await new Promise<void>((go) => waiting!.push(go));
    if (fails === "offline") throw new OfflineError();
    if (fails === "refused") return none("That question isn't asked of this character.");
    // As the server keeps it.
    answers[who]![id] = words.trim();
    return ok({ question_id: id, answer: words.trim() });
  }) as never);
  vi.spyOn(api, "POST").mockImplementation((async (path: string) => {
    if (!path.endsWith("/build")) return none();
    built.push(JSON.stringify(answers.mara));
    return ok(story);
  }) as never);
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const heading = (name: string) => screen.findByRole("heading", { level: 1, name: new RegExp(name) }, { timeout: 5000 });
const box = (label: string) => screen.getByLabelText(label) as HTMLTextAreaElement;
const type = (label: string, value: string) => fireEvent.change(box(label), { target: { value } });
const click = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const letGo = () => act(async () => waiting!.shift()!());
const asking = () =>
  screen
    .queryAllByText("Your changes here aren't saved. Leave anyway? They'll be lost.")
    .map((words) => words.closest("dialog"))
    .find((dialog) => dialog?.open);
/** Whether closing or reloading the tab would ask first. */
const closingAsks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

/** Mara's questions open, come to from Nils's backstory. */
async function answering(client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { networkMode: "always" } } })) {
  const router = createMemoryRouter(routes, { initialEntries: ["/characters/nils/backstory"] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const go = (to: string | number) => act(() => router.navigate(to as never));
  await heading("Nils");
  await screen.findByLabelText(LIFE, {}, { timeout: 5000 });
  await go("/characters/mara/backstory");
  await heading("Mara");
  await screen.findByLabelText(LIFE);
  return { go };
}

it("saves an answer as whoever opened the page, though someone else has signed in since (#1791)", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { networkMode: "always" } } });
  client.setQueryData(["me"], { id: "u1", preferences: DEFAULT_PREFERENCES });
  await answering(client);
  await act(async () => void client.setQueryData(["me"], { id: "u2", preferences: DEFAULT_PREFERENCES }));
  type(LIFE, "A weaver in Cork.");
  await pass(3000);
  expect(sent).toHaveLength(1);
  expect(vi.mocked(api.PUT).mock.lastCall![1]).toMatchObject({ headers: { "X-Horatio-For": "u1" } });
});

describe("leaving with the cursor still in the box", () => {
  it.each([
    ["Back", -1],
    ["another character", "/characters/nils/backstory"],
    ["another of the character's tabs", "/characters/mara/log"],
  ])("saves the answer to its own character and question, once, going to %s", async (_, to) => {
    const { go } = await answering();
    type(LIFE, "A weaver in Cork.");
    await go(to);
    await pass(10_000);
    expect(sent).toEqual([["mara", "life", "A weaver in Cork."]]);
    expect(answers.nils).toEqual({});
    // Come back to, it is there.
    await go("/characters/mara/backstory");
    await waitFor(() => expect(box(LIFE).value).toBe("A weaver in Cork."));
  });

  it("saves it once when leaving the box and the page both do", async () => {
    waiting = [];
    const { go } = await answering();
    type(LIFE, "A weaver in Cork.");
    fireEvent.blur(box(LIFE));
    await go(-1);
    // Until the server has it, the page stays.
    await heading("Mara");
    await letGo();
    await heading("Nils");
    expect(asking()).toBeUndefined();
    await pass(10_000);
    expect(sent).toEqual([["mara", "life", "A weaver in Cork."]]);
  });

  it("asks when saving is slow, and goes by itself once it is saved (#1740)", async () => {
    waiting = [];
    const { go } = await answering();
    type(LIFE, "A weaver in Cork.");
    await go(-1);
    await pass(2_000);
    expect(asking()).toBeUndefined();
    await pass(1_100);
    expect(asking()?.open).toBe(true);
    await letGo();
    await heading("Nils");
    expect(asking()).toBeUndefined();
    expect(sent).toEqual([["mara", "life", "A weaver in Cork."]]);
  });

  it("stays when Cancel is pressed while it is still being saved (#1740)", async () => {
    waiting = [];
    const { go } = await answering();
    type(LIFE, "A weaver in Cork.");
    await go(-1);
    await pass(3_100);
    await act(async () => void fireEvent.click(within(asking()!).getByRole("button", { name: "Cancel" })));
    await letGo();
    await pass(100);
    await heading("Mara");
    expect(answers.mara).toEqual({ life: "A weaver in Cork." });
  });

  it("asks before the tab closes until it is saved, and saves when the tab is put away or typing stops", async () => {
    await answering();
    expect(closingAsks()).toBe(false);
    type(LIFE, "A weaver");
    expect(closingAsks()).toBe(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(sent).toEqual([["mara", "life", "A weaver"]]);
    await pass(0);
    expect(closingAsks()).toBe(false);
    // The server trims what it keeps: a space at the end is saved all the same, and stays in the box.
    type(LIFE, "A weaver in ");
    await pass(2_100);
    expect(sent.at(-1)).toEqual(["mara", "life", "A weaver in "]);
    expect(closingAsks()).toBe(false);
    expect(box(LIFE).value).toBe("A weaver in ");
    expect(screen.getByText("All answers saved.")).toBeTruthy();
  });
});

describe("saves", () => {
  it("go one at a time, so an older one finishing late never replaces newer words", async () => {
    waiting = [];
    const { go } = await answering();
    type(LIFE, "A weaver");
    fireEvent.blur(box(LIFE));
    await pass(0);
    type(LIFE, "A weaver in Cork.");
    type(SIRE, "Lord Ashe");
    await go(-1);
    await pass(0);
    expect(sent).toEqual([["mara", "life", "A weaver"]]);
    await letGo();
    await pass(0);
    await letGo();
    await pass(0);
    await letGo();
    await pass(10_000);
    expect(sent).toHaveLength(3);
    expect(answers).toEqual({ mara: { life: "A weaver in Cork.", sire: "Lord Ashe" }, nils: {} });
  });

  it("go before a build started with the cursor still in the box, and nothing is built without them", async () => {
    await answering();
    failing = "refused";
    type(SIRE, "Lord Ashe");
    fireEvent.submit(box(SIRE).form!);
    await pass(100);
    expect(built).toEqual([]);
    expect(box(SIRE).value).toBe("Lord Ashe");
    failing = null;
    fireEvent.submit(box(SIRE).form!);
    await pass(100);
    expect(built).toEqual([JSON.stringify({ sire: "Lord Ashe" })]);
  });
});

describe("an answer that can't be saved", () => {
  it("asks before leaving with no signal, though nothing was tried yet", async () => {
    const { go } = await answering();
    failing = "offline";
    act(() => onlineManager.setOnline(false));
    type(LIFE, "A weaver in Cork.");
    await go(-1);
    expect(asking()!.open).toBe(true);
    expect(box(LIFE).value).toBe("A weaver in Cork.");
    await act(async () => void fireEvent.click(within(asking()!).getByRole("button", { name: "Cancel" })));
    // The signal back, it saves, and nothing asks.
    failing = null;
    act(() => onlineManager.setOnline(true));
    await pass(2_100);
    expect(answers.mara).toEqual({ life: "A weaver in Cork." });
    await go(-1);
    await heading("Nils");
  });

  it("asks before leaving when the signal is gone and nothing has said so yet, and keeps the words (#1740)", async () => {
    const { go } = await answering();
    failing = "offline";
    type(LIFE, "A weaver in Cork.");
    await go(-1);
    await pass(0);
    expect(asking()?.open).toBe(true);
    await act(async () => void fireEvent.click(within(asking()!).getByRole("button", { name: "Cancel" })));
    await heading("Mara");
    expect(box(LIFE).value).toBe("A weaver in Cork.");
    failing = null;
    await click("try again");
    await pass(0);
    expect(answers.mara).toEqual({ life: "A weaver in Cork." });
    await go(-1);
    await heading("Nils");
  });

  it("asks before going back to the backstory when it turns out it can't be saved (#1740)", async () => {
    await answering();
    failing = "offline";
    type(LIFE, "A weaver in Cork.");
    await click("Back to the backstory");
    await pass(0);
    expect(asking()?.open).toBe(true);
    expect(box(LIFE).value).toBe("A weaver in Cork.");
  });

  it("says so, keeps it, and asks before leaving, though the box is left again first", async () => {
    const { go } = await answering();
    failing = "refused";
    type(LIFE, "A weaver in Cork.");
    await pass(2_100);
    expect(screen.getByText("That question isn't asked of this character.")).toBeTruthy();
    const tries = sent.length;
    await pass(10_000);
    expect(sent).toHaveLength(tries);
    waiting = [];
    fireEvent.blur(box(LIFE));
    await go(-1);
    expect(asking()!.open).toBe(true);
    await heading("Mara");
    waiting.forEach((go) => go());
    waiting = null;
    await act(async () => void fireEvent.click(within(asking()!).getByRole("button", { name: "Leave" })));
    await heading("Nils");
    await pass(10_000);
    expect(new Set(sent.map(([who]) => who))).toEqual(new Set(["mara"]));
  });

  it("asks before going back to the backstory too", async () => {
    await answering();
    failing = "refused";
    type(LIFE, "A weaver in Cork.");
    await pass(2_100);
    await click("Back to the backstory");
    await act(async () => void fireEvent.click(within(asking()!).getByRole("button", { name: "Cancel" })));
    expect(box(LIFE).value).toBe("A weaver in Cork.");
    await click("Back to the backstory");
    await act(async () => void fireEvent.click(within(asking()!).getByRole("button", { name: "Leave" })));
    expect(await screen.findByText("An old story.")).toBeTruthy();
  });

  it("isn't lost to an answer saved after it", async () => {
    await answering();
    failing = "refused";
    type(LIFE, "A weaver in Cork.");
    fireEvent.blur(box(LIFE));
    await pass(0);
    failing = null;
    type(SIRE, "Lord Ashe");
    fireEvent.blur(box(SIRE));
    await pass(0);
    expect(closingAsks()).toBe(true);
    expect(screen.queryByText("All answers saved.")).toBeNull();
    await click("try again");
    await pass(0);
    expect(answers.mara).toEqual({ life: "A weaver in Cork.", sire: "Lord Ashe" });
    expect(closingAsks()).toBe(false);
  });
});
