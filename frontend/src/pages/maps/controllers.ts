import type { components } from "../../api/schema";
import type { MapOut, MapPinOut } from "../../api/types";
import { andList } from "./mapLayers";

/*
 * Who controls the locations on a map (#1655), for the staff who keep them: the server sends
 * it to nobody else (horatio.maps.sees_control). A controlled location's pin flies a flag in
 * its controller's clan's colour, and a second under it for whoever shares it; one with no
 * clan, or none known on a day gone by, is empty. So the mark is told by its shape, and is
 * like nothing else on the map. The same on a picture (LocationControl.tsx) and on a
 * real-world map (worldFlags.ts), drawn from the shapes here.
 */

export type PinControl = components["schemas"]["PinControlOut"];
type Controlled = Pick<MapPinOut, "control" | "when">;

/** A pin's flags, the controller's first: each its clan's colour, or null for an empty one. */
export function flagsOf(pin: Pick<MapPinOut, "control">): (string | null)[] {
  return pin.control?.by.map((c) => c.colour) ?? [];
}

/** Who controls it, in words: "Controlled by Kit (Toreador), jointly with Ann"; "" for nobody. */
export function controlText({ control, when }: Controlled): string {
  if (!control?.by.length) return "";
  const [first, ...others] = control.by.map((c) => (c.clan ? `${c.name} (${c.clan})` : c.name));
  // One that has ended keeps its last controller, whom it gives nothing.
  const by = `${when === "ended" ? "Was controlled" : "Controlled"} by ${first}`;
  return others.length ? `${by}, jointly with ${andList(others)}` : by;
}

/** Someone who controls locations: a character by id, and anyone else by name. */
export type Controller = { key: string; name: string };
const controller = (c: PinControl["by"][number]): Controller => ({ key: c.character_id ?? `named:${c.name}`, name: c.name });

/** Everyone who controls one of the pins' locations, alone or jointly, once each, by name. */
export function controllers(pins: readonly Pick<MapPinOut, "control">[]): Controller[] {
  const found = new Map(pins.flatMap((p) => p.control?.by ?? []).map((c) => [controller(c).key, controller(c)]));
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The pin's location is controlled by them, alone or jointly. */
export const controlledBy = (pin: Pick<MapPinOut, "control">, key: string) => !!pin.control?.by.some((c) => controller(c).key === key);

/** The map with only their locations on it, and everything on it that is no location. */
export function onlyControlledBy(map: MapOut, key: string): MapOut {
  return { ...map, pins: map.pins.filter((p) => !p.location_id || controlledBy(p, key)) };
}

/*
 * The flags, in screen pixels, from the top of the pin's mark: a pole up from 0,0, and
 * swallow-tailed flags to its right.
 */
const FLY = 15;
const NOTCH = 4;
const flag = (top: number, height: number) => `M0 ${top}H${FLY}l${-NOTCH} ${height / 2}l${NOTCH} ${height / 2}H0z`;

/** The most room they take: to the right of the pole, and above the mark. */
export const FLAG_ROOM = { right: FLY + 2, up: 24 };

/** The pole and each flag, for one controller or two. */
export function flagShapes(count: number): { pole: string; flags: string[] } {
  return count > 1 ? { pole: "M0 0V-22", flags: [flag(-22, 9), flag(-12, 9)] } : { pole: "M0 0V-17", flags: [flag(-17, 11)] };
}
