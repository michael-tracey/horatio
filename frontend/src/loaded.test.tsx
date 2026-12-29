import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api/client";
import type { BackstoryOut, CharacterOut, CharacterQuestsOut, ConversationMessagesOut, ConversationOut, Me, MyDowntime, MyNominationsOut, QuestOut, TroupeOut } from "./api/types";
import { routes } from "./App";
import { DEFAULT_PREFERENCES } from "./hooks";
import { useLoaded } from "./loaded";

/**
 * A page read again behind what someone is typing (#1689): a passing fault leaves it as it was,
 * and only an answer that it is gone, or no longer theirs, takes it off the screen.
 */

// jsdom can't type in the formatted editor.
vi.mock("./pages/character/RichEditor", () => ({
  default: ({ initial, label, onChange }: { initial: string; label: string; onChange: (text: string) => void }) => (
    <textarea aria-label={label} defaultValue={initial} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const KEPT = "Written over an hour, and not saved.";
const AT = "2026-12-28T12:00:00Z";

const TROUPE = "/api/troupes/{troupe_id}";
const CHARACTER = "/api/characters/{character_id}";
const BACKSTORY = "/api/characters/{character_id}/backstory";
const DOWNTIME = "/api/characters/{character_id}/downtime";
const NOMINATIONS = "/api/characters/{character_id}/downtime/nominations";
const ASKED = "/api/characters/{character_id}/quests";
const QUEST = "/api/quests/{quest_id}";
const CONVERSATION = "/api/conversations/{conversation_id}";
const MESSAGES = "/api/conversations/{conversation_id}/messages";

const me = { id: "u1", handle: "wren", display_name: "Wren", email: "", is_custodian: false, next_handle_change: null, two_step_needed: false, preferences: DEFAULT_PREFERENCES } as Me;

const answers: Record<string, unknown> = {
  "/api/auth/me": me,
  [CHARACTER]: { id: "mara", name: "Mara", kind: "pc", splat: "vampire", status: "active", creation_complete: true, player_id: "u1", home_troupe_id: "leeds", play_view: true } as unknown as CharacterOut,
  [TROUPE]: {
    id: "leeds",
    name: "Leeds",
    abbreviation: "Leeds",
    my_role: "lead_storyteller",
    my_characters: [],
    play_tabs_off: [],
    former_names: [],
    quests_enabled: true,
    feeding: "off",
  } as unknown as TroupeOut,
  "/api/troupes/{troupe_id}/staff": [],
  "/api/troupes/{troupe_id}/quest-characters": [],
  [BACKSTORY]: {
    approved: false,
    changed_since_approval: false,
    edited_sets: [],
    length: 0,
    mode: "free",
    read: true,
    required: false,
    review: false,
    state: "none",
    text: "Mara's story.",
    thread: [],
    version: 1,
    write: true,
    written: true,
  } as unknown as BackstoryOut,
  "/api/characters/{character_id}/backstory/standing": { read: true, write: true, state: "none", written: true },
  [DOWNTIME]: {
    allowance: { general: 1 },
    cycle_id: "dec",
    cycle_name: "December 2026",
    closes_at: "2099-01-01T00:00:00Z",
    grace_ends_at: "2099-01-02T00:00:00Z",
    completion_xp: 0,
    completion_xp_awarded: null,
    late: false,
    status: "draft",
    player_nominations: true,
    remembrances: false,
    question_keywords: {},
    questions: [{ id: "rumour", kind: "custom", answer_type: "long_text", prompt: "What has Mara heard?", help_text: "", options: [], required: false }],
    ...Object.fromEntries(["adjustments", "answers", "breakdown", "influence", "keywords", "learning", "letters", "quests", "recipes", "required_keywords", "targets", "upkeep"].map((k) => [k, []])),
    can_counter: false,
    short: {},
  } as unknown as MyDowntime,
  "/api/characters/{character_id}/projects": { projects: [] },
  [NOMINATIONS]: { choices: [], most: 500, nominations: [], submitted: false } satisfies MyNominationsOut,
  [ASKED]: { enabled: true, limit: 1, used: 0, cycle_name: "December 2026", refusal: null, requests: [], quests: [] } satisfies CharacterQuestsOut,
  "/api/characters/{character_id}/held-locations": { locations: [], qualities: [] },
  [QUEST]: {
    id: "q1",
    name: "The lost journal",
    objective: "",
    status: "active",
    category: "simple",
    difficulty: 1,
    offer: "troupe",
    can_send: true,
    guidance: { requirements: 1, scenarios: 1 },
    ...Object.fromEntries(["answers", "consequences", "deliveries", "finished_by", "log", "members", "read_by", "requirements", "run_party", "scenarios", "tags", "warnings"].map((k) => [k, []])),
  } as unknown as QuestOut,
  [CONVERSATION]: {
    id: "talk",
    title: "Mara and Nils",
    troupe_id: "leeds",
    troupe_name: "Leeds",
    asked_by: "Mara",
    asked_at: AT,
    made_at: AT,
    place: "horatio",
    state: "made",
    can_end: true,
    ...Object.fromEntries(["members", "problems", "prompts", "waiting_for"].map((k) => [k, []])),
  } as unknown as ConversationOut,
  [MESSAGES]: {
    can_hide: false,
    draft: null,
    earlier: false,
    messages: [],
    most_pictures: 0,
    pictures: false,
    text_limit: 4000,
    why_not: null,
    write_as: [{ id: "mara", name: "Mara" }],
  } as unknown as ConversationMessagesOut,
};

/** What the server says instead of its answer, by path: a status, or no answer at all. */
let failing: Record<string, number | "no answer">;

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
  failing = {};
  localStorage.clear();
  localStorage.setItem("horatio.backstory.view", "markdown");
  const refused = (status: number) => ({ error: { detail: `The server said ${status}.` }, response: new Response(null, { status }) });
  vi.spyOn(api, "GET").mockImplementation((async (path: string) => {
    const fault = failing[path];
    if (fault === "no answer") throw new TypeError("Failed to fetch");
    if (fault) return refused(fault);
    return path in answers ? { data: structuredClone(answers[path]), response: new Response(null, { status: 200 }) } : refused(404);
  }) as never);
  // Nothing here is saved: what is typed is only on the page.
  for (const method of ["PUT", "POST", "DELETE"] as const) vi.spyOn(api, method).mockImplementation((async () => refused(500)) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
/** Everything on the page asked for again, as on coming back to the tab, and what came of it shown. */
const refresh = (client: QueryClient, queryKey?: string[]) =>
  act(async () => {
    await client.invalidateQueries({ queryKey });
    // TanStack Query tells the page in a timer of its own.
    await new Promise((shown) => setTimeout(shown, 0));
  });

async function open(at: string) {
  const client = newClient();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [at] })} />
    </QueryClientProvider>,
  );
  return client;
}

type Form = { name: string; at: string; path: string; label: string; start?: string };
const FORMS: Form[] = [
  { name: "the troupe's page, with a form in one of its tabs", at: "/troupes/leeds/quests/q1", path: TROUPE, label: "Why it is closed", start: "Close quest" },
  { name: "a quest", at: "/troupes/leeds/quests/q1", path: QUEST, label: "Why it is closed", start: "Close quest" },
  { name: "asking for a quest", at: "/characters/mara/quests", path: ASKED, label: "What do you want to achieve?", start: "Ask for a quest" },
  { name: "a backstory", at: "/characters/mara/backstory", path: BACKSTORY, label: "Your backstory, in Markdown", start: "Edit the backstory" },
  { name: "a downtime", at: "/characters/mara/downtime", path: DOWNTIME, label: "What has Mara heard?" },
  { name: "a nomination, in a downtime read again", at: "/characters/mara/downtime", path: DOWNTIME, label: "New nomination" },
  { name: "a nomination", at: "/characters/mara/downtime", path: NOMINATIONS, label: "New nomination" },
  { name: "a message, in a conversation read again", at: "/conversations/talk", path: CONVERSATION, label: "Message, as Mara" },
  { name: "a message", at: "/conversations/talk", path: MESSAGES, label: "Message, as Mara" },
];

// The first page to open brings the app with it, slow on CI's runner.
describe.each(FORMS)("$name", { timeout: 15_000 }, ({ at, path, label, start }) => {
  const box = () => screen.queryByLabelText(label, { exact: false }) as HTMLTextAreaElement | null;

  async function writing() {
    const client = await open(at);
    if (start) fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${start}`) }, { timeout: 10_000 }));
    const found = (await screen.findByLabelText(label, { exact: false }, { timeout: 10_000 })) as HTMLTextAreaElement;
    fireEvent.change(found, { target: { value: KEPT } });
    return { client, found };
  }

  it.each([500, "no answer"] as const)("keeps what is typed through a refresh that fails: %s", async (fault) => {
    const { client, found } = await writing();
    failing[path] = fault;
    await refresh(client);
    expect(client.getQueryCache().getAll().some((q) => q.state.error)).toBe(true);
    expect(box()).toBe(found);
    expect(found.value).toBe(KEPT);
    delete failing[path];
    await refresh(client);
    expect(box()).toBe(found);
    expect(found.value).toBe(KEPT);
  });

  it("goes from the screen once it is no longer theirs", async () => {
    const { client } = await writing();
    failing[path] = 403;
    await refresh(client);
    await waitFor(() => expect(box()).toBeNull());
    expect(screen.getAllByText("The server said 403.").length).toBeGreaterThan(0);
  });
});

describe("useLoaded", () => {
  let fault: Error | null;
  let asked: number;

  function Page({ id }: { id: string }) {
    const [typed, setTyped] = useState("");
    const query = useQuery({
      queryKey: ["page", id],
      queryFn: async () => {
        asked += 1;
        if (fault) throw fault;
        return `Secret ${id}`;
      },
    });
    const loaded = useLoaded(query);
    if (loaded.instead) return loaded.instead;
    return (
      <label>
        {loaded.data}
        <input value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>
    );
  }

  function show() {
    const client = newClient();
    const page = (id: string) => (
      <QueryClientProvider client={client}>
        <Page id={id} />
      </QueryClientProvider>
    );
    const { rerender } = render(page("one"));
    return { client, turnTo: (id: string) => rerender(page(id)) };
  }

  beforeEach(() => {
    fault = null;
    asked = 0;
  });

  it("shows why a page never loaded, and asks again with Try again", async () => {
    fault = new ApiError(500, "The server is down.");
    show();
    await screen.findByText("The server is down.");
    fault = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Secret one");
    expect(asked).toBe(2);
  });

  it.each([401, 403, 404, 410])("takes the page away on a %i, until it loads again", async (status) => {
    const { client } = show();
    await screen.findByText("Secret one");
    fault = new ApiError(status, "Not yours.");
    await refresh(client);
    await screen.findByText("Not yours.");
    expect(screen.queryByText("Secret one")).toBeNull();
    // The server's own fault after that says nothing of whose it is.
    fault = new ApiError(500, "The server is down.");
    await refresh(client);
    expect(screen.queryByText("Secret one")).toBeNull();
    expect(screen.getByText("Not yours.")).toBeTruthy();
    fault = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Secret one");
  });

  it("doesn't take one page's loss for another's", async () => {
    const { client, turnTo } = show();
    await screen.findByText("Secret one");
    turnTo("two");
    await screen.findByText("Secret two");
    turnTo("one");
    fault = new ApiError(403, "Not yours.");
    await refresh(client, ["page", "one"]);
    await screen.findByText("Not yours.");
    fault = new ApiError(500, "The server is down.");
    turnTo("two");
    await screen.findByText("Secret two");
  });
});
