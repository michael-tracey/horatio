import { Marker, type GeoJSONSource, type Map as Maplibre, type MapLayerMouseEvent, type MapLayerTouchEvent } from "maplibre-gl";
import type { MapPinOut } from "../../api/types";
import { pinFeatures } from "./mapLayers";
import { STEPS, WOBBLE } from "./pinDrag";

/*
 * Dragging a pin on a real-world map (#1523), as on a picture (pinDrag.ts): the pin
 * unlocked to move (#1627) follows the mouse or a finger, the map doesn't pan meanwhile, and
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
 * a tap. The end of a drag is no tap, wherever it is.
 */

type Latest = {
  pins: MapPinOut[];
  /** The pin unlocked to move, by id: no other can be. */
  unlocked: string | null;
  onDrag?: (pin: MapPinOut, lon: number, lat: number) => void;
  /** A tap on the map while a pin is being placed or moved. */
  onPoint?: (lon: number, lat: number) => void;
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

const showPins = (m: Maplibre, pins: MapPinOut[]) => (m.getSource("pins") as GeoJSONSource | undefined)?.setData(pinFeatures(pins));

/** Where a point of the canvas is, kept within what the map pans to. */
function placeAt(m: Maplibre, x: number, y: number): [number, number] {
  const { lng, lat } = m.unproject([x, y]);
  const most = m.getMaxBounds();
  return most ? [within(most.getWest(), lng, most.getEast()), within(most.getSouth(), lat, most.getNorth())] : [lng, lat];
}

/**
 * The unlocked pin from the keyboard (#1627): a button over it, unseen but for the focus
 * and passed through by the mouse, as a pin drawn by MapLibre can't be focused. The arrow
 * keys move the pin and Enter puts it there. Returns what takes the button away, and
 * puts back a pin that was moved and not put down.
 */
export function pinKeys(m: Maplibre, latest: () => Latest): () => void {
  const { pins, unlocked } = latest();
  const pin = pins.find((p) => p.id === unlocked && p.movable);
  if (!pin) return () => {};
  const el = document.createElement("button");
  el.type = "button";
  el.className = "pointer-events-none h-11 w-11 rounded-full bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-parchment";
  el.setAttribute("aria-label", `${pin.name || "Unnamed"}, unlocked to move`);
  const marker = new Marker({ element: el }).setLngLat([pin.x, pin.y]).addTo(m);
  let to: [number, number] | null = null;
  el.addEventListener("keydown", (e) => {
    const step = STEPS[e.key];
    if (!step && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    // The map pans with the arrow keys too.
    e.stopPropagation();
    if (step) {
      const { x, y } = m.project(to ?? [pin.x, pin.y]);
      const next = placeAt(m, x + step[0], y + step[1]);
      to = next;
      marker.setLngLat(next);
      showPins(m, latest().pins.map((p) => (p.id === pin.id ? { ...p, x: next[0], y: next[1] } : p)));
    } else if (to) {
      const put = to;
      to = null;
      latest().onDrag?.(pin, ...put);
    }
  });
  el.focus({ preventScroll: true });
  return () => {
    if (document.activeElement === el) m.getCanvas().focus?.({ preventScroll: true });
    marker.remove();
    if (to) showPins(m, latest().pins);
  };
}

export function dragPins(m: Maplibre, latest: () => Latest) {
  const canvas = m.getCanvas();
  const show = (pins: MapPinOut[]) => showPins(m, pins);
  // The unlocked pin, if it is among those pressed: under another, it is still the one meant.
  const movable = (pressed: MapLayerMouseEvent["features"]) => {
    const { pins, unlocked, onDrag } = latest();
    return onDrag && pressed?.some((f) => f.properties?.id === unlocked) ? pins.find((p) => p.id === unlocked && p.movable) : undefined;
  };
  // The pointer over the map: a crosshair while a tap puts a pin somewhere.
  const rest = () => (latest().onPoint ? "crosshair" : "");
  const toPlace = ({ clientX, clientY }: Spot): [number, number] => {
    const box = canvas.getBoundingClientRect();
    return placeAt(m, clientX - box.left, clientY - box.top);
  };

  // Stops listening for the drag under way, while there is one.
  let stop: (() => void) | null = null;

  const begin = (e: MapLayerMouseEvent | MapLayerTouchEvent, from: Spot, finger: number | null) => {
    if (stop) return;
    const pin = movable(e.features);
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
      canvas.style.cursor = rest();
    };
    // Before anything on the page can keep it to itself.
    const on = { capture: true, signal: listening.signal };
    window.addEventListener("keydown", (ev) => ev.key === "Escape" && cancel(), on);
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
    if (movable(e.features)) canvas.style.cursor = "move";
  });
  m.on("mouseleave", "pins-hit", () => {
    canvas.style.cursor = rest();
  });
}
