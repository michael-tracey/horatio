import type { components } from "../../api/schema";
import type { Shown } from "./tracker";

export type KindPool = components["schemas"]["StockPoolOut"];

/**
 * A single Stock NPC's kind's pools (#1382), such as a hunter of faith's True Faith
 * traits and miracles a night, with what is left of each at this game. Each is a
 * limited use on the Play View, tapped as its key ("pool:Minor Miracles"); a group's
 * members share the stat block, but these are kept for a single Stock NPC only.
 */
export function kindPools(view: Pick<Shown, "stock" | "expendables">): { pool: KindPool; left: number }[] {
  const pools = view.stock?.stats.pools ?? [];
  return pools.flatMap((pool) => {
    const kept = view.expendables.find((e) => e.key === pool.key);
    return kept ? [{ pool, left: kept.left }] : [];
  });
}

/** "Back each night. One a night for each True Faith level, each for an hour." */
export function poolHint(pool: KindPool): string {
  const parts = [pool.regains && `Back ${pool.regains}`, pool.note.replace(/\.$/, "")].filter(Boolean);
  return parts.length ? `${parts.join(". ")}.` : "";
}
