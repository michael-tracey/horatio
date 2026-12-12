import type { ArchiveCharacterOut, CycleArchiveOut } from "../../api/types";

/**
 * A downtime cycle's archive (#1430): the whole cycle as staff answered it, for its
 * running staff to keep. Unanswered actions are in it, marked Waiting, unless staff
 * untick them; then it says how many it left out.
 */

/** The query that leaves unanswered actions out, or none: in is the default. */
function query(includeUnanswered: boolean): string {
  return includeUnanswered ? "" : "?include_unanswered=false";
}

/** The Markdown file, which the API names. */
export function markdownHref(cycleId: string, includeUnanswered: boolean): string {
  return `/api/cycles/${cycleId}/archive/markdown${query(includeUnanswered)}`;
}

/** The print view, which the browser prints or saves as a PDF. */
export function printPath(cycleId: string, includeUnanswered: boolean): string {
  return `/print/cycles/${cycleId}${query(includeUnanswered)}`;
}

/** Whether the print view's address asks for unanswered actions: yes unless it says not. */
export function includesUnanswered(search: URLSearchParams): boolean {
  return search.get("include_unanswered") !== "false";
}

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? "" : "s"}`;
}

/** "12 participants · 40 actions · 35 written · 5 waiting". */
export function summaryLine(a: Pick<CycleArchiveOut, "participants" | "actions" | "written" | "waiting">): string {
  return [plural(a.participants, "participant"), plural(a.actions, "action"), `${a.written} written`, `${a.waiting} waiting`].join(" · ");
}

/** What the header says when unanswered actions are left out, so none goes unsaid. */
export function leftOutLine(count: number): string {
  return `${plural(count, "unanswered action")} ${count === 1 ? "is" : "are"} left out of this export.`;
}

/** What a character's section says before, or in place of, its actions. */
export function characterNote(c: Pick<ArchiveCharacterOut, "submitted" | "actions" | "left_out">): string | null {
  if (!c.submitted && c.actions.length === 0 && c.left_out === 0) return "No downtime submitted.";
  if (c.left_out > 0) return `${plural(c.left_out, "unanswered action")} left out.`;
  return null;
}

/** Plain text as written in a textarea, in paragraphs: a blank line starts a new one. */
export function paragraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}
