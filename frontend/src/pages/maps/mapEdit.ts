import type { components } from "../../api/schema";
import type { MapAreaOut, MapOut, MapPinOut, MapStoryOut } from "../../api/types";
import type { Reach } from "./borders";

/*
 * The staff's map tools (#1522), the parts with no screen: what has ended, a shape's points,
 * the locations to pin, and an area or pin as the API takes it back, for Undo. The
 * tools on a picture and on a real-world map both use these.
 */

type Schemas = components["schemas"];
/** An area to draw: its kind and points, and whichever details it has (the rest as the API has them). */
export type MapAreaIn = Pick<Schemas["MapAreaIn"], "kind" | "points"> & Partial<Schemas["MapAreaIn"]>;
export type MapAreaChange = Schemas["MapAreaChange"];
/** A pin to place: where, and whichever details it has. */
export type MapPinIn = Pick<Schemas["MapPinIn"], "x" | "y"> & Partial<Schemas["MapPinIn"]>;

/** A point in the map's own terms: fractions of a picture, or [lon, lat]. */
export type Point = [number, number];

/** A shape has at least this many points (horatio.maps.FEWEST_POINTS). */
export const FEWEST_POINTS = 3;

/** Today on this device, as the API writes a day: "2026-12-21". */
export function today(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Something on the map that has ended by the troupe's own clock (#1637), a claim or anything else: kept as history, and off the map until staff show it. */
export function isPast(thing: Pick<MapAreaOut | MapPinOut | MapStoryOut, "when">): boolean {
  return thing.when === "ended";
}

type Drawn = Pick<MapOut, "areas" | "pins"> & Partial<Pick<MapOut, "stories">>;

/** What the map keeps that has ended: how many, and whether they are all claims. */
export function pastOn(map: Drawn): { count: number; claims: boolean } {
  const areas = map.areas.filter(isPast);
  // Its pins, and the news stories that have faded away (#1639).
  const others = map.pins.filter(isPast).length + (map.stories ?? []).filter(isPast).length;
  return { count: areas.length + others, claims: !others && areas.every((a) => a.kind === "claim") };
}

/** The map without what has ended, unless it is to be shown. */
export function withPast<T extends Drawn>(map: T, show: boolean): T {
  if (show || !pastOn(map).count) return map;
  return { ...map, areas: map.areas.filter((a) => !isPast(a)), pins: map.pins.filter((p) => !isPast(p)), ...(map.stories ? { stories: map.stories.filter((s) => !isPast(s)) } : {}) };
}

/** Dates and a fade as the fields hold them (#1637), and as the API takes them: only what ends can fade. */
export type DatesDraft = { starts_on: string; ends_on: string; fade_days: string };

export function datesDraft(thing: { starts_on?: string | null; ends_on?: string | null; fade_days?: number | null }): DatesDraft {
  return { starts_on: thing.starts_on ?? "", ends_on: thing.ends_on ?? "", fade_days: thing.fade_days ? String(thing.fade_days) : "" };
}

export function datesBody(d: DatesDraft): { starts_on: string | null; ends_on: string | null; fade_days: number | null } {
  return { starts_on: d.starts_on || null, ends_on: d.ends_on || null, fade_days: d.ends_on && d.fade_days ? Number(d.fade_days) : null };
}

/** For a toast, as something is given an end date that has come: why it left the map. */
export function endedNote(ends_on: string, on: string): string {
  return ends_on && ends_on <= on ? " It has ended, so it's off today's map, and kept." : "";
}

/** The day "End the claim" ends it: today, or the day it starts if that is later. */
export function endsOn(area: Pick<MapAreaOut, "starts_on">, on: string): string {
  return area.starts_on && area.starts_on > on ? area.starts_on : on;
}

/** A shape with one of its points moved. */
export function movePoint(points: readonly Point[], at: number, to: Point): Point[] {
  return points.map((p, i) => (i === at ? to : p));
}

/** A shape with one of its points taken out, or null if it would have too few left. */
export function dropPoint(points: readonly Point[], at: number): Point[] | null {
  if (points.length <= FEWEST_POINTS) return null;
  return points.filter((_, i) => i !== at);
}

/** A point kept on the picture: a fraction of it, from 0 to 1 each way. */
export function onPicture([x, y]: Point): Point {
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  return [clamp(x), clamp(y)];
}

/** A location or Haven to pin: one with no pin on this map yet, or the pin it has, to move. */
export type PinChoice = { id: string; name: string; layer: MapPinOut["layer"]; pin: MapPinOut | null; ended: boolean };

/**
 * The troupe's locations to pin, those with every word typed in their name: the ones
 * with no pin on this map yet (the map's `placeable`, #1523) first, then those with
 * one, each by name.
 */
export function pinChoices(map: Pick<MapOut, "placeable" | "pins">, typed: string): PinChoice[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const open: PinChoice[] = map.placeable.map((p) => ({ id: p.location_id, name: p.name, layer: p.layer, pin: null, ended: p.ended }));
  const pinned: PinChoice[] = map.pins.filter((p) => p.location_id).map((p) => ({ id: p.location_id!, name: p.name, layer: p.layer, pin: p, ended: isPast(p) }));
  return [...open, ...pinned]
    .filter((c) => words.every((w) => c.name.toLowerCase().includes(w)))
    .sort((a, b) => Number(!!a.pin) - Number(!!b.pin) || a.name.localeCompare(b.name));
}

/** A territory's holder as the API takes it (#1543), from the map's: to put it back. */
export type HolderIn = Schemas["TerritoryHolderIn"];

export function holderIn(holder: NonNullable<MapAreaOut["holder"]>): HolderIn {
  return {
    kind: holder.kind,
    clan: holder.clan,
    character_id: holder.character_id,
    held_by: holder.held_by ?? "",
    holder_ids: holder.holder_ids ?? [],
  };
}

/** Whether a point is inside a shape, or on its border: for the domain a shape is drawn in. */
export function covers(shape: readonly Point[], [x, y]: Point): boolean {
  let inside = false;
  for (let i = 0, j = shape.length - 1; i < shape.length; j = i++) {
    const [xi, yi] = shape[i]!;
    const [xj, yj] = shape[j]!;
    // On a side: as good as inside.
    const cross = (xj - xi) * (y - yi) - (yj - yi) * (x - xi);
    if (Math.abs(cross) < 1e-12 && Math.min(xi, xj) <= x && x <= Math.max(xi, xj) && Math.min(yi, yj) <= y && y <= Math.max(yi, yj)) return true;
    if (yi > y !== yj > y && x < xi + ((y - yi) * (xj - xi)) / (yj - yi)) inside = !inside;
  }
  return inside;
}

/**
 * The domain a shape is drawn in (#1543): the one of `domains` whose border holds every
 * point of it, the smallest if several do, as a barony drawn inside a prince's domain.
 * The server checks the whole shape; this only chooses the domain to offer first.
 */
export function domainHolding<T extends { points: readonly Point[] }>(domains: readonly T[], points: readonly Point[]): T | null {
  const holding = domains.filter((d) => d.points.length >= FEWEST_POINTS && points.every((p) => covers(d.points, p)));
  const size = (d: T) => {
    let twice = 0;
    d.points.forEach(([x0, y0], i) => {
      const [x1, y1] = d.points[(i + 1) % d.points.length]!;
      twice += x0 * y1 - x1 * y0;
    });
    return Math.abs(twice);
  };
  return holding.sort((a, b) => size(a) - size(b))[0] ?? null;
}

/** An area as the API takes it, to draw it again: Undo of rubbing it out. */
export function areaIn(area: MapAreaOut): MapAreaIn {
  const c = area.claimant;
  return {
    kind: area.kind,
    points: area.points,
    // A territory's shape is called by its territory, which the API gives as its name.
    name: area.kind === "territory" ? "" : area.name,
    claimant: c?.kind ?? null,
    claimant_id: c?.kind === "character" ? c.character_id : null,
    claimant_name: c && (c.kind === "sect" || c.kind === "named") ? c.name : "",
    claimant_title: c?.title ?? "",
    claimant_sect: c && c.kind !== "sect" ? (c.sect ?? "") : "",
    public: area.public,
    ...datesBody(datesDraft(area)),
    territory_id: area.territory_id,
    ...(area.kind === "territory" ? { domain_id: area.domain_id ?? null } : {}),
    notes: area.notes,
  };
}

/** The characters' claims on the map whose sect staff haven't said (#1628), past ones left out: grey until they do. For staff alone. */
export function sectsUnsaid(map: Pick<MapOut, "areas">): MapAreaOut[] {
  return map.areas.filter((a) => a.claimant?.kind === "character" && !a.claimant.sect && !isPast(a));
}

/** What an area's details are, as a change puts them back: Undo of changing them. A territory's holder too (#1543). */
export function areaDetails(area: MapAreaOut): MapAreaChange {
  const { kind: _kind, points: _points, domain_id, ...rest } = areaIn(area);
  if (area.kind !== "territory") return rest;
  return { territory_id: rest.territory_id, domain_id: domain_id ?? null, notes: rest.notes, ...datesBody(datesDraft(area)), ...(area.holder ? { holder: holderIn(area.holder) } : {}) };
}

/** A pin as the API takes it, to place it again: Undo of taking it off. */
export function pinIn(pin: MapPinOut): MapPinIn {
  return {
    x: pin.x,
    y: pin.y,
    location_id: pin.location_id,
    label: pin.location_id ? "" : pin.name,
    public: pin.public,
    locked: pin.locked,
    notes: pin.notes,
    // A location keeps its own.
    description: pin.location_id ? "" : pin.description,
    pin_type: pin.location_id ? null : pin.pin_type,
    ...datesBody(datesDraft(pin.location_id ? {} : pin)),
  };
}

/** The one that a change added: in `after` and not in `before`. */
export function added<T extends { id: string }>(before: readonly T[], after: readonly T[]): T | undefined {
  const had = new Set(before.map((t) => t.id));
  return after.find((t) => !had.has(t.id));
}

/** What an area is called in a toast: its name, or what it is. */
export function areaName(area: Pick<MapAreaOut, "kind" | "name">): string {
  if (area.name) return area.name;
  return area.kind === "district" ? "the district" : area.kind === "claim" ? "the claim" : "the territory";
}

/** A real-world map's view for "Use this view": where it opens, and the box it shows, kept within its tiles' area. */
export function viewBox(
  shown: { west: number; south: number; east: number; north: number },
  tiles: { west: number; south: number; east: number; north: number },
): [number, number, number, number] {
  return [Math.max(shown.west, tiles.west), Math.max(shown.south, tiles.south), Math.min(shown.east, tiles.east), Math.min(shown.north, tiles.north)];
}

/** The box to ask tiles for around a place found: about 30 km by 20 km, a city's middle and its edges. The server adds the region around it (horatio.map_tiles.widened, #1604). */
export function boxAround(lat: number, lon: number): { west: number; south: number; east: number; north: number } {
  const dLon = 0.2;
  const dLat = 0.1;
  return { west: lon - dLon, south: lat - dLat, east: lon + dLon, north: lat + dLat };
}

/**
 * What the staff are doing on the map in edit mode: looking (a tap chooses a place, and
 * the chosen one's points or pin can be dragged), drawing a shape point by point, a
 * shape drawn and waiting to be told what it is, or placing a pin.
 */
export type Tool = { kind: "look" } | { kind: "draw"; points: Point[] } | { kind: "drawn"; points: Point[] } | { kind: "pin"; at: Point | null };

/**
 * What the tools on a map draw and are told, the same on a picture (ImageMapTools) and on
 * a real-world map (WorldMapTools): the handles to show, and what a tap or a drag does.
 */
export type Editing = {
  tool: Tool;
  /** The chosen area's points, to drag, or to tap one to choose it (`vertex`). */
  area: { id: string; name: string; points: Point[]; vertex: number | null } | null;
  /** Where a point has snapped to another area's border (#1624), to ring it. */
  snapped: Point | null;
  /** A tap on the map itself, while drawing or placing a pin. `by`, here and below, is how near it snaps to a border. */
  tap: (p: Point, by: Reach) => void;
  /** A tap on one of the shape's points as it is drawn: the first finishes it. */
  tapDraft: (at: number) => void;
  /** A drag answers with where the point is now: where it was put, or what it snapped to. */
  dragDraft: (at: number, p: Point, by: Reach) => Point;
  tapPoint: (at: number) => void;
  /** A point dragged, and let go of once `done`. */
  dragPoint: (at: number, p: Point, done: boolean, by: Reach) => Point;
};
