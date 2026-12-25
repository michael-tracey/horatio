import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MapAreaOut, MapPinOut, MapStoryOut } from "../../api/types";
import type { FeedingMark } from "./feedingMarks";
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
  // 100 px down and right of the page's corner; a thousandth of a degree a pixel, from 80 west, 44 north.
  canvas = { style: { cursor: "" }, getBoundingClientRect: () => ({ left: 100, top: 100 }) };
  container = document.createElement("div");
  getContainer() {
    return this.container;
  }
  getCanvas() {
    return this.canvas;
  }
  unproject([x, y]: [number, number]) {
    return { lng: -80 + x / 1000, lat: 44 - y / 1000 };
  }
  getMaxBounds() {
    const [west, south, east, north] = this.options.maxBounds as number[];
    return { getWest: () => west, getSouth: () => south, getEast: () => east, getNorth: () => north };
  }
  // A handler for one of its layers is kept as "event:layer".
  on(event: string, layerOrHandler: string | ((e: unknown) => void), handler?: (e: unknown) => void) {
    const key = typeof layerOrHandler === "string" ? `${event}:${layerOrHandler}` : event;
    (this.handlers[key] ??= []).push(typeof layerOrHandler === "string" ? handler! : layerOrHandler);
    return this;
  }
  once(event: string, handler: (e: unknown) => void) {
    const only = (e: unknown) => {
      this.off(event, only);
      handler(e);
    };
    return this.on(event, only);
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
  fitBounds = vi.fn();
  flyTo = vi.fn();
  panBy = vi.fn();
  // Set while a flight is to be under way.
  moving = false;
  isMoving() {
    return this.moving;
  }
  // The other way round from `unproject`.
  project([lng, lat]: [number, number]) {
    return { x: Math.round((lng + 80) * 1000), y: Math.round((44 - lat) * 1000) };
  }
  images: Record<string, unknown> = {};
  hasImage(name: string) {
    return name in this.images;
  }
  addImage(name: string, image: unknown) {
    this.images[name] = image;
  }
  getZoom() {
    return 13;
  }
  remove() {
    this.removed = true;
    this.sources = {};
    this.fire("remove");
  }
}
class FakeAttribution {
  options: unknown;
  constructor(options: unknown) {
    this.options = options;
  }
}

// A marker's element is on the page while it is on the map.
class FakeMarker {
  constructor(private options: { element: HTMLElement }) {}
  setLngLat() {
    return this;
  }
  addTo() {
    document.body.append(this.options.element);
    return this;
  }
  remove() {
    this.options.element.remove();
  }
}

vi.mock("maplibre-gl", () => ({
  Marker: FakeMarker,
  Map: FakeMap,
  AttributionControl: FakeAttribution,
  LngLat: class { constructor(public lng: number, public lat: number) {} },
  addProtocol: (name: string) => protocols.push(name),
  setWorkerUrl: vi.fn(),
}));
vi.mock("pmtiles", () => ({ Protocol: class { tile = () => undefined; } }));

const { default: WorldMap } = await import("./WorldMap");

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
  when: "now",
  faded: 0,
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
  pin_type: null,
  details_shown: false,
  quests: [],
  notes: "",
  when: "now",
  faded: 0,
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

  it("draws a domain as a thick border with little inside, in its own colour, dashed if secret (#1628)", () => {
    const { map } = draw();
    act(() => map.fire("load"));
    type Drawn = { id: string; filter?: unknown; paint: Record<string, unknown> };
    const layer = (id: string) => map.layers.find((l) => l.id === id) as Drawn;
    const claim = ["==", ["get", "style"], "claim"];
    const rack = ["==", ["get", "style"], "rack"];
    expect(layer("areas-line").paint["line-width"]).toEqual(["case", ["any", rack, claim], 4, 2]);
    expect(layer("areas-dashed").paint["line-width"]).toEqual(["case", claim, 4, 2]);
    expect(JSON.stringify(layer("areas-dashed").filter)).toContain("secret");
    // By its layer, and fainter as it fades (#1637), as its border and a pin's mark are: never its name.
    const strength = ["coalesce", ["get", "strength"], 1];
    const [times, opacity, faint] = layer("areas-fill").paint["fill-opacity"] as [string, unknown[], unknown];
    expect([times, faint]).toEqual(["*", strength]);
    for (const id of ["areas-line", "areas-dashed", "areas-dotted"]) expect(layer(id).paint["line-opacity"]).toEqual(strength);
    expect(layer("pins").paint["circle-opacity"]).toEqual(strength);
    expect(layer("pins-types").paint["icon-opacity"]).toEqual(strength);
    expect(JSON.stringify([layer("areas-names").paint, layer("pins-names").paint])).not.toContain("strength");
    expect(opacity[opacity.indexOf("claims") + 1]).toBeLessThan(opacity[opacity.indexOf("territories") + 1] as number);
    expect(JSON.stringify(layer("areas-fill").paint["fill-color"])).toContain('["get","colour"]');
  });

  it("pans and zooms out past its part of the world, by that part's longer side on every side (#1548)", () => {
    const { map } = draw();
    const [west, south, east, north] = map.options.maxBounds as number[];
    expect(west).toBeCloseTo(-80.1);
    expect(south).toBeCloseTo(43.0);
    expect(east).toBeCloseTo(-78.6);
    expect(north).toBeCloseTo(44.4);
  });

  it("closer in, stays on its tiles, and on what is put past them (#1604)", () => {
    const size = [vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400), vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400)];
    const { map, rerender } = draw();
    const keep = map.options.transformConstrain as (centre: { lng: number; lat: number }, zoom: number) => { center: { lng: number }; zoom: number };
    const half = (400 / (512 * 2 ** 13)) * 180;
    const east = keep({ lng: -78, lat: 43.65 }, 13);
    expect(east.zoom).toBe(13);
    expect(east.center.lng).toBeCloseTo(-79.1 - half);
    rerender(<WorldMap name="Toronto" style="/api/world-maps/areas/a1/style.json" where={where} areas={[]} pins={[{ ...haven, x: -78.9 }]} chosen={null} onChoose={vi.fn()} />);
    expect(made).toHaveLength(1);
    expect(keep({ lng: -78, lat: 43.65 }, 13).center.lng).toBeCloseTo(-78.9 - half);
    size.forEach((s) => s.mockRestore());
  });

  it("fits the map's own place again with Show the whole map, not the room around it", () => {
    const { map } = draw();
    const jumped = vi.spyOn(map, "jumpTo");
    fireEvent.click(screen.getByRole("button", { name: "Show the whole map" }));
    expect(jumped).toHaveBeenCalledWith({ center: [-79.38, 43.65], zoom: 13 });
  });

  it("goes to a place asked for once it has loaded: a pin with its streets, an area whole, each once (#1605)", () => {
    const at = (going: { points: [number, number][] } | null) => (
      <WorldMap name="Toronto" style="/api/world-maps/areas/a1/style.json" where={where} areas={[district]} pins={[haven]} chosen={null} going={going} onChoose={vi.fn()} />
    );
    const pin = { points: [[haven.x, haven.y]] as [number, number][] };
    const { rerender } = render(at(pin));
    const map = made[made.length - 1]!;
    expect(map.flyTo).not.toHaveBeenCalled();
    act(() => map.fire("load"));
    expect(map.flyTo).toHaveBeenCalledWith(expect.objectContaining({ center: [-79.38, 43.65], zoom: 16 }));
    rerender(at(pin));
    expect(map.flyTo).toHaveBeenCalledTimes(1);
    rerender(at({ ...pin }));
    expect(map.flyTo).toHaveBeenCalledTimes(2);
    rerender(at({ points: district.points as [number, number][] }));
    expect(map.fitBounds).toHaveBeenLastCalledWith([-79.4, 43.6, -79.3, 43.7], expect.objectContaining({ maxZoom: 17 }));
  });

  it("brings a pin out from under its card, gone to or tapped, as the card opens and grows (#1608)", () => {
    // jsdom lays nothing out: a phone's map.
    const wide = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(360);
    const high = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    // 100 px across and 100 down, by the stand-in's reckoning.
    const pin = { ...haven, x: -79.9, y: 43.9 };
    const at = (card: { right: number; bottom: number } | null, going: { points: [number, number][] } | null = null) => (
      <WorldMap name="Toronto" style="/api/world-maps/areas/a1/style.json" where={where} areas={[]} pins={[pin]} chosen={card && { what: "pin", id: pin.id }} card={card} going={going} onChoose={vi.fn()} />
    );
    const { rerender } = render(at(null));
    const map = made[made.length - 1]!;
    act(() => map.fire("load"));
    // Tapped: under the card, it goes to the middle of what is left below; the map moves up by that much less.
    rerender(at({ right: 296, bottom: 180 }));
    expect(map.panBy).toHaveBeenLastCalledWith([-0, -230], expect.anything());
    rerender(at({ right: 296, bottom: 60 }));
    expect(map.panBy).toHaveBeenCalledTimes(1);
    // Gone to: it lands there, and again once the card has grown on the way.
    map.moving = true;
    const going = { points: [[pin.x, pin.y]] as [number, number][] };
    rerender(at({ right: 296, bottom: 100 }, going));
    expect(map.flyTo).toHaveBeenLastCalledWith(expect.not.objectContaining({ offset: expect.anything() }));
    rerender(at({ right: 296, bottom: 264 }, going));
    expect(map.flyTo).toHaveBeenLastCalledWith(expect.objectContaining({ center: [pin.x, pin.y], zoom: 16, offset: [0, 132] }));
    // Landed, it is moved no more than it needs.
    act(() => map.fire("moveend"));
    rerender(at({ right: 296, bottom: 264 }, going));
    expect(map.flyTo).toHaveBeenCalledTimes(2);
    wide.mockRestore();
    high.mockRestore();
  });

  it("draws a pin with a type as its layer's circle with the type's icon in it, made once (#1608)", () => {
    const strokes: unknown[] = [];
    const pen = new Proxy({}, { get: (_, key) => (key === "getImageData" ? () => "a mark" : (...given: unknown[]) => key === "stroke" && strokes.push(given[0])), set: () => true });
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen as never);
    vi.stubGlobal("Path2D", class { constructor(public d: string) {} });
    const typed = { ...haven, pin_type: "church" as const };
    const at = (pins: MapPinOut[]) => <WorldMap name="Toronto" style="/api/world-maps/areas/a1/style.json" where={where} areas={[]} pins={pins} chosen={null} onChoose={vi.fn()} />;
    const { rerender } = render(at([typed]));
    const map = made[made.length - 1]!;
    act(() => map.fire("load"));
    expect(map.images).toEqual({ "havens-church": "a mark" });
    expect((map.sources.pins!.data as { features: { properties: { mark: string } }[] }).features[0]!.properties.mark).toBe("havens-church");
    rerender(at([typed, { ...typed, id: "h2" }, { ...haven, id: "h3", pin_type: "docks" }, { ...haven, id: "h4" }]));
    expect(Object.keys(map.images)).toEqual(["havens-church", "havens-docks"]);
    expect(strokes.filter(Boolean)).toHaveLength(2);
    canvas.mockRestore();
    vi.unstubAllGlobals();
  });

  it("flies a controlled location's flags from its pin, an image for each clan's colours, and a tap on one is on its pin (#1655)", () => {
    const fills: unknown[] = [];
    const pen = new Proxy({} as Record<string, unknown>, {
      get: (_, key) => (key === "getImageData" ? () => "flags" : () => undefined),
      set: (_, key, value) => (key === "fillStyle" && fills.push(value), true),
    });
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen as never);
    vi.stubGlobal("Path2D", class { constructor(public d: string) {} });
    const by = (...colours: (string | null)[]) => ({ since: null, by: colours.map((colour, i) => ({ character_id: `c${i}`, name: `C${i}`, clan: colour && "Toreador", colour })) });
    const held = (id: string, ...colours: (string | null)[]): MapPinOut => ({ ...haven, id, control: by(...colours) });
    const at = (pins: MapPinOut[]) => <WorldMap name="Toronto" style="/api/world-maps/areas/a1/style.json" where={where} areas={[]} pins={pins} chosen={null} onChoose={vi.fn()} />;
    const { rerender } = render(at([haven, held("h2", "#e72b99")]));
    const map = made[made.length - 1]!;
    act(() => map.fire("load"));
    const flags = () => (map.sources.pins!.data as { features: { properties: { flag?: string } }[] }).features.map((f) => f.properties.flag);
    expect(flags()).toEqual([undefined, "flag-#e72b99"]);
    expect(Object.keys(map.images)).toEqual(["flag-#e72b99"]);
    expect(map.getLayer("pins-flags")!.filter).toEqual(["has", "flag"]);
    // As it plays through time: changing hands, and shared with someone of no clan.
    rerender(at([held("h1", "#e72b99"), held("h2", "#1f77b4", null)]));
    expect(flags()).toEqual(["flag-#e72b99", "flag-#1f77b4-empty"]);
    expect(Object.keys(map.images)).toEqual(["flag-#e72b99", "flag-#1f77b4-empty"]);
    expect(fills.slice(0, 2)).toEqual(["#e72b99", "#1f77b4"]);
    const asked = vi.spyOn(map, "queryRenderedFeatures" as never);
    act(() => map.fire("click", { point: { x: 1, y: 1 } }));
    expect(asked).toHaveBeenCalledWith({ x: 1, y: 1 }, { layers: expect.arrayContaining(["pins-flags"]) });
    canvas.mockRestore();
    vi.unstubAllGlobals();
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
    expect(map.layers.map((l) => l.id)).toEqual(["areas-fill", "areas-line", "areas-dashed", "areas-dotted", "areas-chosen", "areas-names", "feeding", "pins-hit", "pins-flags", "pins", "pins-types", "pins-chosen", "pins-unlocked", "pins-names", "news-hit", "news"]);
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

  it("marks each spot where news happened, over the pins, and a tap on it chooses its newest story (#1639)", () => {
    const pen = new Proxy({}, { get: (_, key) => (key === "getImageData" ? () => "a mark" : () => undefined), set: () => true });
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen as never);
    vi.stubGlobal("Path2D", class {});
    const fire: MapStoryOut = { id: "s1", title: "Fire", agency: "The Herald", colour: "#8b1e1e", x: -79.38, y: 43.65, starts_on: "2026-12-01", ends_on: null, when: "now", fade_days: null, faded: 0 };
    const onChoose = vi.fn();
    const at = (stories: MapStoryOut[], onPoint?: () => void) => <WorldMap name="Toronto" style="/api/world-maps/areas/a1/style.json" where={where} areas={[]} pins={[haven]} stories={stories} chosen={null} onChoose={onChoose} onPoint={onPoint} />;
    const { rerender } = render(at([fire, { ...fire, id: "s2" }, { ...fire, id: "s3", y: 43.66, colour: "#204080" }]));
    const map = made[made.length - 1]!;
    act(() => map.fire("load"));
    expect(Object.keys(map.images)).toEqual(["news-#8b1e1e-2", "news-#204080-1"]);
    const drawn = () => (map.sources.news!.data as { features: { properties: { id: string } }[] }).features.map((f) => f.properties.id);
    expect(drawn()).toEqual(["s3", "s1"]);
    map.hits = [{ properties: { what: "pin", id: "h1" } }, { properties: { what: "story", id: "s1" } }];
    map.fire("click", { point: { x: 1, y: 1 } });
    expect(onChoose).toHaveBeenLastCalledWith({ what: "story", id: "s1" });
    // While a pin is being placed, a tap there places it.
    const onPoint = vi.fn();
    rerender(at([], onPoint));
    expect(drawn()).toEqual([]);
    map.fire("click", { point: { x: 1, y: 1 }, lngLat: { lng: -79.38, lat: 43.65 } });
    expect(onPoint).toHaveBeenCalledWith(-79.38, 43.65);
    expect(onChoose).toHaveBeenCalledTimes(1);
    canvas.mockRestore();
    vi.unstubAllGlobals();
  });

  it("puts a cycle's feeding on its territories, under the pins, and a tap on it chooses the territory (#1626)", () => {
    const pen = new Proxy({}, { get: (_, key) => (key === "getImageData" ? () => "a plate" : () => undefined), set: () => true });
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen as never);
    vi.stubGlobal("Path2D", class {});
    const docks: FeedingMark = { id: "d1", x: -79.38, y: 43.65, count: "3/2", signs: ["crowded", "poached"], words: "" };
    const onChoose = vi.fn();
    const at = (feeding?: FeedingMark[]) => <WorldMap name="Toronto" style="/api/world-maps/areas/a1/style.json" where={where} areas={[district]} pins={[haven]} feeding={feeding} chosen={null} onChoose={onChoose} />;
    const { rerender } = render(at([docks, { ...docks, id: "d2" }]));
    const map = made[made.length - 1]!;
    act(() => map.fire("load"));
    expect(Object.keys(map.images)).toEqual(["feeding-3/2-crowded-poached"]);
    const drawn = () => (map.sources.feeding!.data as { features: { properties: { id: string }; geometry: { coordinates: number[] } }[] }).features;
    expect(drawn().map((f) => f.properties.id)).toEqual(["d1", "d2"]);
    expect(drawn()[0]!.geometry.coordinates).toEqual([-79.38, 43.65]);
    map.hits = [{ properties: { what: "area", id: "d1", image: "feeding-3/2-crowded-poached" } }];
    map.fire("click", { point: { x: 1, y: 1 } });
    expect(onChoose).toHaveBeenLastCalledWith({ what: "area", id: "d1" });
    rerender(at());
    expect(drawn()).toEqual([]);
    canvas.mockRestore();
    vi.unstubAllGlobals();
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
  type Finger = { identifier: number; clientX: number; clientY: number };
  const at = (lng: number, lat: number) => ({ lngLat: { lng, lat } });
  // Where a longitude and latitude are on the page.
  const spot = (lng: number, lat: number) => ({ clientX: 100 + (lng + 80) * 1000, clientY: 100 + (44 - lat) * 1000 });
  const finger = (identifier: number, lng: number, lat: number): Finger => ({ identifier, ...spot(lng, lat) });
  // A press on the map: the mouse's, with its main button unless told, or the fingers' on it, the last of them just landed.
  const press = (id: string, { button = 0, fingers = [] as Finger[] } = {}) => ({
    features: [{ properties: { id } }],
    points: fingers.length ? fingers : [{ x: 1, y: 1 }],
    originalEvent: { button, ...spot(-79.38, 43.65), touches: fingers, changedTouches: fingers.slice(-1) },
    preventDefault: vi.fn(),
  });
  // The mouse anywhere on the page, the main button held; and over the map, which hears of it too.
  const mouse = (type: "mousemove" | "mouseup", lng: number, lat: number, buttons = type === "mousemove" ? 1 : 0) =>
    fireEvent(document.body, new MouseEvent(type, { bubbles: true, button: 0, buttons, ...spot(lng, lat) }));
  const over = (map: FakeMap, type: "mousemove" | "mouseup", lng: number, lat: number, buttons?: number) => {
    map.fire(type, at(lng, lat));
    mouse(type, lng, lat, buttons);
  };
  // Fingers moving, lifting or taken by the browser; the map hears of those that landed on it, wherever they are.
  const touch = (map: FakeMap, type: "touchmove" | "touchend" | "touchcancel", changed: Finger[], still: Finger[] = []) => {
    const all = type === "touchmove" ? [...changed, ...still] : still;
    const mean = (key: "clientX" | "clientY") => (all.length ? all : changed).reduce((sum, f) => sum + f[key], 0) / (all.length || changed.length);
    map.fire(type, { points: all, ...at(-80 + (mean("clientX") - 100) / 1000, 44 - (mean("clientY") - 100) / 1000) });
    // False where the page has kept the browser from making a tap of it.
    return fireEvent(document.body, Object.assign(new Event(type, { bubbles: true, cancelable: type === "touchend" }), { changedTouches: changed, touches: all }));
  };
  // The click the browser makes of a press on the pin and its release: MapLibre passes it on
  // if it hears of it and the two were close enough together.
  const click = (map: FakeMap, lng: number, lat: number) => {
    const [from, to] = [spot(-79.38, 43.65), spot(lng, lat)];
    const heard = () => {
      if (Math.hypot(to.clientX - from.clientX, to.clientY - from.clientY) >= ((map.options.clickTolerance as number | undefined) ?? 3)) return;
      map.hits = [{ properties: { what: "pin", id: "h1" } }];
      map.fire("click", { point: { x: 1, y: 1 }, ...at(lng, lat) });
    };
    document.body.addEventListener("click", heard, { once: true });
    fireEvent.click(document.body, to);
    document.body.removeEventListener("click", heard);
  };
  const place = (map: FakeMap) => (map.sources.pins!.data as { features: { geometry: { coordinates: number[] } }[] }).features[0]!.geometry.coordinates;
  const near = (lng: number, lat: number) => [expect.closeTo(lng, 6), expect.closeTo(lat, 6)];
  const movable = { ...haven, movable: true };
  // A map with a pin the viewer may move, unlocked unless told, loaded; and how many listeners for a drag it has left on the page.
  function ready({ unlocked = "h1" as string | null, ...more }: Partial<Parameters<typeof WorldMap>[0]> = {}) {
    const left: string[] = [];
    const gone = (type: string) => left.includes(type) && left.splice(left.indexOf(type), 1);
    const [add, remove] = [window.addEventListener.bind(window), window.removeEventListener.bind(window)];
    vi.spyOn(window, "addEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (/^(mouse|touch|pointer)/.test(type)) {
        left.push(type);
        // Taken off with its signal, as well as by hand.
        if (typeof options === "object") options.signal?.addEventListener("abort", () => gone(type));
      }
      add(type, listener, options);
    });
    vi.spyOn(window, "removeEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
      gone(type);
      remove(type, listener, options);
    });
    const [onDrag, onChoose] = [vi.fn(), vi.fn()];
    const pins = [movable];
    const areas: MapAreaOut[] = [];
    const drawn = (free: string | null) => <WorldMap name="Toronto" style="/s.json" where={where} areas={areas} pins={pins} chosen={null} onChoose={onChoose} unlocked={free} onDrag={onDrag} {...more} />;
    const shown = render(drawn(unlocked));
    const map = made[made.length - 1]!;
    act(() => map.fire("load"));
    return { ...shown, map, onDrag, onChoose, left, lock: () => shown.rerender(drawn(null)) };
  }
  afterEach(async () => {
    // The click that would end a drag is listened for until the next timer.
    await new Promise((done) => setTimeout(done));
    vi.restoreAllMocks();
  });

  it("leaves a pin that is locked to the map's pan, and a tap chooses it (#1627)", () => {
    const { map, onDrag, onChoose, left } = ready({ unlocked: null });
    for (const [type, fingers] of [["mousedown", []], ["touchstart", [finger(7, -79.38, 43.65)]]] as const) {
      const down = press("h1", { fingers: [...fingers] });
      map.fire(`${type}:pins-hit`, down);
      expect(down.preventDefault).not.toHaveBeenCalled();
      over(map, "mousemove", -79.37, 43.66);
      over(map, "mouseup", -79.37, 43.66);
    }
    expect(place(map)).toEqual([-79.38, 43.65]);
    expect(onDrag).not.toHaveBeenCalled();
    expect(left).toEqual([]);
    expect(map.filters["pins-unlocked"]).toEqual(["==", ["get", "id"], ""]);
    click(map, -79.38, 43.65);
    expect(onChoose.mock.calls).toEqual([[{ what: "pin", id: "h1" }]]);
  });

  it("rings the unlocked pin, and moves it with the arrow keys and Enter, or puts it back when it is locked (#1627)", () => {
    const { map, onDrag, lock } = ready();
    expect(map.filters["pins-unlocked"]).toEqual(["==", ["get", "id"], "h1"]);
    const button = screen.getByRole("button", { name: "Agnes's flat, unlocked to move" });
    expect(document.activeElement).toBe(button);
    // Enter before it has moved puts nothing anywhere.
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyDown(button, { key: "ArrowRight" });
    fireEvent.keyDown(button, { key: "ArrowUp" });
    expect(place(map)).toEqual(near(-79.37, 43.66));
    expect(onDrag).not.toHaveBeenCalled();
    fireEvent.keyDown(button, { key: "Enter" });
    expect(onDrag.mock.calls).toEqual([[movable, ...near(-79.37, 43.66)]]);
    fireEvent.keyDown(button, { key: "ArrowRight" });
    lock();
    expect(place(map)).toEqual([-79.38, 43.65]);
    expect(onDrag).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Agnes's flat, unlocked to move" })).toBeNull();
  });

  it("puts the pin back, saving nothing, when Escape is pressed in the middle of a drag (#1627)", () => {
    const { map, onDrag, left } = ready();
    map.fire("mousedown:pins-hit", press("h1"));
    over(map, "mousemove", -79.37, 43.66);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(place(map)).toEqual([-79.38, 43.65]);
    over(map, "mouseup", -79.37, 43.66);
    expect(onDrag).not.toHaveBeenCalled();
    expect(left).toEqual([]);
  });

  it("while a pin is unlocked, a tap says where it goes, on an area too; one on it does nothing, and one on another pin chooses that (#1627)", () => {
    const onPoint = vi.fn();
    const { map, onChoose } = ready({ onPoint });
    const tap = (...hits: { what: string; id: string }[]) => {
      map.hits = hits.map((properties) => ({ properties }));
      map.fire("click", { point: { x: 1, y: 1 }, ...at(-79.4, 43.6) });
    };
    tap({ what: "pin", id: "other" }, { what: "pin", id: "h1" });
    expect(onChoose).not.toHaveBeenCalled();
    expect(onPoint).not.toHaveBeenCalled();
    tap({ what: "area", id: "d1" });
    expect(onPoint.mock.calls).toEqual([[-79.4, 43.6]]);
    tap({ what: "pin", id: "other" }, { what: "area", id: "d1" });
    expect(onChoose.mock.calls).toEqual([[{ what: "pin", id: "other" }]]);
    expect(onPoint).toHaveBeenCalledTimes(1);
  });

  it("drags the unlocked pin, without panning, and says where it was let go", () => {
    const { map, onDrag, left } = ready();
    const down = press("h1");
    map.fire("mousedown:pins-hit", down);
    expect(down.preventDefault).toHaveBeenCalled();
    over(map, "mousemove", -79.37, 43.66);
    expect(place(map)).toEqual(near(-79.37, 43.66));
    over(map, "mouseup", -79.37, 43.66);
    expect(onDrag.mock.calls).toEqual([[movable, ...near(-79.37, 43.66)]]);
    expect(left).toEqual([]);
  });

  it("ends the drag where the mouse is let go outside the map, saved once, and the pin follows it no more (#1590)", () => {
    const { map, onDrag, left } = ready();
    map.fire("mousedown:pins-hit", press("h1"));
    over(map, "mousemove", -79.37, 43.66);
    // Past the map's top left corner, where only the page hears of the mouse.
    mouse("mousemove", -80.05, 44.05);
    expect(place(map)).toEqual(near(-80.05, 44.05));
    mouse("mouseup", -80.05, 44.05);
    expect(onDrag.mock.calls).toEqual([[movable, ...near(-80.05, 44.05)]]);
    expect(left).toEqual([]);
    // Back over the map, and a click there.
    over(map, "mousemove", -79.4, 43.6, 0);
    over(map, "mouseup", -79.4, 43.6);
    expect(place(map)).toEqual(near(-80.05, 44.05));
    expect(onDrag).toHaveBeenCalledTimes(1);
  });

  it("keeps a pin let go of far away within what the map pans to, as a picture keeps one within its edges (#1590)", () => {
    const { map, onDrag } = ready();
    map.fire("mousedown:pins-hit", press("h1"));
    mouse("mousemove", -90, 60);
    mouse("mouseup", -90, 60);
    expect(onDrag.mock.calls).toEqual([[movable, ...near(-80.1, 44.4)]]);
  });

  it("puts the pin back, saving nothing, when the mouse comes back with no button held (#1590)", () => {
    const { map, onDrag, left } = ready();
    map.fire("mousedown:pins-hit", press("h1"));
    over(map, "mousemove", -79.37, 43.66);
    over(map, "mousemove", -79.3, 43.7, 0);
    expect(place(map)).toEqual([-79.38, 43.65]);
    expect(map.canvas.style.cursor).toBe("");
    over(map, "mouseup", -79.3, 43.7);
    expect(onDrag).not.toHaveBeenCalled();
    expect(left).toEqual([]);
  });

  it("saves nothing for a press that doesn't move, and doesn't drag with another button (#1590)", () => {
    const { map, onDrag, left } = ready();
    map.fire("mousedown:pins-hit", press("h1"));
    over(map, "mouseup", -79.38, 43.65);
    map.fire("mousedown:pins-hit", press("h1", { button: 2 }));
    over(map, "mousemove", -79.37, 43.66, 2);
    expect(place(map)).toEqual([-79.38, 43.65]);
    expect(onDrag).not.toHaveBeenCalled();
    expect(left).toEqual([]);
  });

  it("takes a press that wanders less than on a picture map for a tap: it saves and moves nothing, and leaves the pin unlocked (#1593, #1627)", () => {
    const { map, onDrag, onChoose, left } = ready();
    map.fire("mousedown:pins-hit", press("h1"));
    over(map, "mousemove", -79.375, 43.65);
    expect(place(map)).toEqual([-79.38, 43.65]);
    over(map, "mouseup", -79.375, 43.65);
    click(map, -79.375, 43.65);
    // With a finger, whose tap the browser makes a click of where it landed.
    map.fire("touchstart:pins-hit", press("h1", { fingers: [finger(7, -79.38, 43.65)] }));
    touch(map, "touchmove", [finger(7, -79.377, 43.654)]);
    expect(place(map)).toEqual([-79.38, 43.65]);
    expect(touch(map, "touchend", [finger(7, -79.377, 43.654)])).toBe(true);
    click(map, -79.38, 43.65);
    expect(onChoose).not.toHaveBeenCalled();
    expect(onDrag).not.toHaveBeenCalled();
    expect(left).toEqual([]);
  });

  it("drags a pin moved further than a tap wanders, though it comes back near where it was, and doesn't choose it (#1593)", async () => {
    const { map, onDrag, onChoose, lock } = ready();
    map.fire("mousedown:pins-hit", press("h1"));
    over(map, "mousemove", -79.373, 43.65);
    expect(place(map)).toEqual(near(-79.373, 43.65));
    over(map, "mousemove", -79.379, 43.65);
    expect(place(map)).toEqual(near(-79.379, 43.65));
    over(map, "mouseup", -79.379, 43.65);
    click(map, -79.379, 43.65);
    expect(onDrag.mock.calls).toEqual([[movable, ...near(-79.379, 43.65)]]);
    expect(onChoose).not.toHaveBeenCalled();
    // With a finger, no tap is made of it.
    map.fire("touchstart:pins-hit", press("h1", { fingers: [finger(7, -79.38, 43.65)] }));
    touch(map, "touchmove", [finger(7, -79.373, 43.65)]);
    touch(map, "touchmove", [finger(7, -79.379, 43.65)]);
    expect(touch(map, "touchend", [finger(7, -79.379, 43.65)])).toBe(false);
    expect(onDrag).toHaveBeenCalledTimes(2);
    // The next click is a tap again, also when the browser made none of the drag.
    map.fire("mousedown:pins-hit", press("h1"));
    over(map, "mousemove", -79.3, 43.6);
    over(map, "mouseup", -79.3, 43.6);
    await new Promise((done) => setTimeout(done));
    lock();
    click(map, -79.38, 43.65);
    expect(onChoose).toHaveBeenCalledTimes(1);
  });

  it("follows the finger that pressed the pin, saved once where it lifts, with a second finger down or not (#1590)", () => {
    const { map, onDrag, left } = ready();
    const [first, second] = [finger(7, -79.38, 43.65), finger(8, -79.2, 43.5)];
    map.fire("touchstart:pins-hit", press("h1", { fingers: [first] }));
    touch(map, "touchmove", [finger(7, -79.37, 43.66)]);
    expect(place(map)).toEqual(near(-79.37, 43.66));
    // The second is kept from pinching or panning the map, and moves and lifts without moving or dropping the pin.
    const landed = press("h1", { fingers: [first, second] });
    map.fire("touchstart", landed);
    map.fire("touchstart:pins-hit", landed);
    expect(landed.preventDefault).toHaveBeenCalled();
    touch(map, "touchmove", [finger(8, -79.1, 43.4)], [finger(7, -79.37, 43.66)]);
    touch(map, "touchend", [finger(8, -79.1, 43.4)], [finger(7, -79.37, 43.66)]);
    expect(place(map)).toEqual(near(-79.37, 43.66));
    expect(onDrag).not.toHaveBeenCalled();
    touch(map, "touchmove", [finger(7, -79.36, 43.67)]);
    touch(map, "touchend", [finger(7, -79.36, 43.67)]);
    expect(onDrag.mock.calls).toEqual([[movable, ...near(-79.36, 43.67)]]);
    expect(left).toEqual([]);
    // Two fingers are the map's again.
    const pinch = press("h1", { fingers: [first, second] });
    map.fire("touchstart", pinch);
    map.fire("touchstart:pins-hit", pinch);
    expect(pinch.preventDefault).not.toHaveBeenCalled();
  });

  it("puts the pin back, saving nothing, when the browser cancels the touch (#1590)", () => {
    const { map, onDrag, left } = ready();
    map.fire("touchstart:pins-hit", press("h1", { fingers: [finger(7, -79.38, 43.65)] }));
    touch(map, "touchmove", [finger(7, -79.37, 43.66)]);
    touch(map, "touchcancel", [finger(7, -79.37, 43.66)]);
    expect(place(map)).toEqual([-79.38, 43.65]);
    touch(map, "touchend", [finger(7, -79.37, 43.66)]);
    expect(onDrag).not.toHaveBeenCalled();
    expect(left).toEqual([]);
  });

  it("gives up a drag when the map is taken down in the middle of it (#1590)", () => {
    const { map, onDrag, left, unmount } = ready();
    map.fire("mousedown:pins-hit", press("h1"));
    over(map, "mousemove", -79.37, 43.66);
    unmount();
    expect(left).toEqual([]);
    over(map, "mousemove", -79.36, 43.67);
    over(map, "mouseup", -79.36, 43.67);
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("leaves a pin the viewer may not move to the map's pan", () => {
    const onDrag = vi.fn();
    render(<WorldMap name="Toronto" style="/s.json" where={where} areas={[]} pins={[haven]} chosen={null} onChoose={vi.fn()} unlocked="h1" onDrag={onDrag} />);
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
    const editing: Editing = { tool: { kind: "draw", points: [] }, area: null, snapped: null, tap, tapDraft: vi.fn(), dragDraft: vi.fn(), tapPoint: vi.fn(), dragPoint: vi.fn() };
    const { rerender } = render(<WorldMap name="Toronto" style="/s.json" where={where} areas={[]} pins={[]} chosen={null} onChoose={vi.fn()} editing={editing} />);
    const map = made[made.length - 1]!;
    // Nothing of theirs on a map still loading; then on it, with no part of the app still to fetch.
    expect(map.handlers.click).toHaveLength(1);
    act(() => map.fire("load"));
    expect(map.layers.map((l) => l.id)).toContain("edit-draft");
    map.fire("click", { point: { x: 1, y: 1 }, lngLat: { lng: -79.39, lat: 43.64 } });
    expect(tap).toHaveBeenCalledWith([-79.39, 43.64], expect.anything());
    // Done: they go, and the map stays.
    rerender(<WorldMap name="Toronto" style="/s.json" where={where} areas={[]} pins={[]} chosen={null} onChoose={vi.fn()} />);
    expect(map.layers.map((l) => l.id)).not.toContain("edit-draft");
    expect(map.handlers.click).toHaveLength(1);
    expect(made).toHaveLength(1);
  });
});
