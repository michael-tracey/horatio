import { describe, expect, it } from "vitest";
import { givenUp, toSight } from "./inSight";

describe("a pin kept clear of its card (#1608)", () => {
  const phone = { width: 360, height: 480 };
  const desktop = { width: 900, height: 600 };
  const tall = { right: 296, bottom: 264 };
  const beside = { right: 328, bottom: 560 };

  it("goes below a tall card on a phone, to the middle of what is left", () => {
    // Gone to: the pin would be in the middle of the map, under the card.
    const [right, down] = toSight([180, 240], tall, phone);
    expect([right, down]).toEqual([0, 132]);
    expect(240 + down).toBeGreaterThan(tall.bottom);
    expect(240 + down).toBeLessThan(phone.height);
  });

  it("goes beside it on a wider screen", () => {
    expect(toSight([200, 300], beside, desktop)).toEqual([414, 0]);
  });

  it("stays where it is when it is clear, or there is no card", () => {
    expect(toSight([180, 400], tall, phone)).toEqual([0, 0]);
    expect(toSight([700, 100], beside, desktop)).toEqual([0, 0]);
    expect(toSight([180, 240], null, phone)).toEqual([0, 0]);
  });

  it("counts a mark whose middle is just past the card as covered", () => {
    expect(toSight([180, tall.bottom + 10], tall, phone)[1]).toBeGreaterThan(0);
  });

  it("gives up the side that leaves more of the map", () => {
    expect(givenUp(tall, phone)).toEqual({ left: 0, top: 264 });
    expect(givenUp(beside, desktop)).toEqual({ left: 328, top: 0 });
    expect(givenUp(null, phone)).toEqual({ left: 0, top: 0 });
  });
});
