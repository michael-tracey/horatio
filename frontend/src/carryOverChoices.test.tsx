import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api/client";
import type { CheckInCharacter, CheckInOffer, EquipmentItemOut, Me } from "./api/types";
import { routes } from "./App";
import { DEFAULT_PREFERENCES } from "./hooks";

/**
 * Going straight from one door's code to another, or from one set of item cards to another,
 * both loaded already (#1672): each starts with its own usual choice, and keeps what is
 * chosen while it stays on screen.
 */

type Init = { params?: { path?: Record<string, string>; query?: { character_id?: string[] } }; body?: unknown } | undefined;

let offers: Record<string, CheckInOffer>;
let items: EquipmentItemOut[];
let sent: { game: string; body: unknown }[];
/** Holds the answer to a check-in until let go, when set. */
let held: Promise<void> | null;
let client: QueryClient;

const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
const none = () => ({ error: { detail: "No such thing." }, response: new Response(null, { status: 404 }) });

const me: Me = {
  id: "u1",
  handle: "wren",
  display_name: "Wren",
  email: "",
  is_custodian: false,
  next_handle_change: null,
  two_step_needed: false,
  preferences: DEFAULT_PREFERENCES,
} as Me;
const mayPlay = (name: string, over: Partial<CheckInCharacter> = {}): CheckInCharacter => ({
  id: name.toLowerCase(),
  name,
  checked_in: false,
  play_view: true,
  status_at_checkin: false,
  status_sources: [],
  ...over,
});
const offer = (game: string, troupe: string, characters: CheckInCharacter[]): CheckInOffer => ({
  game_id: game,
  troupe_id: troupe.toLowerCase(),
  troupe_name: troupe,
  starts_at: "2026-12-27T19:00:00Z",
  ends_at: "2026-12-27T23:00:00Z",
  characters,
  content_warnings: [],
  tell: "",
});
const item = (holder: string, name: string, over: Partial<EquipmentItemOut> = {}) =>
  ({
    id: `${holder}/${name}`,
    character_id: holder.toLowerCase(),
    character_name: holder,
    name,
    kind: "melee",
    kind_name: "Melee weapon",
    grade: "standard",
    qualities: [],
    effects: [],
    description: "",
    facts: { hands: null, damage: null, shots: null, range: null, aggravated_against: [] },
    modifiers: [],
    attacks: [],
    status: "held",
    blood_of_name: "",
    uses_left: null,
    uses_unit: "",
    ...over,
  }) as unknown as EquipmentItemOut;

function answer(path: string, init: Init) {
  const ids = init?.params?.path ?? {};
  switch (path) {
    case "/api/auth/me":
      return ok(me);
    case "/api/checkin/{code}":
      return offers[ids.code!] ? ok(offers[ids.code!]) : none();
    case "/api/characters/{character_id}/equipment":
      return ok({ home_troupe_name: "Leeds", items: items.filter((i) => i.character_id === ids.character_id) });
    case "/api/troupes/{troupe_id}/equipment": {
      const only = init?.params?.query?.character_id;
      return ok({ troupe_name: "Leeds", items: items.filter((i) => !only || only.includes(i.character_id)) });
    }
    default:
      return none();
  }
}

beforeAll(async () => {
  // jsdom has no modal dialogs, and no media queries.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;
  // Loaded beforehand, so that no test waits on it.
  await Promise.all([import("./pages/CheckInPage"), import("./pages/ItemCardsPage")]);
}, 60_000);

beforeEach(() => {
  offers = {
    LEEDS2: offer("g1", "Leeds", [mayPlay("Mara"), mayPlay("Nils")]),
    LEEDS3: offer("g2", "Leeds", [mayPlay("Mara"), mayPlay("Nils")]),
    YORK22: offer("g3", "York", [mayPlay("Odile")]),
  };
  items = [item("Mara", "Dagger"), item("Mara", "Vest"), item("Nils", "Sword"), item("Nils", "Spent draught", { uses_left: 0 })];
  sent = [];
  held = null;
  vi.spyOn(api, "GET").mockImplementation((async (path: string, init: Init) => answer(path, init)) as never);
  vi.spyOn(api, "POST").mockImplementation((async (path: string, init: Init) => {
    if (!path.endsWith("/attendance")) return none();
    const game = init!.params!.path!.game_id!;
    const body = init!.body as { character_id: string };
    sent.push({ game, body });
    if (held) await held;
    const character = Object.values(offers)
      .find((o) => o.game_id === game)!
      .characters.find((c) => c.id === body.character_id);
    if (!character) return none();
    character.checked_in = true;
    return ok({ character_id: character.id, character_name: character.name, play_view: character.play_view });
  }) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Horatio itself, at the first of `addresses` once each of the others has been looked at, so all are loaded. */
async function open(addresses: string[], loaded: () => Promise<unknown>) {
  const [first, ...others] = addresses;
  const router = createMemoryRouter(routes, { initialEntries: [others[0] ?? first!] });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { networkMode: "always" } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const go = (to: string) => act(() => router.navigate(to));
  await loaded();
  for (const to of [...others.slice(1), first!]) {
    await go(to);
    await loaded();
  }
  return { go, at: () => router.state.location.pathname };
}

const button = (name: RegExp) => screen.findByRole("button", { name }, { timeout: 5000 });
const radio = (name: string) => screen.getByRole("radio", { name }) as HTMLInputElement;
const tick = (name: string | RegExp) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const RESTED = /^A full day's rest/;

describe("from one door's code to another", () => {
  const door = (...codes: string[]) => open(codes.map((c) => `/check-in/${c}`), () => button(/^Check in \w+/));

  it("starts with that door's usual choice, and checks that one in", async () => {
    const app = await door("LEEDS2", "LEEDS3");
    expect(radio("Mara").checked).toBe(true);
    fireEvent.click(radio("Nils"));
    fireEvent.click(tick(RESTED));
    await app.go("/check-in/LEEDS3");
    expect(radio("Mara").checked).toBe(true);
    expect(tick(RESTED).checked).toBe(true);
    fireEvent.click(await button(/^Check in Mara/));
    await waitFor(() => expect(sent).toEqual([{ game: "g2", body: { character_id: "mara", rested: true, source: null } }]));
  });

  it("chooses the one character of another troupe", async () => {
    const app = await door("LEEDS2", "YORK22");
    await app.go("/check-in/YORK22");
    expect(radio("Odile").checked).toBe(true);
    fireEvent.click(await button(/^Check in/));
    await waitFor(() => expect(sent).toEqual([{ game: "g3", body: { character_id: "odile", rested: true, source: null } }]));
  });

  it("asks again which status is carried", async () => {
    const asking = () => mayPlay("Mara", { status_at_checkin: true, status_sources: ["Prince", "Elder"].map((name) => ({ name, status: [] })) as never });
    offers.LEEDS2!.characters = [asking()];
    offers.LEEDS3!.characters = [asking()];
    const app = await door("LEEDS2", "LEEDS3");
    fireEvent.click(radio("Elder"));
    await app.go("/check-in/LEEDS3");
    expect(radio("Elder").checked).toBe(false);
    expect(((await button(/^Check in Mara/)) as HTMLButtonElement).disabled).toBe(true);
  });

  it("stays at the second door when the first one's check-in is answered, and says it was done", async () => {
    let letGo = () => {};
    held = new Promise((done) => (letGo = done));
    const app = await door("LEEDS2", "YORK22");
    fireEvent.click(await button(/^Check in Mara/));
    await waitFor(() => expect(sent).toHaveLength(1));
    await app.go("/check-in/YORK22");
    expect(((await button(/^Check in Odile/)) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => letGo());
    expect(await screen.findByText("Mara is checked in.")).toBeTruthy();
    expect(app.at()).toBe("/check-in/YORK22");
    expect(radio("Odile").checked).toBe(true);
  });

  it("keeps the choice when the same door's offer is asked for again", async () => {
    await door("LEEDS2");
    fireEvent.click(radio("Nils"));
    fireEvent.click(tick(RESTED));
    offers.LEEDS2 = offer("g1", "Leeds", [mayPlay("Mara"), mayPlay("Nils"), mayPlay("Piers")]);
    await act(() => client.invalidateQueries());
    await screen.findByRole("radio", { name: "Piers" });
    expect(radio("Nils").checked).toBe(true);
    expect(tick(RESTED).checked).toBe(false);
  });

  it("opens the Play View once checked in", async () => {
    const app = await door("LEEDS2");
    fireEvent.click(radio("Nils"));
    fireEvent.click(await button(/^Check in Nils/));
    await waitFor(() => expect(app.at()).toBe("/play/characters/nils"));
  });
});

describe("from one set of item cards to another", () => {
  const cards = (...addresses: string[]) => open(addresses, () => screen.findByRole("group", { name: "Items to print" }, { timeout: 5000 }));
  const printed = () => screen.queryAllByRole("article").map((card) => within(card).getByRole("heading").textContent);
  const OF = (id: string) => `/print/characters/${id}/item-cards`;
  const TROUPE = "/print/troupes/leeds/item-cards";

  it("ticks another character's items but the used up", async () => {
    const app = await cards(OF("mara"), OF("nils"));
    fireEvent.click(tick("Vest"));
    expect(printed()).toEqual(["Dagger"]);
    await app.go(OF("nils"));
    expect(printed()).toEqual(["Sword"]);
    expect(tick(/^Spent draught/).checked).toBe(false);
  });

  it("ticks the items the address asks for", async () => {
    const app = await cards(`${OF("mara")}?items=Mara/Dagger`);
    expect(printed()).toEqual(["Dagger"]);
    await app.go(`${OF("mara")}?items=Mara/Vest`);
    expect(printed()).toEqual(["Vest"]);
    await app.go(OF("mara"));
    expect(printed()).toEqual(["Dagger", "Vest"]);
  });

  it("ticks the items of the characters a troupe's address names, or of them all", async () => {
    const app = await cards(`${TROUPE}?characters=mara`, `${TROUPE}?characters=nils`, TROUPE);
    fireEvent.click(tick("Vest"));
    expect(printed()).toEqual(["Dagger"]);
    await app.go(`${TROUPE}?characters=nils`);
    expect(printed()).toEqual(["Sword"]);
    await app.go(TROUPE);
    expect(printed()).toEqual(["Dagger", "Vest", "Sword"]);
  });

  it("keeps the ticks when the same items are asked for again", async () => {
    await cards(OF("mara"));
    fireEvent.click(tick("Vest"));
    items = [...items, item("Mara", "Torch")];
    await act(() => client.invalidateQueries());
    await screen.findByRole("checkbox", { name: "Torch" });
    expect(printed()).toEqual(["Dagger"]);
  });
});
