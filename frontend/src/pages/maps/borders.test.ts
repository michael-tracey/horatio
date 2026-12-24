import { describe, expect, it } from "vitest";
import type { MapAreaOut } from "../../api/types";
import { overlap, overlapNote, overlapping, overlapWords, snapTo, snapWords, thereNow, WITHIN, type Reach } from "./borders";
import { domainHolding, type Point } from "./mapEdit";

const area = (id: string, points: Point[], over: Partial<MapAreaOut> = {}) =>
  ({ id, kind: "territory", name: id, points, claimant: null, when: "now", territory_archived: false, ...over }) as MapAreaOut;

const box = (x: number, y: number, w: number, h: number): Point[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

// A map a thousand pixels across, and half as high.
const reach = (within: number): Reach => ({ on: ([x, y]) => [x * 1000, y * 500], within });

describe("a point near a border (#1624)", () => {
  const docks = area("The Docks", box(0.2, 0.2, 0.4, 0.4));

  it("snaps to the nearest corner before an edge, and to an edge where no corner is near", () => {
    // Four pixels from the corner, and one from the edge.
    expect(snapTo([0.204, 0.202], [docks], reach(10))).toMatchObject({ at: [0.2, 0.2], what: "corner" });
    const edge = snapTo([0.4, 0.21], [docks], reach(10))!;
    expect(edge).toMatchObject({ at: [0.4, 0.2], what: "edge" });
    expect(snapWords(edge)).toBe("Snapped to the border of The Docks");
    expect(snapWords({ ...edge, what: "corner" })).toBe("Snapped to a corner of The Docks");
  });

  it("measures how near in screen pixels, each way, and wider for a finger", () => {
    // Fifteen pixels off, sideways and down.
    for (const p of [[0.185, 0.4], [0.4, 0.17]] as Point[]) {
      expect(snapTo(p, [docks], reach(WITHIN.mouse))).toBeNull();
      expect(snapTo(p, [docks], reach(WITHIN.finger))).toMatchObject({ what: "edge" });
    }
    // Zoomed in tenfold, what was near isn't.
    expect(snapTo([0.4, 0.21], [docks], { on: ([x, y]) => [x * 10_000, y * 5000], within: WITHIN.finger })).toBeNull();
  });

  it("takes the nearest of several areas, and puts no two points of a shape on one corner", () => {
    const row = area("The Row", box(0.61, 0.2, 0.2, 0.2));
    expect(snapTo([0.607, 0.2], [docks, row], reach(10))!.area.id).toBe("The Row");
    expect(snapTo([0.602, 0.2], [docks, row], reach(10))!.area.id).toBe("The Docks");
    expect(snapTo([0.202, 0.19], [docks], reach(10), [[0.2, 0.2]])).toMatchObject({ at: [0.202, 0.2], what: "edge" });
  });

  it("along a sloping edge lies inside the domain, on a picture and in longitude and latitude", () => {
    const domains: { points: Point[]; scale: number }[] = [
      { scale: 1000, points: [[0.1, 0.5], [0.9, 0.37], [0.83, 0.9], [0.13, 0.9]] },
      { scale: 100_000, points: [[-79.39, 43.662], [-79.372, 43.658], [-79.3727, 43.646], [-79.39, 43.6461]] },
    ];
    for (const { points, scale } of domains) {
      const domain = area("Domain", points, { kind: "claim" });
      const [a, b] = [points[0]!, points[1]!];
      for (let i = 1; i < 40; i++) {
        const near: Point = [a[0] + (i / 40) * (b[0] - a[0]), a[1] + (i / 40) * (b[1] - a[1]) - 2 / scale];
        const { at, what } = snapTo(near, [domain], { on: ([x, y]) => [x * scale, y * scale], within: 3 })!;
        expect(what).toBe("edge");
        expect(domainHolding([domain], [at, points[2]!, points[3]!])).toBe(domain);
      }
    }
  });
});

describe("overlapping shapes (#1624)", () => {
  const square = box(0, 0, 1, 1);

  it("share ground: crossing, one inside the other, or the same", () => {
    expect(overlap(square, box(0.5, 0.5, 1, 1))).toBe(true);
    expect(overlap(square, box(0.4, 0.4, 0.1, 0.1))).toBe(true);
    expect(overlap(box(0.4, 0.4, 0.1, 0.1), square)).toBe(true);
    // A cross: no corner of either inside the other.
    expect(overlap(box(0, 0.4, 1, 0.2), box(0.4, 0, 0.2, 1))).toBe(true);
    expect(overlap(square, square)).toBe(true);
    expect(overlap(square, [[1, 1], [0, 1], [0, 0], [0.5, 0], [1, 0]])).toBe(true);
    // Sharing three sides, and one edge lying across the other shape.
    expect(overlap(square, box(0, 0, 1, 0.5))).toBe(true);
  });

  it("don't by touching: at a corner, along a border or part of one, or in the crook of an L", () => {
    expect(overlap(square, box(1, 1, 1, 1))).toBe(false);
    expect(overlap(square, box(1, 0, 1, 1))).toBe(false);
    expect(overlap(square, box(1, 0.3, 1, 0.2))).toBe(false);
    expect(overlap(square, box(2, 0, 1, 1))).toBe(false);
    const ell: Point[] = [[0, 0], [1, 0], [1, 0.5], [0.5, 0.5], [0.5, 1], [0, 1]];
    expect(overlap(ell, box(0.5, 0.5, 0.5, 0.5))).toBe(false);
    expect(overlap(ell, box(0.4, 0.5, 0.5, 0.5))).toBe(true);
    // A corner touching the middle of a side.
    expect(overlap(square, [[1, 0.5], [2, 0], [2, 1]])).toBe(false);
  });

  it("don't where one was snapped along the other's sloping border", () => {
    const row = area("Row", [[-79.39, 43.662], [-79.372, 43.658], [-79.3727, 43.646], [-79.39, 43.6461]]);
    const on = ([x, y]: Point) => [x * 11_650, y * 16_100] as const;
    const at = (x: number, y: number) => snapTo([x, y], [row], { on, within: 20 })!.at;
    const [a, b] = [at(-79.3853, 43.6611), at(-79.3757, 43.659)];
    expect(overlap(row.points, [a, b, [-79.376, 43.669], [-79.385, 43.67]])).toBe(false);
    expect(overlap(row.points, [a, b, [-79.376, 43.65], [-79.385, 43.67]])).toBe(true);
  });

  it("are named for territories on the map now, but not the shape itself, a past one, one to come or one off the list", () => {
    const at = box(0, 0, 1, 1);
    const areas = [
      area("Wharf", at),
      area("Alley", at),
      area("Old Wharf", at, { when: "ended" }),
      area("New Wharf", at, { when: "to_come" }),
      area("Revoked", at, { territory_archived: true }),
      area("Domain", at, { kind: "claim" }),
      area("Old Town", at, { kind: "district" }),
    ];
    expect(areas.filter(thereNow).map((a) => a.id)).toEqual(["Wharf", "Alley", "Domain", "Old Town"]);
    expect(overlapping({ areas }, at)).toEqual(["Alley", "Wharf"]);
    expect(overlapNote({ areas }, "Wharf")).toBe(" It overlaps Alley.");
    for (const id of ["Old Wharf", "New Wharf", "Revoked", "Domain", "none"]) expect(overlapNote({ areas }, id)).toBe("");
    expect(overlapWords(["A", "B", "C"])).toBe("It overlaps A, B and C.");
    expect(overlapWords(["A", "B", "C", "D", "E"])).toBe("It overlaps A, B, C and 2 more.");
  });
});
