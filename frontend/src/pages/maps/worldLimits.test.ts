import { describe, expect, it } from "vitest";
import { keptTo, reaching, roomAround, type Box } from "./worldLimits";

// Toronto's tiles, about 80 km each way, as the server takes them.
const tiles: Box = [-79.8776, 43.2935, -78.8832, 44.0129];
const room = roomAround(tiles);
const middle = { lng: -79.3804, lat: 43.6532 };
const phone = { width: 360, height: 500 };
const desktop = { width: 1200, height: 600 };

const y = (lat: number) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
const latAt = (at: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * at))) * 180) / Math.PI;
/** What a screen shows of the world with the map there. */
function shown(at: { lng: number; lat: number; zoom: number }, screen: { width: number; height: number }): Box {
  const world = 512 * 2 ** at.zoom;
  const wide = (screen.width / world) * 180;
  const high = screen.height / world / 2;
  return [at.lng - wide, latAt(y(at.lat) + high), at.lng + wide, latAt(y(at.lat) - high)];
}
/** That the first box is within the second, but for rounding. */
function expectWithin(inner: Box, outer: Box) {
  expect(inner[0]).toBeGreaterThan(outer[0] - 1e-6);
  expect(inner[1]).toBeGreaterThan(outer[1] - 1e-6);
  expect(inner[2]).toBeLessThan(outer[2] + 1e-6);
  expect(inner[3]).toBeLessThan(outer[3] + 1e-6);
}

describe("a real-world map with a pin's card over it (#1608)", () => {
  it("goes far enough past its tiles to bring a pin at their edge out from under the card, and no further", () => {
    const covered = { left: 0, top: 260 };
    const kept = keptTo(tiles, room, phone, { lng: middle.lng, lat: 48 }, 12, covered);
    // What the card leaves clear is still all tiles, up to their very edge.
    const [, , , north] = shown(kept, phone);
    expect(north).toBeGreaterThan(tiles[3]);
    const world = 512 * 2 ** 12;
    expect(latAt(y(north) + covered.top / world)).toBeCloseTo(tiles[3], 6);
    // The other way, the edge is where it was.
    const south = keptTo(tiles, room, phone, { lng: middle.lng, lat: 40 }, 12, covered);
    expect(shown(south, phone)[1]).toBeCloseTo(tiles[1], 6);
  });
});

describe("how far a real-world map scrolls (#1604)", () => {
  it("leaves the map where it is asked to be, on its tiles", () => {
    const kept = keptTo(tiles, room, phone, middle, 13);
    expect(kept.lng).toBeCloseTo(middle.lng, 9);
    expect(kept.lat).toBeCloseTo(middle.lat, 9);
    expect(kept.zoom).toBe(13);
  });

  it.each([["phone", phone], ["desktop", desktop]] as const)("stops at the edge of its tiles, closer in, on a %s", (_, screen) => {
    for (const lng of [-85, -70])
      for (const lat of [40, 48]) {
        const kept = keptTo(tiles, room, screen, { lng, lat }, 12);
        expect(kept.zoom).toBe(12);
        const seen = shown(kept, screen);
        expectWithin(seen, tiles);
        expect(lng < -79 ? seen[0] : seen[2]).toBeCloseTo(lng < -79 ? tiles[0] : tiles[2], 6);
        expect(lat < 43 ? seen[1] : seen[3]).toBeCloseTo(lat < 43 ? tiles[1] : tiles[3], 6);
      }
  });

  it.each([["phone", phone], ["desktop", desktop]] as const)("zooms out past its tiles, and keeps them all in sight, on a %s (#1548)", (_, screen) => {
    for (const lng of [-85, -70]) {
      // As far out as it goes: the screen fills the room around the tiles, one way or the other.
      const kept = keptTo(tiles, room, screen, { lng, lat: 48 }, 0);
      const seen = shown(kept, screen);
      expectWithin(tiles, seen);
      expectWithin(seen, room);
      const part = ((tiles[2] - tiles[0]) / 360) * 512 * 2 ** kept.zoom;
      expect(part).toBeLessThan(screen.width * 0.75);
    }
  });

  it("holds each way by itself: a phone showing all the tiles across still scrolls up and down them", () => {
    // Here the tiles are 1.4 screens across a narrow phone, and less than one down a tall one.
    const tall = { width: 360, height: 800 };
    const zoom = Math.log2((500 * 360) / (tiles[2] - tiles[0]) / 512);
    const seen = shown(keptTo(tiles, room, tall, { lng: -85, lat: 48 }, zoom), tall);
    expect(seen[0]).toBeCloseTo(tiles[0], 6);
    expect(seen[1]).toBeCloseTo(tiles[1], 6);
    expect(seen[3]).toBeGreaterThan(tiles[3]);
  });

  it("reaches what is already on the map past its tiles", () => {
    expect(reaching(tiles, [])).toEqual(tiles);
    expect(reaching(tiles, [[-79.3, 43.6], [-80.1, 44.2]])).toEqual([-80.1, tiles[1], tiles[2], 44.2]);
  });

  it("asks nothing of a map with no size yet", () => {
    expect(keptTo(tiles, room, { width: 0, height: 0 }, middle, 13)).toEqual({ ...middle, zoom: 13 });
  });

  it("never goes past the edges of the world", () => {
    expect(roomAround([-179.8, 84.9, -179.4, 85])).toEqual([-180, expect.closeTo(84.5), expect.closeTo(-179), 85.05]);
  });
});
