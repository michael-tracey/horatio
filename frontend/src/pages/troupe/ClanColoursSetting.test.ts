import { describe, expect, it } from "vitest";
import { contrast, hardToSee } from "./ClanColoursSetting";

describe("a clan's colour on the maps (#1543)", () => {
  it("measures contrast as WCAG does", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21);
    expect(contrast("#e72b99", "#e72b99")).toBe(1);
  });

  it("warns of a colour hard to see on a dark map or a light picture", () => {
    expect(hardToSee("#e72b99")).toBeNull();
    expect(hardToSee("#202020")).toBe("Hard to see on a dark map");
    expect(hardToSee("#f0f0a0")).toBe("Hard to see on a light picture");
  });
});
