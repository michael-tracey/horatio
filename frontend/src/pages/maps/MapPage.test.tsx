import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { MapOut, MapSummaryOut } from "../../api/types";
import { MapPage } from "./MapPage";

beforeAll(() => {
  // jsdom has no modal dialogs of its own.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Answers each GET by its path; anything else is a 404. */
function answering(answers: Record<string, unknown>) {
  vi.spyOn(api, "GET").mockImplementation((async (path: string, init?: { params?: { path?: Record<string, string> } }) => {
    const key = path === "/api/maps/{map_id}" ? `/api/maps/${init?.params?.path?.map_id}` : path;
    if (!(key in answers)) return { error: { detail: "No such thing." }, response: new Response(null, { status: 404 }) };
    return { data: answers[key], response: new Response(null, { status: 200 }) };
  }) as never);
}

function show(running: boolean, at = "/troupes/t1/map") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/troupes/t1/map" element={<MapPage troupeId="t1" running={running} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const summary = (over: Partial<MapSummaryOut>): MapSummaryOut => ({ id: "m1", troupe_id: "t1", name: "The city", kind: "image", main: true, position: 0, image: null, ...over });

const picture: MapOut = {
  ...summary({ image: { url: "/api/maps/m1/images/i1", width: 2000, height: 1000 } }),
  view: null,
  bounds: null,
  tile_area: null,
  claims_shown: true,
  can_edit: false,
  editing: [],
  placeable: [],
  areas: [
    {
      id: "d1",
      kind: "district",
      name: "Old Town",
      points: [
        [0.1, 0.1],
        [0.4, 0.1],
        [0.4, 0.4],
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
    },
  ],
  pins: [
    {
      id: "e1",
      layer: "elysiums",
      location_id: "l1",
      name: "Opera House",
      x: 0.5,
      y: 0.5,
      venue: false,
      mine: false,
      public: false,
      auto: false,
      placed_from: "",
      locked: false,
      movable: false,
      description: "",
      picture: null,
      pin_type: null,
      details_shown: false,
      notes: "",
    },
  ],
};

describe("the map screen (#1521)", () => {
  it("points staff to Setup › The world when the troupe has no map", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [] });
    show(true);
    expect(await screen.findByText("This troupe has no map yet.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Setup" }).getAttribute("href")).toBe("/troupes/t1/setup/world#setting-maps");
  });

  it("tells a player there's no map yet, with nothing to do about it", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [] });
    show(false);
    expect(await screen.findByText("There's no map of the domain yet.")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("draws a picture map's areas and pins, and a tapped pin opens its card", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": picture });
    show(false);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    expect(within(map).getByRole("button", { name: "Old Town, District" })).toBeTruthy();
    fireEvent.click(within(map).getByRole("button", { name: "Opera House, Elysium" }));
    const card = screen.getByRole("region", { name: "Opera House" });
    expect(within(card).getByText("Elysium")).toBeTruthy();
    // A player has no record to open.
    expect(within(card).queryByRole("link")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Opera House" })).toBeNull();
  });

  it("shows a labelled pin's picture and description on its card, the picture whole when tapped (#1549)", async () => {
    const station = {
      ...picture.pins[0]!,
      id: "p2",
      layer: "labels" as const,
      location_id: null,
      name: "Central Station",
      public: true,
      description: "Trains, **day and night**.",
      picture: "/api/maps/m1/pins/p2/pictures/x1",
    };
    const described = { ...picture, pins: [station] };
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": described });
    show(false);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(within(map).getByRole("button", { name: "Central Station, Labelled point" }));
    const card = screen.getByRole("region", { name: "Central Station" });
    expect(within(card).getByText("day and night").tagName).toBe("STRONG");
    const shown = within(card).getByRole("img", { name: "The picture of Central Station" });
    expect(shown.getAttribute("src")).toBe("/api/maps/m1/pins/p2/pictures/x1/600.webp");
    fireEvent.click(within(card).getByRole("button", { name: "Show the picture of Central Station full size" }));
    const whole = screen.getByRole("dialog", { name: "Central Station" });
    expect(within(whole).getByRole("img").getAttribute("src")).toBe("/api/maps/m1/pins/p2/pictures/x1/1200.webp");
  });

  it("names a location's type on its card, in its layer and in the List, and tells staff alone when players don't see its description (#1608)", async () => {
    const opera = { ...picture.pins[0]!, pin_type: "theatre" as const, description: "Gilt and **velvet**." };
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, can_edit: true, pins: [opera] } });
    show(true);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    const pin = within(map).getByRole("button", { name: "Opera House, Elysium · Theatre" });
    expect(pin.querySelector("path[data-type=theatre]")).not.toBeNull();
    fireEvent.click(pin);
    const card = screen.getByRole("region", { name: "Opera House" });
    expect(within(card).getByText("Elysium · Theatre")).toBeTruthy();
    expect(within(card).getByText("velvet").tagName).toBe("STRONG");
    expect(within(card).getByText("Only staff see this.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("button", { name: /^Elysiums and the venue/ }));
    expect(within(screen.getByRole("list", { name: "Elysiums and the venue" })).getByRole("img", { name: "Theatre" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    const row = screen.getByRole("listitem", { name: "Opera House" });
    expect(within(row).getByText("Elysium · Theatre").querySelector("svg[data-type=theatre]")).not.toBeNull();
    cleanup();

    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, pins: [{ ...opera, details_shown: false }] } });
    show(false);
    fireEvent.click(await screen.findByRole("button", { name: "Opera House, Elysium · Theatre" }));
    expect(screen.queryByText("Only staff see this.")).toBeNull();
  });

  it("switches a layer off on the map and in the List", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": picture });
    show(false);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("switch", { name: "Districts" }));
    expect(within(map).queryByRole("button", { name: "Old Town, District" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(screen.queryByRole("heading", { name: "Districts" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Elysiums and the venue" })).toBeTruthy();
    expect(screen.getByRole("listitem", { name: "Opera House" })).toBeTruthy();
  });

  it("opens a layer from its name to list its places, its switch apart (#1605)", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, areas: [...picture.areas, { ...picture.areas[0]!, id: "d2", name: "" }] } });
    show(false);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    const layers = screen.getByRole("group", { name: "Layers" });
    const districts = within(layers).getByRole("button", { name: /^Districts/ });
    expect(districts.getAttribute("aria-expanded")).toBe("false");
    expect(within(layers).queryByRole("list")).toBeNull();
    fireEvent.click(districts);
    expect(districts.getAttribute("aria-expanded")).toBe("true");
    const listed = within(layers).getByRole("list", { name: "Districts" });
    expect(within(listed).getAllByRole("button").map((b) => b.textContent)).toEqual(["Unnamed", "Old Town"]);
    // Opening it left it switched on; a second layer can be open with it.
    expect(within(map).getByRole("button", { name: "Old Town, District" })).toBeTruthy();
    fireEvent.click(within(layers).getByRole("button", { name: /^Elysiums and the venue/ }));
    expect(within(layers).getAllByRole("list")).toHaveLength(2);
    fireEvent.click(districts);
    expect(within(layers).queryByRole("list", { name: "Districts" })).toBeNull();
  });

  it("goes to a place pressed in its layer, switching the layer on, and closes a phone's sheet (#1605)", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": picture });
    show(false);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    const zoomed = () => map.querySelector(":scope > g")!.getAttribute("transform")!;
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("switch", { name: "Elysiums and the venue" }));
    expect(within(map).queryByRole("button", { name: "Opera House, Elysium" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Elysiums and the venue/ }));
    fireEvent.click(screen.getByRole("button", { name: "Opera House" }));
    expect(screen.queryByRole("group", { name: "Layers" })).toBeNull();
    expect(within(map).getByRole("button", { name: "Opera House, Elysium" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Opera House" })).toBeTruthy();
    await waitFor(() => expect(zoomed()).toMatch(/scale\(4\)/), { timeout: 3000 });
    // The sheet opens again with the layer still open.
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    expect(screen.getByRole("switch", { name: "Elysiums and the venue" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("list", { name: "Elysiums and the venue" })).toBeTruthy();
  });

  it("moves only the map to a place pressed while staff draw, keeping the drawing (#1605)", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, can_edit: true } });
    show(true);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(screen.getByRole("button", { name: "Edit the map" }));
    fireEvent.click(screen.getByRole("button", { name: "Draw an area" }));
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("button", { name: /^Districts/ }));
    fireEvent.click(screen.getByRole("button", { name: "Old Town" }));
    await waitFor(() => expect(map.querySelector(":scope > g")!.getAttribute("transform")).toMatch(/scale\(2\.[45]/), { timeout: 3000 });
    expect(within(map).getByRole("button", { name: "Old Town, District" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText(/^Tap the map at each corner of the area/)).toBeTruthy();
  });

  it("goes to a place from the List with Show on the map, and names places without buttons where no map can be drawn (#1605)", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": picture });
    show(false, "/troupes/t1/map?view=list");
    fireEvent.click(await screen.findByRole("button", { name: "Show Opera House on the map" }));
    const map = screen.getByRole("group", { name: "Map: The city" });
    await waitFor(() => expect(map.querySelector(":scope > g")!.getAttribute("transform")).toMatch(/scale\(4\)/), { timeout: 3000 });
    cleanup();
    answering({ "/api/troupes/{troupe_id}/maps": [summary({})], "/api/maps/m1": { ...picture, image: null } });
    show(false);
    fireEvent.click(await screen.findByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("button", { name: /^Districts/ }));
    expect(within(screen.getByRole("list", { name: "Districts" })).getByText("Old Town")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Old Town" })).toBeNull();
  });

  it("opens at the territory its address asks for, with its card open and a link to its row, for a player too (#1623)", async () => {
    const docks = { ...picture.areas[0]!, id: "a9", kind: "territory" as const, name: "Docks", territory_id: "ft1" };
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, areas: [...picture.areas, docks] } });
    show(false, "/troupes/t1/map?map=m1&territory=ft1");
    const card = await screen.findByRole("region", { name: "Docks" });
    expect(within(card).getByRole("link", { name: "Open the feeding territories" }).getAttribute("href")).toBe("/troupes/t1/feeding-territories#territory-ft1");
    const map = screen.getByRole("group", { name: "Map: The city" });
    await waitFor(() => expect(map.querySelector(":scope > g")!.getAttribute("transform")).toMatch(/scale\(2\.[45]/), { timeout: 3000 });
    // Closed, it stays closed.
    fireEvent.click(within(card).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Docks" })).toBeNull();
    expect(screen.queryByText(/isn't drawn on this map/)).toBeNull();
  });

  it("says a territory's size, area and whether the player may feed there, on its card and in the List (#1621)", async () => {
    const docks = {
      ...picture.areas[0]!,
      id: "a9",
      kind: "territory" as const,
      name: "Docks",
      territory_id: "ft1",
      territory: { size: "small" as const, size_name: "Small", vessels: 2, area: "by the lake", feeders: [{ character_id: "c1", name: "Agnes", may_feed: false }] },
    };
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, areas: [...picture.areas, docks] } });
    show(false, "/troupes/t1/map?map=m1&territory=ft1");
    const card = await screen.findByRole("region", { name: "Docks" });
    expect(within(card).getByText("Small, 2 vessels · by the lake")).toBeTruthy();
    expect(within(card).getByText("Feeding here is poaching")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    const row = screen.getByRole("listitem", { name: "Docks" });
    expect(within(row).getByText("Small, 2 vessels · by the lake")).toBeTruthy();
    expect(within(row).getByText("Feeding here is poaching")).toBeTruthy();
    // A district has neither.
    expect(screen.getByRole("listitem", { name: "Old Town" }).textContent).not.toMatch(/vessels|poaching|feed/);
  });

  it("says a territory asked for isn't on the map, in the same words whatever the reason, and never lets a player draw (#1623)", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": picture });
    for (const asked of ["territory", "draw"]) {
      show(false, `/troupes/t1/map?map=m1&${asked}=ft1`);
      expect(await screen.findByText("That feeding territory isn't drawn on this map.")).toBeTruthy();
      expect(screen.queryByRole("toolbar", { name: "Map tools" })).toBeNull();
      cleanup();
    }
  });

  it("opens on the map asked for, with a choice of the troupe's maps", async () => {
    const second = summary({ id: "m2", name: "Outside the city", main: false });
    answering({
      "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image }), second],
      "/api/maps/m2": { ...picture, ...second, image: null, areas: [], pins: [] },
    });
    show(true, "/troupes/t1/map?map=m2");
    expect(await screen.findByText(/This map has no picture yet/)).toBeTruthy();
    const choice = screen.getByRole("combobox", { name: "Map" }) as HTMLSelectElement;
    expect(choice.value).toBe("m2");
    expect([...choice.options].map((o) => o.text)).toEqual(["The city (main map)", "Outside the city"]);
  });

  it("says when real-world maps are off here, and keeps the List", async () => {
    const world: MapOut = { ...picture, kind: "world", image: null, view: { lat: 43.65, lon: -79.38, zoom: 12 } };
    answering({
      "/api/troupes/{troupe_id}/maps": [summary({ kind: "world" })],
      "/api/maps/m1": world,
      "/api/world-maps": { available: false, address_lookup: false, credits: [] },
    });
    show(false);
    expect(await screen.findByText(/Real-world maps aren't switched on on this server/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(screen.getByRole("listitem", { name: "Old Town" })).toBeTruthy();
    // With no map to show it on, the List has no Show on the map.
    expect(screen.queryByRole("button", { name: /on the map/ })).toBeNull();
  });
});
