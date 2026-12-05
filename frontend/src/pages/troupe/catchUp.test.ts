import { describe, expect, it } from "vitest";
import { catchUpExtra, catchUpText, caughtUpLine } from "./catchUp";

const plus = { on: true, gap: 30, extra: "plus" as const, plus: 2 };
const double = { ...plus, extra: "double" as const };

describe("catch-up XP", () => {
  it("gives the plus or the award again to a character well below the ceiling", () => {
    expect(catchUpExtra(plus, 100, 5, 200)).toBe(2);
    expect(catchUpExtra(double, 100, 5, 200)).toBe(5);
  });

  it("stops at the gap, just outside it and just inside", () => {
    // 31 below after the award: 1 more at most.
    expect(catchUpExtra(plus, 164, 5, 200)).toBe(1);
    expect(catchUpExtra(double, 161, 5, 200)).toBe(4);
    // Exactly 30 below after the award, then 29: none.
    expect(catchUpExtra(plus, 165, 5, 200)).toBe(0);
    expect(catchUpExtra(double, 166, 5, 200)).toBe(0);
  });

  it("gives nothing when off, with no ceiling, or with nothing awarded", () => {
    expect(catchUpExtra({ ...plus, on: false }, 100, 5, 200)).toBe(0);
    expect(catchUpExtra(null, 100, 5, 200)).toBe(0);
    expect(catchUpExtra(plus, 100, 5, null)).toBe(0);
    expect(catchUpExtra(plus, 100, 0, 200)).toBe(0);
  });

  it("says what it does", () => {
    expect(catchUpText(plus)).toBe("2 XP more with each award, for a character more than 30 XP below the XP ceiling, until it is within 30.");
    expect(catchUpText(double)).toMatch(/^Double XP with each award/);
    expect(catchUpText({ ...plus, on: false })).toMatch(/^Off/);
    expect(caughtUpLine([{ name: "Mara", amount: 3 }, { name: "Nico", amount: 2 }])).toBe("Catch-up XP: Mara 3, Nico 2.");
  });
});
