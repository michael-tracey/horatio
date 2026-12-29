import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError } from "../../api/client";
import type { EncounterSheetOut, StatBlockSourceOut } from "../../api/types";
import { EncounterSheetPage } from "./EncounterSheetPage";
import { StatBlockButton } from "./NpcStatBlock";
import { EncounterSheetPrintPage, StatBlocksPrintPage } from "./StatBlocksPrintPage";

/** The encounter sheet read again behind what staff are typing (#1692): a passing fault leaves it, and an answer that it is gone, or no longer theirs, takes it away. */

const n = (now: number) => ({ now, book: now, own: null });
const rats = {
  character_id: "rats",
  name: "Pier Rats",
  npc_kind_name: "Vampire",
  quick: false,
  stock: {
    count: 2,
    notes: "",
    item_members: {},
    kind: { name: "Vampire" },
    specializations: [],
    stats: { rating: 4, pool: 8, attacks: 2, size: null, pools: [], built_in: [], skill_pools: [], powers: [] },
  },
  numbers: { health: [{ name: "Health levels", ...n(4) }], willpower: n(0), resource_name: "Blood", resource_size: n(10), resource_per_turn: n(1), tracks: [], heals: "", resists: "", members: { 2: "Nettle" } },
  items: [],
  sheet: null,
  celerity_rounds: 0,
  generation: null,
  powers: [],
  changes: [],
} as unknown as StatBlockSourceOut;
const sheet = {
  scene_id: "pier",
  scene_name: "Pier Nine",
  tactics: "",
  turns: [{ character_id: "rats", name: "Pier Rats", kind: "npc", stock: true, pools: [], modifiers: [], equipped: [], attributes: {}, focused: [], celerity_rounds: 0 }],
  blocks: [rats],
} as unknown as EncounterSheetOut;

let fault: Error | null;
let client: QueryClient;

beforeAll(() => {
  // jsdom has no dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

beforeEach(() => {
  fault = null;
  vi.spyOn(api, "GET").mockImplementation((async (path: string) => {
    const answer = path.endsWith("/encounter-sheet") ? sheet : path.endsWith("/stat-blocks") ? [rats] : undefined;
    if (answer && fault) throw fault;
    return answer ? { data: answer, response: new Response() } : new Promise(() => {});
  }) as unknown as typeof api.GET);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open(path: string) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const router = createMemoryRouter(
    [
      { path: "/sheet/:troupeId/:sceneId", element: <EncounterSheetPage /> },
      { path: "/npc", element: <StatBlockButton troupeId="leeds" characterId="rats" name="Pier Rats" /> },
      { path: "/print/sheet/:troupeId/:sceneId", element: <EncounterSheetPrintPage /> },
      { path: "/print/blocks/:troupeId", element: <StatBlocksPrintPage /> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const refresh = () => act(async () => void (await client.refetchQueries({ predicate: (q) => ["encounter-sheet", "stat-blocks"].includes(String(q.queryKey[0])) })));

/** Start on the second member's line. */
async function typeLine() {
  fireEvent.click(await screen.findByRole("button", { name: "Change Nettle for Pier Rats × 2" }));
  const form = screen.getByRole("form", { name: "Nettle for Pier Rats × 2" });
  fireEvent.change(within(form).getByLabelText("Words after the boxes"), { target: { value: "limps" } });
  return form;
}
const line = () => screen.queryByLabelText<HTMLTextAreaElement>("Words after the boxes")?.value;

it("keeps the tactics and a line being typed when a refresh fails, and takes the sheet away once it is no longer theirs", async () => {
  open("/sheet/leeds/pier");
  const form = await typeLine();
  // Its name is set with its numbers, in one place, so there is no heading to change here.
  expect(within(form).queryByLabelText("Heading")).toBeNull();
  const tactics = () => screen.queryByLabelText<HTMLTextAreaElement>("Tactics")?.value;
  fireEvent.change(screen.getByLabelText("Tactics"), { target: { value: "Rush the lamp." } });
  fault = new ApiError(500, "The server is down.");
  await refresh();
  expect([tactics(), line()]).toEqual(["Rush the lamp.", "limps"]);
  fault = new ApiError(403, "Not yours.");
  await refresh();
  expect([tactics(), line()]).toEqual([undefined, undefined]);
  expect(screen.getByText("Not yours.")).toBeTruthy();
});

it("keeps a line being typed on an NPC's own page when a refresh fails, and takes it away once it is no longer theirs", async () => {
  open("/npc");
  fireEvent.click(screen.getByRole("button", { name: "Copy stat block…" }));
  await typeLine();
  fault = new ApiError(500, "The server is down.");
  await refresh();
  expect(line()).toBe("limps");
  fault = new ApiError(404, "No such NPC in this troupe.");
  await refresh();
  expect(line()).toBeUndefined();
  expect(screen.getByText("No such NPC in this troupe.")).toBeTruthy();
});

it.each(["/sheet/leeds/pier", "/print/sheet/leeds/pier", "/print/blocks/leeds?characters=rats"])("asks again with Try again when %s never loaded, and stays through a refresh that fails", async (path) => {
  fault = new ApiError(500, "The server is down.");
  open(path);
  await screen.findByText("The server is down.");
  fault = null;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Nettle");
  fault = new ApiError(500, "The server is down.");
  await refresh();
  expect(screen.getByText("Nettle")).toBeTruthy();
});
