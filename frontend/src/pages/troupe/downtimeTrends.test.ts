import { describe, expect, it } from "vitest";
import type { TrendCycleOut } from "../../api/types";
import { filtersFrom, NO_FILTERS } from "./influenceLog";
import {
  anyInfluence,
  baselineOf,
  baselineValue,
  breakdown,
  comparison,
  countChange,
  cycleWindow,
  focusCycle,
  logLink,
  measures,
  num,
  pointsChange,
  shownCycles,
  summaryLinks,
  typeTotal,
} from "./downtimeTrends";

type Type = TrendCycleOut["elite"];
const none: Type = { actions: 0, entries: 0, categories: [], specializations: [] };

function cycle(id: string, over: Partial<TrendCycleOut> = {}): TrendCycleOut {
  return {
    id,
    name: id,
    status: "complete",
    opened_at: null,
    closes_at: "2026-10-03T12:00:00Z",
    participants: 10,
    submitted: 8,
    responses: 20,
    written: 20,
    elite: none,
    underworld: none,
    baselines: { previous: [], last_three: [], last_year: [], last_year_fell_back: true },
    ...over,
  };
}

function influence(actions: number, specializations: [string, number][], categories: [string, string, number][] = [["general", "General actions", actions]]): Type {
  return {
    actions,
    entries: actions,
    categories: categories.map(([key, label, n]) => ({ key, label, actions: n })),
    specializations: specializations.map(([key, n]) => ({ key, label: key || "No specialisation", actions: n })),
  };
}

// Five cycles, oldest first; the last is compared with the others.
const jun = cycle("June", { participants: 8, submitted: 6, responses: 12, written: 12 });
const jul = cycle("July", { participants: 9, submitted: 9, responses: 18, written: 18 });
const aug = cycle("August", { participants: 10, submitted: 7, responses: 14, written: 14, elite: influence(4, [["Finance", 4]]), underworld: influence(2, [["Street", 2]]) });
const sep = cycle("September", {
  participants: 12,
  submitted: 9,
  responses: 20,
  written: 10,
  status: "open",
  elite: influence(6, [["Finance", 3], ["", 3]], [["general", "General actions", 5], ["attack", "Attack", 1]]),
  underworld: influence(0, []),
  baselines: { previous: ["August"], last_three: ["June", "July", "August"], last_year: ["August"], last_year_fell_back: true },
});
const all = [jun, jul, aug, sep];

describe("the trends' baseline (#1432)", () => {
  it("is the previous cycle unless the address chooses another", () => {
    expect(baselineOf(null)).toBe("previous");
    expect(baselineOf("average")).toBe("average");
    expect(baselineOf("year")).toBe("year");
    expect(baselineOf("nonsense")).toBe("previous");
  });

  it("says what each comparison measures against", () => {
    expect(comparison(all, sep, "previous")).toMatchObject({ cycles: [aug], fellBack: false, says: "Compared with August, the previous cycle.", short: "vs previous cycle" });
    expect(comparison(all, sep, "average")).toMatchObject({
      cycles: [jun, jul, aug],
      says: "Compared with the average of the 3 cycles before September: June, July and August.",
      short: "vs average of last 3",
    });
  });

  it("falls back to the previous cycle, saying so, with no cycle a year before", () => {
    const found = comparison(all, sep, "year");
    expect(found.cycles).toEqual([aug]);
    expect(found.fellBack).toBe(true);
    expect(found.says).toBe("No cycle closed about a year before September, so this compares with the previous cycle, August, instead.");
    expect(found.short).toBe("vs previous cycle");
    // With a year of history, the cycle the server found.
    const yearly = { ...sep, baselines: { ...sep.baselines, last_year: ["June"], last_year_fell_back: false } };
    expect(comparison(all, yearly, "year")).toMatchObject({ cycles: [jun], fellBack: false, says: "Compared with June, the same cycle last year.", short: "vs same cycle last year" });
  });

  it("averages as many cycles as there are, under three", () => {
    const two = { ...sep, baselines: { ...sep.baselines, last_three: ["July", "August"] } };
    expect(comparison(all, two, "average")).toMatchObject({ short: "vs average of last 2" });
    expect(comparison(all, two, "average").says).toContain("as there aren't 3 yet: July and August");
  });

  it("has nothing to compare the first cycle with", () => {
    const found = comparison([jun], jun, "average");
    expect(found.cycles).toEqual([]);
    expect(found.says).toBe("Nothing before June to compare it with yet: comparisons start with the second cycle.");
  });
});

describe("the comparison maths (#1432)", () => {
  it("averages a measure over the baseline's cycles", () => {
    expect(baselineValue([jun, jul, aug], (c) => c.participants)).toBe(9);
    expect(baselineValue([], (c) => c.participants)).toBeNull();
    expect(num(26 / 3)).toBe("8.7");
    expect(num(9)).toBe("9");
  });

  it("gives a count's change with its percentage", () => {
    expect(countChange(12, 10)).toBe("+2 (+20%)");
    expect(countChange(9, 12)).toBe("−3 (−25%)");
    expect(countChange(5, 5)).toBe("No change");
    expect(countChange(3, 0)).toBe("+3 (none before)");
    expect(countChange(10, 26 / 3)).toBe("+1.3 (+15%)");
    expect(countChange(4, null)).toBeNull();
  });

  it("gives a share's change in points", () => {
    expect(pointsChange({ count: 10, of: 20 }, { count: 14, of: 14 })).toBe("−50 points");
    expect(pointsChange({ count: 9, of: 12 }, { count: 7, of: 10 })).toBe("+5 points");
    expect(pointsChange({ count: 1, of: 2 }, { count: 1, of: 2 })).toBe("No change");
    expect(pointsChange({ count: 0, of: 0 }, { count: 1, of: 2 })).toBeNull();
    expect(pointsChange({ count: 1, of: 2 }, null)).toBeNull();
  });

  it("compares the four measures, counts with their percentages", () => {
    const [participants, submitted, responses, written] = measures(sep, [aug], "t1");
    expect(participants).toMatchObject({ now: "12", base: "10", change: "+2 (+20%)", points: null });
    expect(submitted).toMatchObject({ now: "9 of 12 (75%)", base: "7 of 10 (70%)", change: "+2 (+29%)", points: "+5 points" });
    expect(responses).toMatchObject({ now: "20", base: "14", change: "+6 (+43%)" });
    expect(written).toMatchObject({ now: "10 of 20 (50%)", base: "14 of 14 (100%)", change: "−4 (−29%)", points: "−50 points" });
    expect(written!.to).toBe("/troupes/t1/downtimes/September/responses?status=written");
    // Averaged, a share is the averaged count of the averaged total.
    const avg = measures(sep, [jun, jul, aug], "t1")[1]!;
    expect(avg.base).toBe("7.3 of 9 (81%)");
    // With nothing to compare with, no change.
    expect(measures(jun, [], "t1")[0]).toMatchObject({ base: null, change: null });
  });
});

describe("Elite and Underworld in the trends (#1432)", () => {
  it("are compared each on its own, never added together", () => {
    expect(typeTotal(sep, [aug], "elite")).toMatchObject({ actions: 6, base: 4, change: "+2 (+50%)" });
    expect(typeTotal(sep, [aug], "underworld")).toMatchObject({ actions: 0, base: 2, change: "−2 (−100%)" });
  });

  it("break a type down by category and specialisation, as shares of that type alone", () => {
    expect(breakdown(sep, [aug], "elite", "categories")).toEqual([
      { key: "general", label: "General actions", actions: 5, share: "83%", base: "4", change: "+1 (+25%)" },
      { key: "attack", label: "Attack", actions: 1, share: "17%", base: "0", change: "+1 (none before)" },
    ]);
    expect(breakdown(sep, [aug], "elite", "specializations")).toEqual([
      { key: "Finance", label: "Finance", actions: 3, share: "50%", base: "4", change: "−1 (−25%)" },
      { key: "", label: "No specialisation", actions: 3, share: "50%", base: "0", change: "+3 (none before)" },
    ]);
    // One only in the baseline still shows, at nothing now.
    expect(breakdown(sep, [aug], "underworld", "specializations")).toEqual([{ key: "Street", label: "Street", actions: 0, share: "–", base: "2", change: "−2 (−100%)" }]);
  });

  it("know when there is no influence at all", () => {
    expect(anyInfluence([jun, jul])).toBe(false);
    expect(anyInfluence(all)).toBe(true);
  });

  it("link to one type's log entries around the cycle", () => {
    const days = cycleWindow(all, sep, (iso) => iso.slice(0, 10));
    expect(days).toEqual({ from: "2026-10-03", to: "2026-10-03" });
    expect(cycleWindow(all, jun, (iso) => iso.slice(0, 10))).toEqual({ from: undefined, to: "2026-10-03" });
    const link = logLink("t1", "elite", { from: "2026-09-03", to: "2026-10-03" }, "Finance");
    expect(link).toBe("/troupes/t1/influence-log?type=elite&specialization=Finance&from=2026-09-03&to=2026-10-03");
    // And the log starts with those filters.
    expect(filtersFrom(new URL(link, "https://x").searchParams)).toEqual({ ...NO_FILTERS, type: "elite", specialization: "Finance", from: "2026-09-03", to: "2026-10-03" });
    expect(filtersFrom(new URLSearchParams("type=both&from=yesterday&needs=details"))).toEqual({ ...NO_FILTERS, needsDetails: true });
  });
});

describe("the cycles the trends show (#1432)", () => {
  const many = Array.from({ length: 9 }, (_, i) => cycle(`c${i + 1}`));

  it("are the last six, or all of them", () => {
    expect(shownCycles(many, false).map((c) => c.id)).toEqual(["c4", "c5", "c6", "c7", "c8", "c9"]);
    expect(shownCycles(many, true)).toHaveLength(9);
    expect(shownCycles([], false)).toEqual([]);
  });

  it("compare the newest unless another shown is chosen", () => {
    const shown = shownCycles(many, false);
    expect(focusCycle(shown)?.id).toBe("c9");
    expect(focusCycle(shown, "c5")?.id).toBe("c5");
    // One no longer shown: the newest.
    expect(focusCycle(shown, "c1")?.id).toBe("c9");
    expect(focusCycle([], null)).toBeUndefined();
  });

  it("each link to the cycle's progress, responses, participants and delivery", () => {
    expect(summaryLinks("t1", "c1")).toEqual([
      { label: "Progress", to: "/troupes/t1/downtimes/c1" },
      { label: "Responses", to: "/troupes/t1/downtimes/c1/responses" },
      { label: "Participants", to: "/troupes/t1/downtimes/c1/participants" },
      { label: "Delivery", to: "/troupes/t1/downtimes/c1/delivery" },
    ]);
  });
});
