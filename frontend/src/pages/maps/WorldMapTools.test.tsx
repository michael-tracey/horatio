import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    for (const event of ["dragstart", "drag"]) for (const h of this.handlers[event] ?? []) h();
    this.at = to;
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
    pin: null,
    tap: vi.fn(),
    tapDraft: vi.fn(),
    dragDraft: vi.fn(),
    tapPoint: vi.fn(),
    dragPoint: vi.fn(),
    dragPin: vi.fn(),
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
    expect(e.tap).toHaveBeenCalledWith([-79.39, 43.67]);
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

  it("let the chosen area's points and the chosen pin be dragged, and leave taps to choose places while looking", async () => {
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
        pin: { id: "p1", name: "Opera House", at: [-79.38, 43.65] },
      },
    );
    await tools(map, e);
    expect(map.handlers.click ?? []).toEqual([]);
    expect(markers.map((m) => [m.element.getAttribute("aria-label"), m.element.getAttribute("aria-pressed")])).toEqual([
      ["Point 1 of Harbourfront", "false"],
      ["Point 2 of Harbourfront", "true"],
      ["Point 3 of Harbourfront", "false"],
      ["Move Opera House", null],
    ]);
    expect(markers.every((m) => m.draggable)).toBe(true);
    markers[2]!.drag([-79.36, 43.646]);
    expect(e.dragPoint).toHaveBeenLastCalledWith(2, [-79.36, 43.646], true);
    // The click that ends a drag isn't a tap.
    markers[2]!.element.click();
    expect(e.tapPoint).not.toHaveBeenCalled();
    markers[3]!.drag([-79.381, 43.651]);
    expect(e.dragPin).toHaveBeenLastCalledWith([-79.381, 43.651], true);
  });
});
