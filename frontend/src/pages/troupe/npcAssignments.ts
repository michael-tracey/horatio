import type { AssigneeOut, RosterEntry } from "../../api/types";

/**
 * NPCs assigned to narrators and players to view and play (#1341), kept apart from the
 * screen so it can be tested: the Roster's filter on them, who it offers, and what the
 * picker warns before a player.
 */

/** The Roster's NPCs filter (`?assigned=`): every NPC (""), those assigned to anyone
 * ("any"), or those assigned to one person (their user id). */
export type AssignedFilter = string;

/** The NPCs the filter keeps. */
export function filterAssigned<T extends Pick<RosterEntry, "kind" | "assigned_to">>(rows: T[], filter: AssignedFilter): T[] {
  if (!filter) return rows;
  return rows.filter((e) => e.kind === "npc" && (filter === "any" ? e.assigned_to.length > 0 : e.assigned_to.some((a) => a.user_id === filter)));
}

/** Everyone the rows' NPCs are assigned to, once each, narrators first, then by name:
 * the filter's choices. */
export function assigneesIn(rows: Pick<RosterEntry, "assigned_to">[]): AssigneeOut[] {
  const found = new Map<string, AssigneeOut>();
  for (const row of rows) for (const a of row.assigned_to) if (!found.has(a.user_id)) found.set(a.user_id, a);
  return [...found.values()].sort((a, b) => Number(a.as_role !== "narrator") - Number(b.as_role !== "narrator") || a.display_name.localeCompare(b.display_name));
}

/** What a person is to the NPC, beside their handle. */
export function asRoleName(asRole: string): string {
  return asRole === "narrator" ? "Narrator" : "Player";
}

/** What the picker says before an NPC goes to a player: confirmed, it goes ahead. */
export function playerWarning(handle: string): string {
  return `@${handle} is a player, not a narrator. They'll see this NPC's sheet and can play it, which could give their own character an edge.`;
}
