import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MapAreaOut, MapPinOut } from "../../api/types";
import type { Editing } from "./mapEdit";

// MapLibre draws with WebGL, which jsdom hasn't: a stand-in records what the map is
// asked to do, and plays its events back when the test says.
const made: FakeMap[] = [];
const protocols: string[] = [];
class FakeMap {
  options: Record<string, unknown>;
  handlers: Record<string, ((e: unknown) => void)[]> = {};
  sources: Record<string, { data: unknown; setData: (d: unknown) => void }> = {};
  layers: { id: string; filter?: unknown }[] = [];
  controls: unknown[] = [];
  filters: Record<string, unknown> = {};
  hits: unknown[] = [];
  removed = false;
  zoomedIn = 0;
  touchZoomRotate = { disableRotation: vi.fn() };
  doubleClickZoom = { disable: vi.fn(), enable: vi.fn() };
  constructor(options: Record<string, unknown>) {
    this.options = options;
    made.push(this);
  }
  canvas = { style: { cursor: "" } };
  getCanvas() {
    return this.canvas;
  }
  // A handler for one of its layers is kept as "event:layer".
  on(event: string, layerOrHandler: string | ((e: unknown) => void), handler?: (e: unknown) => void) {
    const key = typeof layerOrHandler === "string" ? `${event}:${layerOrHandler}` : event;
    (this.handlers[key] ??= []).push(typeof layerOrHandler === "string" ? handler! : layerOrHandler);
    return this;
  }
  once(event: string, handler: (e: unknown) => void) {
    return this.on(event, handler);
  }
  off(event: string, handler: (e: unknown) => void) {
    this.handlers[event] = (this.handlers[event] ?? []).filter((h) => h !== handler);
    return this;
  }
  fire(event: string, e: unknown = {}) {
    for (const h of this.handlers[event] ?? []) h(e);
  }
  addControl(control: unknown) {
    this.controls.push(control);
  }
  addSource(id: string, source: { data: unknown }) {
    const entry = { data: source.data, setData: (d: unknown) => (entry.data = d) };
    this.sources[id] = entry;
  }
  getSource(id: string) {
    return this.sources[id];
  }
  addLayer(layer: { id: string }) {
    this.layers.push(layer);
  }
  getLayer(id: string) {
    return this.layers.find((l) => l.id === id);
  }
  removeLayer(id: string) {
    this.layers = this.layers.filter((l) => l.id !== id);
  }
  removeSource(id: string) {
    delete this.sources[id];
  }
  setFilter(id: string, filter: unknown) {
    this.filters[id] = filter;
  }
  queryRenderedFeatures() {
    return this.hits;
  }
  isStyleLoaded() {
    return true;
  }
  zoomIn() {
    this.zoomedIn++;
  }
  zoomOut() {}
  jumpTo() {}
  fitBounds() {}
  remove() {
    this.removed = true;
  }
}
class FakeAttribution {
  options: unknown;
  constructor(options: unknown) {
    this.options = options;
  }
}

vi.mock("maplibre-gl", () => ({
  Map: FakeMap,
  AttributionControl: FakeAttribution,
  addProtocol: (name: string) => protocols.push(name),
  setWorkerUrl: vi.fn(),
}));
vi.mock("pmtiles", () => ({ Protocol: class { tile = () => undefined; } }));

const { default: WorldMap, roomAround } = await import("./WorldMap");

const district: MapAreaOut = {
  id: "d1",
  kind: "district",
  name: "Old Town",
  points: [
    [-79.4, 43.6],
    [-79.3, 43.6],
    [-79.3, 43.7],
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
};
const haven: MapPinOut = {
  id: "h1",
  layer: "havens",
  location_id: "l1",
  name: "Agnes's flat",
  x: -79.38,
  y: 43.65,
  venue: false,
  mine: true,
  public: false,
  auto: true,
  placed_from: "",
  locked: false,
  movable: false,
  description: "",
  picture: null,
  notes: "",
};

const where = { view: { lat: 43.65, lon: -79.38, zoom: 13 }, bounds: null, box: [-79.6, 43.5, -79.1, 43.9] as [number, number, number, number] };

beforeEach(() => {
  made.length = 0;
});
afterEach(cleanup);

function draw(chosen: { what: "area" | "pin"; id: string } | null = null, onChoose = vi.fn()) {
  const shown = render(<WorldMap name="Toronto" style="/api/world-maps/areas/a1/style.json" where={where} areas={[district]} pins={[haven]} chosen={chosen} onChoose={onChoose} />);
  return { ...shown, map: made[made.length - 1]!, onChoose };
}

describe("a real-world map (#1521)", () => {
  it("loads its tiles' dark style from our server, where the map opens, with the pmtiles protocol", () => {
    const { map } = draw();
    expect(map.options.style).toBe("/api/world-maps/areas/a1/style.json?flavor=dark");
    expect(map.options.center).toEqual([-79.38, 43.65]);
    expect(map.options.zoom).toBe(13);
    expect(protocols).toContain("pmtiles");
  });

  it("pans and zooms out past its part of the world, by that part's longer side on every side (#1548)", () => {
    const { map } = draw();
    const [west, south, east, north] = map.options.maxBounds as number[];
    expect(west).toBeCloseTo(-80.1);
    expect(south).toBeCloseTo(43.0);
    expect(east).toBeCloseTo(-78.6);
    expect(north).toBeCloseTo(44.4);
    // Never past the edges of the world.
    expect(roomAround([-179.8, 84.9, -179.4, 85])).toEqual([-180, expect.closeTo(84.5), expect.closeTo(-179), 85.05]);
  });

  it("fits the map's own place again with Show the whole map, not the room around it", () => {
    const { map } = draw();
    const jumped = vi.spyOn(map, "jumpTo");
    fireEvent.click(screen.getByRole("button", { name: "Show the whole map" }));
    expect(jumped).toHaveBeenCalledWith({ center: [-79.38, 43.65], zoom: 13 });
  });

  it("always shows its credits in full", () => {
    const { map } = draw();
    expect(map.options.attributionControl).toBe(false);
    expect(map.controls).toHaveLength(1);
    expect((map.controls[0] as FakeAttribution).options).toEqual({ compact: false });
  });

  it("draws the areas and pins it is given once loaded, and again when the layers change", () => {
    const { map, rerender } = draw();
    act(() => map.fire("load"));
    expect(map.layers.map((l) => l.id)).toEqual(["areas-fill", "areas-line", "areas-dashed", "areas-dotted", "areas-chosen", "areas-names", "pins-hit", "pins", "pins-chosen", "pins-names"]);
    expect((map.sources.areas!.data as { features: unknown[] }).features).toHaveLength(1);
    expect((map.sources.pins!.data as { features: { properties: { id: string } }[] }).features[0]!.properties.id).toBe("h1");
    rerender(<WorldMap name="Toronto" style="/api/world-maps/areas/a1/style.json" where={where} areas={[]} pins={[haven]} chosen={null} onChoose={vi.fn()} />);
    expect((map.sources.areas!.data as { features: unknown[] }).features).toHaveLength(0);
    // The same map: only what is on it changed.
    expect(made).toHaveLength(1);
  });

  it("chooses the pin tapped before the area under it, and nothing where there is nothing", () => {
    const { map, onChoose } = draw();
    act(() => map.fire("load"));
    map.hits = [{ properties: { what: "area", id: "d1" } }, { properties: { what: "pin", id: "h1" } }];
    map.fire("click", { point: { x: 1, y: 1 } });
    expect(onChoose).toHaveBeenLastCalledWith({ what: "pin", id: "h1" });
    map.hits = [];
    map.fire("click", { point: { x: 1, y: 1 } });
    expect(onChoose).toHaveBeenLastCalledWith(null);
  });

  it("outlines the chosen place", () => {
    const { map, rerender } = draw();
    act(() => map.fire("load"));
    rerender(<WorldMap name="Toronto" style="/api/world-maps/areas/a1/style.json" where={where} areas={[district]} pins={[haven]} chosen={{ what: "area", id: "d1" }} onChoose={vi.fn()} />);
    expect(map.filters["areas-chosen"]).toEqual(["==", ["get", "id"], "d1"]);
    expect(map.filters["pins-chosen"]).toEqual(["==", ["get", "id"], ""]);
  });

  it("zooms with its buttons, each 44 px, an icon with its name as hover text (#1548)", () => {
    const { map } = draw();
    const zoomIn = screen.getByRole("button", { name: "Zoom in" });
    expect(zoomIn.className).toContain("min-h-11");
    expect(zoomIn.className).toContain("min-w-11");
    for (const name of ["Zoom in", "Zoom out", "Show the whole map"]) {
      const button = screen.getByRole("button", { name });
      expect(button.title).toBe(name);
      expect(button.querySelector("svg")).not.toBeNull();
    }
    fireEvent.click(zoomIn);
    expect(map.zoomedIn).toBe(1);
  });

  it("says so when its style can't be had, but not for a tile that fails later", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const later = draw();
    act(() => later.map.fire("styledata"));
    act(() => later.map.fire("error", { error: new Error("tile") }));
    expect(screen.queryByText(/couldn't be drawn/)).toBeNull();
    cleanup();
    const broken = draw();
    act(() => broken.map.fire("error", { error: new Error("style") }));
    expect(screen.getByText("This map couldn't be drawn just now. Its places are in the List.")).toBeTruthy();
  });

  it("is taken down with the page", () => {
    const { map, unmount } = draw();
    unmount();
    expect(map.removed).toBe(true);
  });
});

describe("players' pins on a real-world map (#1523)", () => {
  const press = (id: string) => ({ features: [{ properties: { id } }], points: [{ x: 1, y: 1 }], preventDefault: vi.fn() });
  const at = (lng: number, lat: number) => ({ lngLat: { lng, lat } });

  it("drags a pin the viewer may move, without panning, and says where it was let go", () => {
    const onDrag = vi.fn();
    const movable = { ...haven, movable: true };
    render(<WorldMap name="Toronto" style="/s.json" where={where} areas={[]} pins={[movable]} chosen={null} onChoose={vi.fn()} onDrag={onDrag} />);
    const map = made[made.length - 1]!;
    act(() => map.fire("load"));
    const down = press("h1");
    map.fire("mousedown:pins-hit", down);
    expect(down.preventDefault).toHaveBeenCalled();
    map.fire("mousemove", at(-79.37, 43.66));
    const shown = map.sources.pins!.data as { features: { geometry: { coordinates: number[] } }[] };
    expect(shown.features[0]!.geometry.coordinates).toEqual([-79.37, 43.66]);
    map.fire("mouseup", at(-79.37, 43.66));
    expect(onDrag).toHaveBeenCalledWith(movable, -79.37, 43.66);
  });

  it("leaves a pin the viewer may not move to the map's pan", () => {
    const onDrag = vi.fn();
    render(<WorldMap name="Toronto" style="/s.json" where={where} areas={[]} pins={[haven]} chosen={null} onChoose={vi.fn()} onDrag={onDrag} />);
    const map = made[made.length - 1]!;
    act(() => map.fire("load"));
    const down = press("h1");
    map.fire("mousedown:pins-hit", down);
    expect(down.preventDefault).not.toHaveBeenCalled();
    map.fire("mouseup", at(-79.37, 43.66));
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("while placing, a tap says where, as longitude and latitude, and chooses nothing", () => {
    const onPoint = vi.fn();
    const onChoose = vi.fn();
    render(<WorldMap name="Toronto" style="/s.json" where={where} areas={[]} pins={[]} chosen={null} onChoose={onChoose} onPoint={onPoint} />);
    const map = made[made.length - 1]!;
    act(() => map.fire("load"));
    expect(map.canvas.style.cursor).toBe("crosshair");
    map.fire("click", { point: { x: 1, y: 1 }, ...at(-79.39, 43.64) });
    expect(onPoint).toHaveBeenCalledWith(-79.39, 43.64);
    expect(onChoose).not.toHaveBeenCalled();
  });
});

describe("staff's tools on a real-world map (#1522)", () => {
  it("are on the map from the moment it has loaded, so the first tap while drawing counts (#1541)", () => {
    const tap = vi.fn();
    const editing: Editing = { tool: { kind: "draw", points: [] }, area: null, tap, tapDraft: vi.fn(), dragDraft: vi.fn(), tapPoint: vi.fn(), dragPoint: vi.fn() };
    const { rerender } = render(<WorldMap name="Toronto" style="/s.json" where={where} areas={[]} pins={[]} chosen={null} onChoose={vi.fn()} editing={editing} />);
    const map = made[made.length - 1]!;
    // Nothing of theirs on a map still loading; then on it, with no part of the app still to fetch.
    expect(map.handlers.click).toHaveLength(1);
    act(() => map.fire("load"));
    expect(map.layers.map((l) => l.id)).toContain("edit-draft");
    map.fire("click", { point: { x: 1, y: 1 }, lngLat: { lng: -79.39, lat: 43.64 } });
    expect(tap).toHaveBeenCalledWith([-79.39, 43.64]);
    // Done: they go, and the map stays.
    rerender(<WorldMap name="Toronto" style="/s.json" where={where} areas={[]} pins={[]} chosen={null} onChoose={vi.fn()} />);
    expect(map.layers.map((l) => l.id)).not.toContain("edit-draft");
    expect(map.handlers.click).toHaveLength(1);
    expect(made).toHaveLength(1);
  });
});
