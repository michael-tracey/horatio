import type { ClaimantOut, MapAreaOut, MapOut, MapPinOut, MapStoryOut, WorldMapsOut } from "../../api/types";
import { pinTypeName } from "./pinTypes";
import { territoryRowLink } from "./territoryLinks";

/*
 * A troupe's map, as layers (#1521): what each area and pin is, which layer it is on,
 * which layers there are to switch, and what is shown with some switched off. The
 * screen draws from these, on a picture and on a real-world map alike, and the List
 * says the same in words. The API has already left out what the viewer may not see
 * (horatio.maps.seen), so a layer with nothing on it is one they don't get.
 */

export type AreaLayer = "districts" | "claims" | "territories";
export type PinLayer = MapPinOut["layer"];
/** A layer: one of `LAYERS`, or one domain's feeding territories (#1543), `territories:<its claim's id>`. */
export type LayerKey = BaseLayer | `territories:${string}`;
/** One of `LAYERS`: what a layer is drawn as, a domain's territories as the territories. */
export type BaseLayer = AreaLayer | PinLayer | "news";

export type Layer = { key: LayerKey; label: string; what: "area" | "pin" | "story" };

export function baseLayer(key: LayerKey): BaseLayer {
  return key.startsWith("territories:") ? "territories" : (key as BaseLayer);
}

/** Every layer, in the order they are switched and listed: the city's parts, then the places in it. */
export const LAYERS: readonly (Layer & { key: BaseLayer })[] = [
  { key: "districts", label: "Districts", what: "area" },
  { key: "claims", label: "Domain claims", what: "area" },
  { key: "territories", label: "Feeding territories", what: "area" },
  { key: "elysiums", label: "Elysiums and the venue", what: "pin" },
  { key: "locations", label: "Locations", what: "pin" },
  { key: "havens", label: "Havens", what: "pin" },
  { key: "labels", label: "Labelled points", what: "pin" },
  { key: "news", label: "News", what: "story" },
];

const AREA_LAYER: Record<MapAreaOut["kind"], AreaLayer> = { district: "districts", claim: "claims", territory: "territories" };

export function areaLayer(area: Pick<MapAreaOut, "kind">): AreaLayer {
  return AREA_LAYER[area.kind];
}

/** The layer an area is switched with: a territory in a domain is with its domain's territories (#1543). */
export function areaKey(area: Pick<MapAreaOut, "kind" | "domain_id">): LayerKey {
  return area.kind === "territory" && area.domain_id ? `territories:${area.domain_id}` : areaLayer(area);
}

/*
 * Domains (#1543): a domain claim held by a sect, a character or someone named, whose
 * border holds feeding territories. One map can hold several, such as a Prince's and a
 * Baron's, each with territories of its own.
 */

/** Whether an area is a domain: a claim on land someone holds. */
export function isDomain(area: Pick<MapAreaOut, "kind" | "claimant">): boolean {
  return area.kind === "claim" && !!area.claimant && area.claimant.kind !== "unclaimed";
}

/** A domain by its name, or by who claims it. */
export function domainName(area: Pick<MapAreaOut, "name" | "claimant">): string {
  return area.name || claimantText(area.claimant);
}

/** What's on a map, an area, a pin or a news story (#1639), for the card and the List. */
export type Place = { what: "area"; area: MapAreaOut } | { what: "pin"; pin: MapPinOut } | { what: "story"; story: MapStoryOut };
/** Which place is chosen: by what it is and its id, as areas, pins and stories have ids of their own. */
export type Chosen = { what: Place["what"]; id: string };

/** The area, pin or story itself, for what they all have: an id and dates. */
export function thingOf(place: Place): MapAreaOut | MapPinOut | MapStoryOut {
  return place.what === "area" ? place.area : place.what === "pin" ? place.pin : place.story;
}

export function layerOf(place: Place): LayerKey {
  if (place.what === "story") return "news";
  return place.what === "area" ? areaKey(place.area) : place.pin.layer;
}

export function placeName(place: Place): string {
  if (place.what === "story") return place.story.title;
  return place.what === "area" ? place.area.name : place.pin.name;
}

export function placeId(place: Place): Chosen {
  return { what: place.what, id: thingOf(place).id };
}

type Drawn = Pick<MapOut, "areas" | "pins"> & Partial<Pick<MapOut, "stories">>;

/**
 * The layers the viewer is offered: those with something on them, in `LAYERS`' order,
 * with each domain's feeding territories after those in no domain, by the domain's name.
 */
export function offered(map: Drawn): Layer[] {
  const used = new Set<LayerKey>([...map.areas.map(areaKey), ...map.pins.map((p) => p.layer), ...(map.stories?.length ? ["news" as const] : [])]);
  const ids = [...new Set(map.areas.flatMap((a) => (a.kind === "territory" && a.domain_id ? [a.domain_id] : [])))];
  const domains = ids
    .map((id): Layer => {
      // A domain whose claim isn't shown, such as one that ended, is still named for what it was.
      const claim = map.areas.find((a) => a.id === id);
      return { key: `territories:${id}`, label: `Feeding territories: ${claim ? domainName(claim) : "a past domain"}`, what: "area" };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
  return LAYERS.flatMap((l) => [...(used.has(l.key) ? [l] : []), ...(l.key === "territories" ? domains : [])]);
}

/** How many places a layer has on the map. */
export function counted(map: Drawn, key: LayerKey): number {
  if (key === "news") return map.stories?.length ?? 0;
  return map.areas.filter((a) => areaKey(a) === key).length + map.pins.filter((p) => p.layer === key).length;
}

/** The switches: a layer switched off is in `hidden`. Returns a new set. */
export function switched(hidden: ReadonlySet<LayerKey>, key: LayerKey, on: boolean): Set<LayerKey> {
  const next = new Set(hidden);
  if (on) next.delete(key);
  else next.add(key);
  return next;
}

// The order areas are drawn, from the bottom: districts, then claims, then the feeding territories,
// which lie inside their domains' claims (#1543) and so must be on top to be tapped.
const AREA_ORDER: Record<AreaLayer, number> = { districts: 0, claims: 1, territories: 2 };
// Pins over the areas; the Elysiums and the venue last, so nothing hides them.
const PIN_ORDER: Record<PinLayer, number> = { labels: 0, locations: 1, havens: 2, elysiums: 3 };

/** What is shown with the layers in `hidden` switched off, in the order to draw it. */
export function shown(map: Drawn, hidden: ReadonlySet<LayerKey>): { areas: MapAreaOut[]; pins: MapPinOut[]; stories: MapStoryOut[] } {
  const areas = map.areas.filter((a) => !hidden.has(areaKey(a))).sort((a, b) => AREA_ORDER[areaLayer(a)] - AREA_ORDER[areaLayer(b)]);
  const pins = map.pins.filter((p) => !hidden.has(p.layer)).sort((a, b) => PIN_ORDER[a.layer] - PIN_ORDER[b.layer]);
  return { areas, pins, stories: hidden.has("news") ? [] : (map.stories ?? []) };
}

/** The List: each layer that is switched on and has something, with its places by name, and the news newest first. */
export function grouped(map: Drawn, hidden: ReadonlySet<LayerKey>): { layer: Layer; places: Place[] }[] {
  const places: Place[] = [...map.areas.map((area) => ({ what: "area" as const, area })), ...map.pins.map((pin) => ({ what: "pin" as const, pin }))];
  return offered(map)
    .filter((layer) => !hidden.has(layer.key))
    .map((layer) => ({
      layer,
      places:
        layer.key === "news"
          ? (map.stories ?? []).map((story) => ({ what: "story" as const, story }))
          : places.filter((p) => layerOf(p) === layer.key).sort((a, b) => placeName(a).localeCompare(placeName(b))),
    }));
}

/** The chosen place, if it is still on the map and shown. */
export function find(map: Drawn, hidden: ReadonlySet<LayerKey>, chosen: Chosen | null): Place | null {
  if (!chosen) return null;
  if (chosen.what === "area") {
    const area = map.areas.find((a) => a.id === chosen.id);
    return area && !hidden.has(areaKey(area)) ? { what: "area", area } : null;
  }
  if (chosen.what === "story") {
    const story = map.stories?.find((s) => s.id === chosen.id);
    return story && !hidden.has("news") ? { what: "story", story } : null;
  }
  const pin = map.pins.find((p) => p.id === chosen.id);
  return pin && !hidden.has(pin.layer) ? { what: "pin", pin } : null;
}

/** Where to bring the map to: the points of a place. A new one each time it is asked for, so asking again goes there again. */
export type Target = { points: readonly (readonly [number, number])[] };

/** An area's border, or a pin's or a story's one point. */
export function target(place: Place): Target {
  if (place.what === "story") return { points: [[place.story.x, place.story.y]] };
  return { points: place.what === "area" ? place.area.points : [[place.pin.x, place.pin.y]] };
}

/** The box around some points: least x and y, then most. */
export function around(points: Target["points"]): [number, number, number, number] {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Who claims a domain, in a few words: "Camarilla", "Kit, Baron", "Unclaimed". */
export function claimantText(c: ClaimantOut | null): string {
  if (!c || c.kind === "unclaimed") return "Unclaimed";
  if (c.kind === "character" && c.title) return `${c.name}, ${c.title}`;
  return c.name;
}

type WithDates = Pick<MapPinOut, "starts_on" | "ends_on" | "when">;

/** Whether it is fading (#1637): on the map still, and fainter than it was. */
function fading({ when, faded }: Pick<MapPinOut, "when" | "faded">): boolean {
  return when === "now" && faded > 0;
}

/** Where a place is in its dates (#1637), in a word, so it is never told by faintness alone; "" for one that is simply there. */
export function dateWord(thing: Pick<MapPinOut, "when" | "faded">): string {
  if (thing.when === "ended") return "ended";
  if (thing.when === "to_come") return "not yet begun";
  return fading(thing) ? "fading" : "";
}

/** How strongly something this faded is drawn (#1637), from 1: never so faint that it can't be made out. Names are always drawn in full. */
export function strength(faded: number | undefined): number {
  return 1 - 0.55 * (faded ?? 0);
}

/** What a place is, in a line under its name, a pin's type (#1608), and where it is in its dates (#1637). The extras (secret, ended, staff only) reach staff alone, who are the only ones to see such things; all see that something is fading. */
export function placeWhat(place: Place): string {
  if (place.what === "area") {
    const a = place.area;
    const word = dateWord(a);
    if (a.kind === "district") return ["District", word].filter(Boolean).join(", ");
    if (a.kind === "territory") return [territoryWhat(a.holder ?? null), a.territory_archived && "taken off the list", word].filter(Boolean).join(", ");
    // The sect a character's claim, or one by someone named, is for, as staff said it (#1628).
    const sect = a.claimant?.sect && a.claimant.kind !== "sect" ? ` (${a.claimant.sect})` : "";
    const words = [a.claimant?.kind === "unclaimed" ? "Declared unclaimed" : `Domain claimed by ${claimantText(a.claimant)}${sect}`];
    if (!a.public) words.push("secret");
    if (!a.current) words.push("not current");
    if (fading(a)) words.push("fading");
    return words.join(", ");
  }
  if (place.what === "story") return ["News story", place.story.agency, dateWord(place.story)].filter(Boolean).join(", ");
  const what = [pinWhat(place.pin), pinTypeName(place.pin.pin_type)].filter(Boolean).join(" · ");
  return [what, dateWord(place.pin)].filter(Boolean).join(", ");
}

function pinWhat(p: MapPinOut): string {
  if (p.layer === "elysiums") return p.venue ? "Venue of a game to come" : "Elysium";
  if (p.layer === "havens") return p.mine ? "Your character's Haven" : "Haven";
  if (p.layer === "locations") return p.mine ? "A location your character controls" : "Location";
  return p.public ? "Labelled point" : "Labelled point, for staff only";
}

type Holder = NonNullable<MapAreaOut["holder"]>;

/** What a feeding territory is, by who holds it (#1543): "Feeding territory of the Toreador", "Personal domain of Kit", "The Rack". */
export function territoryWhat(holder: Holder | null): string {
  if (!holder) return "Feeding territory";
  if (holder.kind === "clan") return `Feeding territory of ${holder.words}`;
  if (holder.kind === "character") return `Personal domain of ${holder.words}`;
  if (holder.kind === "rack") return "The Rack, the domain's best feeding ground";
  if (holder.kind === "named" && holder.words) return `Feeding territory, held by ${holder.words}`;
  return "Feeding territory, unassigned";
}

/** A territory's size, vessels and area (#1621), as the territories' list says them: "Notable, 6 vessels · north of the river". */
export function territoryFacts(area: Pick<MapAreaOut, "territory">): string {
  const t = area.territory;
  if (!t) return "";
  return [`${t.size_name}, ${t.vessels} vessels`, t.area].filter(Boolean).join(" · ");
}

export const andList = (names: string[]) => new Intl.ListFormat("en-GB", { type: "conjunction" }).format(names);

/** Whether the viewer's own characters may feed in a territory (#1621), a line each way, naming them where there are several; nothing for a viewer with none. */
export function feedingLines(area: Pick<MapAreaOut, "territory" | "holder">): string[] {
  const feeders = area.territory?.feeders ?? [];
  if (!feeders.length) return [];
  if (area.holder?.kind === "rack") return ["The Rack: anyone may feed here"];
  if (feeders.length === 1) return [feeders[0]!.may_feed ? "You may feed here" : "Feeding here is poaching"];
  const names = (may: boolean) => andList(feeders.filter((f) => f.may_feed === may).map((f) => f.name));
  return [names(true) && `${names(true)} may feed here`, names(false) && `Feeding here is poaching for ${names(false)}`].filter(Boolean);
}

/** Who holds a territory, in a line under its name on the map: "Toreador", "Kit's domain", "The Rack". */
export function holderLine(holder: Holder | null | undefined): string {
  if (!holder) return "";
  if (holder.kind === "clan") return holder.words.replace(/^the /, "");
  if (holder.kind === "character") return `${holder.words}'s domain`;
  if (holder.kind === "rack") return "The Rack";
  return holder.words;
}

/**
 * How an area is drawn: a territory (#1543) in its clan's colour, a personal domain dotted,
 * the Rack with a heavy border, and otherwise as feeding territories are; a domain claim
 * (#1628) as a thick border in its sect's colour, or grey, with little inside it, so the
 * territories in it stand out.
 */
export type AreaStyle = "plain" | "claim" | "clan" | "personal" | "rack";

export function areaStyle(area: Pick<MapAreaOut, "kind" | "holder" | "claimant">): { style: AreaStyle; colour: string | null } {
  if (area.kind === "claim") return { style: "claim", colour: area.claimant?.colour ?? null };
  const h = area.kind === "territory" ? area.holder : null;
  if (h?.kind === "clan") return { style: "clan", colour: h.colour ?? null };
  if (h?.kind === "character") return { style: "personal", colour: null };
  if (h?.kind === "rack") return { style: "rack", colour: null };
  return { style: "plain", colour: null };
}

/** An area's name on the map, with who holds it under a territory's. */
export function areaLabel(area: Pick<MapAreaOut, "kind" | "name" | "holder">): string[] {
  const under = area.kind === "territory" ? holderLine(area.holder) : "";
  return [area.name, under].filter(Boolean);
}

/** A place's dates (#1637), where it has any, a claim's in its own words: "From 2 Mar 2024 to 9 May 2025". */
export function placeDates(place: Place, format: (iso: string) => string): string {
  if (place.what === "story") return storyDates(place.story, format);
  const thing = place.what === "area" ? place.area : place.pin;
  if (place.what === "pin" || place.area.kind !== "claim") return datesText(thing, format);
  const { starts_on, ends_on } = thing;
  const span = [starts_on && `from ${format(starts_on)}`, ends_on && `${starts_on ? "to" : "until"} ${format(ends_on)}`].filter(Boolean).join(" ");
  return span && span[0]!.toUpperCase() + span.slice(1);
}

/** A news story's day, and when it leaves the map (#1639), once the viewer is told: "2 Mar 2026, leaves the map on 31 May 2026". */
export function storyDates({ starts_on, ends_on, when }: Pick<MapStoryOut, "starts_on" | "ends_on" | "when">, format: (iso: string) => string): string {
  if (!starts_on) return "";
  if (when === "to_come") return `On the map from ${format(starts_on)}`;
  return [format(starts_on), ends_on && `${when === "ended" ? "left" : "leaves"} the map on ${format(ends_on)}`].filter(Boolean).join(", ");
}

/** Something's dates in words (#1637): "From 2 Mar 2024, ends on 9 May 2025", "Ended on 9 May 2025". */
export function datesText(thing: WithDates, format: (iso: string) => string): string {
  const { starts_on, ends_on, when } = thing;
  const words = [
    starts_on && `${when === "to_come" ? "begins on" : "from"} ${format(starts_on)}`,
    ends_on && `${when === "ended" ? "ended" : "ends"} on ${format(ends_on)}`,
  ]
    .filter(Boolean)
    .join(", ");
  return words && words[0]!.toUpperCase() + words.slice(1);
}

/**
 * Where the place's own record is, for a viewer who may open it: a location's for
 * running staff (players never see the locations' list), a feeding territory's row on
 * the list (#1524), which every member reads (#1623), a claimant character's sheet for
 * staff, and a news story's own page for everyone (#1639). Districts and labelled points have none.
 */
export function recordLink(place: Place, troupeId: string, staff: boolean): { to: string; label: string } | null {
  if (place.what === "area" && place.area.kind === "territory" && place.area.territory_id)
    return { to: territoryRowLink(troupeId, place.area.territory_id), label: "Open the feeding territories" };
  if (place.what === "story") return { to: `/troupes/${troupeId}/news/${place.story.id}`, label: "Read the story" };
  if (!staff) return null;
  if (place.what === "pin") {
    return place.pin.location_id ? { to: `/troupes/${troupeId}/locations/${place.pin.location_id}`, label: "Open the location" } : null;
  }
  const a = place.area;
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
  properties: { id: string; what: "area" | "pin"; layer: BaseLayer; name: string; secret: boolean; mark?: string; flag?: string; label?: string; style?: AreaStyle; colour?: string; strength?: number };
  geometry: { type: "Polygon"; coordinates: [number, number][][] } | { type: "Point"; coordinates: [number, number] };
};

/** How strongly a fading place's feature is drawn (#1637); one that isn't fading says nothing. */
const faint = (faded: number | undefined) => (faded ? { strength: strength(faded) } : {});

/** A controlled location's flags (#1655); no other pin says anything of it. */
const flagged = (pin: MapPinOut) => (pin.control?.by.length ? { flag: flagName(pin.control.by.map((c) => c.colour)) } : {});

export function areaFeatures(areas: readonly MapAreaOut[]): { type: "FeatureCollection"; features: PlaceFeature[] } {
  return {
    type: "FeatureCollection",
    features: areas
      .filter((a) => a.points.length >= 3)
      .map((a) => ({
        type: "Feature",
        properties: {
          id: a.id,
          what: "area",
          layer: areaLayer(a),
          name: a.name,
          secret: a.kind === "claim" && !a.public,
          // Its name, with who holds a territory under it; its style and a clan's (#1543) or sect's (#1628) colour.
          label: areaLabel(a).join("\n"),
          style: areaStyle(a).style,
          colour: areaStyle(a).colour ?? "",
          ...faint(a.faded),
        },
        // A ring ends where it starts.
        geometry: { type: "Polygon", coordinates: [[...a.points.map(([x, y]) => [x, y] as [number, number]), [a.points[0]![0], a.points[0]![1]]]] },
      })),
  };
}

/** What a real-world map calls the image of a pin with a type: one for each layer and type. */
export function markName(layer: PinLayer, type: string): string {
  return `${layer}-${type}`;
}

/** What a real-world map calls the image of a pin's flags (#1655), by their colours; "" for none. */
export function flagName(colours: readonly (string | null)[]): string {
  return colours.length ? `flag-${colours.map((c) => c ?? "empty").join("-")}` : "";
}

export function pinFeatures(pins: readonly MapPinOut[]): { type: "FeatureCollection"; features: PlaceFeature[] } {
  return {
    type: "FeatureCollection",
    features: pins.map((p) => ({
      type: "Feature",
      // Its mark with its type's icon in it (worldMarks.ts), or "" for a plain one.
      properties: { id: p.id, what: "pin", layer: p.layer, name: p.name, secret: false, mark: p.pin_type ? markName(p.layer, p.pin_type) : "", ...flagged(p), ...faint(p.faded) },
      geometry: { type: "Point", coordinates: [p.x, p.y] },
    })),
  };
}
