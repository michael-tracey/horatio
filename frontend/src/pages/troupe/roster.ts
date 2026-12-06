import { troupeCrumbs, type Crumb } from "../../components/Breadcrumb";

/**
 * The troupe's Roster, kept apart from the screen so it can be tested: its levels, their
 * addresses and trails, what its Clan cell says, and the order its headings sort it in.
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

/** Which characters the Roster shows, each a level of it with an address of its own
 * (#1342): its player characters under Characters, its NPCs under NPCs, and both under
 * Everyone. The Roster itself opens on its player characters, as it always has. */
export type Show = "pcs" | "npcs" | "everyone";

/** Each level's address under the Roster's, and its name in a trail and as its heading. */
export const ROSTER_LEVELS: Record<Show, { path: string; name: string }> = {
  pcs: { path: "/characters", name: "Characters" },
  npcs: { path: "/npcs", name: "NPCs" },
  everyone: { path: "/everyone", name: "Everyone" },
};

/** The Roster's own address, with `search` (from "?", or "") after it: its player characters, with no trail. */
export function rosterHome(troupeId: string, search = ""): string {
  return `/troupes/${troupeId}/roster${search}`;
}

/**
 * The levels, in the order the Roster's Show offers them: all of them, for the troupe's
 * running staff. A narrator or player with NPCs assigned to them (#1341) is offered the
 * NPCs level alone (`ASSIGNED_SHOWS`), shown only theirs, and the Roster's own address
 * leads them there.
 */
export const SHOWS: Show[] = ["pcs", "npcs", "everyone"];
export const ASSIGNED_SHOWS: Show[] = ["npcs"];

/** Whether someone sees the Roster: the troupe's running staff, and a narrator or player
 * with any of its NPCs assigned to them (`myNpcs`, TroupeOut.my_npcs). */
export function seesRoster(running: boolean, myNpcs: number | undefined): boolean {
  return running || (myNpcs ?? 0) > 0;
}

/** A level's address, with `search` (from "?", or "") after it. */
export function rosterLink(troupeId: string, show: Show, search = ""): string {
  return rosterHome(troupeId, `${ROSTER_LEVELS[show].path}${search}`);
}

/** The trail to the Roster, for a level or a page under it: the troupe, then the Roster. */
export function rosterCrumbs(troupeId: string, troupeName: string | undefined): Crumb[] {
  return [...troupeCrumbs(troupeId, troupeName), { label: "Roster", to: rosterHome(troupeId) }];
}

/** The trail to a level, for a page under it, such as the NPCs assigned to someone under
 * NPCs (#1341): the Roster's, then the level's own. */
export function rosterLevelCrumbs(troupeId: string, troupeName: string | undefined, show: Show): Crumb[] {
  return [...rosterCrumbs(troupeId, troupeName), { label: ROSTER_LEVELS[show].name, to: rosterLink(troupeId, show) }];
}

/** The level an old `?show=` named: `npcs`, `everyone`, and anything else player
 * characters, as the list opens on them. */
export function showOf(param: string | null): Show {
  return param === "npcs" || param === "everyone" ? param : "pcs";
}

/** Where an old address of the Roster's, its level in `?show=`, goes now (#1342): to the
 * level's own address, the rest of its query kept (kind, form, filter...). Null for an
 * address without one. */
export function movedRosterLink(troupeId: string, search: string): string | null {
  const params = new URLSearchParams(search);
  if (!params.has("show")) return null;
  const show = showOf(params.get("show"));
  params.delete("show");
  const rest = params.toString();
  return rosterLink(troupeId, show, rest ? `?${rest}` : "");
}

/** Whether the choice shows a character of this kind (pc or npc). */
export function shows(show: Show, kind: string): boolean {
  return show === "everyone" || (show === "npcs") === (kind === "npc");
}
