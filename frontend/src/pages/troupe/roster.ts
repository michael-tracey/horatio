import { troupeCrumbs, type Crumb } from "../../components/Breadcrumb";

/**
 * The troupe's Roster and its NPCs, kept apart from the screen so it can be tested: their
 * addresses and trails, what the Clan cell says, and the order the headings sort them in.
 */

/** The social ages, youngest first: the order Age sorts in. */
export const AGES = ["Neonate", "Ancilla", "Elder"];

/** The Clan cell: the clan, "No clan yet" for a vampire without one, and nothing
 * for what is no vampire, whose age says what it is instead (Mortal, Ghoul). */
export function clanText(clan: string | null, socialAge: string): string | null {
  return clan ?? (AGES.includes(socialAge) ? "No clan yet" : null);
}

/** Where Age puts a character: Neonate, Ancilla, Elder, then anything else (Ghoul,
 * Mortal) by name after them. */
export function ageRank(age: string): string {
  const at = AGES.indexOf(age);
  return at < 0 ? `9 ${age}` : String(at);
}

/** A heading the list is sorted by, and which way; null for the list's own order,
 * home characters first. */
export type Sort = { by: string; descending: boolean } | null;

/** Pressing a heading sorts by it, A to Z (or lowest first); again, Z to A; a third
 * time, back to the list's own order. */
export function nextSort(sort: Sort, by: string): Sort {
  if (sort?.by !== by) return { by, descending: false };
  return sort.descending ? null : { by, descending: true };
}

/** The rows in the order `key` gives them, keeping the list's order among equals.
 * A row with nothing to sort by (no player, no clan) goes last either way. */
export function sortRows<T>(rows: T[], key: ((row: T) => string | number | null) | null, descending: boolean): T[] {
  if (!key) return rows;
  const keyed = rows.map((row, at) => ({ row, at, value: key(row) }));
  keyed.sort((a, b) => {
    if (a.value === null || b.value === null) return a.value === b.value ? a.at - b.at : a.value === null ? 1 : -1;
    const order = typeof a.value === "number" && typeof b.value === "number" ? a.value - b.value : String(a.value).localeCompare(String(b.value));
    return (descending ? -order : order) || a.at - b.at;
  });
  return keyed.map((k) => k.row);
}

/** Which characters a list shows: the Roster's player characters, with its NPCs too when
 * asked (`?npcs=1`, "everyone"), or the NPCs alone, their own page under the NPCs group (#1516). */
export type Show = "pcs" | "npcs" | "everyone";

/** The Roster's address, with `search` (from "?", or "") after it: the troupe's player characters. */
export function rosterHome(troupeId: string, search = ""): string {
  return `/troupes/${troupeId}/roster${search}`;
}

/** The query that has the Roster show the troupe's NPCs beside its player characters (#1516),
 * for printing badges and item cards for everyone before a game. */
export const NPCS_TOO = "npcs";

/** The Roster with its NPCs too, and `params` (such as a filter) after them. */
export function everyoneLink(troupeId: string, params: Record<string, string> = {}): string {
  return rosterHome(troupeId, `?${new URLSearchParams({ [NPCS_TOO]: "1", ...params })}`);
}

/** The NPCs' own page (#1516), with `search` (from "?", or "") after it: every NPC for the
 * troupe's running staff, and for a narrator or player those assigned to them (#1341). */
export function npcsLink(troupeId: string, search = ""): string {
  return `/troupes/${troupeId}/npcs${search}`;
}

/** Whether someone sees a list of the troupe's NPCs: its running staff, and a narrator or
 * player with any of them assigned to them (`myNpcs`, TroupeOut.my_npcs). */
export function seesRoster(running: boolean, myNpcs: number | undefined): boolean {
  return running || (myNpcs ?? 0) > 0;
}

/** The trail to the Roster, for a page under it: the troupe, then the Roster. */
export function rosterCrumbs(troupeId: string, troupeName: string | undefined): Crumb[] {
  return [...troupeCrumbs(troupeId, troupeName), { label: "Roster", to: rosterHome(troupeId) }];
}

/** The trail to the NPCs, for a page under them, such as an NPC's: the troupe, then NPCs. */
export function npcCrumbs(troupeId: string, troupeName: string | undefined): Crumb[] {
  return [...troupeCrumbs(troupeId, troupeName), { label: "NPCs", to: npcsLink(troupeId) }];
}

/** Whether the choice shows a character of this kind (pc or npc). */
export function shows(show: Show, kind: string): boolean {
  return show === "everyone" || (show === "npcs") === (kind === "npc");
}
