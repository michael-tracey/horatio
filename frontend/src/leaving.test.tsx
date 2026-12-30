import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { createMemoryRouter, Outlet } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api/client";
import type { BackstoryOut, ConversationOut, StatBlockSourceOut } from "./api/types";
import { LeaveGuard } from "./components/LeaveGuard";
import { ToastProvider } from "./components/Toast";
import { OfflineError } from "./offline/connection";
import { BackstoryEditor } from "./pages/character/BackstoryEditor";
import { DowntimeTab } from "./pages/character/DowntimeTab";
import { ConversationMessages } from "./pages/conversations/ConversationMessages";
import type { Block } from "./pages/statBlocks/blocks";
import { BlockCard } from "./pages/statBlocks/BlockCard";
import { StockNpcBuilder } from "./pages/troupe/StockNpcBuilder";

/*
 * Leaving a form that saves itself, by Back with the cursor still in the box (#1748): what was
 * typed last is saved before the page goes, or the page asks. The signal may be gone with
 * nothing having said so yet. The troupe's questions have their own (BackstoryWizard.test.tsx).
 */

// jsdom can't type in the formatted editor.
vi.mock("./pages/character/RichEditor", () => ({
  default: ({ initial, onChange, label }: { initial: string; onChange: (text: string) => void; label: string }) => (
    <textarea aria-label={label} defaultValue={initial} onChange={(e) => onChange(e.target.value)} />
  ),
}));

type Json = Record<string, unknown>;

const PRIOR = "Born in Hull.";
const WORDS = "Born in Hull, and drowned there.";

const downtime = {
  cycle_name: "Quiet month",
  status: "draft",
  closed: null,
  allowance: {},
  breakdown: [],
  adjustments: [],
  completion_xp: 0,
  feeding: null,
  closes_at: "2027-01-10T00:00:00Z",
  grace_ends_at: "2027-01-12T00:00:00Z",
  questions: [{ id: "q1", kind: "custom", prompt: "What do you do?", help_text: "", required: false, action_kind: null, max_answers: 1 }],
  answers: [{ question_id: "q1", slot: 1, body: PRIOR, structured: {} }],
};
const stock = {
  character_id: "n1",
  npc_kind: "thug",
  custom_kind: null,
  kind: { key: "thug", name: "Thug", group: "mortal", notes: [], powers: [], numina: [], pools: [], specializations: [], panels: {}, rating_min: 1, rating_max: 5, resource: { name: "Willpower" } },
  sect: null,
  item_members: {},
  numbers: { health: [{ name: "Health levels", now: 2, book: 2, own: null }], willpower: { now: 1, book: 1, own: null }, resource_name: "Willpower", resource_size: { now: 1, book: 1, own: null }, resource_per_turn: { now: 1, book: 1, own: null }, tracks: [], heals: "", resists: "", members: {} },
  rating: 2,
  count: 1,
  specializations: [],
  notes: PRIOR,
  stats: { rating: 2, pool: 4, attacks: 1, size: null, pools: [], built_in: [], skill_pools: [], powers: [], resource: { name: "Willpower" }, health: 2, willpower: 1 },
};
const block = { id: "n1", name: "Pier Rats", lines: [{ key: "kind", about: "What it is", label: "", text: "Thug", tracks: [], own: { label: "", text: "Thug", tracks: [] }, changed: null }], powers: [{ key: "p1", of: "Potence", name: "Prowess", summary: "Strong.", explained: false, note: PRIOR, since: false, replaced: "" }] } as unknown as Block;

type Form = {
  form: string;
  held?: Json;
  draw: () => ReactNode;
  field: string | RegExp;
  /** The words in what was sent. */
  words?: (body: Json) => unknown;
};

const FORMS: Form[] = [
  {
    form: "a backstory's draft",
    draw: () => <BackstoryEditor characterId="c1" backstory={{ text: PRIOR, version: 1, draft: null, edited_sets: [] } as unknown as BackstoryOut} onDone={() => {}} />,
    field: "Your backstory",
  },
  {
    form: "a downtime",
    held: { "/api/characters/{character_id}/downtime": downtime },
    draw: () => <DowntimeTab characterId="c1" npc />,
    field: "What do you do?",
    words: (body) => (body.answers as { body: string }[])[0]!.body,
  },
  {
    form: "a message in a conversation",
    held: {
      "/api/conversations/{conversation_id}/messages": {
        messages: [],
        earlier: false,
        draft: { text: PRIOR, character_id: "c1", files: [] },
        write_as: [{ id: "c1", name: "Tobias Wren" }],
        why_not: null,
        can_hide: false,
        pictures: false,
        most_pictures: 0,
        text_limit: 4000,
      },
    },
    draw: () => <ConversationMessages conversation={{ id: "x1" } as ConversationOut} />,
    field: "Message, as Tobias Wren",
  },
  {
    form: "a Stock NPC's notes",
    held: {
      "/api/characters/{character_id}": { id: "c1", name: "Pier Rats", status: "active", kind: "npc" },
      "/api/characters/{character_id}/npc/stock": stock,
      "/api/npc-kinds": [stock.kind],
      "/api/rules/{splat}": { traits: [], categories: [] },
    },
    draw: () => <StockNpcBuilder troupeId="t1" troupeName="Court of Lanterns" />,
    field: "Notes",
    words: (body) => body.notes,
  },
  {
    form: "a note on an NPC's power",
    draw: () => <BlockCard block={block} notes={false} place={{ troupeId: "t1", characterId: "n1", onSaved: (_: StatBlockSourceOut) => {} }} />,
    field: "Your note on Prowess",
  },
];

let signal: boolean;
let letGo: (() => void) | null;
let sent: Json[];
/** Whose each was sent as, and whether the server refuses it as no longer theirs to send. */
let as: unknown[];
let refused: boolean;

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

beforeEach(() => {
  signal = true;
  letGo = null;
  sent = [];
  as = [];
  refused = false;
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const settle = (ms = 30) => act(() => new Promise<void>((done) => setTimeout(done, ms)));

it("closing the backstory's editor with no signal asks too, and keeps the words", async () => {
  vi.spyOn(api, "PUT").mockImplementation((async () => {
    throw new OfflineError();
  }) as never);
  const onDone = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { networkMode: "always" } } })}>
      <BackstoryEditor characterId="c1" backstory={{ text: PRIOR, version: 1, draft: null, edited_sets: [] } as unknown as BackstoryOut} onDone={onDone} />
    </QueryClientProvider>,
  );
  const box = await screen.findByLabelText<HTMLTextAreaElement>("Your backstory");
  fireEvent.change(box, { target: { value: WORDS } });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  const question = await screen.findByRole("dialog", { name: "Leave this page?" });
  expect(onDone).not.toHaveBeenCalled();
  fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
  expect(box.value).toBe(WORDS);
});

describe.each(FORMS)("$form", ({ held = {}, draw, field, words = (body) => body.text }) => {
  async function typed() {
    const ok = (data: unknown) => ({ data: structuredClone(data), response: new Response(null, { status: 200 }) });
    vi.spyOn(api, "GET").mockImplementation((async (url: string) =>
      url in held ? ok(held[url]) : { error: { detail: "No such thing." }, response: new Response(null, { status: 404 }) }) as never);
    vi.spyOn(api, "PUT").mockImplementation((async (url: string, init: { body: Json; headers?: unknown }) => {
      sent.push(init.body);
      as.push(init.headers);
      if (refused) return { error: { detail: "Whoever made this isn't signed in here any more." }, response: new Response(null, { status: 401 }) };
      if (!signal) throw new OfflineError();
      await new Promise<void>((go) => (letGo = go));
      if (url.endsWith("/downtime/answers")) return ok({ ...downtime, answers: init.body.answers });
      return ok({ version: 1, draft: { text: init.body.text, based_on: 1, saved_at: "2027-01-01T00:00:00Z", behind: false }, text: init.body.text, files: [], character_id: "c1" });
    }) as never);
    const router = createMemoryRouter(
      [
        {
          element: (
            <ToastProvider>
              <Outlet />
              <LeaveGuard />
            </ToastProvider>
          ),
          children: [
            { path: "/before", element: <p>The page before</p> },
            { path: "/here", element: draw() },
          ],
        },
      ],
      { initialEntries: ["/before", "/here"] },
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { networkMode: "always" } } });
    client.setQueryData(["me"], { id: "u1" });
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const box = await waitFor(() => screen.getByLabelText<HTMLTextAreaElement>(field, { selector: "input, textarea" }), { timeout: 5000 });
    expect(box.value).toBe(PRIOR);
    fireEvent.change(box, { target: { value: WORDS } });
    return { client, box, back: async () => (await act(() => router.navigate(-1)), await settle()) };
  }
  const gone = () => screen.queryByText("The page before") !== null;
  const asking = () => screen.queryAllByRole("dialog").find((d) => within(d).queryByText("Leave this page?"));

  it("asks before leaving when it turns out it can't be saved, and keeps the words", async () => {
    const { box, back } = await typed();
    signal = false;
    await back();
    expect(gone()).toBe(false);
    expect(asking()).toBeDefined();
    await act(async () => void fireEvent.click(within(asking()!).getByRole("button", { name: "Cancel" })));
    expect(box.isConnected && box.value).toBe(WORDS);
  });

  it("is saved, once, before the page goes", async () => {
    const { back } = await typed();
    await back();
    expect(gone()).toBe(false);
    await act(async () => letGo!());
    await settle();
    expect(gone()).toBe(true);
    expect(asking()).toBeUndefined();
    expect(sent.map(words)).toEqual([WORDS]);
  });

  it("goes only as whoever opened the page, and stays on it when someone else has signed in since (#1791)", async () => {
    const { client, box, back } = await typed();
    refused = true;
    await act(async () => void client.setQueryData(["me"], { id: "u2" }));
    await back();
    expect(sent.map(words)).toEqual([WORDS]);
    expect(as).toEqual([{ "X-Horatio-For": "u1" }]);
    expect(gone()).toBe(false);
    expect(asking()).toBeDefined();
    expect(box.isConnected && box.value).toBe(WORDS);
    expect(screen.getAllByText(/isn't signed in here any more|Couldn't save/).length).toBeGreaterThan(0);
  });
});
