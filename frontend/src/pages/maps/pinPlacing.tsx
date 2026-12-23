import { useEffect, useState } from "react";
import { api, unwrap } from "../../api/client";
import type { MapOut, MapPinOut } from "../../api/types";
import { Button } from "../../components/ui";
import { useAction } from "../../hooks";
import { useSearchParamsUpdate } from "../../useSearchParamsUpdate";
import { ToolIcon } from "./mapParts";

/*
 * Putting pins where they go (#1523): a player's own, and for staff any. Every pin stays
 * where it is until it is unlocked to move (#1627): by a player with their pin's Move, by
 * staff with Unlock to move in the map's tools. Then it alone can be dragged, or put
 * somewhere with a tap or the arrow keys, once: it locks again as it is placed. That is
 * the screen's alone and never saved; `locked` on a pin is staff's word that its player
 * can't move it. A location of theirs not on the map yet (`placeable`) is placed with a
 * tap. The forms' "Place it by hand" opens the map with `?place=<location id>`. The maps
 * themselves only report where a tap or a drag ended (`onPoint`, `onDrag`), in their own
 * coordinates: a fraction of the picture, or longitude and latitude.
 */

/** What a tap on the map is for just now: putting a location's new pin, or moving one, which is unlocked meanwhile (`editing`: with the staff's tools). */
export type Placing = { name: string } & ({ what: "new"; locationId: string } | { what: "move"; pinId: string; editing?: boolean });

/** What `?place=` asks for: the location's pin to move, if it has one the viewer may move, else a new one, if they may place it. */
export function asked(map: Pick<MapOut, "pins" | "placeable">, locationId: string | null): Placing | null {
  if (!locationId) return null;
  const pin = map.pins.find((p) => p.location_id === locationId);
  if (pin) return pin.movable ? { what: "move", pinId: pin.id, name: pin.name } : null;
  const place = map.placeable.find((p) => p.location_id === locationId);
  return place ? { what: "new", locationId, name: place.name } : null;
}

export function usePinPlacing(map: MapOut) {
  const [params, update] = useSearchParamsUpdate();
  const [placing, setPlacing] = useState<Placing | null>(() => asked(map, params.get("place")));
  const forget = () => {
    setPlacing(null);
    if (params.has("place"))
      update(
        (now) => {
          now.delete("place");
          return now;
        },
        { replace: true },
      );
  };
  // Escape cancels, unless it is closing a dialog over the map.
  useEffect(() => {
    if (!placing) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) forget();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [placing, update]);
  const path = { params: { path: { map_id: map.id } } };
  const change = useAction(({ placing: p, x, y }: { placing: Placing; x: number; y: number }) =>
    unwrap(
      p.what === "new"
        ? api.POST("/api/maps/{map_id}/pins", {
            ...path,
            body: {
              x,
              y,
              location_id: p.locationId,
              label: "",
              description: "",
              public: false,
              locked: false,
              notes: "",
            },
          })
        : api.PATCH("/api/maps/{map_id}/pins/{pin_id}", {
            params: { path: { map_id: map.id, pin_id: p.pinId } },
            body: { x, y },
          }),
    ),
  );
  const put = (p: Placing, x: number, y: number) => {
    change.mutate({ placing: p, x, y });
    forget();
  };
  return {
    placing,
    error: change.error,
    start: setPlacing,
    cancel: forget,
    /** A tap on the map while placing: the pin goes there. */
    onPoint: placing ? (x: number, y: number) => put(placing, x, y) : undefined,
    /** The unlocked pin dragged to a new spot. */
    onDrag: (pin: MapPinOut, x: number, y: number) => put({ what: "move", pinId: pin.id, name: pin.name }, x, y),
  };
}

/** Over the map while placing: what a tap does, and Cancel. */
export function PlacingBar({ placing, onCancel }: { placing: Placing; onCancel: () => void }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-gold bg-dusk px-3 py-1 text-sm text-parchment">
      <span className="flex-1">
        {placing.what === "new" ? "Tap the map where " : "Tap the map where you'd move "}
        <span className="text-gold">{placing.name}</span>
        {placing.what === "new" ? " is." : " to, or drag it."}
        {placing.what === "move" && <span className="max-sm:hidden pointer-coarse:hidden"> The arrow keys move it too, and Enter puts it there.</span>}
      </span>
      <Button variant="ghost" className="min-h-11" onClick={onCancel}>
        <ToolIcon name="close" />
        Cancel
      </Button>
    </div>
  );
}

/** A player's own places not on this map yet, each to place with a tap: their Haven, above all. */
export function OwnPlaces({ map, onPlace }: { map: MapOut; onPlace: (placing: Placing) => void }) {
  if (map.can_edit || map.placeable.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-mist">Not on this map yet:</span>
      {map.placeable.map((p) => (
        <Button key={p.location_id} variant="secondary" className="min-h-11" onClick={() => onPlace({ what: "new", locationId: p.location_id, name: p.name })}>
          <ToolIcon name="pin" />
          Place {p.name}
        </Button>
      ))}
    </div>
  );
}

const FromAddress = () => <p className="text-mist">Placed from its address: it moves when the address changes.</p>;

/** On a pin's card: Move, for a player's own, and why one can't move. Staff move pins with the map's tools (UnlockPin). */
export function PinActions({ map, pin, onMove }: { map: MapOut; pin: MapPinOut; onMove: (placing: Placing) => void }) {
  return (
    <>
      {pin.mine && pin.locked && !map.can_edit && <p className="text-mist">Staff have locked it where it is.</p>}
      {pin.auto && !pin.locked && (pin.mine || map.can_edit) && <FromAddress />}
      {pin.movable && !map.can_edit && (
        <div>
          <Button variant="secondary" className="min-h-11" onClick={() => onMove({ what: "move", pinId: pin.id, name: pin.name })}>
            <ToolIcon name="move" />
            Move
          </Button>
        </div>
      )}
    </>
  );
}

/** On a pin's panel in the staff's tools (#1627): unlock it to move, or lock it again where it is. */
export function UnlockPin({ pin, unlocked, onUnlock, onLock }: { pin: MapPinOut; unlocked: boolean; onUnlock: (placing: Placing) => void; onLock: () => void }) {
  return (
    <>
      {pin.auto && !pin.locked && <FromAddress />}
      <div>
        <Button
          variant="secondary"
          className="min-h-11"
          onClick={() => (unlocked ? onLock() : onUnlock({ what: "move", pinId: pin.id, name: pin.name || "Unnamed", editing: true }))}
        >
          <ToolIcon name={unlocked ? "lock" : "unlock"} />
          {unlocked ? "Lock it again" : "Unlock to move"}
        </Button>
        {!unlocked && <p className="mt-1 text-xs text-mist">It stays where it is until then, and locks again once it's placed.</p>}
      </div>
    </>
  );
}
