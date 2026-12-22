import type { GeoJSONSource, Map as Maplibre, MapLayerMouseEvent, MapLayerTouchEvent } from "maplibre-gl";
import type { MapPinOut } from "../../api/types";
import { pinFeatures } from "./mapLayers";
import { WOBBLE } from "./pinDrag";

/*
 * Dragging a pin on a real-world map (#1523), as on a picture (pinDrag.ts): a pin the
 * viewer may move follows the mouse or a finger, the map doesn't pan meanwhile, and
 * where it is let go is reported once, as longitude and latitude. Set up once the
 * map's layers are there; `latest` gives the pins shown and what to tell, as they are
 * when a drag begins.
 *
 * MapLibre hears of the mouse only over the map, so while a pin is dragged the whole
 * window is listened to (#1590): let go of outside the map, it is saved there, no further
 * off than the map pans to, as a picture keeps a pin within its edges. A drag that is
 * cancelled, or whose end was never heard, puts the pin back and saves nothing.
 *
 * Only a pin moved further than a tap's wobble is dragged, as on a picture (#1593): less is
 * a tap, which the map's click chooses it by. The end of a drag is no tap, wherever it is.
 */

type Latest = {
  pins: MapPinOut[];
  onDrag?: (pin: MapPinOut, lon: number, lat: number) => void;
};

/** Where the mouse or a finger is, on the page. */
type Spot = { clientX: number; clientY: number };

/** Keeps to itself the click a browser makes of the mouse let go of, which comes before any timer. */
function swallowClick() {
  const swallow = (e: Event) => e.stopPropagation();
  window.addEventListener("click", swallow, true);
  setTimeout(() => window.removeEventListener("click", swallow, true));
}

const within = (least: number, value: number, most: number) => Math.min(most, Math.max(least, value));

export function dragPins(m: Maplibre, latest: () => Latest) {
  const canvas = m.getCanvas();
  const show = (pins: MapPinOut[]) => (m.getSource("pins") as GeoJSONSource | undefined)?.setData(pinFeatures(pins));
  const movable = (id: unknown) => {
    const { pins, onDrag } = latest();
    return onDrag ? pins.find((p) => p.id === id && p.movable) : undefined;
  };
  const toPlace = ({ clientX, clientY }: Spot): [number, number] => {
    const box = canvas.getBoundingClientRect();
    const { lng, lat } = m.unproject([clientX - box.left, clientY - box.top]);
    const most = m.getMaxBounds();
    return most ? [within(most.getWest(), lng, most.getEast()), within(most.getSouth(), lat, most.getNorth())] : [lng, lat];
  };

  // Stops listening for the drag under way, while there is one.
  let stop: (() => void) | null = null;

  const begin = (e: MapLayerMouseEvent | MapLayerTouchEvent, from: Spot, finger: number | null) => {
    if (stop) return;
    const pin = movable(e.features?.[0]?.properties?.id);
    if (!pin) return;
    // MapLibre leaves the map where it is for a press it is told is handled.
    e.preventDefault();
    canvas.style.cursor = "grabbing";
    let moved = false;
    const follow = (spot: Spot) => {
      if (!moved && Math.hypot(spot.clientX - from.clientX, spot.clientY - from.clientY) < WOBBLE) return;
      moved = true;
      const [x, y] = toPlace(spot);
      show(latest().pins.map((p) => (p.id === pin.id ? { ...p, x, y } : p)));
    };
    const cancel = () => {
      stop?.();
      if (moved) show(latest().pins);
    };
    const letGo = (spot: Spot) => {
      const { onDrag } = latest();
      if (!moved || !onDrag) return cancel();
      follow(spot);
      stop?.();
      onDrag(pin, ...toPlace(spot));
    };

    const listening = new AbortController();
    stop = () => {
      stop = null;
      listening.abort();
      canvas.style.cursor = "";
    };
    // Before anything on the page can keep it to itself.
    const on = { capture: true, signal: listening.signal };
    if (finger === null) {
      // Moving with the button up: it was let go of where the browser didn't say.
      window.addEventListener("mousemove", (ev) => (ev.buttons & 1 ? follow(ev) : cancel()), on);
      window.addEventListener(
        "mouseup",
        (ev) => {
          if (ev.button !== 0) return;
          if (moved) swallowClick();
          letGo(ev);
        },
        on,
      );
    } else {
      // The finger that pressed the pin: others may come and go.
      const its = (then: (spot: Spot, ev: TouchEvent) => void) => (ev: TouchEvent) => {
        const touch = Array.from(ev.changedTouches).find((t) => t.identifier === finger);
        if (touch) then(touch, ev);
      };
      const lift = (spot: Spot, ev: TouchEvent) => {
        // The browser makes no tap of a drag.
        if (moved) ev.preventDefault();
        letGo(spot);
      };
      window.addEventListener("touchmove", its(follow), on);
      window.addEventListener("touchend", its(lift), { ...on, passive: false });
      window.addEventListener("touchcancel", its(cancel), on);
    }
  };

  m.on("mousedown", "pins-hit", (e) => {
    if (e.originalEvent.button === 0) begin(e, e.originalEvent, null);
  });
  m.on("touchstart", "pins-hit", (e) => {
    const touch = e.originalEvent.changedTouches[0]!;
    if (e.points.length === 1) begin(e, touch, touch.identifier);
  });
  // A second finger while a pin is dragged neither pinches nor pans the map.
  m.on("touchstart", (e) => {
    if (stop) e.preventDefault();
  });
  m.on("remove", () => stop?.());
  m.on("mouseenter", "pins-hit", (e) => {
    if (movable(e.features?.[0]?.properties?.id)) canvas.style.cursor = "move";
  });
  m.on("mouseleave", "pins-hit", () => {
    canvas.style.cursor = "";
  });
}
