import { Marker, type GeoJSONSource, type Map as Maplibre, type MapMouseEvent } from "maplibre-gl";
import { useEffect, useRef } from "react";
import type { Editing, Point } from "./mapEdit";

/*
 * The staff's tools on a real-world map (#1522), on the MapLibre map WorldMap made: taps
 * on the map while drawing or placing a pin, the shape being drawn as a dashed line, and
 * handles (MapLibre markers, 44 px across) for its points, the chosen area's points and
 * the chosen pin, each dragged by MapLibre itself. Loaded with MapLibre, only for a world map.
 */

type HandleSpec = {
  key: string;
  at: Point;
  label: string;
  strong?: boolean;
  chosen?: boolean;
  onTap?: () => void;
  onDrag: (p: Point, done: boolean) => void;
};

/** The handles to show for what is being done. */
export function handles(editing: Editing): HandleSpec[] {
  const { tool, area, pin } = editing;
  if (tool.kind === "draw" || tool.kind === "drawn") {
    return tool.points.map((p, i) => {
      const closes = i === 0 && tool.kind === "draw" && tool.points.length >= 3;
      return {
        key: `draft-${i}`,
        at: p,
        strong: closes,
        label: closes ? "Finish the shape at its first point" : `Point ${i + 1} of the new shape`,
        onTap: () => editing.tapDraft(i),
        onDrag: (q) => editing.dragDraft(i, q),
      };
    });
  }
  if (tool.kind === "pin") return tool.at ? [{ key: "new-pin", at: tool.at, label: "Where the new pin goes", onDrag: (q) => editing.tap(q) }] : [];
  const out: HandleSpec[] = [];
  area?.points.forEach((p, i) =>
    out.push({
      key: `${area.id}-${i}`,
      at: p,
      chosen: area.vertex === i,
      label: `Point ${i + 1} of ${area.name || "the area"}`,
      onTap: () => editing.tapPoint(i),
      onDrag: (q, done) => editing.dragPoint(i, q, done),
    }),
  );
  if (pin) out.push({ key: `pin-${pin.id}`, at: pin.at, label: `Move ${pin.name || "the pin"}`, onDrag: (q, done) => editing.dragPin(q, done) });
  return out;
}

/** The theme's gold, as MapLibre needs it written out. */
function gold(): string {
  const value = typeof getComputedStyle === "function" ? getComputedStyle(document.documentElement).getPropertyValue("--color-gold").trim() : "";
  return value || "#d4af37";
}

const EMPTY = { type: "FeatureCollection" as const, features: [] };

/** The shape being drawn, as a line: closed once it is finished. */
export function draftLine(editing: Editing) {
  const { tool } = editing;
  if ((tool.kind !== "draw" && tool.kind !== "drawn") || tool.points.length < 2) return EMPTY;
  const line = tool.kind === "drawn" ? [...tool.points, tool.points[0]!] : tool.points;
  return { type: "FeatureCollection" as const, features: [{ type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: line } }] };
}

function handleElement(): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "flex h-11 w-11 cursor-move items-center justify-center rounded-full bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-parchment";
  const dot = document.createElement("span");
  dot.className = "block h-3.5 w-3.5 rounded-full border border-night bg-parchment";
  el.appendChild(dot);
  return el;
}

function dress(el: HTMLButtonElement, h: HandleSpec) {
  el.setAttribute("aria-label", h.label);
  if (h.onTap) el.setAttribute("aria-pressed", String(!!h.chosen));
  else el.removeAttribute("aria-pressed");
  const dot = el.firstElementChild as HTMLElement;
  dot.style.background = h.chosen || h.strong ? "var(--color-gold)" : "";
  dot.style.width = dot.style.height = h.strong ? "1.25rem" : "";
}

export default function WorldMapTools({ map: m, editing }: { map: Maplibre; editing: Editing }) {
  const latest = useRef(editing);
  latest.current = editing;
  const placing = editing.tool.kind === "draw" || editing.tool.kind === "pin";

  // While drawing or placing a pin, a tap on the map is a point, and a double tap is two.
  useEffect(() => {
    if (!placing) return;
    const tap = (e: MapMouseEvent) => latest.current.tap([e.lngLat.lng, e.lngLat.lat]);
    m.on("click", tap);
    m.doubleClickZoom.disable();
    m.getCanvas().style.cursor = "crosshair";
    return () => {
      m.off("click", tap);
      m.doubleClickZoom.enable();
      m.getCanvas().style.cursor = "";
    };
  }, [m, placing]);

  // The shape being drawn.
  useEffect(() => {
    m.addSource("edit-draft", { type: "geojson", data: EMPTY });
    m.addLayer({ id: "edit-draft", type: "line", source: "edit-draft", paint: { "line-color": gold(), "line-width": 2, "line-dasharray": [3, 2] } });
    return () => {
      if (m.getLayer("edit-draft")) m.removeLayer("edit-draft");
      if (m.getSource("edit-draft")) m.removeSource("edit-draft");
    };
  }, [m]);
  const line = JSON.stringify(draftLine(editing));
  useEffect(() => {
    (m.getSource("edit-draft") as GeoJSONSource | undefined)?.setData(JSON.parse(line));
  }, [m, line]);

  // The handles, kept by key so the one being dragged stays as it is.
  const markers = useRef(new Map<string, { marker: Marker; el: HTMLButtonElement; dragging: boolean }>());
  const specs = handles(editing);
  const shape = JSON.stringify(specs.map((h) => [h.key, h.at, h.label, h.chosen, h.strong]));
  useEffect(() => {
    const now = markers.current;
    const wanted = new Set(specs.map((h) => h.key));
    for (const [key, held] of now) {
      if (!wanted.has(key)) {
        held.marker.remove();
        now.delete(key);
      }
    }
    for (const h of specs) {
      let held = now.get(h.key);
      if (!held) {
        const el = handleElement();
        const marker = new Marker({ element: el, draggable: true }).setLngLat(h.at).addTo(m);
        const made = { marker, el, dragging: false };
        const spec = () => handles(latest.current).find((s) => s.key === h.key);
        const at = (): Point => {
          const ll = marker.getLngLat();
          return [ll.lng, ll.lat];
        };
        marker.on("dragstart", () => (made.dragging = true));
        marker.on("drag", () => spec()?.onDrag(at(), false));
        marker.on("dragend", () => {
          spec()?.onDrag(at(), true);
          // The click that ends a drag isn't a tap.
          setTimeout(() => (made.dragging = false));
        });
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          if (!made.dragging) spec()?.onTap?.();
        });
        now.set(h.key, made);
        held = made;
      } else if (!held.dragging) {
        held.marker.setLngLat(h.at);
      }
      dress(held.el, h);
    }
    // `shape` stands for the handles.
  }, [m, shape]);
  useEffect(() => {
    const now = markers.current;
    return () => {
      for (const held of now.values()) held.marker.remove();
      now.clear();
    };
  }, [m]);

  return null;
}
