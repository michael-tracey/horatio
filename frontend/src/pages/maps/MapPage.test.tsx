import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
