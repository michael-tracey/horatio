import { describe, expect, it } from "vitest";
import { capAll, capAward, everyone, heldLine, nudge, totals } from "./xpAwards";

describe("bulk XP awards", () => {
  it("sets everyone, nudges one, and adds up who gets something", () => {
    let amounts = everyone(["a", "b", "c"], 8);
    amounts = nudge(amounts, "b", 2);
    amounts = nudge(amounts, "c", -8);
    amounts = nudge(amounts, "c", -1);
    expect(amounts).toEqual({ a: 8, b: 10, c: 0 });
    expect(totals(amounts)).toEqual({ characters: 2, total: 18 });
  });

  it("holds each award to the ceiling (#1236)", () => {
    // Under it, crossing it, and above it already.
    expect(capAward(100, 6, 120)).toEqual({ amount: 6, held: 0 });
    expect(capAward(116, 6, 120)).toEqual({ amount: 4, held: 2 });
    expect(capAward(130, 6, 120)).toEqual({ amount: 0, held: 6 });
    // With no ceiling set, nothing is held back.
    expect(capAward(130, 6, null)).toEqual({ amount: 6, held: 0 });

    const { gets, held } = capAll({ a: 6, b: 6, c: 6, d: 0 }, { a: 100, b: 116, c: 130, d: 130 }, 120);
    expect(gets).toEqual({ a: 6, b: 4, c: 0, d: 0 });
    expect(held).toEqual({ b: 2, c: 6 });
    expect(totals(gets)).toEqual({ characters: 2, total: 10 });
    expect(heldLine(6, 2)).toBe("4 of 6: at the ceiling");
    expect(heldLine(6, 6)).toBe("0 of 6: at the ceiling");
  });
});
