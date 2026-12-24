import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { MapOut, MapSummaryOut, TroupeOut } from "../../api/types";
import { ToastProvider } from "../../components/Toast";
import { MapsSetting } from "./MapsSetting";

// MapLibre can't draw in jsdom: the map stands still where it was, and says where that is.
const shown = {
  getCenter: () => ({ lat: 43.66, lng: -79.4 }),
  getZoom: () => 13.256,
  getBounds: () => ({ getWest: () => -79.5, getSouth: () => 43.6, getEast: () => -79.3, getNorth: () => 43.7 }),
};
vi.mock("../maps/WorldMap", () => ({
  default: function FakeWorldMap({ onReady }: { onReady?: (m: unknown) => void }) {
    useEffect(() => onReady?.(shown), [onReady]);
    return <div role="region" aria-label="The world map" />;
  },
}));

beforeAll(() => {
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

const summary = (over: Partial<MapSummaryOut>): MapSummaryOut => ({ id: "m1", troupe_id: "t1", name: "The city", kind: "image", main: true, position: 0, image: null, ...over });
const full = (s: MapSummaryOut, over: Partial<MapOut> = {}): MapOut => ({ ...s, view: null, bounds: null, tile_area: null, claims_shown: true, looks_back: true, areas: [], pins: [], placeable: [], stories: [], can_edit: true, editing: [], ...over });

type Call = { method: string; path: string; body: unknown };

function answering({ maps, full: whole, world = false, answers = {} }: { maps: MapSummaryOut[]; full?: Record<string, MapOut>; world?: boolean; answers?: Record<string, unknown> }) {
  const calls: Call[] = [];
  vi.spyOn(api, "GET").mockImplementation((async (path: string, init?: { params?: { path?: Record<string, string> } }) => {
    const data =
      path === "/api/troupes/{troupe_id}/maps"
        ? maps
        : path === "/api/world-maps"
          ? { available: world, address_lookup: world, credits: [] }
          : path === "/api/maps/{map_id}"
            ? (whole?.[init!.params!.path!.map_id!] ?? full(maps.find((m) => m.id === init!.params!.path!.map_id)!))
            : undefined;
    return data === undefined ? { error: { detail: "No." }, response: new Response(null, { status: 404 }) } : { data, response: new Response(null, { status: 200 }) };
  }) as never);
  for (const method of ["POST", "PATCH", "PUT", "DELETE"] as const)
    vi.spyOn(api, method).mockImplementation((async (path: string, init: { body?: unknown }) => {
      calls.push({ method, path, body: init.body });
      return { data: answers[`${method} ${path}`] ?? full(maps[0] ?? summary({})), response: new Response(null, { status: 200 }) };
    }) as never);
  return calls;
}

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ToastProvider>
          <MapsSetting troupe={{ id: "t1" } as TroupeOut} canEdit />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("the Maps card in Setup › The world (#1522)", () => {
  it("adds a picture map with its picture", async () => {
    const calls = answering({ maps: [], answers: { "POST /api/troupes/{troupe_id}/maps": full(summary({ id: "new" })) } });
    show();
    expect(await screen.findByText("No maps yet.")).toBeTruthy();
    const form = screen.getByRole("form", { name: "Add a map" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "The Old City" } });
    const file = new File(["picture"], "city.jpg", { type: "image/jpeg" });
    fireEvent.change(within(form).getByLabelText("Picture"), { target: { files: [file] } });
    fireEvent.click(within(form).getByRole("button", { name: "Add the map" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/troupes/{troupe_id}/maps", body: { name: "The Old City", kind: "image" } });
    expect(calls[1]).toMatchObject({ method: "POST", path: "/api/maps/{map_id}/image" });
    expect((calls[1]!.body as FormData).get("file")).toBe(file);
    expect(await screen.findByText("Added the map The Old City.")).toBeTruthy();
  });

  it("says real-world maps are off on this server, and offers only pictures", async () => {
    answering({ maps: [summary({ id: "w1", name: "Toronto", kind: "world", main: true })] });
    show();
    expect(await screen.findByText(/this map can't be shown or set up here/)).toBeTruthy();
    expect(screen.getByText(/only picture maps can be made here/)).toBeTruthy();
    expect((screen.getByRole("radio", { name: "A real-world map" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("makes a real-world map from a place found, asking for its part of the world", async () => {
    const calls = answering({
      maps: [],
      world: true,
      answers: {
        "POST /api/troupes/{troupe_id}/address-lookups": { result: "found", latitude: 43.65, longitude: -79.38, place: "Toronto", message: null, credit: "" },
        "POST /api/troupes/{troupe_id}/world-maps/areas": { id: "a1", state: "waiting" },
      },
    });
    show();
    const form = await screen.findByRole("form", { name: "Add a map" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Toronto" } });
    fireEvent.click(within(form).getByRole("radio", { name: "A real-world map" }));
    fireEvent.change(within(form).getByLabelText("Where"), { target: { value: "Toronto" } });
    await waitFor(() => expect((within(form).getByRole("button", { name: "Add the map" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(form).getByRole("button", { name: "Add the map" }));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[0]).toMatchObject({ path: "/api/troupes/{troupe_id}/address-lookups", body: { address: "Toronto" } });
    const box = calls[1]!.body as { west: number; east: number; south: number; north: number };
    expect(box.east - box.west).toBeLessThanOrEqual(1);
    expect(box.north - box.south).toBeLessThanOrEqual(1);
    expect(calls[2]).toMatchObject({ body: { name: "Toronto", kind: "world", view: { lat: 43.65, lon: -79.38, zoom: 12 }, tile_area_id: "a1" } });
  });

  it("says when a place isn't found", async () => {
    answering({
      maps: [],
      world: true,
      answers: { "POST /api/troupes/{troupe_id}/address-lookups": { result: "not_found", latitude: null, longitude: null, place: null, message: "Nothing was found at that address.", credit: "" } },
    });
    show();
    const form = await screen.findByRole("form", { name: "Add a map" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Nowhere" } });
    fireEvent.click(within(form).getByRole("radio", { name: "A real-world map" }));
    fireEvent.change(within(form).getByLabelText("Where"), { target: { value: "Atlantis" } });
    await waitFor(() => expect((within(form).getByRole("button", { name: "Add the map" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(form).getByRole("button", { name: "Add the map" }));
    expect(await screen.findByText("Nothing was found at that address.")).toBeTruthy();
  });

  it("uses the view a real-world map is moved to, kept within its tiles", async () => {
    const world = summary({ id: "w1", name: "Toronto", kind: "world" });
    const calls = answering({
      maps: [world],
      world: true,
      full: {
        w1: full(world, {
          view: { lat: 43.65, lon: -79.38, zoom: 12 },
          tile_area: { id: "a1", state: "ready", west: -79.6, south: 43.55, east: -79.35, north: 43.75, max_zoom: 15, build: null, size: 1, error: null, tiles: "/t", style: "/s", credits: [], data_from: null, refreshing: false, ask_again_at: null },
        }),
      },
    });
    show();
    expect(await screen.findByRole("region", { name: "The world map" })).toBeTruthy();
    const use = screen.getByRole("button", { name: "Use this view" }) as HTMLButtonElement;
    await waitFor(() => expect(use.disabled).toBe(false));
    fireEvent.click(use);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "PATCH", body: { view: { lat: 43.66, lon: -79.4, zoom: 13.26 }, bounds: [-79.5, 43.6, -79.35, 43.7] } });
    // Undo puts the view back.
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls[1]).toMatchObject({ method: "PATCH", body: { view: { lat: 43.65, lon: -79.38, zoom: 12 }, bounds: null } }));
  });

  it("says when a real-world map's data is from, and gets newer data once a day", async () => {
    const world = summary({ id: "w1", name: "Toronto", kind: "world" });
    const area = { id: "a1", state: "ready" as const, west: -79.6, south: 43.55, east: -79.35, north: 43.75, max_zoom: 15, build: "20260315.pmtiles", size: 1, error: null, tiles: "/t", style: "/s", credits: [], data_from: "2026-03-15", refreshing: false, ask_again_at: null };
    const calls = answering({ maps: [world], world: true, full: { w1: full(world, { view: { lat: 43.65, lon: -79.38, zoom: 12 }, tile_area: area }) } });
    show();
    expect(await screen.findByText("Map data from March 2026.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Get newer map data" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/troupes/{troupe_id}/world-maps/areas/{area_id}/refresh" });
    expect(await screen.findByText("Getting newer map data for Toronto.")).toBeTruthy();
  });

  it("says newer data is on its way, or when it can be asked for again", async () => {
    const world = summary({ id: "w1", name: "Toronto", kind: "world" });
    const other = summary({ id: "w2", name: "Lakeside", kind: "world", main: false, position: 1 });
    const area = { id: "a1", state: "ready" as const, west: -79.6, south: 43.55, east: -79.35, north: 43.75, max_zoom: 15, build: null, size: 1, error: null, tiles: "/t", style: "/s", credits: [], data_from: "2026-12-20", refreshing: true, ask_again_at: "2026-12-22T10:00:00Z" };
    const view = { lat: 43.65, lon: -79.38, zoom: 12 };
    answering({ maps: [world, other], world: true, full: { w1: full(world, { view, tile_area: area }), w2: full(other, { view, tile_area: { ...area, id: "a2", refreshing: false } }) } });
    show();
    const toronto = await screen.findByRole("listitem", { name: "Toronto" });
    expect(await within(toronto).findByText("Getting newer map data. The map shows what it has till then.")).toBeTruthy();
    expect(within(toronto).queryByRole("button", { name: "Get newer map data" })).toBeNull();
    const lakeside = screen.getByRole("listitem", { name: "Lakeside" });
    expect(((await within(lakeside).findByRole("button", { name: "Get newer map data" })) as HTMLButtonElement).disabled).toBe(true);
    expect(within(lakeside).getByText(/Newer map data can be asked for once a day: again from/)).toBeTruthy();
  });

  it("renames, reorders, makes main and switches claims off, each with Undo, and asks before deleting", async () => {
    const maps = [summary({}), summary({ id: "m2", name: "Outside", main: false, position: 1 })];
    const calls = answering({ maps });
    show();
    const outside = await screen.findByRole("listitem", { name: "Outside" });
    fireEvent.click(within(outside).getByRole("button", { name: "Move Outside up" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "PUT", body: { ids: ["m2", "m1"] } });
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls[1]).toMatchObject({ method: "PUT", body: { ids: ["m1", "m2"] } }));

    fireEvent.click(within(outside).getByRole("button", { name: "Make it the main map" }));
    await waitFor(() => expect(calls[2]).toMatchObject({ method: "PATCH", body: { main: true } }));

    fireEvent.click(within(outside).getByRole("button", { name: "Rename" }));
    const rename = within(outside).getByRole("form", { name: "Rename Outside" });
    fireEvent.change(within(rename).getByLabelText("Name"), { target: { value: "Beyond the walls" } });
    fireEvent.click(within(rename).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls[3]).toMatchObject({ method: "PATCH", body: { name: "Beyond the walls" } }));

    fireEvent.click(await within(outside).findByRole("switch", { name: "Players see its public domain claims" }));
    await waitFor(() => expect(calls[4]).toMatchObject({ method: "PATCH", body: { claims_shown: false } }));

    fireEvent.click(within(outside).getByRole("button", { name: "Delete" }));
    const ask = screen.getByRole("dialog", { name: "Delete Outside?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Delete the map" }));
    await waitFor(() => expect(calls[5]).toMatchObject({ method: "DELETE", path: "/api/maps/{map_id}" }));
  });
});
