import type { TerritoryOut } from "./api/types";

/**
 * A feeding territory as the downtime form offers it, with whose it is: "Docks (yours)",
 * "Rose Quarter (held by the Toreador)", "Union Square (the Rack, open to all)" (#1543).
 */
export function territoryChoice(t: Pick<TerritoryOut, "name" | "mine" | "holders" | "held_by" | "holder_kind" | "holder_words">): string {
  if (t.holder_kind === "rack") return `${t.name} (the Rack, open to all)`;
  if (t.mine) return `${t.name} (yours)`;
  if (t.holder_kind === "clan" && t.holder_words) return `${t.name} (held by ${t.holder_words})`;
  if (t.holders.length) return `${t.name} (held by ${t.holders.join(", ")})`;
  return `${t.name} (${t.held_by ? `held by ${t.held_by}` : "unassigned"})`;
}

/**
 * What choosing where to feed says: what feeding in a territory does (`standsIn`), or that
 * it is poaching. The server says which (#1635): a Triumphant character poaches nowhere.
 */
export function feedingHint(t: Pick<TerritoryOut, "mine" | "poaching" | "holders"> | undefined, standsIn: string): string {
  if (t?.poaching) return `That is poaching: ${t.holders.length ? `${t.holders.join(", ")} may be patrolling it` : "if anyone holds it, they may be patrolling it"}.`;
  return t && !t.mine ? `Your character may feed here without poaching. ${standsIn}` : standsIn;
}

/** Whether the character may patrol it: one it holds, but never the Rack, where no one poaches. */
export function patrollable(t: Pick<TerritoryOut, "mine" | "holder_kind">): boolean {
  return t.mine && t.holder_kind !== "rack";
}
