import { describe, expect, it } from "vitest";

import { missingDetail } from "./fields";

describe("missingDetail", () => {
  const haunted = { key: "flaws/needs-detail", name: "Haunted", message: "Haunted needs its detail: say whom or what it is about." };

  it("asks whoever can fill it in", () => {
    expect(missingDetail(haunted, { fillsIn: true, npc: false })).toBe(haunted.message);
  });

  it("says who can, to someone who can't (#1433)", () => {
    expect(missingDetail(haunted, { fillsIn: false, npc: false })).toBe(
      "Haunted needs its detail: whom or what it is about. Its player or the troupe's staff can fill it in.",
    );
    expect(missingDetail({ ...haunted, key: "merits/needs-detail", name: "Acute Sense" }, { fillsIn: false, npc: true })).toBe(
      "Acute Sense needs its detail: whom or what it is about. The staff who run it can fill it in.",
    );
  });

  it("leaves every other problem as it is", () => {
    const other = { key: "merits/Calm Heart/1", name: "Calm Heart", message: "Calm Heart is for Brujah." };
    expect(missingDetail(other, { fillsIn: false, npc: false })).toBe(other.message);
    expect(missingDetail({ ...other, key: null }, { fillsIn: false, npc: false })).toBe(other.message);
  });
});
