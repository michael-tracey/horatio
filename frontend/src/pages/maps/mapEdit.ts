import type { components } from "../../api/schema";
import type { LocationOut, MapAreaOut, MapOut, MapPinOut } from "../../api/types";

/*
 * The staff's map tools (#1522), the parts with no screen: past claims, a shape's points,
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

/** A claim that has ended: kept as the domain's history, and off the map until staff show past claims. */
export function isPast(area: Pick<MapAreaOut, "kind" | "current" | "ends_on">, on: string): boolean {
  return area.kind === "claim" && !area.current && !!area.ends_on && area.ends_on <= on;
}

/** How many past claims the map keeps. */
export function pastCount(map: Pick<MapOut, "areas">, on: string): number {
  return map.areas.filter((a) => isPast(a, on)).length;
}

/** The map without its past claims, unless they are to be shown. */
export function withPast<T extends Pick<MapOut, "areas">>(map: T, show: boolean, on: string): T {
  if (show || !map.areas.some((a) => isPast(a, on))) return map;
  return { ...map, areas: map.areas.filter((a) => !isPast(a, on)) };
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

/** A location or Haven to pin, and whether it already has a pin on this map. */
export type PinChoice = { location: Pick<LocationOut, "id" | "name" | "kind" | "address">; pinned: boolean };

/**
 * The troupe's locations to pin, those with every word typed in their name or address:
 * the ones with no pin on this map yet first, then the rest, each by name.
 */
export function pinChoices(locations: readonly PinChoice["location"][], pins: readonly Pick<MapPinOut, "location_id">[], typed: string): PinChoice[] {
  const pinned = new Set(pins.map((p) => p.location_id).filter(Boolean));
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return locations
    .filter((l) => words.every((w) => `${l.name} ${l.address ?? ""}`.toLowerCase().includes(w)))
    .map((location) => ({ location, pinned: pinned.has(location.id) }))
    .sort((a, b) => Number(a.pinned) - Number(b.pinned) || a.location.name.localeCompare(b.location.name));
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
    public: area.public,
    starts_on: area.starts_on,
    ends_on: area.ends_on,
    territory_id: area.territory_id,
    notes: area.notes,
  };
}

/** What an area's details are, as a change puts them back: Undo of changing them. */
export function areaDetails(area: MapAreaOut): MapAreaChange {
  const { kind: _kind, points: _points, ...rest } = areaIn(area);
  return area.kind === "territory" ? { territory_id: rest.territory_id, notes: rest.notes } : rest;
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

/** The box of tiles to ask for around a place found: about 30 km by 20 km, a city's middle and its edges. */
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
  /** The chosen pin, to drag. */
  pin: { id: string; name: string; at: Point } | null;
  /** A tap on the map itself, while drawing or placing a pin. */
  tap: (p: Point) => void;
  /** A tap on one of the shape's points as it is drawn: the first finishes it. */
  tapDraft: (at: number) => void;
  dragDraft: (at: number, p: Point) => void;
  tapPoint: (at: number) => void;
  /** A point dragged, and let go of once `done`. */
  dragPoint: (at: number, p: Point, done: boolean) => void;
  dragPin: (p: Point, done: boolean) => void;
};
