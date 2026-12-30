import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { createMemoryRouter, Route, Routes } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api/client";
import type { CharacterOut, Me, PlayView, SceneOut, TroupeOut } from "./api/types";
import { ToastProvider } from "./components/Toast";
import { DEFAULT_PREFERENCES } from "./hooks";
import { WritePage } from "./pages/blog/WritePage";
import { CharacterPage } from "./pages/character/CharacterPage";
import { NpcBuilder } from "./pages/character/NpcBuilder";
import { PlayPage } from "./pages/play/PlayPage";
import { ScenePage } from "./pages/play/ScenePage";
import { loadQueue } from "./pages/play/tracker";

/**
 * Someone who loses access while a page is open stops seeing it (#1717): on the server's own
 * word that it is gone or no longer theirs, and never for a lost connection or a fault of the
 * server's, least of all in the Play View, which is used at a game with a poor signal.
 */

// jsdom can't type in the formatted editor.
vi.mock("./pages/character/RichEditor", () => ({ default: ({ label }: { label: string }) => <textarea aria-label={label} /> }));

const WRITER = "/api/blog/writer";
const PLAY = "/api/characters/{character_id}/play";
const REFERENCE = "/api/characters/{character_id}/play/reference";
const TAPS = "/api/characters/{character_id}/play/taps";
const SCENE = "/api/troupes/{troupe_id}/scenes/{scene_id}";
const BOONS = "/api/characters/{character_id}/play-boons";
const SHEET = "/api/characters/{character_id}/sheet";
const TALLY = "/api/characters/{character_id}/npc/tally";
const CHARACTER = "/api/characters/{character_id}";

const nils = { id: "nils", name: "Nils", kind: "npc", npc_kind: "vampire", npc_form: "sheet", splat: "vampire", status: "active", creation_complete: true, player_id: null, home_troupe_id: "leeds" } as unknown as CharacterOut;

const mara: PlayView = {
  character_id: "mara",
  character_name: "Mara",
  player_name: "Wren",
  kind: "pc",
  assigned_to_you: false,
  soothed: false,
  blood_name: "Blood",
  panels: { beast: true, frenzy: true, morality: true, generation: true, feed: true },
  splat: "vampire",
  tabs: ["sheet", "tracker", "pools", "status", "equipment", "boons"],
  clan: "Brujah",
  sect: "Camarilla",
  generation: 1,
  blood_per_turn: 1,
  herd: 2,
  blood: { value: 10, most: 10, start: 10 },
  retainers: [],
  summons: [],
  blood_usual: 10,
  half_blood: false,
  willpower: { value: 6, most: 6, start: 6 },
  health: {
  levels: [
      { name: "Healthy", boxes: 3 },
      { name: "Injured", boxes: 3 },
      { name: "Incapacitated", boxes: 3 },
  ],
  marks: [],
  stamina_focus: false,
  },
  morality: { name: "Humanity", value: 5, rating: 5 },
  beast: { value: 0, most: 5, start: 0 },
  derangements: { value: 0, most: 3, start: 0, least: 0, flaws: [], weakness: [], temporary: [] },
  expendables: [{ key: "trait:backgrounds/Herd/", name: "Herd", detail: "", group: "Backgrounds", uses: 2, left: 2, counter_id: null, owed: 0 }],
  equipment: [],
  stock_items: [],
  stock_members: [],
  equipped: [],
  influence: [],
  powers: [],
  forms: 1,
  game: null,
  log: [],
  effects: [],
  effects_made: [],
  conditions: [],
  charges: [],
  beast_from: [],
  flaws: { beast: [], hurts: [], healing: [], retests: [], reminders: [] },
};

const answers: Record<string, unknown> = {
  "/api/auth/me": { id: "u1", handle: "wren", display_name: "Wren", email: "", is_custodian: false, next_handle_change: null, two_step_needed: false, preferences: DEFAULT_PREFERENCES } as Me,
  [CHARACTER]: nils,
  [PLAY]: mara,
  [REFERENCE]: {
    frenzy: { parts: [{ label: "Mental", value: 3 }], beast: [], beast_least: [], switched_beast: [], switched: [], against: [], notes: [] },
    blood_per_turn: 1,
    ...Object.fromEntries(["pools", "maneuvers", "weaknesses", "feeding_notes", "other_powers", "rituals", "notes", "retainers", "identities", "backgrounds_changed", "bonds", "vinculum", "traits", "disciplines"].map((k) => [k, []])),
  },
  [SHEET]: { character_id: "nils", name: "Nils", kind: "npc", status: "active", home_troupe_id: "leeds", traits: [], troupes: [], problems: [], exceptions: [], limits: [], pending_approvals: [], pending_disciplines: [], primary_paths: [], weakness_details: [], xp: { earned: 0, spent: 0, available: 0 } },
  [TALLY]: { total: 42, broken: [] },
  [BOONS]: { approver: "staff", boonbreaker: false, can_report: false, characters: [], harpy: [], owed: null, owes: [], reports: [], see: "owes", troupe_id: "leeds", troupe_name: "Leeds" },
  "/api/troupes/{troupe_id}": { id: "leeds", name: "Leeds", my_role: "narrator" } as unknown as TroupeOut,
  "/api/troupes/{troupe_id}/characters": [],
  [SCENE]: {
    id: "crypt",
    name: "The crypt",
    characters: ["mara", "gargoyle"],
    stock: [{ character_id: "gargoyle", name: "The gargoyle", quick: false, count: 1, rating: 3 }],
    count: 2,
    can_change: true,
    mine: true,
    created_by_id: "u1",
    created_by_name: "Wren",
    created_at: "2026-12-28T12:00:00Z",
    last_used_at: "2026-12-28T12:00:00Z",
    fight: null,
    tags: [],
  } satisfies SceneOut,
  "/api/rules/{splat}": { categories: [], name: "Vampire", splat: "vampire", traits: [] },
  "/api/npc-kinds": [],
  [WRITER]: { can_write: true, troupes: [] },
  "/api/blog/articles/mine": [],
  "/api/blog/tags": [],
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
  const answer = (async (path: string) => {
    const fault = failing[path];
    if (fault === "no answer") throw new TypeError("Failed to fetch");
    const status = fault ?? (path in answers ? 200 : 404);
    return status === 200
      ? { data: structuredClone(answers[path]), response: new Response(null, { status }) }
      : { error: { detail: `The server said ${status}.` }, response: new Response(null, { status }) };
  }) as never;
  for (const method of ["GET", "PUT", "POST", "DELETE"] as const) vi.spyOn(api, method).mockImplementation(answer);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Open a page, and give what asks for everything on it again, as on coming back to the tab. */
function open(page: ReactElement, at = "/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  const router = createMemoryRouter([{ path: "*", element: <ToastProvider>{page}</ToastProvider> }], { initialEntries: [at] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return () =>
    act(async () => {
      await client.invalidateQueries();
      // TanStack Query tells the page in a timer of its own.
      await new Promise((shown) => setTimeout(shown, 0));
    });
}

const PASSING = [500, 503, "no answer"] as const;

describe("an NPC's quick build", () => {
  const opened = async () => {
    const refresh = open(<NpcBuilder character={nils} />);
    await screen.findByText("42 XP");
    return refresh;
  };

  it.each([403, 404])("goes once its sheet is no longer theirs: %s", async (status) => {
    const refresh = await opened();
    failing[SHEET] = status;
    await refresh();
    await waitFor(() => expect(screen.queryByText("42 XP")).toBeNull());
    expect(screen.getByText(`The server said ${status}.`)).toBeTruthy();
  });

  it.each(PASSING)("stays through a refresh that fails: %s", async (fault) => {
    const refresh = await opened();
    failing[SHEET] = fault;
    await refresh();
    expect(screen.getByText("42 XP")).toBeTruthy();
  });

  it("stays when only what it is worth is refused", async () => {
    const refresh = await opened();
    failing[TALLY] = 403;
    await refresh();
    expect(screen.getByRole("heading", { name: "Worth" })).toBeTruthy();
  });
});

describe("a character's page", () => {
  it("goes once the character is no longer theirs", async () => {
    const refresh = open(<Routes><Route path="/characters/:characterId/*" element={<CharacterPage />} /></Routes>, "/characters/nils");
    await screen.findByRole("heading", { name: /Nils/, level: 1 });
    failing[CHARACTER] = 403;
    await refresh();
    await waitFor(() => expect(screen.queryByRole("heading", { name: /Nils/ })).toBeNull());
    expect(screen.getByText("The server said 403.")).toBeTruthy();
  });
});

describe("the Play View", () => {
  const spend = () => screen.getByRole("button", { name: /spend.*blood|blood.*spend/i });
  const opened = async (tab = "tracker") => {
    const refresh = open(<Routes><Route path="/play/characters/:characterId" element={<PlayPage />} /></Routes>, `/play/characters/mara?tab=${tab}`);
    await screen.findByText("Mara");
    return refresh;
  };

  it.each([403, 404])("goes once the character is no longer theirs: %s", async (status) => {
    const refresh = await opened();
    failing[PLAY] = status;
    await refresh();
    await waitFor(() => expect(screen.queryByText("Mara")).toBeNull());
    expect(screen.getByText(`The server said ${status}.`)).toBeTruthy();
    // Nor does a fault that follows bring it back.
    failing[PLAY] = 500;
    await refresh();
    expect(screen.queryByText("Mara")).toBeNull();
  });

  it.each(PASSING)("stays, and takes taps, through a refresh that fails: %s", async (fault) => {
    const refresh = await opened();
    failing[PLAY] = fault;
    failing[TAPS] = fault;
    await refresh();
    expect(screen.getByText("Mara")).toBeTruthy();
    fireEvent.click(spend());
    await refresh();
    expect(loadQueue("mara", "u1")).toHaveLength(1);
    expect(screen.getByText("Mara")).toBeTruthy();
  });

  it("keeps taps waiting when the person has been signed out", async () => {
    const refresh = await opened();
    failing[PLAY] = 401;
    failing[TAPS] = 401;
    fireEvent.click(spend());
    await refresh();
    await waitFor(() => expect(screen.queryByText("Mara")).toBeNull());
    expect(loadQueue("mara", "u1")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("1 tap waiting");
  });

  it("says when taps are lost with the character", async () => {
    const refresh = await opened();
    failing[TAPS] = "no answer";
    fireEvent.click(spend());
    await refresh();
    failing[PLAY] = 403;
    failing[TAPS] = 403;
    act(() => void window.dispatchEvent(new Event("online")));
    await refresh();
    await waitFor(() => expect(screen.queryByText("Mara")).toBeNull());
    expect(await screen.findByText(/Some taps could not be saved: The server said 403\./)).toBeTruthy();
  });

  it("keeps its Tracker when only its reference is refused", async () => {
    const refresh = await opened();
    failing[REFERENCE] = 403;
    await refresh();
    expect(screen.getByText("Mara")).toBeTruthy();
    expect(spend()).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Sheet" }));
    expect(await screen.findByText("The server said 403.")).toBeTruthy();
    expect(screen.getByText("Mara")).toBeTruthy();
  });
});

describe("the Play View's Boons tab", () => {
  const opened = async () => {
    const refresh = open(<Routes><Route path="/play/characters/:characterId" element={<PlayPage />} /></Routes>, "/play/characters/mara?tab=boons");
    await screen.findByText("Mara owes no boons in the ledger.");
    return refresh;
  };

  it.each([403, 404])("goes once its boons are no longer theirs to see: %s", async (status) => {
    const refresh = await opened();
    failing[BOONS] = status;
    await refresh();
    await waitFor(() => expect(screen.queryByText("Mara owes no boons in the ledger.")).toBeNull());
    expect(screen.getByText(`The server said ${status}.`)).toBeTruthy();
  });

  it.each(PASSING)("stays through a refresh that fails: %s", async (fault) => {
    const refresh = await opened();
    failing[BOONS] = fault;
    await refresh();
    expect(screen.getByText("Mara owes no boons in the ledger.")).toBeTruthy();
  });
});

describe("a scene", () => {
  const opened = async () => {
    const refresh = open(<Routes><Route path="/play/troupes/:troupeId/scenes/:sceneId" element={<ScenePage />} /></Routes>, "/play/troupes/leeds/scenes/crypt");
    await screen.findByRole("article", { name: "Mara" });
    return refresh;
  };
  const spend = () => within(screen.getByRole("article", { name: "Mara" })).getByRole("button", { name: "Spend Blood" });
  const gone = async () => {
    await waitFor(() => expect(screen.queryByRole("heading", { name: "The crypt" })).toBeNull());
    expect(document.body.textContent).not.toMatch(/Mara|gargoyle/);
    expect(document.title).not.toContain("crypt");
  };

  it.each([403, 404])("goes, with who is in it, once it is no longer theirs: %s", async (status) => {
    const refresh = await opened();
    failing[SCENE] = status;
    await refresh();
    await gone();
    expect(screen.getByText(`The server said ${status}.`)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the troupe's scenes" })).toBeTruthy();
    // Nor does a fault that follows bring it back.
    failing[SCENE] = 500;
    await refresh();
    await gone();
  });

  it.each(PASSING)("stays, and takes taps, through a refresh that fails: %s", async (fault) => {
    const refresh = await opened();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const name = screen.getByLabelText("Name of the scene") as HTMLInputElement;
    fireEvent.change(name, { target: { value: "The deeper crypt" } });
    for (const path of [SCENE, PLAY, TAPS]) failing[path] = fault;
    await refresh();
    fireEvent.click(spend());
    await refresh();
    expect(loadQueue("mara", "u1")).toHaveLength(1);
    expect(screen.getByLabelText("Name of the scene")).toBe(name);
    expect(name.value).toBe("The deeper crypt");
  });

  it("says when taps are lost with it", async () => {
    const refresh = await opened();
    failing[TAPS] = "no answer";
    fireEvent.click(spend());
    await refresh();
    for (const path of [SCENE, PLAY, TAPS]) failing[path] = 403;
    await refresh();
    await gone();
    act(() => void window.dispatchEvent(new Event("online")));
    expect(await screen.findByText(/Some taps could not be saved: The server said 403\./)).toBeTruthy();
    await gone();
    expect(loadQueue("mara", "u1")).toHaveLength(0);
  });

  it("goes on saying that taps were lost just before it went", async () => {
    const refresh = await opened();
    failing[TAPS] = 403;
    fireEvent.click(spend());
    await screen.findByText(/Some taps could not be saved/);
    failing[SCENE] = 403;
    await refresh();
    await gone();
    expect(screen.getByText(/Some taps could not be saved: The server said 403\./)).toBeTruthy();
  });

  it("goes on trying to send taps that wait", async () => {
    const refresh = await opened();
    failing[TAPS] = "no answer";
    fireEvent.click(spend());
    await refresh();
    failing[SCENE] = 404;
    await refresh();
    await gone();
    expect(loadQueue("mara", "u1")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("1 tap waiting");
  });
});

describe("writing for the blog", () => {
  const page = (
    <Routes>
      <Route path="/blog/write" element={<WritePage />} />
      <Route path="/blog/write/:articleId" element={<WritePage />} />
    </Routes>
  );

  it("keeps an article being written once the person may no longer write", async () => {
    const refresh = open(page, "/blog/write/new");
    const title = (await screen.findByLabelText("Title")) as HTMLInputElement;
    fireEvent.change(title, { target: { value: "Running a first game" } });
    failing[WRITER] = 403;
    await refresh();
    expect(screen.getByLabelText("Title")).toBe(title);
    expect(title.value).toBe("Running a first game");
  });

  it("takes away the list of their articles", async () => {
    const refresh = open(page, "/blog/write");
    await screen.findByText("Your articles");
    failing["/api/blog/articles/mine"] = 403;
    await refresh();
    await waitFor(() => expect(screen.queryByText("Your articles")).toBeNull());
    expect(screen.getByText("The server said 403.")).toBeTruthy();
  });
});
