import type { Progress } from "../../api/types";
import { cyclePath } from "./cycles";
import { filterParams, type ResponseFilter } from "./responsesList";

/**
 * The Downtime dashboard (#1431): the landing view of a troupe's Downtimes, for its
 * storytellers and assistant storytellers, saying how the current cycle is going and
 * what work is still waiting. Every number is a count with what it is out of.
 */

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * `count` out of `of` as a whole percentage, or null when there is nothing to be out of.
 * Only all is 100% and only none is 0%: 199 of 200 is 99%, and 1 of 500 is 1%, so a
 * percentage never says a queue is empty, or done, when it isn't.
 */
export function percent(count: number, of: number): number | null {
  if (of <= 0) return null;
  if (count >= of) return 100;
  if (count <= 0) return 0;
  return Math.min(99, Math.max(1, Math.round((100 * count) / of)));
}

/** "3 of 5 (60%)", or with nothing to be out of, "0 of 0". */
export function outOf(count: number, of: number): string {
  const p = percent(count, of);
  return p === null ? `${count} of ${of}` : `${count} of ${of} (${p}%)`;
}

type CycleSummary = { id: string; name: string; status: string };

/**
 * The cycles the dashboard can show, newest first: those under way (open, or closed with
 * responses still to write and deliver); when there are none, the newest complete one,
 * to show how it ended. Never a draft, which no one has taken part in yet.
 */
export function dashboardCycles<T extends CycleSummary>(cycles: T[]): T[] {
  const underWay = cycles.filter((c) => c.status === "open" || c.status === "closed");
  if (underWay.length) return underWay;
  const complete = cycles.find((c) => c.status === "complete");
  return complete ? [complete] : [];
}

/** The cycle the dashboard opens on: `chosen` if it can show it, else the open one, else the first it can. */
export function currentCycle<T extends CycleSummary>(cycles: T[], chosen?: string | null): T | undefined {
  const shown = dashboardCycles(cycles);
  return shown.find((c) => c.id === chosen) ?? shown.find((c) => c.status === "open") ?? shown[0];
}

/** The Responses tab, filtered to some of the work: `?status=unassigned&assignee=any`. */
export function responsesLink(troupeId: string, cycleId: string, filter: Partial<ResponseFilter> = {}): string {
  const query = filterParams(filter).toString();
  return `${cyclePath(troupeId, cycleId, "responses")}${query ? `?${query}` : ""}`;
}

/** The Participants tab, showing those who haven't submitted, or have. */
export function participantsLink(troupeId: string, cycleId: string, show?: "not-submitted" | "submitted"): string {
  return `${cyclePath(troupeId, cycleId, "participants")}${show ? `?show=${show}` : ""}`;
}

/** One measure on the dashboard: a count, what it is out of, and where its work is. */
export type Tile = { key: string; label: string; count: number; of: number; unit: string; about: string; to: string };

/**
 * The cycle at a glance: submitted of those taking part, then each response's state of
 * all the responses. A response is unassigned, assigned (and not written yet) or written,
 * so the three add up to all of them.
 */
export function tiles(p: Progress, troupeId: string, cycleId: string): Tile[] {
  return [
    {
      key: "submitted",
      label: "Submitted",
      count: p.submitted,
      of: p.participants,
      unit: p.participants === 1 ? "participant" : "participants",
      about: "Characters taking part whose downtimes are in.",
      to: participantsLink(troupeId, cycleId, p.submitted < p.participants ? "not-submitted" : undefined),
    },
    {
      key: "written",
      label: "Written",
      count: p.written,
      of: p.responses,
      unit: p.responses === 1 ? "response" : "responses",
      about: "Responses staff have written, of every action and question answered in the downtimes submitted.",
      to: responsesLink(troupeId, cycleId, { status: "written" }),
    },
    {
      key: "assigned",
      label: "Assigned, not written",
      count: p.assigned,
      of: p.responses,
      unit: p.responses === 1 ? "response" : "responses",
      about: "With a staff member or any narrator, still to write.",
      to: responsesLink(troupeId, cycleId, { status: "assigned" }),
    },
    {
      key: "unassigned",
      label: "Unassigned",
      count: p.unassigned,
      of: p.responses,
      unit: p.responses === 1 ? "response" : "responses",
      about: "No one has them yet.",
      to: responsesLink(troupeId, cycleId, { status: "unassigned" }),
    },
  ];
}

/** The states a response passes through, in the order the bars show them: done first. */
export const STATES = ["written", "assigned", "unassigned"] as const;
export type State = (typeof STATES)[number];
export const STATE_NAMES: Record<State, string> = { written: "Written", assigned: "Assigned, not written", unassigned: "Unassigned" };

/** A row of a breakdown: some of the responses, by state, and the work they are. */
export type Row = { key: string; label: string; to: string } & Record<State | "total", number>;

/**
 * The responses by kind, each linking to the Responses tab showing that kind: in the
 * order the form asks them, as the server gives them. `labels` names each kind.
 */
export function kindRows(p: Progress, labels: Record<string, string>, troupeId: string, cycleId: string): Row[] {
  return p.kinds.map((k) => ({
    key: k.kind,
    label: labels[k.kind] ?? k.kind,
    to: responsesLink(troupeId, cycleId, { kind: k.kind }),
    written: k.written,
    assigned: k.assigned,
    unassigned: k.unassigned,
    total: k.total,
  }));
}

/**
 * The responses by who has them, each linking to the Responses tab showing theirs:
 * Unassigned, then Any narrator, then each staff member by name, as the server gives them.
 */
export function assigneeRows(p: Progress, troupeId: string, cycleId: string): Row[] {
  return p.assignees.map((a) => ({
    key: a.key,
    label: a.name,
    to: responsesLink(troupeId, cycleId, { assignee: a.key }),
    written: a.written,
    assigned: a.assigned,
    unassigned: a.unassigned,
    total: a.total,
  }));
}

/** A row's line beside its bar: "3 of 5 written (60%)". */
export function rowLine(row: Pick<Row, "written" | "total">): string {
  const p = percent(row.written, row.total);
  return `${row.written} of ${row.total} written${p === null ? "" : ` (${p}%)`}`;
}

/** Something still to do, and where to do it. */
export type Waiting = { key: string; text: string; to: string; link: string };

/**
 * What is still waiting on the cycle, most pressing first, each with its work queue:
 * downtimes not yet submitted while the cycle takes them, responses no one has, those
 * each assignee still has to write, and once closed, downtimes ready to deliver.
 * `ready` is how many are ready to deliver, when known.
 */
export function waiting(p: Progress, cycle: { id: string; status: string }, troupeId: string, ready?: number): Waiting[] {
  const lines: Waiting[] = [];
  const missing = p.participants - p.submitted;
  if (cycle.status === "open" && missing > 0) {
    lines.push({
      key: "not-submitted",
      text: `${outOf(missing, p.participants)} participants haven't submitted.`,
      to: participantsLink(troupeId, cycle.id, "not-submitted"),
      link: "See who",
    });
  }
  if (p.unassigned > 0) {
    lines.push({
      key: "unassigned",
      text: `${plural(p.unassigned, "response has", "responses have")} no one to write ${p.unassigned === 1 ? "it" : "them"}.`,
      to: responsesLink(troupeId, cycle.id, { status: "unassigned" }),
      link: "Assign",
    });
  }
  for (const a of p.assignees) {
    if (a.assigned === 0) continue;
    const who = a.key === "any" ? "Any narrator" : a.name;
    lines.push({
      key: `assignee-${a.key}`,
      text: `${who}: ${plural(a.assigned, "response", "responses")} to write, of ${a.total}.`,
      to: responsesLink(troupeId, cycle.id, { status: "assigned", assignee: a.key }),
      link: "Open",
    });
  }
  if (cycle.status === "closed" && ready) {
    lines.push({
      key: "deliver",
      text: `${plural(ready, "downtime is", "downtimes are")} written and ready to deliver.`,
      to: cyclePath(troupeId, cycle.id, "delivery"),
      link: "Deliver",
    });
  }
  return lines;
}

/** What the dashboard says when nothing is waiting. */
export function nothingWaiting(p: Progress, status: string): string {
  if (status === "open") return p.responses ? "Every response so far is written. More come as players submit." : "Nothing to write yet: responses come as players submit.";
  if (status === "complete") return "The cycle is complete.";
  return p.responses ? "Every response is written." : "Nothing to write: no responses in this cycle.";
}

/**
 * The cycle's pages the dashboard links to. The cycle's export (#1430) joins them here
 * when it exists.
 */
export function cycleLinks(troupeId: string, cycleId: string): { label: string; to: string }[] {
  return [
    { label: "Overview", to: cyclePath(troupeId, cycleId) },
    { label: "Participants", to: participantsLink(troupeId, cycleId) },
    { label: "Responses", to: responsesLink(troupeId, cycleId) },
    { label: "Delivery", to: cyclePath(troupeId, cycleId, "delivery") },
  ];
}
