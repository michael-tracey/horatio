import { describe, expect, it } from "vitest";
import { addPoint, editsDomain, levelOf, mayEditArea } from "./domainEdit";

describe("domain editors' parts (#1542)", () => {
  const map = { can_edit: false, editing: [{ domain_id: "c1", level: "borders" as const }, { domain_id: "c2", level: "feeding" as const }] };

  it("knows how far the viewer edits each domain", () => {
    expect(levelOf(map, "c1")).toBe("borders");
    expect(levelOf(map, "c2")).toBe("feeding");
    expect(levelOf(map, "c3")).toBeNull();
    expect(levelOf(map, null)).toBeNull();
    expect(editsDomain(map)).toBe(true);
    expect(editsDomain({ can_edit: true, editing: [] })).toBe(false);
  });

  it("lets an editor change their border at the borders level, and territories in their domains", () => {
    expect(mayEditArea(map, { id: "c1", kind: "claim" })).toBe(true);
    expect(mayEditArea(map, { id: "c2", kind: "claim" })).toBe(false);
    expect(mayEditArea(map, { id: "c3", kind: "claim" })).toBe(false);
    expect(mayEditArea(map, { id: "d1", kind: "district" })).toBe(false);
    expect(mayEditArea(map, { id: "t1", kind: "territory", domain_id: "c2" })).toBe(true);
    expect(mayEditArea(map, { id: "t2", kind: "territory", domain_id: "c3" })).toBe(false);
    expect(mayEditArea({ can_edit: true, editing: [] }, { id: "d1", kind: "district" })).toBe(true);
  });

  it("adds a point halfway to the next, the last's halfway to the first", () => {
    const square: [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    expect(addPoint(square, 0)).toEqual([[0, 0], [0.5, 0], [1, 0], [1, 1], [0, 1]]);
    expect(addPoint(square, 3)).toEqual([[0, 0], [1, 0], [1, 1], [0, 1], [0, 0.5]]);
  });
});
