import type { GeoJSONSource, Map as Maplibre, MapLayerMouseEvent, MapLayerTouchEvent, MapMouseEvent, MapTouchEvent } from "maplibre-gl";
import type { MapPinOut } from "../../api/types";
import { pinFeatures } from "./mapLayers";

/*
 * Dragging a pin on a real-world map (#1523), as on a picture (pinDrag.ts): a pin the
 * viewer may move follows the mouse or a finger, the map doesn't pan meanwhile, and
 * where it is let go is reported once, as longitude and latitude. Set up once the
 * map's layers are there; `latest` gives the pins shown and what to tell, as they are
 * when a drag begins.
 */

type Latest = {
  pins: MapPinOut[];
  onDrag?: (pin: MapPinOut, lon: number, lat: number) => void;
};

export function dragPins(m: Maplibre, latest: () => Latest) {
  const canvas = m.getCanvas();
  const show = (pins: MapPinOut[]) => (m.getSource("pins") as GeoJSONSource | undefined)?.setData(pinFeatures(pins));
  const movable = (id: unknown) => {
    const { pins, onDrag } = latest();
    return onDrag ? pins.find((p) => p.id === id && p.movable) : undefined;
  };

  const begin = (e: MapLayerMouseEvent | MapLayerTouchEvent, touch: boolean) => {
    if (touch && (e as MapLayerTouchEvent).points.length !== 1) return;
    const pin = movable(e.features?.[0]?.properties?.id);
    if (!pin) return;
    // MapLibre leaves the map where it is for a press it is told is handled.
    e.preventDefault();
    canvas.style.cursor = "grabbing";
    let to: [number, number] | null = null;
    const move = (ev: MapMouseEvent | MapTouchEvent) => {
      to = [ev.lngLat.lng, ev.lngLat.lat];
      const at = to;
      show(latest().pins.map((p) => (p.id === pin.id ? { ...p, x: at[0], y: at[1] } : p)));
    };
    const end = () => {
      m.off(touch ? "touchmove" : "mousemove", move);
      canvas.style.cursor = "";
      if (to) latest().onDrag?.(pin, to[0], to[1]);
    };
    m.on(touch ? "touchmove" : "mousemove", move);
    m.once(touch ? "touchend" : "mouseup", end);
  };

  m.on("mousedown", "pins-hit", (e) => begin(e, false));
  m.on("touchstart", "pins-hit", (e) => begin(e, true));
  m.on("mouseenter", "pins-hit", (e) => {
    if (movable(e.features?.[0]?.properties?.id)) canvas.style.cursor = "move";
  });
  m.on("mouseleave", "pins-hit", () => {
    canvas.style.cursor = "";
  });
}
