import { describe, expect, it } from "vitest";
import type { GameVenueOut } from "../../api/types";
import { prohibitionLines, reminders, soothingQuality } from "./venue";

const museum: GameVenueOut = {
  name: "The Museum",
  elysium: true,
  prohibitions: "",
  qualities: [
    { name: "Soothing", text: "Once this game…", page: "132", effect: "remove_beast" },
    { name: "Intimidating Ground", text: "Violating it costs a Willpower.", page: "132", effect: "reminder" },
    { name: "Arena", text: "A place for sport.", page: "131", effect: null },
  ],
};

describe("a game's venue", () => {
  it("reads prohibitions one a line, without list marks or blank lines", () => {
    expect(prohibitionLines("- No weapons.\n\n* No feeding nearby\n2. No powers on guests\n  Keep the art whole  ")).toEqual([
      "No weapons.",
      "No feeding nearby",
      "No powers on guests",
      "Keep the art whole",
    ]);
    expect(prohibitionLines("  \n")).toEqual([]);
  });

  it("finds the quality that soothes the Beast, and the reminders", () => {
    expect(soothingQuality(museum)?.name).toBe("Soothing");
    expect(soothingQuality({ ...museum, qualities: [] })).toBeUndefined();
    expect(soothingQuality(null)).toBeUndefined();
    expect(reminders(museum).map((q) => q.name)).toEqual(["Intimidating Ground"]);
    expect(reminders(undefined)).toEqual([]);
  });
});
