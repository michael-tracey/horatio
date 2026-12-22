import { describe, expect, it } from "vitest";
import { zoomLimits, zoomTo } from "./ImageMap";

describe("a picture map's zoom (#1548)", () => {
  it("zooms out to half the whole picture's size, and in sixteen times", () => {
    expect(zoomLimits(2000, 1000).scale).toEqual([0.5, 16]);
  });

  it("pans past each edge by half the picture, so zoomed right out it sits in the middle of its room", () => {
    const [[x0, y0], [x1, y1]] = zoomLimits(2000, 1000).pan;
    expect([x0, y0, x1, y1]).toEqual([-1000, -500, 3000, 1500]);
    // At half size the box shows twice the picture's width and height: its room exactly.
    const [least] = zoomLimits(2000, 1000).scale;
    expect([x1 - x0, y1 - y0]).toEqual([2000 / least, 1000 / least]);
  });
});

describe("a picture map brought to a place (#1605)", () => {
  it("puts a pin in the middle, close enough to see around it, and no further out than it was", () => {
    const near = zoomTo([[0.9, 0.2]], 2000, 1000, 1);
    expect(near.k).toBe(4);
    expect(near.apply([1800, 200])).toEqual([1000, 500]);
    expect(zoomTo([[0.9, 0.2]], 2000, 1000, 9).k).toBe(9);
  });

  it("fits an area whole with room around it, in or out, and a small one not too close", () => {
    const area = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1]];
    const fitted = zoomTo(area(0.1, 0.1, 0.4, 0.3), 2000, 1000, 9);
    expect(fitted.k).toBeCloseTo(2.5);
    expect(fitted.applyX(500)).toBeCloseTo(1000);
    expect(fitted.applyY(200)).toBeCloseTo(500);
    expect(zoomTo(area(0, 0, 1, 1), 2000, 1000, 1).k).toBeCloseTo(0.75);
    expect(zoomTo(area(0.5, 0.5, 0.51, 0.51), 2000, 1000, 1).k).toBe(8);
  });
});
