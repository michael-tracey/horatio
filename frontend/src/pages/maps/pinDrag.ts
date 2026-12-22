import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import type { MapPinOut } from "../../api/types";

/*
 * Dragging a pin on a picture map (#1523): a pin the viewer may move follows the
 * finger or the mouse, and where it is let go is reported once (`onDrag`). Only a pin
 * moved further than a tap's wobble counts as dragged; anything less is a tap, which
 * chooses it as before. The map's pan leaves a draggable pin alone (DRAGGABLE marks it
 * for d3-zoom's filter), so dragging one never pans the map.
 */

/** Marks a pin that can be dragged, for the pan to leave alone. */
export const DRAGGABLE = "data-pin-drag";
/** Screen pixels a press may wander and still be a tap: on a real-world map too (worldPinDrag.ts, #1593). */
export const WOBBLE = 6;

type Point = [number, number];

export function usePinDrag({ toPoint, onDrag }: { toPoint: (clientX: number, clientY: number) => Point | null; onDrag?: (pin: MapPinOut, x: number, y: number) => void }) {
  const held = useRef<{ id: string; from: Point; moved: boolean } | null>(null);
  const tapped = useRef(false);
  // Where a dragged pin is shown until the map's answer puts it there: by pin id.
  const [at, setAt] = useState<{ id: string; x: number; y: number } | null>(null);

  return {
    /** Where to draw the pin: where it is being dragged, else where it is. */
    where: (pin: MapPinOut): Point => (at && at.id === pin.id ? [at.x, at.y] : [pin.x, pin.y]),
    /** Clear a dragged pin's place once the map's pins have caught up. */
    settle: () => setAt(null),
    /** The handlers for a pin: none unless it may be dragged. */
    handlers: (pin: MapPinOut) => {
      if (!onDrag || !pin.movable) return {};
      return {
        [DRAGGABLE]: "",
        onPointerDown: (e: PointerEvent<Element>) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          held.current = {
            id: pin.id,
            from: [e.clientX, e.clientY],
            moved: false,
          };
        },
        onPointerMove: (e: PointerEvent<Element>) => {
          const h = held.current;
          if (!h || h.id !== pin.id) return;
          if (!h.moved && Math.hypot(e.clientX - h.from[0], e.clientY - h.from[1]) < WOBBLE) return;
          h.moved = true;
          const point = toPoint(e.clientX, e.clientY);
          if (point) setAt({ id: pin.id, x: point[0], y: point[1] });
        },
        onPointerUp: (e: PointerEvent<Element>) => {
          const h = held.current;
          held.current = null;
          if (!h || h.id !== pin.id || !h.moved) return;
          tapped.current = true;
          const point = toPoint(e.clientX, e.clientY);
          if (!point) return;
          setAt({ id: pin.id, x: point[0], y: point[1] });
          onDrag(pin, point[0], point[1]);
        },
        onPointerCancel: () => {
          held.current = null;
          setAt(null);
        },
      };
    },
    /** Whether a click is the end of a drag, not a tap: true once, then forgotten. */
    wasDrag: (e: MouseEvent) => {
      if (!tapped.current) return false;
      tapped.current = false;
      e.stopPropagation();
      return true;
    },
  };
}

/** Forget a dragged pin's place once the pins are somewhere new: the map's answer has come. */
export function useSettle(pins: readonly MapPinOut[], settle: () => void) {
  const places = pins.map((p) => `${p.id}:${p.x}:${p.y}`).join(" ");
  useEffect(() => {
    settle();
    // Only when a pin is somewhere new.
  }, [places]);
}
