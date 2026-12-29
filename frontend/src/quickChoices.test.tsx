import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api/client";
import type { BoonOut } from "./api/types";
import { ToastProvider } from "./components/Toast";
import { DEFAULT_PREFERENCES } from "./hooks";
import type { Reveal } from "./pages/troupe/BoonEntry";
import { BoonsTab } from "./pages/troupe/BoonsTab";
import { readLedger } from "./pages/troupe/boonSearch";
import { readSearch } from "./pages/troupe/equipmentSearch";
import { EquipmentTab } from "./pages/troupe/EquipmentTab";
import { blank, decode, encode, type Group } from "./pages/troupe/filters";
import { RosterTab } from "./pages/troupe/RosterTab";
import { WhosWhoTab } from "./pages/troupe/WhosWhoTab";

/**
 * Two choices made before the page redraws, on the pages that keep their search in the
 * address (#1715): the second builds on the first, not on the search as last drawn. The
 * boon ledger's toolbar has its own, in BoonToolbar.test.tsx (#1699). A link followed
 * before the redraw takes the choice with it too (#1726).
 */

const party = (id: string, name: string) => ({ character_id: id, name });
const boon = { id: "b1", kind: "minor", state: "registered", departed: false, flagged: false, made_on: "2026-11-07", reason: "", conditions: "", debtor: party("c1", "Agnes Thorne"), creditor: party("c2", "Nils Harrow") } as unknown as BoonOut;

// Registering a boon is a form of its own: here a button that has just registered one,
// with the way to show it as it was then, as its toast keeps it.
const { registered } = vi.hoisted(() => ({ registered: { show: null as (() => void) | null } }));
vi.mock("./pages/troupe/BoonEntry", () => ({
  RegisterBoons: ({ reveal }: { reveal: Reveal }) => (
    <button type="button" onClick={() => (registered.show = reveal([boon], null))}>
      Register one
    </button>
  ),
}));

const npc = (id: string, name: string) => ({
  character_id: id,
  character_name: name,
  kind: "npc",
  npc_kind: "vampire",
  npc_kind_name: "Vampire",
  npc_form: "sheeted",
  player_name: "",
  social_age: "",
  splat: "vampire",
  assigned_to: [],
  out_of_sect_titles: [],
  titles: [],
});
const entry = (id: string, name: string, clan: string, sect: string) => ({ character_id: id, name, clan, sect, kind: "pc", social_age: "", bans: [], negative: [], titles: [], visible: [] });

const answers: Record<string, unknown> = {
  "/api/auth/me": { id: "u1", handle: "wren", display_name: "Wren", is_custodian: false, preferences: DEFAULT_PREFERENCES },
  "/api/troupes/{troupe_id}/boons": {
    boons: [boon],
    counts: { open: 1 },
    total: 1,
    totals: { views: { open: 1, departed: 0, settled: 3 }, open_by_kind: [{ kind: "minor", count: 1 }] },
    weights: {},
  },
  "/api/troupes/{troupe_id}/boon-characters": [],
  "/api/troupes/{troupe_id}/boon-games": [],
  "/api/troupes/{troupe_id}/characters": [npc("n1", "Old Marrow"), npc("n2", "Sister Vane")],
  "/api/troupes/{troupe_id}/titles": { titles: [], sects: [], court_order: [], status_choices: [] },
  "/api/rules/{splat}": {
    categories: [
      { key: "skills", name: "Skills", rated: true },
      { key: "clan", name: "Clan", rated: false },
    ],
    traits: [
      { category: "skills", name: "Occult" },
      { category: "clan", name: "Brujah" },
      { category: "clan", name: "Toreador" },
    ],
  },
  "/api/troupes/{troupe_id}/whos-who": {
    troupe_id: "t1",
    troupe_name: "The Night Court",
    entries: [entry("c1", "Agnes Thorne", "Toreador", "Camarilla"), entry("c2", "Nils Harrow", "Brujah", "Anarch")],
    clans: [],
    court: [],
    departed: [],
    other: ["c1", "c2"],
    can_represent: [],
    seated: null,
    shows_negative: false,
    sire_lines: true,
  },
  "/api/troupes/{troupe_id}/equipment": {
    troupe_name: "The Night Court",
    items: [],
    characters: [
      { id: "c1", name: "Agnes Thorne" },
      { id: "c2", name: "Nils Harrow" },
    ],
    givers: [],
    not_shown: { discarded: 2 },
  },
  "/api/rules/{splat}/equipment": { grades: [], kinds: [], qualities: [
      { kind: "melee", name: "Balanced" },
      { kind: "ranged", name: "Scoped" },
    ], templates: [] },
};

beforeAll(() => {
  // jsdom has no media queries.
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;
});

beforeEach(() => {
  registered.show = null;
  const answer = async (path: string) =>
    path in answers
      ? { data: structuredClone(answers[path]), response: new Response(null, { status: 200 }) }
      : { error: { detail: "Not found." }, response: new Response(null, { status: 404 }) };
  vi.spyOn(api, "GET").mockImplementation(answer as never);
  // The roster's filter is asked with a POST: everyone matches.
  vi.spyOn(api, "POST").mockImplementation((async () => ({
    data: ["n1", "n2"].map((character_id) => ({ character_id, values: {}, equipment: [] })),
    response: new Response(null, { status: 200 }),
  })) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

/** The page at an address with this search, in the app's kind of router. */
function at(page: ReactElement, search = "") {
  window.history.replaceState(null, "", `/page${search}`);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createBrowserRouter([{ path: "*", element: <ToastProvider>{page}</ToastProvider> }])} />
    </QueryClientProvider>,
  );
}

/** All in one act, so the page is still as it was drawn for each after the first. */
const quickly = (...choices: (() => void)[]) => act(async () => choices.forEach((choose) => choose()));
const kept = () => new URLSearchParams(window.location.search);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const box = (name: string) => screen.getByRole("checkbox", { name });
const pick = (list: HTMLElement, value: string) => () => {
  fireEvent.change(list, { target: { value } });
};

describe("the boon ledger, outside its toolbar", () => {
  const ledger = (search = "") => at(<BoonsTab troupeId="t1" />, search);

  it("sorts one way and then the other when a heading is pressed twice", async () => {
    ledger();
    const heading = await screen.findByRole("button", { name: "Kind" });
    await quickly(
      () => heading.click(),
      () => heading.click(),
    );
    expect(readLedger(kept())).toMatchObject({ sort: "kind", direction: "desc" });
  });

  it("does the same on a party's own page, where a name sorts by the other side's", async () => {
    ledger("?character=c1");
    const heading = within(await screen.findByRole("table", { name: "Owes" })).getByRole("button", { name: "Creditor" });
    await quickly(
      () => heading.click(),
      () => heading.click(),
    );
    expect(readLedger(kept())).toMatchObject({ sort: "creditor", direction: "desc" });
  });

  it("keeps a grouping chosen just before one of the totals", async () => {
    ledger("?kind=life");
    await quickly(pick(await screen.findByRole("combobox", { name: "Group by" }), "night"), () => button("Settled 3").click());
    expect(readLedger(kept())).toMatchObject({ view: "settled", group: "night", kinds: [] });
  });

  it("keeps an order chosen since boons were registered when they are shown", async () => {
    ledger("?view=settled&kind=life");
    fireEvent.click(await screen.findByRole("button", { name: "Register one" }));
    fireEvent.click(button("Kind"));
    expect(readLedger(kept()).sort).toBe("kind");
    await act(async () => registered.show!());
    expect(readLedger(kept())).toMatchObject({ view: "open", sort: "kind", kinds: [] });
  });
});

describe("the Equipment tab", () => {
  const equipment = async (search = "") => {
    at(<EquipmentTab troupeId="t1" troupeName="The Night Court" />, search);
    await screen.findByRole("combobox", { name: "Held by" });
  };
  const searched = () => readSearch(kept());

  it("keeps both of two statuses", async () => {
    await equipment();
    await quickly(
      () => box("Discarded").click(),
      () => box("Taken back").click(),
    );
    expect(searched().statuses).toEqual(["held", "discarded", "taken_back"]);
  });

  it("takes a status off again when it is ticked twice", async () => {
    await equipment();
    await quickly(
      () => box("Discarded").click(),
      () => box("Discarded").click(),
    );
    expect(searched().statuses).toEqual(["held"]);
  });

  it("takes the retired tick off again when it is ticked twice", async () => {
    await equipment("?q=dagger");
    await quickly(
      () => box("Held by retired characters").click(),
      () => box("Held by retired characters").click(),
    );
    expect(searched()).toMatchObject({ retired: false, q: "dagger" });
  });

  it("keeps both of two holders", async () => {
    await equipment();
    const holders = screen.getByRole("combobox", { name: "Held by" });
    await quickly(pick(holders, "c1"), pick(holders, "c2"));
    expect(searched().holders).toEqual(["c1", "c2"]);
  });

  it("takes off both of two holders", async () => {
    await equipment("?holders=c1,c2");
    await quickly(
      () => button("Remove Agnes Thorne").click(),
      () => button("Remove Nils Harrow").click(),
    );
    expect(searched().holders).toEqual([]);
  });

  it("keeps a quality chosen just before a kind that has it", async () => {
    await equipment("?quality=Balanced");
    await screen.findByRole("option", { name: "Scoped" });
    await quickly(pick(screen.getByRole("combobox", { name: "Quality" }), "Scoped"), pick(screen.getByRole("combobox", { name: "Kind" }), "ranged"));
    expect(searched()).toMatchObject({ kind: "ranged", quality: "Scoped" });
  });

  it("keeps a status ticked just before those not shown are", async () => {
    await equipment();
    await quickly(
      () => box("Taken back").click(),
      () => button("Show them").click(),
    );
    expect(searched().statuses).toEqual(["held", "taken_back", "discarded"]);
  });
});

describe("the roster", () => {
  const roster = async (show: "npcs" | "everyone", search = "") => {
    at(<RosterTab troupeId="t1" show={show} />, search);
    await screen.findByRole("searchbox", { name: "Search characters" });
  };
  const status = (value: string) => ({ what: "status" as const, op: "is" as const, value });
  const filtered = (...items: Group["items"]) => `?filter=${encodeURIComponent(encode({ match: "all", items }))}`;
  const filter = () => decode(kept().get("filter"));

  it("keeps both an NPC kind and a form", async () => {
    await roster("npcs");
    await quickly(pick(screen.getByRole("combobox", { name: "Show kind" }), "vampire"), pick(screen.getByRole("combobox", { name: "Show form" }), "sheeted"));
    expect(kept().get("kind")).toBe("vampire");
    expect(kept().get("form")).toBe("sheeted");
  });

  it.each([
    ["Show archived", "npcs", "archived"],
    ["Show NPCs too", "everyone", "npcs"],
  ] as const)("is as it was when %s is ticked twice", async (label, show, key) => {
    await roster(show, show === "everyone" ? "?npcs=1" : "");
    const was = kept().get(key);
    await quickly(
      () => box(label).click(),
      () => box(label).click(),
    );
    expect(kept().get(key)).toBe(was);
  });

  it("takes off both of two conditions", async () => {
    await roster("npcs", filtered(status("active"), status("home"), status("visiting")));
    const [first, second] = screen.getAllByRole("button", { name: /^Remove “/ });
    await quickly(
      () => first!.click(),
      () => second!.click(),
    );
    expect(filter().items).toEqual([status("visiting")]);
  });

  it("takes off only the condition pressed when it is pressed twice", async () => {
    await roster("npcs", filtered(status("active"), status("home"), status("visiting")));
    const [first] = screen.getAllByRole("button", { name: /^Remove “/ });
    await quickly(
      () => first!.click(),
      () => first!.click(),
    );
    expect(filter().items).toEqual([status("home"), status("visiting")]);
  });

  it("keeps two changes to a condition, and one added after them", async () => {
    await roster("npcs", filtered(blank("trait")));
    fireEvent.click(button(/^Filter/));
    const condition = within(await screen.findByRole("group", { name: "Condition" }));
    await quickly(pick(condition.getByRole("combobox", { name: "Category" }), "skills"), pick(condition.getByRole("combobox", { name: "How" }), "lacks"), () => button("+ Condition").click());
    expect(filter().items).toEqual([{ ...blank("trait"), which: "skills/", op: "lacks" }, blank("trait")]);
  });

  it("keeps both of two choices in a condition's list, in a group", async () => {
    await roster("npcs", filtered({ match: "any", items: [blank("choice")] }));
    fireEvent.click(button(/^Filter/));
    const value = await screen.findByRole("combobox", { name: "Value" });
    await quickly(pick(value, "Brujah"), pick(value, "Toreador"));
    expect(filter().items).toEqual([{ match: "any", items: [{ ...blank("choice"), value: ["Brujah", "Toreador"] }] }]);
  });
});

describe("the Who's Who", () => {
  it("keeps both a clan and a sect", async () => {
    at(<WhosWhoTab troupeId="t1" />);
    await quickly(pick(await screen.findByRole("combobox", { name: "Clan" }), "Brujah"), pick(screen.getByRole("combobox", { name: "Sect" }), "Anarch"));
    expect(kept().toString()).toBe("clan=Brujah&sect=Anarch");
  });
});

describe("a link followed just after a choice (#1726)", () => {
  const link = (name: string) => screen.getByRole("link", { name });

  it.each([
    ["Sire lines", "/troupes/t1/whos-who/sire-lines"],
    ["Characters", "/troupes/t1/whos-who"],
  ])("takes a clan with it to the Who's Who's %s", async (view, path) => {
    at(<WhosWhoTab troupeId="t1" />, "?sect=Anarch");
    await quickly(pick(await screen.findByRole("combobox", { name: "Clan" }), "Brujah"), () => link(view).click());
    expect(window.location.pathname).toBe(path);
    expect(Object.fromEntries(kept())).toEqual({ clan: "Brujah", sect: "Anarch" });
  });

  it("takes a grouping with it to the page of a name on a boon", async () => {
    at(<BoonsTab troupeId="t1" />, "?kind=minor");
    await quickly(pick(await screen.findByRole("combobox", { name: "Group by" }), "night"), () => screen.getAllByRole("link", { name: "Agnes Thorne" })[0]!.click());
    expect(readLedger(kept())).toMatchObject({ character: "c1", group: "night", kinds: [] });
  });

  it("takes a grouping back with it from a party's page", async () => {
    at(<BoonsTab troupeId="t1" />, "?character=c1&kind=minor");
    await quickly(pick(await screen.findByRole("combobox", { name: "Group by" }), "night"), () => link("← The whole ledger").click());
    expect(readLedger(kept())).toMatchObject({ character: "", group: "night", kinds: ["minor"] });
  });

  it("is a link still: its address is the page as drawn, and a click for a new tab is left to the browser", async () => {
    at(<WhosWhoTab troupeId="t1" />);
    fireEvent.change(await screen.findByRole("combobox", { name: "Clan" }), { target: { value: "Brujah" } });
    expect(link("Sire lines").getAttribute("href")).toBe("/troupes/t1/whos-who/sire-lines?clan=Brujah");
    // The browser's own, which jsdom hasn't: stopped once the page has had its say.
    let left = false;
    const browser = (e: MouseEvent) => {
      left = !e.defaultPrevented;
      e.preventDefault();
    };
    window.addEventListener("click", browser);
    await quickly(pick(screen.getByRole("combobox", { name: "Clan" }), "Toreador"), () => fireEvent.click(link("Sire lines"), { ctrlKey: true }));
    window.removeEventListener("click", browser);
    expect(left).toBe(true);
    expect(window.location.pathname).toBe("/page");
  });
});
