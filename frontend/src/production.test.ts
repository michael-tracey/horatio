import { describe, expect, it } from "vitest";
import { usesLeftText, usesText, useText } from "./production";

describe("uses", () => {
  it("says one or many in the unit's words", () => {
    expect(usesText(1, "dose")).toBe("1 dose");
    expect(usesText(3, "dose")).toBe("3 doses");
    expect(usesText(2, "")).toBe("2 uses");
  });

  it("says what is left, or that it is used up", () => {
    expect(usesLeftText(2, "point")).toBe("2 points left");
    expect(usesLeftText(0, "point")).toBe("Used up");
    expect(usesLeftText(null, "")).toBeNull();
  });

  it("reads a use in the log", () => {
    expect(useText("Hand of Glory")).toBe("Used Hand of Glory");
    expect(useText("")).toBe("Used an item");
  });
});
