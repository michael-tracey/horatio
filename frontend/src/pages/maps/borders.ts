import type { MapAreaOut, MapOut } from "../../api/types";
import { covers, type Point } from "./mapEdit";
import { andList, domainName } from "./mapLayers";

/*
 * Borders that meet (#1624), the parts with no screen, for a picture and a real-world map
 * alike: a point drawn or dragged near another area's corner or edge snaps to it, and
 * feeding territories that overlap are found, to warn of. Both look only at the map the
 * API gave the viewer (horatio.maps.seen), so a domain's editor learns nothing here of a
 * claim they can't see, and only at what is on it now.
 *
 * Nearness is measured in screen pixels; where a point lands, and what overlaps, in the
 * map's own coordinates taken as a plane, as the server does (horatio.shapes). So a point
 * snapped along an edge is on that edge to the server too.
 */

/** How near a point snaps, in screen pixels: wider for a finger, and for an arrow key less than one press moves it, so it is never held in place. */
export const WITHIN = { mouse: 10, finger: 20, key: 6 };

/** How a map measures nearness: where on the screen a point of it is, and how near counts. */
export type Reach = { on: (p: Point) => readonly [number, number]; within: number };

/** What a point snapped to: where it is now, and a corner or an edge of which area. */
export type Snap = { at: Point; what: "corner" | "edge"; area: MapAreaOut };

export const samePoint = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];

/** On the map today: begun, not ended, and not a territory taken off the list, whose shape only staff still see. */
export function thereNow(area: Pick<MapAreaOut, "when" | "territory_archived">): boolean {
  return area.when === "now" && !area.territory_archived;
}

/** The corner of `areas` nearest the point, if one is near enough, else the nearest place on an edge; null if neither is. A corner where the shape has another point already (`own`) isn't one to put this one on too. */
export function snapTo(p: Point, areas: readonly MapAreaOut[], { on, within }: Reach, own: readonly Point[] = []): Snap | null {
  const [x, y] = on(p);
  let corner: Snap | null = null;
  let edge: Snap | null = null;
  let toCorner = within;
  let toEdge = within;
  for (const area of areas) {
    const shown = area.points.map(on);
    shown.forEach(([ax, ay], i) => {
      const next = (i + 1) % shown.length;
      const [bx, by] = shown[next]!;
      const off = Math.hypot(ax - x, ay - y);
      if ((off < toCorner || (!corner && off <= within)) && !own.some((q) => samePoint(q, area.points[i]!))) {
        toCorner = off;
        corner = { at: [...area.points[i]!], what: "corner", area };
      }
      const long = (bx - ax) ** 2 + (by - ay) ** 2;
      const t = long && ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / long;
      if (t <= 0 || t >= 1) return;
      const away = Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y);
      if (away < toEdge || (!edge && away <= within)) {
        toEdge = away;
        // Along the edge in the map's own coordinates, so it lies on it exactly.
        edge = { at: between(area.points[i]!, area.points[next]!, t), what: "edge", area };
      }
    });
  }
  return corner ?? edge;
}

function between(a: Point, b: Point, t: number): Point {
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
}

/** What the screen says of a snapped point. */
export function snapWords({ what, area }: Snap): string {
  const name = area.kind === "claim" ? domainName(area) : area.name || "an area";
  return what === "corner" ? `Snapped to a corner of ${name}` : `Snapped to the border of ${name}`;
}

// How near counts as on a border, in the map's units (horatio.shapes.NEAR).
const NEAR = 1e-7;

type Shape = readonly Point[];

const sides = (shape: Shape): [Point, Point][] => shape.map((a, i) => [a, shape[(i + 1) % shape.length]!]);

/** How far along a→b, from 0 to 1, the point nearest `p` is. */
function along(p: Point, a: Point, b: Point): number {
  const long = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  if (!long) return 0;
  return Math.min(1, Math.max(0, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / long));
}

function onSide(p: Point, a: Point, b: Point): boolean {
  const [x, y] = between(a, b, along(p, a, b));
  return Math.hypot(x - p[0], y - p[1]) <= NEAR;
}

/** Inside the shape, and not on its border. */
function inside(shape: Shape, p: Point): boolean {
  return covers(shape, p) && !sides(shape).some(([a, b]) => onSide(p, a, b));
}

/** Whether some of the outline of `one` runs inside `other`: each side is cut where it meets the other's border, and each piece is wholly in or out. */
function runsInside(one: Shape, other: Shape): boolean {
  const others = sides(other);
  return sides(one).some(([a, b]) => {
    const cuts = [0, 1];
    for (const [c, d] of others) {
      if (onSide(c, a, b)) cuts.push(along(c, a, b));
      const r = [b[0] - a[0], b[1] - a[1]] as const;
      const s = [d[0] - c[0], d[1] - c[1]] as const;
      const cross = r[0] * s[1] - r[1] * s[0];
      if (!cross) continue;
      const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / cross;
      const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / cross;
      if (t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9) cuts.push(t);
    }
    cuts.sort((m, n) => m - n);
    return cuts.some((t, i) => i > 0 && t > cuts[i - 1]! && inside(other, between(a, b, (cuts[i - 1]! + t) / 2)));
  });
}

/** A point inside a shape: midway across it, at the middle of its tallest step between corners. */
function somewhereIn(shape: Shape): Point | null {
  const heights = [...new Set(shape.map((p) => p[1]))].sort((a, b) => a - b);
  let y = NaN;
  let tallest = 0;
  heights.forEach((h, i) => {
    if (i > 0 && h - heights[i - 1]! > tallest) {
      tallest = h - heights[i - 1]!;
      y = (h + heights[i - 1]!) / 2;
    }
  });
  const across = sides(shape)
    .filter(([a, b]) => a[1] > y !== b[1] > y)
    .map(([a, b]) => a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]))
    .sort((a, b) => a - b);
  return across.length < 2 ? null : [(across[0]! + across[1]!) / 2, y];
}

const box = (shape: Shape) => {
  const xs = shape.map((p) => p[0]);
  const ys = shape.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
};

/** Whether two shapes share any ground. Touching at a corner or along a border is not sharing it. */
export function overlap(one: Shape, other: Shape): boolean {
  if (one.length < 3 || other.length < 3) return false;
  const [a, b] = [box(one), box(other)];
  if (a[2] - b[0] <= NEAR || b[2] - a[0] <= NEAR || a[3] - b[1] <= NEAR || b[3] - a[1] <= NEAR) return false;
  if (runsInside(one, other) || runsInside(other, one)) return true;
  // Neither's outline runs inside the other: they are apart, or the same ground.
  const inOne = somewhereIn(one);
  return !!inOne && inside(other, inOne);
}

/** The feeding territories on the map now that a territory's shape overlaps, by name; its own shape, by `id`, left out. */
export function overlapping(map: Pick<MapOut, "areas">, points: Shape, id?: string): string[] {
  return map.areas
    .filter((a) => a.kind === "territory" && a.id !== id && thereNow(a) && overlap(points, a.points))
    .map((a) => a.name || "a territory with no name")
    .sort((a, b) => a.localeCompare(b));
}

// A warning names this many, and counts the rest.
const NAMED = 3;

/** The warning itself, "It overlaps the Docks and Rose Quarter.", or "" for none. */
export function overlapWords(names: readonly string[]): string {
  if (!names.length) return "";
  const rest = names.length - NAMED;
  return `It overlaps ${andList(rest > 0 ? [...names.slice(0, NAMED), `${rest} more`] : [...names])}.`;
}

/** For a toast once an area is saved: the warning after a space, if it is a territory on the map now that overlaps another. */
export function overlapNote(map: Pick<MapOut, "areas">, id: string | undefined): string {
  const area = map.areas.find((a) => a.id === id);
  if (area?.kind !== "territory" || !thereNow(area)) return "";
  const words = overlapWords(overlapping(map, area.points, area.id));
  return words && ` ${words}`;
}
