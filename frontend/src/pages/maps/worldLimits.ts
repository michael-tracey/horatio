/*
 * How far a real-world map pans and zooms out. Its tiles are a box of the world
 * (horatio.map_tiles), and past them, closer in, there is only blank (#1604).
 */

/** West, south, east, north. */
export type Box = [number, number, number, number];
type Place = { lng: number; lat: number };

// Mercator stops short of the poles.
const LATITUDE = 85.05;
// MapLibre's: the world is this many pixels across at zoom 0, and this is as close as it goes.
const WORLD = 512;
const CLOSEST = 22;

/**
 * How far out a real-world map zooms (#1548): past its part of the world on every side
 * by that part's longer side, so staff see what is around it, whatever the shape of
 * their screen. Out there the few tiles of each wide zoom that its part of the world
 * touches show the region around it.
 */
export function roomAround([west, south, east, north]: Box): Box {
  const room = Math.max(east - west, north - south);
  return [Math.max(-180, west - room), Math.max(-LATITUDE, south - room), Math.min(180, east + room), Math.min(LATITUDE, north + room)];
}

/** The box, reaching as far as every one of these points: a pin put past the tiles can still be scrolled to. */
export function reaching([west, south, east, north]: Box, points: readonly (readonly number[])[]): Box {
  const box: Box = [west, south, east, north];
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x!);
    box[1] = Math.min(box[1], y!);
    box[2] = Math.max(box[2], x!);
    box[3] = Math.max(box[3], y!);
  }
  return box;
}

const within = (least: number, value: number, most: number) => Math.min(most, Math.max(least, value));

// Where a place is across and down the world, from 0 to 1, and back.
const across = (lng: number) => (lng + 180) / 360;
const down = (lat: number) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
const lngAt = (x: number) => x * 360 - 180;
const latAt = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

/** The middle of a screen `2 * half` long, kept so that it stays on the tiles where it fits on them, and holds all of them where it doesn't. */
function middle(at: number, half: number, tiles: [number, number], room: [number, number]): number {
  const ends = [tiles[0] + half, tiles[1] - half];
  return within(room[0] + half, within(Math.min(...ends), at, Math.max(...ends)), room[1] - half);
}

/**
 * How much of the screen's left and top is under a pin's card (inSight.ts, #1608): the
 * map keeps to the rest of it, so a pin at the edge of the tiles can be brought clear.
 */
type Covered = { left: number; top: number };

/**
 * Where the map may be, as near as can be to where it was asked to go: closer in, the
 * screen stays on its tiles; once it is zoomed out past them, all of them stay in
 * sight, and the screen stays in the room around them. Each way by itself, so a tall
 * phone can be wider than the tiles one way and not the other.
 */
export function keptTo(tiles: Box, room: Box, whole: { width: number; height: number }, centre: Place, zoom: number, covered: Covered = { left: 0, top: 0 }): Place & { zoom: number } {
  const screen = { width: whole.width - covered.left, height: whole.height - covered.top };
  if (screen.width <= 0 || screen.height <= 0) return { lng: centre.lng, lat: centre.lat, zoom: Math.min(zoom, CLOSEST) };
  const xs = (b: Box): [number, number] => [across(b[0]), across(b[2])];
  const ys = (b: Box): [number, number] => [down(b[3]), down(b[1])];
  const long = ([from, to]: [number, number]) => to - from;
  const furthest = Math.log2(Math.max(screen.width / long(xs(room)), screen.height / long(ys(room))) / WORLD);
  const kept = within(furthest, zoom, Math.max(CLOSEST, furthest));
  const world = WORLD * 2 ** kept;
  // From the middle of the screen to the middle of what is clear of it, and back.
  const [right, below] = [covered.left / 2 / world, covered.top / 2 / world];
  return {
    lng: lngAt(middle(across(centre.lng) + right, screen.width / 2 / world, xs(tiles), xs(room)) - right),
    lat: latAt(middle(down(centre.lat) + below, screen.height / 2 / world, ys(tiles), ys(room)) - below),
    zoom: kept,
  };
}
