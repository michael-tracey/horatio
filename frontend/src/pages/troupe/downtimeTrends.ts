import type { TrendBreakdownOut, TrendCycleOut } from "../../api/types";
import { TYPE_NAMES, type InfluenceType } from "../../influence";
import { cyclePath } from "./cycles";
import { participantsLink, percent, responsesLink } from "./downtimeDashboard";

/*
 * The troupe's trends across downtime cycles (#1432), below the Downtime dashboard: each
 * cycle's measures, Elite and Underworld side by side, and every comparison against the
 * baseline staff choose. Pure data, no d3, so the maths is tested on its own.
 *
 * Elite and Underworld are never added together: every function here takes one type.
 */

/** What a cycle is compared with. */
export type Baseline = "previous" | "average" | "year";

export const BASELINES: { value: Baseline; label: string }[] = [
  { value: "previous", label: "Previous cycle" },
  { value: "average", label: "Average of last 3" },
  { value: "year", label: "Same cycle last year" },
];

/** The baseline in the address (`?baseline=average`), or the previous cycle. */
export function baselineOf(param: string | null): Baseline {
  return BASELINES.some((b) => b.value === param) ? (param as Baseline) : "previous";
}

/** How many cycles the trends show until staff ask for older ones. */
export const RECENT = 6;

/** The cycles the trends show, oldest first: the last six, or all of them. */
export function shownCycles<T>(cycles: readonly T[], all: boolean): T[] {
  return all ? [...cycles] : cycles.slice(-RECENT);
}

/** The cycle the trends compare: the one chosen, if shown, or else the newest. */
export function focusCycle<T extends { id: string }>(shown: readonly T[], chosen?: string | null): T | undefined {
  return shown.find((c) => c.id === chosen) ?? shown.at(-1);
}

/** What a cycle is compared with: the cycles the baseline is made of, and how to say so. */
export type Comparison = {
  mode: Baseline;
  /** The earlier cycles it is made of; none when there is nothing earlier. */
  cycles: TrendCycleOut[];
  /** No cycle a year before, so it is the previous cycle instead. */
  fellBack: boolean;
  /** In full: "Compared with September, the previous cycle." */
  says: string;
  /** Beside each change: "vs previous cycle". */
  short: string;
};

const listed = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/**
 * `focus` compared with the baseline: the previous cycle, the average of the three before
 * it (or of as many as there are), or the same cycle last year, which falls back to the
 * previous cycle, saying so, when the server found no cycle about a year before.
 */
export function comparison(all: readonly TrendCycleOut[], focus: TrendCycleOut, mode: Baseline): Comparison {
  const byId = new Map(all.map((c) => [c.id, c]));
  const ids = mode === "previous" ? focus.baselines.previous : mode === "average" ? focus.baselines.last_three : focus.baselines.last_year;
  const cycles = ids.flatMap((id) => byId.get(id) ?? []);
  const fellBack = mode === "year" && focus.baselines.last_year_fell_back;
  if (cycles.length === 0) {
    return { mode, cycles, fellBack, says: `Nothing before ${focus.name} to compare it with yet: comparisons start with the second cycle.`, short: "" };
  }
  const names = cycles.map((c) => c.name);
  if (mode === "average") {
    const n = cycles.length;
    return {
      mode,
      cycles,
      fellBack,
      says:
        n === 1
          ? `Compared with ${names[0]}, the only cycle before ${focus.name}, as there aren't 3 to average yet.`
          : n < 3
            ? `Compared with the average of the ${n} cycles before ${focus.name}, as there aren't 3 yet: ${listed(names)}.`
            : `Compared with the average of the 3 cycles before ${focus.name}: ${listed(names)}.`,
      short: n === 1 ? "vs previous cycle" : `vs average of last ${n}`,
    };
  }
  if (fellBack) {
    return {
      mode,
      cycles,
      fellBack,
      says: `No cycle closed about a year before ${focus.name}, so this compares with the previous cycle, ${names[0]}, instead.`,
      short: "vs previous cycle",
    };
  }
  if (mode === "year") return { mode, cycles, fellBack, says: `Compared with ${names[0]}, the same cycle last year.`, short: "vs same cycle last year" };
  return { mode, cycles, fellBack, says: `Compared with ${names[0]}, the previous cycle.`, short: "vs previous cycle" };
}

/** A measure's baseline: its value in the baseline's cycles, averaged; null with none. */
export function baselineValue(base: readonly TrendCycleOut[], measure: (c: TrendCycleOut) => number): number | null {
  if (base.length === 0) return null;
  return base.reduce((n, c) => n + measure(c), 0) / base.length;
}

/** A number as the trends show it: whole, or an average to one place ("8.7"). */
export function num(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

const MINUS = "−";
const signed = (n: number) => (n > 0 ? `+${num(n)}` : n < 0 ? `${MINUS}${num(-n)}` : "0");

/**
 * How a count changed from its baseline: "+3 (+25%)", "−2 (−10%)", "No change", or with
 * none before, "+3 (none before)". Null when there is no baseline.
 */
export function countChange(now: number, base: number | null): string | null {
  if (base === null) return null;
  const delta = Math.round((now - base) * 10) / 10;
  if (delta === 0) return "No change";
  if (base === 0) return `${signed(delta)} (none before)`;
  return `${signed(delta)} (${signed(Math.round((100 * delta) / base))}%)`;
}

/** A share as a percentage, exactly (not rounded for show), or null with nothing to be out of. */
function share(count: number, of: number): number | null {
  return of > 0 ? (100 * count) / of : null;
}

/** How a rate changed, in percentage points: "+5 points", "−12 points", "No change". */
export function pointsChange(now: { count: number; of: number }, base: { count: number; of: number } | null): string | null {
  if (base === null) return null;
  const a = share(now.count, now.of);
  const b = share(base.count, base.of);
  if (a === null || b === null) return null;
  const points = Math.round(a - b);
  if (points === 0) return "No change";
  return `${signed(points)} ${Math.abs(points) === 1 ? "point" : "points"}`;
}

/** "9 of 12 (75%)", with averages to one place. */
export function outOfNum(count: number, of: number): string {
  const p = percent(count, of);
  return p === null ? `${num(count)} of ${num(of)}` : `${num(count)} of ${num(of)} (${p}%)`;
}

/** One measure of a cycle, with its baseline and change. */
export type MeasureRow = {
  key: "participants" | "submitted" | "responses" | "written";
  label: string;
  about: string;
  /** "12", or "9 of 12 (75%)". */
  now: string;
  /** The same in the baseline, averaged where it is several cycles; null with none. */
  base: string | null;
  /** The count's change: "+3 (+25%)". */
  change: string | null;
  /** For a share, its change in points: "+5 points". */
  points: string | null;
  to: string;
};

/**
 * The four measures the trends compare: participants, submissions (of participants),
 * response volume, and writing completion (written of responses). A share's baseline is
 * its averaged count of its averaged total, so a big cycle counts for more than a small one.
 */
export function measures(focus: TrendCycleOut, base: readonly TrendCycleOut[], troupeId: string): MeasureRow[] {
  const avg = (m: (c: TrendCycleOut) => number) => baselineValue(base, m);
  const participants = avg((c) => c.participants);
  const submitted = avg((c) => c.submitted);
  const responses = avg((c) => c.responses);
  const written = avg((c) => c.written);
  const pair = (count: number | null, of: number | null) => (count === null || of === null ? null : { count, of });
  return [
    {
      key: "participants",
      label: "Participants",
      about: "Characters taking part in the cycle.",
      now: num(focus.participants),
      base: participants === null ? null : num(participants),
      change: countChange(focus.participants, participants),
      points: null,
      to: participantsLink(troupeId, focus.id),
    },
    {
      key: "submitted",
      label: "Submissions",
      about: "Downtimes submitted, of the participants.",
      now: outOfNum(focus.submitted, focus.participants),
      base: submitted === null || participants === null ? null : outOfNum(submitted, participants),
      change: countChange(focus.submitted, submitted),
      points: pointsChange({ count: focus.submitted, of: focus.participants }, pair(submitted, participants)),
      to: participantsLink(troupeId, focus.id, "submitted"),
    },
    {
      key: "responses",
      label: "Responses",
      about: "Every action and question answered in the downtimes submitted: the writing there is to do.",
      now: num(focus.responses),
      base: responses === null ? null : num(responses),
      change: countChange(focus.responses, responses),
      points: null,
      to: responsesLink(troupeId, focus.id),
    },
    {
      key: "written",
      label: "Writing completed",
      about: "Responses staff have written, of all the responses.",
      now: outOfNum(focus.written, focus.responses),
      base: written === null || responses === null ? null : outOfNum(written, responses),
      change: countChange(focus.written, written),
      points: pointsChange({ count: focus.written, of: focus.responses }, pair(written, responses)),
      to: responsesLink(troupeId, focus.id, { status: "written" }),
    },
  ];
}

/** One influence type's actions in a cycle, against the baseline. */
export type TypeTotal = { type: InfluenceType; name: string; actions: number; entries: number; base: number | null; change: string | null };

export function typeTotal(focus: TrendCycleOut, base: readonly TrendCycleOut[], type: InfluenceType): TypeTotal {
  const b = baselineValue(base, (c) => c[type].actions);
  return { type, name: TYPE_NAMES[type], actions: focus[type].actions, entries: focus[type].entries, base: b, change: countChange(focus[type].actions, b) };
}

/** A category or specialisation of one type's actions: in the cycle, its share of the type's, and against the baseline. */
export type BreakdownRow = { key: string; label: string; actions: number; share: string; base: string | null; change: string | null };

/**
 * One type's actions by category or by specialisation: every one in the cycle or its
 * baseline, the cycle's busiest first. Its share is of that type's actions only, never
 * of both types'.
 */
export function breakdown(focus: TrendCycleOut, base: readonly TrendCycleOut[], type: InfluenceType, by: "categories" | "specializations"): BreakdownRow[] {
  const total = focus[type].actions;
  const of = (c: TrendCycleOut, key: string) => c[type][by].find((r) => r.key === key)?.actions ?? 0;
  const rows = new Map<string, TrendBreakdownOut>();
  for (const r of [...focus[type][by], ...base.flatMap((c) => c[type][by])]) if (!rows.has(r.key)) rows.set(r.key, r);
  return [...rows.values()]
    .map((r) => {
      const actions = of(focus, r.key);
      const b = baselineValue(base, (c) => of(c, r.key));
      const p = percent(actions, total);
      return { key: r.key, label: r.label, actions, share: p === null ? "–" : `${p}%`, base: b === null ? null : num(b), change: countChange(actions, b), sort: b ?? 0 };
    })
    .sort((a, b) => b.actions - a.actions || b.sort - a.sort || a.label.localeCompare(b.label))
    .map(({ sort: _, ...row }) => row);
}

/** Whether any of these cycles has influence logged, of either type. */
export function anyInfluence(cycles: readonly TrendCycleOut[]): boolean {
  return cycles.some((c) => c.elite.actions > 0 || c.underworld.actions > 0);
}

/**
 * The influence log filtered to one type, and to a specialisation if given, over the days
 * a cycle's actions were taken: from the day the cycle before closed to the day it did.
 * `day` gives an instant's day on the storyteller's calendar, "2026-10-03".
 */
export function logLink(troupeId: string, type: InfluenceType, window: { from?: string; to: string }, specialization?: string): string {
  const query = new URLSearchParams({ type });
  if (specialization) query.set("specialization", specialization);
  if (window.from) query.set("from", window.from);
  query.set("to", window.to);
  return `/troupes/${troupeId}/influence-log?${query}`;
}

/** The influence log's charts. */
export function chartsLink(troupeId: string): string {
  return `/troupes/${troupeId}/influence-log/charts`;
}

/** The days a cycle's influence was taken in: from the day the cycle before it closed, to the day it closed. */
export function cycleWindow(all: readonly TrendCycleOut[], focus: TrendCycleOut, day: (iso: string) => string): { from?: string; to: string } {
  const i = all.findIndex((c) => c.id === focus.id);
  const before = i > 0 ? all[i - 1] : undefined;
  return { from: before ? day(before.closes_at) : undefined, to: day(focus.closes_at) };
}

/** A cycle summary's links: its progress, responses, participants and delivery. */
export function summaryLinks(troupeId: string, cycleId: string): { label: string; to: string }[] {
  return [
    { label: "Progress", to: cyclePath(troupeId, cycleId) },
    { label: "Responses", to: responsesLink(troupeId, cycleId) },
    { label: "Participants", to: participantsLink(troupeId, cycleId) },
    { label: "Delivery", to: cyclePath(troupeId, cycleId, "delivery") },
  ];
}
