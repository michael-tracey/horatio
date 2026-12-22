import { describe, expect, it } from "vitest";
import { zoomLimits } from "./ImageMap";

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
