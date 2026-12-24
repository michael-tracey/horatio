import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Reach } from "./borders";
import type { Editing, Tool } from "./mapEdit";

// MapLibre draws with WebGL, which jsdom hasn't: stand-ins for the map and its markers
// record what they are asked, and play a drag back when the test says.
const markers: FakeMarker[] = [];
class FakeMarker {
  element: HTMLElement;
  draggable: boolean;
  at: [number, number] = [0, 0];
  handlers: Record<string, (() => void)[]> = {};
  removed = false;
  constructor({ element, draggable }: { element: HTMLElement; draggable: boolean }) {
    this.element = element;
    this.draggable = draggable;
    markers.push(this);
  }
  setLngLat(at: [number, number]) {
    this.at = at;
    return this;
  }
  getLngLat() {
    return { lng: this.at[0], lat: this.at[1] };
  }
  addTo() {
    document.body.appendChild(this.element);
    return this;
  }
  on(event: string, handler: () => void) {
    (this.handlers[event] ??= []).push(handler);
    return this;
  }
  drag(to: [number, number]) {
    this.at = to;
    for (const event of ["dragstart", "drag"]) for (const h of this.handlers[event] ?? []) h();
    for (const h of this.handlers.dragend ?? []) h();
  }
  remove() {
    this.removed = true;
    this.element.remove();
  }
}
vi.mock("maplibre-gl", () => ({ Marker: FakeMarker }));

class FakeMap {
  handlers: Record<string, ((e: unknown) => void)[]> = {};
  sources: Record<string, { data: unknown; setData: (d: unknown) => void }> = {};
  layers: string[] = [];
  doubleClickZoom = { on: true, disable: () => (this.doubleClickZoom.on = false), enable: () => (this.doubleClickZoom.on = true) };
  canvas = document.createElement("canvas");
  on(event: string, handler: (e: unknown) => void) {
    (this.handlers[event] ??= []).push(handler);
  }
  off(event: string, handler: (e: unknown) => void) {
    this.handlers[event] = (this.handlers[event] ?? []).filter((h) => h !== handler);
  }
  fire(event: string, e: unknown) {
    for (const h of this.handlers[event] ?? []) h(e);
  }
  getCanvas() {
    return this.canvas;
  }
  container = document.createElement("div");
  getContainer() {
    return this.container;
  }
  // Ten thousand pixels to a degree.
  project([lng, lat]: [number, number]) {
    return { x: lng * 10_000, y: -lat * 10_000 };
  }
  addSource(id: string, source: { data: unknown }) {
    const entry = { data: source.data, setData: (d: unknown) => (entry.data = d) };
    this.sources[id] = entry;
  }
  getSource(id: string) {
    return this.sources[id];
  }
  removeSource(id: string) {
    delete this.sources[id];
  }
  addLayer(layer: { id: string }) {
    this.layers.push(layer.id);
  }
  getLayer(id: string) {
    return this.layers.includes(id) ? { id } : undefined;
  }
  removeLayer(id: string) {
    this.layers = this.layers.filter((l) => l !== id);
  }
}

afterEach(() => {
  cleanup();
  markers.length = 0;
});

function editing(tool: Tool, over: Partial<Editing> = {}): Editing {
  return {
    tool,
    area: null,
    snapped: null,
    tap: vi.fn(),
    tapDraft: vi.fn(),
    dragDraft: vi.fn(),
    tapPoint: vi.fn(),
    dragPoint: vi.fn(),
    ...over,
  };
}

async function tools(map: FakeMap, e: Editing) {
  const { default: WorldMapTools } = await import("./WorldMapTools");
  return render(<WorldMapTools map={map as never} editing={e} />);
}

describe("the staff's tools on a real-world map (#1522)", () => {
  it("take taps on the map as points while drawing, with no double-tap zoom, and draw the shape so far", async () => {
    const map = new FakeMap();
    const e = editing({
      kind: "draw",
      points: [
        [-79.4, 43.65],
        [-79.38, 43.65],
        [-79.38, 43.66],
      ],
    });
    const shown = await tools(map, e);
    map.fire("click", { lngLat: { lng: -79.39, lat: 43.67 } });
    expect(e.tap).toHaveBeenCalledWith([-79.39, 43.67], expect.objectContaining({ within: 10 }));
    expect(map.doubleClickZoom.on).toBe(false);
    expect((map.sources["edit-draft"]!.data as { features: { geometry: { type: string } }[] }).features[0]!.geometry.type).toBe("LineString");

    // Three points: the first finishes the shape.
    expect(markers.map((m) => m.element.getAttribute("aria-label"))).toEqual(["Finish the shape at its first point", "Point 2 of the new shape", "Point 3 of the new shape"]);
    markers[0]!.element.click();
    expect(e.tapDraft).toHaveBeenCalledWith(0);

    shown.unmount();
    expect(map.doubleClickZoom.on).toBe(true);
    expect(map.handlers.click).toEqual([]);
    expect(map.layers).toEqual([]);
    expect(markers.every((m) => m.removed)).toBe(true);
  });

  it("let the chosen area's points be dragged, and leave taps to choose places while looking", async () => {
    const map = new FakeMap();
    const e = editing(
      { kind: "look" },
      {
        area: {
          id: "d1",
          name: "Harbourfront",
          points: [
            [-79.39, 43.64],
            [-79.37, 43.64],
            [-79.37, 43.645],
          ],
          vertex: 1,
        },
      },
    );
    await tools(map, e);
    expect(map.handlers.click ?? []).toEqual([]);
    expect(markers.map((m) => [m.element.getAttribute("aria-label"), m.element.getAttribute("aria-pressed")])).toEqual([
      ["Point 1 of Harbourfront", "false"],
      ["Point 2 of Harbourfront", "true"],
      ["Point 3 of Harbourfront", "false"],
    ]);
    expect(markers.every((m) => m.draggable)).toBe(true);
    markers[2]!.drag([-79.36, 43.646]);
    expect(e.dragPoint).toHaveBeenLastCalledWith(2, [-79.36, 43.646], true, expect.objectContaining({ within: 10 }));
    // The click that ends a drag isn't a tap.
    markers[2]!.element.click();
    expect(e.tapPoint).not.toHaveBeenCalled();
  });

  it("put a dragged point where it snapped, ringed, and let it go from where the finger was (#1624)", async () => {
    const map = new FakeMap();
    const points: [number, number][] = [
      [-79.39, 43.64],
      [-79.37, 43.64],
      [-79.37, 43.645],
    ];
    const corner: [number, number] = [-79.36, 43.65];
    const dragPoint = vi.fn((_at: number, _p: [number, number], _done: boolean, _by: Reach) => corner);
    const e = editing({ kind: "look" }, { area: { id: "d1", name: "Harbourfront", points, vertex: null }, snapped: points[1], dragPoint });
    await tools(map, e);
    expect(markers.map((m) => m.element.hasAttribute("data-snapped"))).toEqual([false, true, false]);

    map.container.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch" }));
    markers[2]!.drag([-79.361, 43.651]);
    expect(markers[2]!.at).toEqual(corner);
    expect(dragPoint.mock.calls.map(([at, p, done, by]) => [at, p, done, by.within])).toEqual([
      [2, [-79.361, 43.651], false, 20],
      [2, [-79.361, 43.651], true, 20],
    ]);
    const [x, y] = dragPoint.mock.calls[0]![3].on([1, 2]);
    expect([x, y]).toEqual([10_000, -20_000]);
  });
});
