import { describe, expect, it } from "vitest";
import { notYetWarned, stepOutLine, withWarning } from "./contentWarnings";

describe("a game's content warnings", () => {
  it("adds one trimmed, and never the same one twice", () => {
    expect(withWarning(["Spiders"], "  needles  in  arms ")).toEqual(["Spiders", "needles in arms"]);
    expect(withWarning(["Spiders"], "spiders")).toEqual(["Spiders"]);
    expect(withWarning(["Spiders"], "   ")).toEqual(["Spiders"]);
  });

  it("offers the troupe's lines and veils not yet warned of", () => {
    expect(notYetWarned(["spiders", "Torture", "fire"], ["Spiders"])).toEqual(["Torture", "fire"]);
  });

  it("says who to tell on stepping out", () => {
    expect(stepOutLine("Morgan")).toBe("You can step out of any scene at any time, without saying why: tell Morgan or any storyteller.");
    expect(stepOutLine("")).toBe("You can step out of any scene at any time, without saying why: tell any storyteller.");
  });
});
