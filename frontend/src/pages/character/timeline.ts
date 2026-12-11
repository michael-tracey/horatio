import type { TimelineChange, TimelineEntry, TimelineGame } from "../../api/types";

/** A run of the timeline under one game: the changes after it, newest first. No game for those before the first. */
export type TimelineGroup = { game: TimelineGame | null; entries: TimelineEntry[] };

/**
 * The entries, newest first, cut into runs by the game each came after (#1358). The
 * server says which game; pages read one after another join up, so a game's changes
 * stay under one heading however they were paged.
 */
export function groupByGame(entries: TimelineEntry[], games: TimelineGame[]): TimelineGroup[] {
  const byId = new Map(games.map((g) => [g.id, g]));
  const groups: TimelineGroup[] = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    if (last && (last.game?.id ?? null) === entry.game_id) last.entries.push(entry);
    else groups.push({ game: (entry.game_id && byId.get(entry.game_id)) || null, entries: [entry] });
  }
  return groups;
}

/** A month as "2025-03", the month after it. */
export function nextMonth(month: string): string {
  const [year = 0, m = 1] = month.split("-").map(Number);
  return m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, "0")}`;
}

/** Every month from `newest` back to `oldest`, as "2025-03", newest first. */
export function monthsBack(newest: string, oldest: string): string[] {
  const months: string[] = [];
  for (let month = oldest; month <= newest; month = nextMonth(month)) months.unshift(month);
  return months;
}

/** A change's before and after, as a line: "Dominate 2 → 3 · 6 XP", "Brawl 3 → 2 · 4 XP back". */
export function changeText(change: TimelineChange): string {
  const xp = change.xp ? ` · ${Math.abs(change.xp)} XP${change.xp < 0 ? " back" : ""}` : "";
  return `${change.name} ${change.before} → ${change.after}${xp}`;
}
