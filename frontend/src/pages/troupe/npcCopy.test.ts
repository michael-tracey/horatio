import { describe, expect, it } from "vitest";
import { NOTHING, npcCopyName, takenBoxes } from "./npcCopy";

describe("what an NPC made of a character takes", () => {
  it("is named [NPC] unless players would read its name", () => {
    expect(npcCopyName("Lena")).toBe("[NPC] Lena");
    expect(npcCopyName("Lena", { ...NOTHING, status: true, equipment: true })).toBe("[NPC] Lena");
    for (const key of ["titles", "boons", "bonds"] as const) expect(npcCopyName("Lena", { ...NOTHING, [key]: true })).toBe("Lena");
  });

  it("offers only what the character has, and counts it", () => {
    const boxes = takenBoxes({ titles: ["Harpy", "Whip"], status: 2, equipment: 0, boons: 1, bonds: 0 }, "Lena");
    expect(boxes.map((b) => [b.label, b.has])).toEqual([
      ["Titles (Harpy, Whip)", true],
      ["Status (2)", true],
      ["Equipment", false],
      ["Standing boons (1)", true],
      ["Blood bonds", false],
    ]);
  });
});
