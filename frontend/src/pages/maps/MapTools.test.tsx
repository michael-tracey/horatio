import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { MapAreaOut, MapOut, MapPinOut } from "../../api/types";
import { ToastProvider } from "../../components/Toast";
import { MapPage } from "./MapPage";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  // jsdom lays nothing out: one screen pixel is one of the picture's.
  (SVGElement.prototype as unknown as { getScreenCTM: () => unknown }).getScreenCTM = () => ({ inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const area = (over: Partial<MapAreaOut>): MapAreaOut => ({
  id: "d1",
  kind: "district",
  name: "Old Town",
  points: [
    [0.1, 0.1],
    [0.4, 0.1],
    [0.4, 0.4],
    [0.1, 0.4],
  ],
  claimant: null,
  public: true,
  starts_on: null,
  ends_on: null,
  current: false,
  territory_id: null,
  territory_archived: false,
  editors: [],
  notes: "",
  when: "now",
  faded: 0,
  ...over,
});

const pin = (over: Partial<MapPinOut>): MapPinOut => ({
  id: "p1",
  layer: "elysiums",
  location_id: "l1",
  name: "Opera House",
  x: 0.7,
  y: 0.7,
  venue: false,
  mine: false,
  public: false,
  auto: false,
  placed_from: "",
  locked: false,
  movable: true,
  description: "",
  picture: null,
  pin_type: null,
  details_shown: false,
  quests: [],
  notes: "",
  when: "now",
  faded: 0,
  ...over,
});

const map = (over: Partial<MapOut> = {}): MapOut => ({
  id: "m1",
  troupe_id: "t1",
  name: "The city",
  kind: "image",
  main: true,
  position: 0,
  image: { url: "/api/maps/m1/images/i1", width: 2000, height: 1000 },
  view: null,
  bounds: null,
  tile_area: null,
  claims_shown: true,
  looks_back: true,
  can_edit: true,
  editing: [],
  areas: [area({})],
  pins: [pin({})],
  placeable: [],
  stories: [],
  ...over,
});

type Call = { method: string; path: string; ids: Record<string, string>; body: unknown };

/** The API: each GET by its path, and each change recorded and answered with `next`. */
function answering(first: MapOut, extra: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  let now = first;
  const answers: Record<string, unknown> = { "/api/troupes/{troupe_id}/maps": [first], ...extra };
  vi.spyOn(api, "GET").mockImplementation((async (path: string) => {
    if (path === "/api/maps/{map_id}") return { data: now, response: new Response(null, { status: 200 }) };
    if (!(path in answers)) return { error: { detail: "No such thing." }, response: new Response(null, { status: 404 }) };
    return { data: answers[path], response: new Response(null, { status: 200 }) };
  }) as never);
  const change = (method: string) =>
    (async (path: string, init: { params: { path: Record<string, string> }; body?: unknown }) => {
      calls.push({ method, path, ids: init.params.path, body: init.body });
      return { data: next(method, path, init.body), response: new Response(null, { status: 200 }) };
    }) as never;
  // What each change leaves: enough of the map for the screen to go on with.
  const next = (method: string, path: string, body: unknown): MapOut => {
    const b = body as Record<string, unknown>;
    if (method === "POST" && path.endsWith("/areas")) now = { ...now, areas: [...now.areas, area({ id: "new", ...(b as Partial<MapAreaOut>), claimant: null })] };
    else if (method === "POST" && path.endsWith("/pins")) now = { ...now, pins: [...now.pins, pin({ id: "newpin", ...(b as Partial<MapPinOut>) })] };
    else if (method === "PATCH" && path.includes("/areas/")) now = { ...now, areas: now.areas.map((a) => ({ ...a, ...(b as Partial<MapAreaOut>), ...(b.ends_on ? { current: false, when: "ended" as const } : {}) })) };
    else if (method === "DELETE" && path.includes("/areas/")) now = { ...now, areas: [] };
    return now;
  };
  vi.spyOn(api, "POST").mockImplementation(change("POST"));
  vi.spyOn(api, "PATCH").mockImplementation(change("PATCH"));
  vi.spyOn(api, "DELETE").mockImplementation(change("DELETE"));
  return calls;
}

/** Follows a link from outside the map's screen, which stays as it is. */
let follow: (to: string) => void;
function Navigate() {
  const navigate = useNavigate();
  follow = (to) => act(() => void navigate(to));
  return null;
}

function show(at = "/troupes/t1/map") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        <Navigate />
        <ToastProvider>
          <Routes>
            <Route path="/troupes/t1/map" element={<MapPage troupeId="t1" running />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function editing() {
  show();
  await screen.findByRole("group", { name: "Map: The city" });
  fireEvent.click(screen.getByRole("button", { name: "Edit the map" }));
  return screen.getByRole("toolbar", { name: "Map tools" });
}

describe("the staff's map tools (#1522)", () => {
  it("are offered to staff only", async () => {
    answering(map({ can_edit: false }));
    show();
    await screen.findByRole("group", { name: "Map: The city" });
    expect(screen.queryByRole("button", { name: "Edit the map" })).toBeNull();
    expect(screen.queryByRole("toolbar", { name: "Map tools" })).toBeNull();
  });

  it("draw an area point by point, finished on the first point, and save it as a district, with Undo", async () => {
    const calls = answering(map({ areas: [] }));
    const tools = await editing();
    fireEvent.click(within(tools).getByRole("button", { name: "Draw an area" }));
    const taps = screen.getByTestId("map-taps");
    fireEvent.click(taps, { clientX: 200, clientY: 100 });
    fireEvent.click(taps, { clientX: 1000, clientY: 100 });
    // Taking back a point, and tapping it again.
    fireEvent.click(screen.getByRole("button", { name: "Take back a point" }));
    fireEvent.click(taps, { clientX: 1000, clientY: 100 });
    fireEvent.click(taps, { clientX: 1000, clientY: 500 });
    expect(screen.getByText("3 points. Tap the first point to finish, or tap on for more.")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("button", { name: "Finish the shape at its first point" }), { key: "Enter" });

    const form = screen.getByRole("form", { name: "The new area" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Docklands" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save the district" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.body).toMatchObject({
      kind: "district",
      name: "Docklands",
      points: [
        [0.1, 0.1],
        [0.5, 0.1],
        [0.5, 0.5],
      ],
    });
    // It's chosen once drawn, and Undo rubs it out.
    expect(await screen.findByRole("region", { name: "Docklands" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls[1]).toMatchObject({ method: "DELETE", ids: { map_id: "m1", area_id: "new" } }));
  });

  it("start drawing the territory the address asks for, chosen with its holder as it is (#1623)", async () => {
    const docks = { id: "ft1", name: "Docks", holder_kind: "rack", holder_clan: "", holder_ids: [], held_by: "" };
    const calls = answering(map({ areas: [] }), { "/api/troupes/{troupe_id}/feeding-territories": [docks] });
    show("/troupes/t1/map?map=m1&draw=ft1");
    expect(await screen.findByText("Drawing Docks. Tap the map at each corner of the area: 0 of at least 3.")).toBeTruthy();
    const taps = screen.getByTestId("map-taps");
    for (const [clientX, clientY] of [[200, 100], [1000, 100], [1000, 500]]) fireEvent.click(taps, { clientX, clientY });
    fireEvent.keyDown(screen.getByRole("button", { name: "Finish the shape at its first point" }), { key: "Enter" });
    const form = screen.getByRole("form", { name: "The new area" });
    expect((within(form).getByLabelText("Feeding territory") as HTMLSelectElement).value).toBe("ft1");
    fireEvent.click(within(form).getByRole("button", { name: "Save the feeding territory" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.body).toMatchObject({ kind: "territory", territory_id: "ft1" });
    // Who holds it is its territory's, and hasn't changed.
    expect(calls[0]!.body).not.toHaveProperty("holder");
    // Drawn, the next area is any area again.
    fireEvent.click(await screen.findByRole("button", { name: "Draw an area" }));
    expect(screen.getByText(/^Tap the map at each corner/)).toBeTruthy();
  });

  it("change a territory's name, size, area and holder together, each with Undo only if it changed, and say why an Undo is refused (#1622)", async () => {
    const holder = { kind: "named" as const, clan: "", character_id: null, words: "The Dockers", colour: null, held_by: "The Dockers", holder_ids: ["k1"] };
    const docks = area({ id: "a9", kind: "territory", name: "Docks", territory_id: "ft1", territory: { size: "small", size_name: "Small", vessels: 2, area: "By the river", feeders: [] }, holder });
    const calls = answering(map({ areas: [docks] }), { "/api/troupes/{troupe_id}/characters": [] });
    const tools = await editing();
    fireEvent.click(screen.getByRole("button", { name: /^Docks, / }));
    const form = screen.getByRole("form", { name: "About Docks" });
    const field = (label: string) => within(form).getByLabelText(label) as HTMLInputElement;
    const save = within(form).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect([field("Name").value, field("Size").value, field("Where it is").value, field("Proclaimed for").value]).toEqual(["Docks", "small", "By the river", "The Dockers"]);
    expect(save.disabled).toBe(true);

    // The size alone: who holds it stays out of the change, and of its Undo.
    fireEvent.change(field("Size"), { target: { value: "notable" } });
    fireEvent.click(save);
    expect(await screen.findByText("Saved Docks.")).toBeTruthy();
    expect(calls[0]!.body).toEqual({ territory_id: "ft1", domain_id: null, starts_on: null, ends_on: null, fade_days: null, notes: "", territory: { name: "Docks", size: "notable", area: "By the river" } });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText("Undone.");
    expect(calls[1]!.body).toEqual({ territory_id: "ft1", domain_id: null, starts_on: null, ends_on: null, fade_days: null, notes: "", territory: { name: "Docks", size: "small", area: "By the river" } });

    // All of it; a name is needed.
    fireEvent.change(field("Name"), { target: { value: " " } });
    expect(save.disabled).toBe(true);
    fireEvent.change(field("Name"), { target: { value: "Old Docks" } });
    fireEvent.change(field("Size"), { target: { value: "large" } });
    fireEvent.change(field("Where it is"), { target: { value: "" } });
    fireEvent.change(field("Assigned to"), { target: { value: "rack" } });
    fireEvent.click(save);
    expect(await screen.findByText("Saved Old Docks.")).toBeTruthy();
    expect(calls[2]!.body).toMatchObject({ territory: { name: "Old Docks", size: "large", area: "" }, holder: { kind: "rack" } });

    // Done, then Undo, which the server refuses: the reason is still said.
    fireEvent.click(within(tools).getByRole("button", { name: "Done" }));
    const refused = vi.spyOn(api, "PATCH").mockResolvedValue({ error: { detail: "There is already a territory called 'Docks'." }, response: new Response(null, { status: 409 }) } as never);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect((await screen.findByRole("alert")).textContent).toContain("There is already a territory called 'Docks'.");
    expect(refused.mock.lastCall![1]).toMatchObject({
      body: { territory: { name: "Docks", size: "small", area: "By the river" }, holder: { kind: "named", held_by: "The Dockers", holder_ids: ["k1"] } },
    });
  });

  it("revoke a territory on the map, saying it leaves the list and every map, with Undo (#1622)", async () => {
    const docks = area({ id: "a9", kind: "territory", name: "Docks", territory_id: "ft1" });
    const calls = answering(map({ areas: [docks] }));
    await editing();
    fireEvent.click(screen.getByRole("button", { name: /^Docks, / }));
    expect(screen.getByText(/it leaves the list of feeding territories and every map\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revoke it" }));
    expect(await screen.findByText("Revoked Docks: it's off the list of feeding territories and every map.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText("Undone.");
    expect(calls.map((c) => c.body)).toEqual([{ revoked: true }, { revoked: false }]);
  });

  it("don't draw a territory that is off the list (#1623)", async () => {
    answering(map(), { "/api/troupes/{troupe_id}/feeding-territories": [] });
    show("/troupes/t1/map?map=m1&draw=ft1");
    expect(await screen.findByText("That feeding territory isn't on the troupe's list, so it can't be drawn.")).toBeTruthy();
    expect(screen.queryByRole("toolbar", { name: "Map tools" })).toBeNull();
  });

  it("drag a chosen area's point, and take one out", async () => {
    const calls = answering(map());
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "Old Town, District" }));
    const point = screen.getByRole("button", { name: "Point 2 of Old Town" });
    fireEvent.pointerDown(point, { pointerId: 1, clientX: 800, clientY: 100 });
    fireEvent.pointerMove(point, { pointerId: 1, clientX: 900, clientY: 150 });
    fireEvent.pointerUp(point, { pointerId: 1, clientX: 1000, clientY: 200 });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "PATCH", ids: { area_id: "d1" } });
    expect((calls[0]!.body as { points: number[][] }).points[1]).toEqual([0.5, 0.2]);

    // A tap chooses a point, which can then be taken out.
    fireEvent.pointerDown(screen.getByRole("button", { name: "Point 4 of Old Town" }), { pointerId: 2, clientX: 200, clientY: 400 });
    fireEvent.pointerUp(screen.getByRole("button", { name: "Point 4 of Old Town" }), { pointerId: 2, clientX: 200, clientY: 400 });
    expect(screen.getByText(/Point 4 of 4 is chosen/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Take out this point" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect((calls[1]!.body as { points: number[][] }).points).toHaveLength(3);
  });

  it("show an icon beside the words of every edit button, and say why one is turned off (#1548)", async () => {
    answering(map({ areas: [area({ points: [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4]] })] }));
    const tools = await editing();
    /** A button's words, shown, with an icon beside them that screen readers skip. */
    const iconed = (button: HTMLElement, words: string) => {
      expect(button.textContent).toBe(words);
      expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    };
    for (const words of ["Draw an area", "Add a pin", "Done"]) iconed(within(tools).getByRole("button", { name: words }), words);
    fireEvent.click(within(tools).getByRole("button", { name: "Draw an area" }));
    const back = within(tools).getByRole("button", { name: "Take back a point" }) as HTMLButtonElement;
    iconed(back, "Take back a point");
    expect(back.disabled).toBe(true);
    expect(back.title).toBe("No point to take back yet.");
    fireEvent.click(within(tools).getByRole("button", { name: "Cancel" }));

    // A chosen area's panel: its point at the fewest an area keeps can't be taken out, and says so.
    fireEvent.click(screen.getByRole("button", { name: "Old Town, District" }));
    const point = screen.getByRole("button", { name: "Point 1 of Old Town" });
    fireEvent.pointerDown(point, { pointerId: 4, clientX: 200, clientY: 100 });
    fireEvent.pointerUp(point, { pointerId: 4, clientX: 200, clientY: 100 });
    iconed(screen.getByRole("button", { name: "Add a point after it" }), "Add a point after it");
    const out = screen.getByRole("button", { name: "Take out this point" }) as HTMLButtonElement;
    iconed(out, "Take out this point");
    expect(out.disabled).toBe(true);
    expect(out.title).toBe("An area keeps at least 3 points.");
    iconed(screen.getByRole("button", { name: "Rub out the district" }), "Rub out the district");
    // The close button is an icon alone: its name is its hover text.
    expect(screen.getByRole("region", { name: "Old Town" }).querySelector("button[aria-label=Close]")?.getAttribute("title")).toBe("Close");
  });

  it("end a claim, which leaves the map until past claims are shown", async () => {
    const claim = area({
      id: "c1",
      kind: "claim",
      name: "The Docks",
      claimant: { kind: "named", character_id: null, name: "The Anarchs", title: "" },
      current: true,
    });
    const calls = answering(map({ areas: [claim] }));
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "The Docks, Domain claimed by The Anarchs" }));
    fireEvent.click(screen.getByRole("button", { name: "End the claim" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.body).toEqual({ ends_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    await waitFor(() => expect(screen.queryByRole("button", { name: /^The Docks,/ })).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("switch", { name: "Show past claims" }));
    expect(screen.getByRole("button", { name: "The Docks, Domain claimed by The Anarchs, not current" })).toBeTruthy();
  });

  it("end a claim on the troupe's day, not this device's (#1746)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T23:30:00Z") });
    const claim = area({ id: "c1", kind: "claim", name: "The Docks", claimant: { kind: "named", character_id: null, name: "The Anarchs", title: "" }, current: true });
    const calls = answering(map({ areas: [claim] }), { "/api/troupes/{troupe_id}": { id: "t1", time_zone_set: "Pacific/Auckland" } });
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "The Docks, Domain claimed by The Anarchs" }));
    await act(() => new Promise((go) => setTimeout(go, 20)));
    fireEvent.click(screen.getByRole("button", { name: "End the claim" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.body).toEqual({ ends_on: "2026-12-30" });
  });

  it("draw an older border of a claim, and say when it was one (#1638)", async () => {
    const claim = area({ id: "c1", kind: "claim", name: "The Docks", claimant: { kind: "named", character_id: null, name: "The Anarchs", title: "" }, current: true });
    const now = { id: "b1", current: true, starts_on: null, ends_on: null, points: claim.points, claimant: claim.claimant, public: true };
    const calls = answering(map({ areas: [claim] }), { "/api/maps/{map_id}/areas/{area_id}/borders": [now] });
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "The Docks, Domain claimed by The Anarchs" }));
    expect(await screen.findByRole("listitem", { name: "Now, start not known" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Draw an older border" }));
    expect(screen.getByText("Drawing an older border of The Docks. Tap the map at each corner of the area: 0 of at least 3.")).toBeTruthy();
    const taps = screen.getByTestId("map-taps");
    for (const [clientX, clientY] of [[200, 100], [1000, 100], [1000, 500]]) fireEvent.click(taps, { clientX, clientY });
    fireEvent.keyDown(screen.getByRole("button", { name: "Finish the shape at its first point" }), { key: "Enter" });
    const form = screen.getByRole("form", { name: "The older border" });
    const save = within(form).getByRole("button", { name: "Save the older border" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText(/^Until/), { target: { value: "2004-06-01" } });
    const points = [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5]];
    vi.spyOn(api, "POST").mockImplementation((async (path: string, init: { params: { path: Record<string, string> }; body?: unknown }) => {
      calls.push({ method: "POST", path, ids: init.params.path, body: init.body });
      return { data: [now, { ...now, id: "b0", current: false, ends_on: "2004-06-01", points }], response: new Response(null, { status: 201 }) };
    }) as never);
    fireEvent.click(save);
    await screen.findByText("Added an older border of The Docks.");
    expect(calls[0]).toMatchObject({ ids: { map_id: "m1", area_id: "c1" }, body: { starts_on: null, ends_on: "2004-06-01", points, claimant: "named", claimant_name: "The Anarchs", public: true } });
    // Back on the claim; and Undo takes that border out.
    expect(screen.getByRole("region", { name: "The Docks" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls[1]).toMatchObject({ method: "DELETE", ids: { area_id: "c1", period_id: "b0" } }));
  });

  it("correct who claimed an older border and that it was public, with Undo, the dates and shape left as they were (#1640)", async () => {
    const claim = area({ id: "c1", kind: "claim", name: "The Docks", claimant: { kind: "named", character_id: null, name: "The Anarchs", title: "" }, current: true });
    const points = [[0, 0], [1, 0], [1, 1]];
    const old = { id: "b0", current: false, starts_on: "1987-01-01", ends_on: "2004-06-01", points, claimant: { kind: "sect", character_id: null, name: "Sabbat", title: "", sect: "Sabbat" }, public: false };
    const now = { id: "b1", current: true, starts_on: "2004-06-01", ends_on: null, points: claim.points, claimant: claim.claimant, public: true };
    const calls = answering(map({ areas: [claim] }), { "/api/maps/{map_id}/areas/{area_id}/borders": [now, old] });
    vi.spyOn(api, "PUT").mockImplementation((async (path: string, init: { params: { path: Record<string, string> }; body?: unknown }) => {
      calls.push({ method: "PUT", path, ids: init.params.path, body: init.body });
      return { data: [now, old], response: new Response(null, { status: 200 }) };
    }) as never);
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "The Docks, Domain claimed by The Anarchs" }));
    const borders = await screen.findByRole("list", { name: "Borders" });
    const [current, older] = await within(borders).findAllByRole("listitem");
    expect(older!.textContent).toContain("Sabbat, secret");
    const form = () => screen.getByRole("form", { name: "Correct the border" });
    // The one it has now is the claim's own: only its dates are here.
    fireEvent.click(within(current!).getByRole("button", { name: /^Correct the border/ }));
    expect(within(form()).queryByLabelText("Claimed by")).toBeNull();
    fireEvent.click(within(form()).getByRole("button", { name: "Cancel" }));

    fireEvent.click(within(older!).getByRole("button", { name: /^Correct the border/ }));
    expect(within(form()).getByLabelText("Claimed by")).toHaveProperty("value", "sect");
    fireEvent.change(within(form()).getByLabelText("Claimed by"), { target: { value: "named" } });
    fireEvent.change(within(form()).getByLabelText("Who"), { target: { value: "Baron Teague" } });
    fireEvent.click(within(form()).getByRole("radio", { name: "Public" }));
    fireEvent.click(within(form()).getByRole("button", { name: "Save the border" }));
    await screen.findByText("Corrected a border of The Docks.");
    const dates = { starts_on: "1987-01-01", ends_on: "2004-06-01" };
    const said = { claimant_id: null, claimant_title: "", claimant_sect: "" };
    // The shape isn't sent, so it stays.
    expect(calls).toEqual([
      { method: "PUT", path: "/api/maps/{map_id}/areas/{area_id}/borders/{period_id}", ids: { map_id: "m1", area_id: "c1", period_id: "b0" }, body: { ...dates, ...said, claimant: "named", claimant_name: "Baron Teague", public: true } },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ method: "PUT", ids: { period_id: "b0" }, body: { ...dates, ...said, points, claimant: "sect", claimant_name: "Sabbat", public: false } });
  });

  it("rub out a claim, and give it back its older borders on Undo (#1638)", async () => {
    const claim = area({ id: "c1", kind: "claim", name: "The Docks", claimant: { kind: "named", character_id: null, name: "The Anarchs", title: "" }, current: true });
    const old = { id: "b0", current: false, starts_on: null, ends_on: "2004-06-01", points: [[0, 0], [1, 0], [1, 1]], claimant: { kind: "sect", character_id: null, name: "Sabbat", title: "", sect: "Sabbat" }, public: false };
    const now = { id: "b1", current: true, starts_on: "2004-06-01", ends_on: null, points: claim.points, claimant: claim.claimant, public: true };
    const calls = answering(map({ areas: [claim] }), { "/api/maps/{map_id}/areas/{area_id}/borders": [now, old] });
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "The Docks, Domain claimed by The Anarchs" }));
    fireEvent.click(screen.getByRole("button", { name: "Rub out the claim" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    const kept = ({ starts_on, ends_on, points }: { starts_on: string | null; ends_on: string | null; points: number[][] }) => ({ starts_on, ends_on, points });
    expect(calls[1]).toMatchObject({ method: "POST", body: { kind: "claim", name: "The Docks", borders: [kept(now), kept(old)] } });
  });

  it("give a pin and a district dates and a fade, each with Undo (#1637)", async () => {
    const old = area({ ends_on: "2027-02-01", fade_days: 20, faded: 0.4 });
    const label = pin({ id: "p2", layer: "labels", location_id: null, name: "The pier", public: true, x: 0.2, y: 0.2 });
    const calls = answering(map({ areas: [old], pins: [label, pin({ faded: 0.4, ends_on: "2027-02-01", fade_days: 20 })] }));
    await editing();
    // Fainter on the map, its name in the same words, until it is chosen.
    const district = screen.getByRole("button", { name: "Old Town, District, fading" });
    expect(Number(district.getAttribute("opacity"))).toBeLessThan(1);
    const opera = screen.getByRole("button", { name: "Opera House, Elysium, fading" });
    expect(opera.querySelector("g[opacity]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "The pier, Labelled point" }).querySelector("[opacity]")).toBeNull();

    fireEvent.click(district);
    expect(district.getAttribute("opacity")).toBeNull();
    const about = screen.getByRole("form", { name: "About Old Town" });
    expect((within(about).getByLabelText(/Days it fades over/) as HTMLInputElement).value).toBe("20");
    fireEvent.change(within(about).getByLabelText(/Ends on/), { target: { value: "" } });
    // With no end there is nothing to fade to.
    expect(within(about).queryByLabelText(/Days it fades over/)).toBeNull();
    fireEvent.click(within(about).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.body).toMatchObject({ starts_on: null, ends_on: null, fade_days: null });
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.body).toMatchObject({ starts_on: null, ends_on: "2027-02-01", fade_days: 20 });

    fireEvent.click(screen.getByRole("button", { name: "The pier, Labelled point" }));
    const dates = await screen.findByRole("form", { name: "Dates of The pier" });
    expect((within(dates).getByRole("button", { name: "Save the dates" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dates).getByLabelText(/Ends on/), { target: { value: "2099-01-31" } });
    fireEvent.change(within(dates).getByLabelText(/Days it fades over/), { target: { value: "30" } });
    fireEvent.click(within(dates).getByRole("button", { name: "Save the dates" }));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]).toMatchObject({ method: "PATCH", path: "/api/maps/{map_id}/pins/{pin_id}", body: { starts_on: null, ends_on: "2099-01-31", fade_days: 30 } });
  });

  it("place a pin for a location, with those not on the map yet listed first", async () => {
    // The map's `placeable` (#1523): for staff, every location with no pin on it yet.
    const calls = answering(map({ placeable: [{ location_id: "l2", name: "The Velvet Haven", layer: "havens", ended: false }] }));
    const tools = await editing();
    fireEvent.click(within(tools).getByRole("button", { name: "Add a pin" }));
    expect(screen.getByText("Tap the map where the pin goes.")).toBeTruthy();
    fireEvent.click(screen.getByTestId("map-taps"), { clientX: 600, clientY: 300 });
    const choices = await screen.findByRole("list", { name: "Locations" });
    const [first, second] = within(choices).getAllByRole("button");
    expect(first!.textContent).toContain("Haven");
    expect(first!.textContent).toContain("The Velvet Haven");
    expect(second!.textContent).toContain("Has a pin: move it here");
    fireEvent.click(first!);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "POST", body: { x: 0.3, y: 0.3, location_id: "l2", label: "" } });
  });

  it("describe a labelled pin and give it a picture, each with Undo (#1549)", async () => {
    const station = pin({ id: "p2", layer: "labels", location_id: null, name: "Central Station", public: true, x: 0.2, y: 0.2 });
    const calls = answering(map({ pins: [station] }));
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "Central Station, Labelled point" }));
    const panel = await screen.findByRole("region", { name: "Central Station" });
    const about = within(panel).getByRole("form", { name: "Description of Central Station" });
    // An icon beside the words, as the map's other edit buttons have (#1548).
    for (const words of ["Save the description", "Add a picture"]) expect(within(panel).getByRole("button", { name: words }).querySelector("svg")).not.toBeNull();
    fireEvent.change(within(about).getByLabelText("Description"), { target: { value: "Trains, **day and night**." } });
    fireEvent.click(within(about).getByRole("button", { name: "Save the description" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "PATCH", ids: { pin_id: "p2" }, body: { description: "Trains, **day and night**." } });
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls[1]).toMatchObject({ method: "PATCH", body: { description: "" } }));

    const file = new File(["picture"], "station.jpg", { type: "image/jpeg" });
    fireEvent.change(within(panel).getByLabelText("Choose a picture for Central Station"), { target: { files: [file] } });
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]).toMatchObject({ method: "POST", path: "/api/maps/{map_id}/pins/{pin_id}/picture", ids: { map_id: "m1", pin_id: "p2" } });
    expect(((calls[2]!.body as FormData).get("file") as File).name).toBe("station.jpg");
    // It had none: Undo takes the new one off.
    fireEvent.click((await screen.findAllByRole("button", { name: "Undo" })).at(-1)!);
    await waitFor(() => expect(calls[3]).toMatchObject({ method: "DELETE", path: "/api/maps/{map_id}/pins/{pin_id}/picture" }));
  });

  it("put a pin taken off back with its picture, kept in the browser, on Undo (#1549)", async () => {
    const station = pin({ id: "p2", layer: "labels", location_id: null, name: "Central Station", public: true, picture: "/api/maps/m1/pins/p2/pictures/x1" });
    const calls = answering(map({ pins: [station] }));
    const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, blob: async () => new Blob(["picture"], { type: "image/webp" }) } as Response);
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "Central Station, Labelled point" }));
    for (const words of ["Choose another picture", "Remove the picture", "Take the pin off"]) expect((await screen.findByRole("button", { name: words })).querySelector("svg")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Take the pin off" }));
    await waitFor(() => expect(calls[0]).toMatchObject({ method: "DELETE", ids: { pin_id: "p2" } }));
    expect(fetched).toHaveBeenCalledWith("/api/maps/m1/pins/p2/pictures/x1/1200.webp");
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[1]).toMatchObject({ method: "POST", path: "/api/maps/{map_id}/pins", body: { label: "Central Station", public: true } });
    expect(calls[2]).toMatchObject({ method: "POST", path: "/api/maps/{map_id}/pins/{pin_id}/picture", ids: { pin_id: "newpin" } });
  });

  it("change a location's type, description, picture and who sees them on the location, each with Undo (#1608)", async () => {
    const calls = answering(map({ pins: [pin({ pin_type: "theatre" })] }));
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "Opera House, Elysium · Theatre" }));
    const panel = await screen.findByRole("region", { name: "Opera House" });
    const undo = async () => fireEvent.click((await screen.findAllByRole("button", { name: "Undo" })).at(-1)!);
    const onLocation = { method: "PATCH", path: "/api/locations/{location_id}", ids: { location_id: "l1" } };

    // Only what changed is sent: the rest of the location stays as it is.
    fireEvent.change(within(panel).getByLabelText("Type of pin"), { target: { value: "museum" } });
    await waitFor(() => expect(calls[0]).toEqual({ ...onLocation, body: { pin_type: "museum" } }));
    await undo();
    await waitFor(() => expect(calls[1]).toEqual({ ...onLocation, body: { pin_type: "theatre" } }));

    const about = within(panel).getByRole("form", { name: "Description of Opera House" });
    fireEvent.change(within(about).getByLabelText("Description"), { target: { value: "Gilt." } });
    fireEvent.click(within(about).getByRole("button", { name: "Save the description" }));
    await waitFor(() => expect(calls[2]).toEqual({ ...onLocation, body: { description: "Gilt." } }));

    const shown = within(panel).getByRole("switch", { name: "Players who see it on the map see its description and picture" });
    expect((shown as HTMLInputElement).checked).toBe(false);
    await waitFor(() => expect((shown as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(shown);
    await waitFor(() => expect(calls[3]).toEqual({ ...onLocation, body: { details_shown: true } }));
    await undo();
    await waitFor(() => expect(calls[4]).toEqual({ ...onLocation, body: { details_shown: false } }));

    await waitFor(() => expect((within(panel).getByRole("button", { name: "Add a picture" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(within(panel).getByLabelText("Choose a picture for Opera House"), { target: { files: [new File(["picture"], "opera.jpg", { type: "image/jpeg" })] } });
    await waitFor(() => expect(calls[5]).toMatchObject({ method: "POST", path: "/api/locations/{location_id}/picture", ids: { location_id: "l1" } }));
    await undo();
    await waitFor(() => expect(calls[6]).toMatchObject({ method: "DELETE", path: "/api/locations/{location_id}/picture" }));
  });

  it("put a location's pin back without its picture, which stayed with the location (#1608)", async () => {
    const calls = answering(map({ pins: [pin({ picture: "/api/locations/l1/pictures/x1", description: "Gilt.", pin_type: "theatre" })] }));
    const fetched = vi.spyOn(globalThis, "fetch");
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "Opera House, Elysium · Theatre" }));
    fireEvent.click(await screen.findByRole("button", { name: "Take the pin off" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ method: "POST", path: "/api/maps/{map_id}/pins", body: { location_id: "l1", description: "", pin_type: null } });
    expect(fetched).not.toHaveBeenCalled();
  });

  /** Pressed on the pin, moved and let go of: from its place, 0.7 across and down, to the middle of the picture. */
  const dragToMiddle = (pinned: HTMLElement) => {
    fireEvent.pointerDown(pinned, { pointerId: 1, button: 0, clientX: 1400, clientY: 700 });
    fireEvent.pointerMove(pinned, { pointerId: 1, clientX: 1200, clientY: 600 });
    fireEvent.pointerUp(pinned, { pointerId: 1, clientX: 1000, clientY: 500 });
  };
  const opera = () => screen.getByRole("button", { name: /^Opera House, Elysium/ });
  const unlocked = () => screen.queryByRole("button", { name: "Opera House, Elysium, unlocked to move" }) !== null;
  /** The map's tools open, and the Opera House's pin unlocked with them. */
  const unlock = async () => {
    await editing();
    fireEvent.click(opera());
    fireEvent.click(await screen.findByRole("button", { name: "Unlock to move" }));
    expect(unlocked()).toBe(true);
  };

  it("move a pin only once it is unlocked, once, with Undo (#1627)", async () => {
    const calls = answering(map());
    await editing();
    dragToMiddle(opera());
    fireEvent.click(opera());
    expect(opera().querySelector("circle")!.getAttribute("cx")).toBe("1400");
    fireEvent.click(await screen.findByRole("button", { name: "Unlock to move" }));
    expect(calls).toHaveLength(0);
    dragToMiddle(opera());
    await waitFor(() => expect(calls).toHaveLength(1));
    // Where it is alone: unlocking is never saved.
    expect(calls[0]).toMatchObject({ method: "PATCH", ids: { pin_id: "p1" } });
    expect(calls[0]!.body).toEqual({ x: 0.5, y: 0.5 });
    // Locked again: another drag does nothing.
    await waitFor(() => expect(unlocked()).toBe(false));
    dragToMiddle(opera());
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls[1]).toMatchObject({ method: "PATCH", body: { x: 0.7, y: 0.7 } }));
    expect(calls).toHaveLength(2);
  });

  it("put the unlocked pin where the map is tapped, on an area as beside it, or with the arrow keys and Enter (#1627)", async () => {
    const calls = answering(map());
    await unlock();
    // A tap on the pin itself leaves it be.
    fireEvent.click(opera(), { clientX: 1400, clientY: 700 });
    expect(unlocked()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Old Town, District" }), { clientX: 400, clientY: 300 });
    await waitFor(() => expect(calls[0]).toMatchObject({ method: "PATCH", ids: { pin_id: "p1" }, body: { x: 0.2, y: 0.3 } }));
    expect(unlocked()).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "Unlock to move" }));
    expect(document.activeElement).toBe(opera());
    fireEvent.keyDown(opera(), { key: "ArrowLeft" });
    fireEvent.keyDown(opera(), { key: "ArrowDown" });
    expect(calls).toHaveLength(1);
    fireEvent.keyDown(opera(), { key: "Enter" });
    await waitFor(() => expect(calls).toHaveLength(2));
    const { x, y } = calls[1]!.body as { x: number; y: number };
    expect(x).toBeLessThan(0.7);
    expect(y).toBeGreaterThan(0.7);
    expect(unlocked()).toBe(false);
  });

  it("lock the pin again, where it was, on Escape, Cancel, Lock it again, Done, or choosing something else (#1627)", async () => {
    const calls = answering(map({ pins: [pin({}), pin({ id: "p2", location_id: "l2", name: "Museum", x: 0.6, y: 0.2 })] }));
    await unlock();
    const ways: (() => void)[] = [
      () => fireEvent.keyDown(document.body, { key: "Escape" }),
      () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })),
      () => fireEvent.click(screen.getByRole("button", { name: "Lock it again" })),
      () => fireEvent.click(screen.getByRole("button", { name: "Museum, Elysium" })),
      () => fireEvent.click(screen.getByRole("button", { name: "Close" })),
      () => fireEvent.click(screen.getByRole("button", { name: "Add a pin" })),
      () => fireEvent.click(screen.getByRole("button", { name: "Done" })),
    ];
    for (const [i, lock] of ways.entries()) {
      // Moved with a key, and not put down.
      fireEvent.keyDown(opera(), { key: "ArrowLeft" });
      expect(opera().querySelector("circle")!.getAttribute("cx")).not.toBe("1400");
      lock();
      await waitFor(() => expect(unlocked()).toBe(false));
      expect(opera().querySelector("circle")!.getAttribute("cx")).toBe("1400");
      if (i === ways.length - 1) break;
      if (screen.queryByText("Tap the map where the pin goes.")) fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      if (!screen.queryByRole("region", { name: "Opera House" })) fireEvent.click(opera());
      fireEvent.click(await screen.findByRole("button", { name: "Unlock to move" }));
    }
    expect(calls).toHaveLength(0);
  });

  it("say whether a location's player can move its pin with a switch of its own, with Undo (#1627)", async () => {
    const calls = answering(map({ pins: [pin({}), pin({ id: "p2", layer: "labels", location_id: null, name: "Lighthouse", x: 0.2, y: 0.8 })] }));
    show();
    // The card staff see when they aren't editing has none of it.
    fireEvent.click(await screen.findByRole("button", { name: "Opera House, Elysium" }));
    const card = await screen.findByRole("region", { name: "Opera House" });
    for (const name of ["Move", "Lock where it is", "Unlock", "Unlock to move"]) expect(within(card).queryByRole("button", { name })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit the map" }));
    const may = await screen.findByRole("switch", { name: "Its player can move it" });
    expect(may.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(may);
    await waitFor(() => expect(calls[0]).toMatchObject({ method: "PATCH", ids: { pin_id: "p1" }, body: { locked: true } }));
    await screen.findByText("Only staff can move Opera House's pin now.");
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls[1]).toMatchObject({ method: "PATCH", body: { locked: false } }));
    // A labelled pin has no player.
    fireEvent.click(screen.getByRole("button", { name: /^Lighthouse,/ }));
    await screen.findByRole("region", { name: "Lighthouse" });
    expect(screen.queryByRole("switch", { name: "Its player can move it" })).toBeNull();
  });

  it("a player moves their own pin with Move, once, and not with a drag alone (#1627)", async () => {
    const calls = answering(map({ can_edit: false, pins: [pin({ layer: "havens", name: "The Belfry", mine: true })] }));
    show();
    const belfry = await screen.findByRole("button", { name: "The Belfry, Your character's Haven" });
    dragToMiddle(belfry);
    fireEvent.click(belfry);
    fireEvent.click(await screen.findByRole("button", { name: "Move" }));
    expect(calls).toHaveLength(0);
    dragToMiddle(screen.getByRole("button", { name: "The Belfry, Your character's Haven, unlocked to move" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "PATCH", ids: { pin_id: "p1" }, body: { x: 0.5, y: 0.5 } });
    expect(screen.queryByRole("button", { name: /unlocked to move/ })).toBeNull();
  });

  it("go straight to placing from a form's Place it by hand (#1627)", async () => {
    const calls = answering(map());
    show("/troupes/t1/map?place=l1");
    await screen.findByRole("button", { name: "Opera House, Elysium, unlocked to move" });
    dragToMiddle(opera());
    await waitFor(() => expect(calls[0]).toMatchObject({ method: "PATCH", ids: { pin_id: "p1" }, body: { x: 0.5, y: 0.5 } }));
    expect(unlocked()).toBe(false);
  });

  // The Opera House's pin unlocked with the tools, or by a form's Place it by hand; or a new one being placed, by either.
  const busy: [string, () => Promise<unknown>][] = [
    ["a pin unlocked with the tools", unlock],
    ["a pin moved by hand", async () => (show("/troupes/t1/map?place=l1"), await screen.findByRole("button", { name: /unlocked to move$/ }))],
    ["a new pin being added with the tools", async () => fireEvent.click(within(await editing()).getByRole("button", { name: "Add a pin" }))],
    ["a new pin being placed by hand", async () => (show("/troupes/t1/map?place=l2"), await screen.findByText(/^Tap the map where/))],
  ];
  it.each(busy)("a territory's links end %s, leaving it where it was: Show on the map opens its card, and Draw it draws (#1623, #1627)", async (_, start) => {
    const docks = area({ id: "a9", kind: "territory", name: "Docks", territory_id: "ft1" });
    const quay = { id: "ft2", name: "Quay", holder_kind: "rack", holder_clan: "", holder_ids: [], held_by: "" };
    const placeable = [{ location_id: "l2", name: "Museum", layer: "elysiums" as const, ended: false }];
    for (const [link, arrived] of [
      ["territory=ft1", () => screen.findByRole("region", { name: "Docks" })],
      ["draw=ft2", () => screen.findByText(/^Drawing Quay\. Tap the map at each corner/)],
    ] as const) {
      const calls = answering(map({ areas: [docks], placeable }), { "/api/troupes/{troupe_id}/feeding-territories": [quay] });
      await start();
      // Moved with a key, and not put down.
      if (unlocked()) fireEvent.keyDown(opera(), { key: "ArrowLeft" });
      follow(`/troupes/t1/map?map=m1&${link}`);
      expect(await arrived()).toBeTruthy();
      await waitFor(() => expect(unlocked()).toBe(false));
      expect(screen.queryByText(/^Tap the map where/)).toBeNull();
      expect(opera().querySelector("circle")!.getAttribute("cx")).toBe("1400");
      // A tap on the map moves nothing now: while drawing, it is the shape's first corner.
      if (link === "draw=ft2") {
        fireEvent.click(screen.getByTestId("map-taps"), { clientX: 200, clientY: 100 });
        expect(screen.getByText("Drawing Quay. Tap the map at each corner of the area: 1 of at least 3.")).toBeTruthy();
      }
      expect(calls).toHaveLength(0);
      cleanup();
      vi.restoreAllMocks();
    }
  });
});

describe("the sect of a character's claim (#1628)", () => {
  const barony = area({
    id: "c1",
    kind: "claim",
    name: "The Docks",
    claimant: { kind: "character", character_id: "k1", name: "Kit", title: "Baron", sect: null, colour: "#7f7f7f" },
    current: true,
  });
  const extra = {
    "/api/troupes/{troupe_id}/characters": [{ character_id: "k1", character_name: "Kit", kind: "pc", retired: false, active_title: "Baron", titles: ["Baron"], sect: "Sabbat" }],
    "/api/rules/{splat}/catalogue": { traits: ["Anarch", "Camarilla", "Sabbat"].map((name) => ({ category: "sect", name })), categories: [] },
  };

  it("staff are told which claims have none, and offered the sheet's, which is saved only if they take it", async () => {
    const calls = answering(map({ areas: [barony] }), extra);
    await editing();
    fireEvent.click(within(screen.getByRole("list", { name: "Claims with no sect" })).getByRole("button", { name: "The Docks" }));
    const form = screen.getByRole("form", { name: "About The Docks" });
    // Offered in words; the claim itself still has none, and there is nothing to save.
    const use = await within(form).findByRole("button", { name: "Use Sabbat" });
    expect(within(form).getByLabelText("Sect")).toHaveProperty("value", "");
    expect((within(form).getByRole("combobox", { name: "Character" }) as HTMLInputElement).value).toContain("Kit");
    expect(within(form).getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    fireEvent.click(use);
    expect(within(form).queryByRole("button", { name: "Use Sabbat" })).toBeNull();
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "PATCH", body: { claimant: "character", claimant_id: "k1", claimant_sect: "Sabbat" } });
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls[1]).toMatchObject({ method: "PATCH", body: { claimant_sect: "" } }));
  });

  it("a player and a domain's editor are told nothing of it", async () => {
    answering(map({ can_edit: false, editing: [{ domain_id: "c1", level: "borders" }], areas: [barony] }), extra);
    show();
    await screen.findByRole("group", { name: "Map: The city" });
    const quiet = () => {
      expect(screen.queryByRole("list", { name: "Claims with no sect" })).toBeNull();
      expect(document.body.textContent).not.toMatch(/sect\b/i);
      expect(document.body.textContent).not.toContain("Sabbat");
    };
    fireEvent.click(screen.getByRole("button", { name: "The Docks, Domain claimed by Kit, Baron" }));
    quiet();
    fireEvent.click(screen.getByRole("button", { name: "Edit my domain" }));
    quiet();
    fireEvent.click(screen.getByRole("button", { name: "The Docks, Domain claimed by Kit, Baron" }));
    quiet();
    expect(vi.mocked(api.GET).mock.calls.some(([path]) => String(path) === "/api/troupes/{troupe_id}/characters")).toBe(false);
  });
});

describe("points snap to borders, and overlapping territories are warned of (#1624)", () => {
  // The picture is 2000 by 1000, a pixel of it one of the screen's.
  const square = (x: number, y: number, side = 0.2): [number, number][] => [[x, y], [x + side, y], [x + side, y + side], [x, y + side]];
  const ground = (id: string, name: string, points: [number, number][], over: Partial<MapAreaOut> = {}) => area({ id, kind: "territory", name, territory_id: `t-${id}`, points, ...over });
  const tap = (clientX: number, clientY: number, pointerType = "mouse") => {
    const taps = screen.getByTestId("map-taps");
    fireEvent.pointerDown(taps, { pointerType });
    fireEvent.click(taps, { clientX, clientY });
  };
  // The shape so far, to the pixel.
  const lineOf = () => document.querySelector("polyline")!.getAttribute("points")!.replace(/[\d.]+/g, (n) => String(Math.round(Number(n))));

  it("a tap near a corner or an edge lands on it, ringed and said, further off for a finger, and where it is put with snapping off", async () => {
    answering(map());
    const tools = await editing();
    fireEvent.click(within(tools).getByRole("button", { name: "Draw an area" }));
    tap(806, 104);
    expect(lineOf()).toBe("800,100");
    expect(within(tools).getByText("Snapped to a corner of Old Town")).toBeTruthy();
    expect(document.querySelectorAll("[data-snapped]")).toHaveLength(1);
    tap(808, 250);
    expect(lineOf()).toBe("800,100 800,250");
    expect(within(tools).getByText("Snapped to the border of Old Town")).toBeTruthy();
    // Fifteen pixels off: a mouse means it, and a finger may not.
    tap(815, 300);
    expect(lineOf()).toBe("800,100 800,250 815,300");
    expect(document.querySelectorAll("[data-snapped]")).toHaveLength(0);
    expect(within(tools).queryByText(/^Snapped/)).toBeNull();
    tap(815, 350, "touch");
    expect(lineOf()).toBe("800,100 800,250 815,300 800,350");
    // Taken back, it isn't said any more.
    fireEvent.click(screen.getByRole("button", { name: "Take back a point" }));
    expect(within(tools).queryByText(/^Snapped/)).toBeNull();

    fireEvent.click(within(tools).getByRole("switch", { name: "Snap to borders" }));
    tap(803, 380, "touch");
    expect(lineOf()).toBe("800,100 800,250 815,300 803,380");
  });

  it("a dragged point snaps to another area, never its own, and is saved there; the arrow keys take it off again", async () => {
    const calls = answering(map({ areas: [area({}), area({ id: "d2", name: "Harbour", points: square(0.6, 0.1) })] }));
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "Old Town, District" }));
    const point = screen.getByRole("button", { name: "Point 2 of Old Town" });
    fireEvent.pointerDown(point, { pointerId: 1, clientX: 800, clientY: 100 });
    // Within reach of where its own corner still is.
    fireEvent.pointerMove(point, { pointerId: 1, clientX: 807, clientY: 100 });
    expect(document.querySelectorAll("[data-snapped]")).toHaveLength(0);
    fireEvent.pointerMove(point, { pointerId: 1, clientX: 1195, clientY: 200 });
    expect(screen.getByText("Snapped to the border of Harbour")).toBeTruthy();
    expect(point.hasAttribute("data-snapped")).toBe(true);
    fireEvent.pointerUp(point, { pointerId: 1, clientX: 1195, clientY: 200 });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect((calls[0]!.body as { points: number[][] }).points[1]).toEqual([0.6, expect.closeTo(0.2)]);

    // The API's stand-in gave every area the points: off the border, by a key.
    fireEvent.keyDown(screen.getByRole("button", { name: "Point 3 of Old Town" }), { key: "ArrowDown" });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect((calls[1]!.body as { points: number[][] }).points[2]).toEqual([0.4, expect.closeTo(0.41)]);
  });

  it("nothing snaps to what has ended, is to come, is off the list or is on a layer switched off", async () => {
    answering(
      map({
        areas: [
          area({}),
          area({ id: "c9", kind: "claim", name: "Old Barony", points: square(0.5, 0.1), when: "ended" }),
          area({ id: "c8", kind: "claim", name: "New Barony", points: square(0.5, 0.4), when: "to_come" }),
          ground("g1", "Revoked Row", square(0.75, 0.1), { territory_archived: true }),
        ],
      }),
    );
    const tools = await editing();
    // The layers are in a sheet, which stays open here.
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("switch", { name: "Show past claims" }));
    expect(screen.getByRole("button", { name: /^Old Barony,/ })).toBeTruthy();
    fireEvent.click(within(tools).getByRole("button", { name: "Draw an area" }));
    tap(1003, 103);
    tap(1003, 403);
    tap(1503, 103);
    expect(lineOf()).toBe("1003,103 1003,403 1503,103");
    fireEvent.click(screen.getByRole("switch", { name: "Districts" }));
    tap(803, 103);
    expect(lineOf()).toBe("1003,103 1003,403 1503,103 803,103");
  });

  it("a territory drawn over another says so before it is saved and after, and is saved all the same", async () => {
    const calls = answering(map({ areas: [ground("g1", "Rose Quarter", square(0.1, 0.1))] }), { "/api/troupes/{troupe_id}/feeding-territories": [], "/api/troupes/{troupe_id}/characters": [] });
    const tools = await editing();
    fireEvent.click(within(tools).getByRole("button", { name: "Draw an area" }));
    for (const [x, y] of [[500, 200], [1000, 200], [1000, 600]] as const) tap(x, y);
    fireEvent.keyDown(screen.getByRole("button", { name: "Finish the shape at its first point" }), { key: "Enter" });
    const form = screen.getByRole("form", { name: "The new area" });
    // A district may lie over anything.
    expect(within(form).queryByRole("note")).toBeNull();
    fireEvent.click(within(form).getByRole("radio", { name: "Territory" }));
    expect(within(form).getByRole("note").textContent).toContain("It overlaps Rose Quarter.");
    // One that has ended by its dates is on no map to overlap.
    fireEvent.change(within(form).getByLabelText("Ends on"), { target: { value: "2020-01-01" } });
    expect(within(form).queryByRole("note")).toBeNull();
    fireEvent.change(within(form).getByLabelText("Ends on"), { target: { value: "" } });
    fireEvent.change(within(form).getByLabelText("Territory name"), { target: { value: "Docks" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save the feeding territory" }));
    expect(await screen.findByText(/^Drew .*\. It overlaps Rose Quarter\.$/)).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it("a chosen territory says what it overlaps, and not what it only touches", async () => {
    answering(map({ areas: [ground("g1", "Rose Quarter", square(0.1, 0.1)), ground("g2", "Docks", square(0.2, 0.2)), ground("g3", "Wharf", square(0.4, 0.2))] }), { "/api/troupes/{troupe_id}/characters": [] });
    await editing();
    fireEvent.click(screen.getByRole("button", { name: /^Docks, / }));
    expect(screen.getByRole("note").textContent).toContain("It overlaps Rose Quarter.");
    fireEvent.click(screen.getByRole("button", { name: /^Wharf, / }));
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("domain editors (#1542)", () => {
  const domain = area({
    id: "c1",
    kind: "claim",
    name: "The Docks",
    claimant: { kind: "sect", character_id: null, name: "Camarilla", title: "" },
    current: true,
  });

  it("staff add a character as a domain's editor, at a level, with Undo", async () => {
    const roster = [{ character_id: "k1", character_name: "Lucretia", kind: "pc", retired: false, active_title: "Prince", titles: ["Prince"] }];
    answering(map({ areas: [domain] }), { "/api/troupes/{troupe_id}/characters": roster });
    const puts: Call[] = [];
    vi.spyOn(api, "PUT").mockImplementation((async (path: string, init: { params: { path: Record<string, string> }; body?: unknown }) => {
      puts.push({ method: "PUT", path, ids: init.params.path, body: init.body });
      const editors = [{ character_id: "k1", name: "Lucretia", kind: "pc", level: "borders", ended_at: null, ended_why: "" }];
      return { data: map({ areas: [{ ...domain, editors } as MapAreaOut] }), response: new Response(null, { status: 200 }) };
    }) as never);
    await editing();
    fireEvent.click(screen.getByRole("button", { name: "The Docks, Domain claimed by Camarilla" }));
    const form = await screen.findByRole("form", { name: "Add a domain editor" });
    fireEvent.focus(within(form).getByRole("combobox", { name: "Add a character" }));
    fireEvent.click(await within(form).findByRole("option", { name: /Lucretia/ }));
    fireEvent.change(within(form).getByRole("combobox", { name: "May edit" }), { target: { value: "borders" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add the editor" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ ids: { map_id: "m1", area_id: "c1", character_id: "k1" }, body: { level: "borders" } });
    const editors = await screen.findByRole("list", { name: "Editors" });
    expect(within(editors).getByText("Lucretia")).toBeTruthy();
    expect(within(editors).getByRole("combobox", { name: "What Lucretia edits" })).toHaveProperty("value", "borders");
  });

  it("give an editor 'Edit my domain', and tools for their own border alone", async () => {
    const calls = answering(map({ can_edit: false, editing: [{ domain_id: "c1", level: "borders" }], areas: [domain, area({})] }));
    show();
    await screen.findByRole("group", { name: "Map: The city" });
    expect(screen.queryByRole("button", { name: "Edit the map" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit my domain" }));
    const tools = screen.getByRole("toolbar", { name: "Map tools" });
    expect(within(tools).getByRole("button", { name: "Draw a territory" }).querySelector("svg")).not.toBeNull();
    expect(within(tools).queryByRole("button", { name: "Draw an area" })).toBeNull();
    expect(within(tools).queryByRole("button", { name: "Add a pin" })).toBeNull();

    // A district is staff's: no points to drag.
    fireEvent.click(screen.getByRole("button", { name: "Old Town, District" }));
    expect(screen.getByText("Only staff change this.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Point 1 of Old Town" })).toBeNull();

    // Their own border: add a point after a chosen one.
    fireEvent.click(screen.getByRole("button", { name: "The Docks, Domain claimed by Camarilla" }));
    const point = screen.getByRole("button", { name: "Point 1 of The Docks" });
    fireEvent.pointerDown(point, { pointerId: 3, clientX: 200, clientY: 100 });
    fireEvent.pointerUp(point, { pointerId: 3, clientX: 200, clientY: 100 });
    fireEvent.click(screen.getByRole("button", { name: "Add a point after it" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "PATCH", ids: { area_id: "c1" } });
    expect((calls[0]!.body as { points: number[][] }).points).toHaveLength(5);
  });

  it("let an editor draw a feeding territory in their domain, its size left to staff", async () => {
    const big = area({
      id: "c1",
      kind: "claim",
      name: "The Docks",
      claimant: { kind: "sect", character_id: null, name: "Camarilla", title: "" },
      current: true,
      points: [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
    });
    const calls = answering(map({ can_edit: false, editing: [{ domain_id: "c1", level: "feeding" }], areas: [big] }));
    show();
    await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(screen.getByRole("button", { name: "Edit my domain" }));
    fireEvent.click(within(screen.getByRole("toolbar", { name: "Map tools" })).getByRole("button", { name: "Draw a territory" }));
    const taps = screen.getByTestId("map-taps");
    fireEvent.click(taps, { clientX: 200, clientY: 100 });
    fireEvent.click(taps, { clientX: 1000, clientY: 100 });
    fireEvent.click(taps, { clientX: 1000, clientY: 500 });
    fireEvent.keyDown(screen.getByRole("button", { name: "Finish the shape at its first point" }), { key: "Enter" });
    const form = screen.getByRole("form", { name: "The new territory" });
    expect(within(form).queryByLabelText("Size")).toBeNull();
    fireEvent.change(within(form).getByLabelText("Territory name"), { target: { value: "Rose Quarter" } });
    fireEvent.change(within(form).getByLabelText("Assigned to"), { target: { value: "rack" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save the territory" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.body).toMatchObject({ kind: "territory", domain_id: "c1", new_territory: { name: "Rose Quarter", size: "small" }, holder: { kind: "rack" } });
  });

  it("leave a feeding-grounds editor's border to staff", async () => {
    answering(map({ can_edit: false, editing: [{ domain_id: "c1", level: "feeding" }], areas: [domain] }));
    show();
    await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(screen.getByRole("button", { name: "Edit my domain" }));
    fireEvent.click(screen.getByRole("button", { name: "The Docks, Domain claimed by Camarilla" }));
    expect(screen.getByText("This is your domain. Its border is staff's to move.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Point 1 of The Docks" })).toBeNull();
  });
});
