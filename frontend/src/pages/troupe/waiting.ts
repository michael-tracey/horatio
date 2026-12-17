/**
 * What waits on a troupe's staff (issue #373), from GET /troupes/{id}/waiting: the
 * Waiting on you box, the counts on the troupe's tabs and the staff's home page all
 * read the same lines, so they never disagree.
 */
import type { WaitingLine } from "../../api/types";

/** The troupe tabs that show a count of what waits on them. */
export type WaitingTab = "approvals" | "characters" | "downtimes" | "work" | "quests" | "influence";

/**
 * The tab each kind of line counts on. The open cycle's line has no count, and
 * responses not yet written are everyone's writing, counted for each person on My
 * work instead, so neither counts on a tab.
 */
const TAB_OF: Record<string, WaitingTab> = {
  approvals: "approvals",
  backstories: "characters",
  status_to_resolve: "characters",
  patronage_lost: "characters",
  cycle_late: "downtimes",
  cycle_unassigned: "downtimes",
  deliveries: "downtimes",
  shortfalls: "downtimes",
  my_responses: "work",
  quest_requests: "quests",
  influence_details: "influence",
  effects_ending: "influence",
};

/** How many wait on each tab. */
export function tabCounts(lines: WaitingLine[] | undefined): Record<WaitingTab, number> {
  const counts: Record<WaitingTab, number> = { approvals: 0, characters: 0, downtimes: 0, work: 0, quests: 0, influence: 0 };
  for (const line of lines ?? []) {
    const tab = TAB_OF[line.kind];
    if (tab && line.count) counts[tab] += line.count;
  }
  return counts;
}

/** Everything the tabs count, for one figure per troupe. */
export function waitingTotal(lines: WaitingLine[] | undefined): number {
  return Object.values(tabCounts(lines)).reduce((sum, n) => sum + n, 0);
}

/**
 * When something is due: its moment, written with its time (Dates.due), then the
 * calendar days between today and its day in the viewer's zone, each as
 * "2026-11-07": "Due Sat 7 Nov, 6:00 pm" and "(in 7 days)", "(tomorrow)", "(today)",
 * "(yesterday)" or "(3 days ago)". In two halves, each kept on one line, so a narrow
 * phone breaks the line between them and never runs past the screen's edge (#1481).
 */
export function dueParts(today: string, due: string, when: string): { at: string; away: string } {
  const days = Math.round((Date.parse(due) - Date.parse(today)) / 86_400_000);
  const away =
    days > 1 ? `in ${days} days` : days === 1 ? "tomorrow" : days === 0 ? "today" : days === -1 ? "yesterday" : `${-days} days ago`;
  return { at: `Due ${when}`, away: `(${away})` };
}
