import type { ClaimantOut, MapAreaOut, MapOut, MapPinOut, WorldMapsOut } from "../../api/types";

/*
 * A troupe's map, as layers (#1521): what each area and pin is, which layer it is on,
 * which layers there are to switch, and what is shown with some switched off. The
 * screen draws from these, on a picture and on a real-world map alike, and the List
 * says the same in words. The API has already left out what the viewer may not see
 * (horatio.maps.seen), so a layer with nothing on it is one they don't get.
 */

export type AreaLayer = "districts" | "claims" | "territories";
export type PinLayer = MapPinOut["layer"];
export type LayerKey = AreaLayer | PinLayer;

export type Layer = { key: LayerKey; label: string; what: "area" | "pin" };

/** Every layer, in the order they are switched and listed: the city's parts, then the places in it. */
export const LAYERS: readonly Layer[] = [
  { key: "districts", label: "Districts", what: "area" },
  { key: "claims", label: "Domain claims", what: "area" },
  { key: "territories", label: "Feeding territories", what: "area" },
  { key: "elysiums", label: "Elysiums and the venue", what: "pin" },
  { key: "locations", label: "Locations", what: "pin" },
  { key: "havens", label: "Havens", what: "pin" },
  { key: "labels", label: "Labelled points", what: "pin" },
];

const AREA_LAYER: Record<MapAreaOut["kind"], AreaLayer> = { district: "districts", claim: "claims", territory: "territories" };

export function areaLayer(area: Pick<MapAreaOut, "kind">): AreaLayer {
  return AREA_LAYER[area.kind];
}

/** What's on a map, an area or a pin, for the card and the List. */
export type Place = { what: "area"; area: MapAreaOut } | { what: "pin"; pin: MapPinOut };
/** Which place is chosen: by what it is and its id, as areas and pins have ids of their own. */
export type Chosen = { what: "area" | "pin"; id: string };

export function layerOf(place: Place): LayerKey {
  return place.what === "area" ? areaLayer(place.area) : place.pin.layer;
}

export function placeName(place: Place): string {
  return place.what === "area" ? place.area.name : place.pin.name;
}

export function placeId(place: Place): Chosen {
  return { what: place.what, id: place.what === "area" ? place.area.id : place.pin.id };
}

type Drawn = Pick<MapOut, "areas" | "pins">;

/** The layers the viewer is offered: those with something on them, in `LAYERS`' order. */
export function offered(map: Drawn): Layer[] {
  const used = new Set<LayerKey>([...map.areas.map(areaLayer), ...map.pins.map((p) => p.layer)]);
  return LAYERS.filter((l) => used.has(l.key));
}

/** How many places a layer has on the map. */
export function counted(map: Drawn, key: LayerKey): number {
  return map.areas.filter((a) => areaLayer(a) === key).length + map.pins.filter((p) => p.layer === key).length;
}

/** The switches: a layer switched off is in `hidden`. Returns a new set. */
export function switched(hidden: ReadonlySet<LayerKey>, key: LayerKey, on: boolean): Set<LayerKey> {
  const next = new Set(hidden);
  if (on) next.delete(key);
  else next.add(key);
  return next;
}

// The order areas are drawn, from the bottom: districts under the territories, the claims on top.
const AREA_ORDER: Record<AreaLayer, number> = { districts: 0, territories: 1, claims: 2 };
// Pins over the areas; the Elysiums and the venue last, so nothing hides them.
const PIN_ORDER: Record<PinLayer, number> = { labels: 0, locations: 1, havens: 2, elysiums: 3 };

/** What is shown with the layers in `hidden` switched off, in the order to draw it. */
export function shown(map: Drawn, hidden: ReadonlySet<LayerKey>): { areas: MapAreaOut[]; pins: MapPinOut[] } {
  const areas = map.areas.filter((a) => !hidden.has(areaLayer(a))).sort((a, b) => AREA_ORDER[areaLayer(a)] - AREA_ORDER[areaLayer(b)]);
  const pins = map.pins.filter((p) => !hidden.has(p.layer)).sort((a, b) => PIN_ORDER[a.layer] - PIN_ORDER[b.layer]);
  return { areas, pins };
}

/** The List: each layer that is switched on and has something, with its places by name. */
export function grouped(map: Drawn, hidden: ReadonlySet<LayerKey>): { layer: Layer; places: Place[] }[] {
  const places: Place[] = [...map.areas.map((area) => ({ what: "area" as const, area })), ...map.pins.map((pin) => ({ what: "pin" as const, pin }))];
  return offered(map)
    .filter((layer) => !hidden.has(layer.key))
    .map((layer) => ({
      layer,
      places: places.filter((p) => layerOf(p) === layer.key).sort((a, b) => placeName(a).localeCompare(placeName(b))),
    }));
}

/** The chosen place, if it is still on the map and shown. */
export function find(map: Drawn, hidden: ReadonlySet<LayerKey>, chosen: Chosen | null): Place | null {
  if (!chosen) return null;
  if (chosen.what === "area") {
    const area = map.areas.find((a) => a.id === chosen.id);
    return area && !hidden.has(areaLayer(area)) ? { what: "area", area } : null;
  }
  const pin = map.pins.find((p) => p.id === chosen.id);
  return pin && !hidden.has(pin.layer) ? { what: "pin", pin } : null;
}

/** Who claims a domain, in a few words: "Camarilla", "Kit, Baron", "Unclaimed". */
export function claimantText(c: ClaimantOut | null): string {
  if (!c || c.kind === "unclaimed") return "Unclaimed";
  if (c.kind === "character" && c.title) return `${c.name}, ${c.title}`;
  return c.name;
}

/** What a place is, in a line under its name. The extras (secret, ended, staff only) reach staff alone, who are the only ones to see such things. */
export function placeWhat(place: Place): string {
  if (place.what === "area") {
    const a = place.area;
    if (a.kind === "district") return "District";
    if (a.kind === "territory") return a.territory_archived ? "Feeding territory, taken off the list" : "Feeding territory";
    const words = [a.claimant?.kind === "unclaimed" ? "Declared unclaimed" : `Domain claimed by ${claimantText(a.claimant)}`];
    if (!a.public) words.push("secret");
    if (!a.current) words.push("not current");
    return words.join(", ");
  }
  const p = place.pin;
  if (p.layer === "elysiums") return p.venue ? "Venue of a game to come" : "Elysium";
  if (p.layer === "havens") return p.mine ? "Your character's Haven" : "Haven";
  if (p.layer === "locations") return p.mine ? "A location your character controls" : "Location";
  return p.public ? "Labelled point" : "Labelled point, for staff only";
}

/** A claim's dates, where it has any: "From 2 Mar 2024 to 9 May 2025". */
export function claimDates(area: MapAreaOut, format: (iso: string) => string): string {
  if (area.kind !== "claim") return "";
  if (area.starts_on && area.ends_on) return `From ${format(area.starts_on)} to ${format(area.ends_on)}`;
  if (area.starts_on) return `From ${format(area.starts_on)}`;
  if (area.ends_on) return `Until ${format(area.ends_on)}`;
  return "";
}

/**
 * Where the place's own record is, for a viewer who may open it: a location's for
 * running staff (players never see the locations' list), the feeding territories' page
 * (#1524), and a claimant character's sheet. Districts and labelled points have none.
 */
export function recordLink(place: Place, troupeId: string, staff: boolean): { to: string; label: string } | null {
  if (!staff) return null;
  if (place.what === "pin") {
    return place.pin.location_id ? { to: `/troupes/${troupeId}/locations/${place.pin.location_id}`, label: "Open the location" } : null;
  }
  const a = place.area;
  if (a.kind === "territory" && a.territory_id) return { to: `/troupes/${troupeId}/feeding-territories`, label: "Open the feeding territories" };
  if (a.kind === "claim" && a.claimant?.kind === "character" && a.claimant.character_id)
    return { to: `/characters/${a.claimant.character_id}`, label: `Open ${a.claimant.name}` };
  return null;
}

/** Where a shape's name goes: the middle of its outline (the centroid), or of its points if it has no area. */
export function centre(points: readonly (readonly [number, number])[]): [number, number] {
  if (points.length === 0) return [0, 0];
  let twice = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i]!;
    const [x1, y1] = points[(i + 1) % points.length]!;
    const cross = x0 * y1 - x1 * y0;
    twice += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(twice) < 1e-12) {
    const n = points.length;
    return [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (3 * twice), cy / (3 * twice)];
}

/** The map the screen opens on: the one asked for, else the troupe's main map, else its first. */
export function opening<T extends { id: string; main: boolean }>(maps: readonly T[], asked: string | null): T | null {
  return maps.find((m) => m.id === asked) ?? maps.find((m) => m.main) ?? maps[0] ?? null;
}

/** Whether the map can be drawn here: "ready", or why not, in a sentence. */
export function drawable(map: Pick<MapOut, "kind" | "image" | "tile_area">, worldMaps: WorldMapsOut | undefined): "ready" | string {
  if (map.kind === "image") return map.image ? "ready" : "This map has no picture yet.";
  if (worldMaps && !worldMaps.available) return "Real-world maps aren't switched on on this server, so this map can't be drawn.";
  const area = map.tile_area;
  if (!area) return "This map has no part of the world chosen yet.";
  if (area.state === "failed") return "This map's part of the world couldn't be fetched.";
  if (area.state !== "ready" || !area.style) return "This map's part of the world is still being fetched. Try again in a few minutes.";
  return "ready";
}

/*
 * For a real-world map: the shapes and pins as GeoJSON, which MapLibre draws. Each
 * feature carries its id, what it is and its layer, which the map's paint and its
 * taps read. Points are already [lon, lat] there.
 */
export type PlaceFeature = {
  type: "Feature";
  id?: number;
  properties: { id: string; what: "area" | "pin"; layer: LayerKey; name: string; secret: boolean };
  geometry: { type: "Polygon"; coordinates: [number, number][][] } | { type: "Point"; coordinates: [number, number] };
};

export function areaFeatures(areas: readonly MapAreaOut[]): { type: "FeatureCollection"; features: PlaceFeature[] } {
  return {
    type: "FeatureCollection",
    features: areas
      .filter((a) => a.points.length >= 3)
      .map((a) => ({
        type: "Feature",
        properties: { id: a.id, what: "area", layer: areaLayer(a), name: a.name, secret: a.kind === "claim" && !a.public },
        // A ring ends where it starts.
        geometry: { type: "Polygon", coordinates: [[...a.points.map(([x, y]) => [x, y] as [number, number]), [a.points[0]![0], a.points[0]![1]]]] },
      })),
  };
}

export function pinFeatures(pins: readonly MapPinOut[]): { type: "FeatureCollection"; features: PlaceFeature[] } {
  return {
    type: "FeatureCollection",
    features: pins.map((p) => ({
      type: "Feature",
      properties: { id: p.id, what: "pin", layer: p.layer, name: p.name, secret: false },
      geometry: { type: "Point", coordinates: [p.x, p.y] },
    })),
  };
}
