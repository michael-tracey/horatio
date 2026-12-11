import { describe, expect, it } from "vitest";
import { kindPools, poolHint, type KindPool } from "./kindPools";

const miracles: KindPool = { key: "pool:Minor Miracles", name: "Minor Miracles", most: 4, per_turn: null, regains: "each night", note: "One a night for each True Faith level.", page: 317 };

describe("kindPools", () => {
  it("pairs each pool with what is left of it at this game", () => {
    const view = { stock: { stats: { pools: [miracles] } }, expendables: [{ key: "pool:Minor Miracles", left: 3 }] } as unknown as Parameters<typeof kindPools>[0];
    expect(kindPools(view)).toEqual([{ pool: miracles, left: 3 }]);
  });

  it("leaves out a pool the Play View doesn't keep, as for a group's", () => {
    const view = { stock: { stats: { pools: [miracles] } }, expendables: [] } as unknown as Parameters<typeof kindPools>[0];
    expect(kindPools(view)).toEqual([]);
  });

  it("says when it comes back and what it is", () => {
    expect(poolHint(miracles)).toBe("Back each night. One a night for each True Faith level.");
    expect(poolHint({ ...miracles, regains: "", note: "" })).toBe("");
  });
});
