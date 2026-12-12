import { describe, expect, it } from "vitest";
import type { Progress } from "../../api/types";
import { assigneeRows, currentCycle, cycleLinks, dashboardCycles, kindRows, nothingWaiting, outOf, percent, responsesLink, rowLine, tiles, waiting } from "./downtimeDashboard";

const T = "t1";
const C = "c1";

const progress = (over: Partial<Progress> = {}): Progress => ({
  participants: 8,
  submitted: 5,
  responses: 20,
  unassigned: 6,
  assigned: 9,
  written: 5,
  by_assignee: {},
  by_action_kind: {},
  assignees: [
    { key: "none", name: "Unassigned", unassigned: 6, assigned: 0, written: 0, total: 6 },
    { key: "any", name: "Any narrator", unassigned: 0, assigned: 4, written: 1, total: 5 },
    { key: "u1", name: "Agnes", unassigned: 0, assigned: 5, written: 4, total: 9 },
  ],
  kinds: [
    { kind: "general", unassigned: 4, assigned: 6, written: 4, total: 14 },
    { kind: "custom", unassigned: 2, assigned: 3, written: 1, total: 6 },
  ],
  ...over,
});

const empty = progress({ participants: 0, submitted: 0, responses: 0, unassigned: 0, assigned: 0, written: 0, assignees: [], kinds: [] });

describe("percentages", () => {
  it("is a whole percentage of the denominator", () => {
    expect(percent(3, 5)).toBe(60);
    expect(percent(1, 3)).toBe(33);
    expect(percent(5, 5)).toBe(100);
    expect(percent(0, 5)).toBe(0);
  });

  it("never rounds to all or none when it isn't", () => {
    expect(percent(199, 200)).toBe(99);
    expect(percent(1, 500)).toBe(1);
  });

  it("has none with nothing to be out of", () => {
    expect(percent(0, 0)).toBeNull();
    expect(outOf(0, 0)).toBe("0 of 0");
  });

  it("says the count, its denominator and the percentage together", () => {
    expect(outOf(3, 5)).toBe("3 of 5 (60%)");
    expect(rowLine({ written: 4, total: 9 })).toBe("4 of 9 written (44%)");
    expect(rowLine({ written: 0, total: 0 })).toBe("0 of 0 written");
  });
});

describe("the cycle shown", () => {
  const draft = { id: "d", name: "December", status: "draft" };
  const open = { id: "o", name: "November", status: "open" };
  const closed = { id: "c", name: "October", status: "closed" };
  const complete = { id: "x", name: "September", status: "complete" };

  it("is one under way, the open one first, never a draft", () => {
    expect(dashboardCycles([draft, open, closed, complete])).toEqual([open, closed]);
    expect(currentCycle([draft, open, closed, complete])).toBe(open);
    expect(currentCycle([draft, closed, open])).toBe(open);
  });

  it("can be another one under way, as chosen", () => {
    expect(currentCycle([open, closed], "c")).toBe(closed);
    expect(currentCycle([open, closed], "x")).toBe(open);
  });

  it("is the last complete one when none is under way", () => {
    expect(dashboardCycles([draft, complete])).toEqual([complete]);
    expect(currentCycle([draft, complete])).toBe(complete);
  });

  it("is none for a troupe with no cycles, or only a draft", () => {
    expect(currentCycle([])).toBeUndefined();
    expect(currentCycle([draft])).toBeUndefined();
  });
});

describe("links to the work", () => {
  it("filters the Responses tab", () => {
    expect(responsesLink(T, C)).toBe("/troupes/t1/downtimes/c1/responses");
    expect(responsesLink(T, C, { status: "assigned", assignee: "any" })).toBe("/troupes/t1/downtimes/c1/responses?status=assigned&assignee=any");
    expect(responsesLink(T, C, { status: "all", kind: "general" })).toBe("/troupes/t1/downtimes/c1/responses?kind=general");
  });

  it("goes to the cycle's own pages", () => {
    expect(cycleLinks(T, C).map((l) => l.to)).toEqual([
      "/troupes/t1/downtimes/c1",
      "/troupes/t1/downtimes/c1/participants",
      "/troupes/t1/downtimes/c1/responses",
      "/troupes/t1/downtimes/c1/delivery",
    ]);
  });
});

describe("tiles", () => {
  it("counts each measure out of its own denominator", () => {
    const t = tiles(progress(), T, C);
    expect(t.map((x) => [x.key, x.count, x.of, x.unit])).toEqual([
      ["submitted", 5, 8, "participants"],
      ["written", 5, 20, "responses"],
      ["assigned", 9, 20, "responses"],
      ["unassigned", 6, 20, "responses"],
    ]);
    // The three states of a response add up to all of them.
    expect(t.slice(1).reduce((n, x) => n + x.count, 0)).toBe(20);
    expect(t[0]!.to).toBe("/troupes/t1/downtimes/c1/participants?show=not-submitted");
    expect(t[3]!.to).toBe("/troupes/t1/downtimes/c1/responses?status=unassigned");
  });

  it("links to everyone once all have submitted, and says one", () => {
    const [submitted] = tiles(progress({ participants: 1, submitted: 1, responses: 1 }), T, C);
    expect(submitted!.to).toBe("/troupes/t1/downtimes/c1/participants");
    expect(submitted!.unit).toBe("participant");
  });

  it("are all out of nothing in an empty cycle", () => {
    expect(tiles(empty, T, C).map((x) => [x.count, x.of])).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
  });
});

describe("breakdowns", () => {
  it("names each kind and links to its responses", () => {
    const rows = kindRows(progress(), { general: "Downtime action", custom: "Custom question" }, T, C);
    expect(rows.map((r) => [r.label, r.written, r.total, r.to])).toEqual([
      ["Downtime action", 4, 14, "/troupes/t1/downtimes/c1/responses?kind=general"],
      ["Custom question", 1, 6, "/troupes/t1/downtimes/c1/responses?kind=custom"],
    ]);
  });

  it("links each assignee, Unassigned and Any narrator included, to theirs", () => {
    expect(assigneeRows(progress(), T, C).map((r) => [r.label, r.to])).toEqual([
      ["Unassigned", "/troupes/t1/downtimes/c1/responses?assignee=none"],
      ["Any narrator", "/troupes/t1/downtimes/c1/responses?assignee=any"],
      ["Agnes", "/troupes/t1/downtimes/c1/responses?assignee=u1"],
    ]);
  });

  it("has no rows in an empty cycle", () => {
    expect(kindRows(empty, {}, T, C)).toEqual([]);
    expect(assigneeRows(empty, T, C)).toEqual([]);
  });
});

describe("what is waiting", () => {
  it("is submissions, then the unassigned, then each assignee's, while open", () => {
    const lines = waiting(progress(), { id: C, status: "open" }, T);
    expect(lines.map((l) => l.text)).toEqual([
      "3 of 8 (38%) participants haven't submitted.",
      "6 responses have no one to write them.",
      "Any narrator: 4 responses to write, of 5.",
      "Agnes: 5 responses to write, of 9.",
    ]);
    expect(lines.map((l) => l.to)).toEqual([
      "/troupes/t1/downtimes/c1/participants?show=not-submitted",
      "/troupes/t1/downtimes/c1/responses?status=unassigned",
      "/troupes/t1/downtimes/c1/responses?status=assigned&assignee=any",
      "/troupes/t1/downtimes/c1/responses?status=assigned&assignee=u1",
    ]);
  });

  it("is no longer submissions once closed, but what is ready to deliver", () => {
    const lines = waiting(progress(), { id: C, status: "closed" }, T, 2);
    expect(lines[0]!.key).toBe("unassigned");
    expect(lines.at(-1)).toMatchObject({ text: "2 downtimes are written and ready to deliver.", to: "/troupes/t1/downtimes/c1/delivery" });
    expect(waiting(progress(), { id: C, status: "closed" }, T, 0).some((l) => l.key === "deliver")).toBe(false);
  });

  it("is nothing in an empty or finished cycle, and says so", () => {
    expect(waiting(empty, { id: C, status: "open" }, T)).toEqual([]);
    expect(nothingWaiting(empty, "open")).toBe("Nothing to write yet: responses come as players submit.");
    expect(nothingWaiting(empty, "closed")).toBe("Nothing to write: no responses in this cycle.");
    const done = progress({ unassigned: 0, assigned: 0, written: 20, assignees: [{ key: "u1", name: "Agnes", unassigned: 0, assigned: 0, written: 20, total: 20 }] });
    expect(waiting(done, { id: C, status: "closed" }, T)).toEqual([]);
    expect(nothingWaiting(done, "closed")).toBe("Every response is written.");
  });

  it("says one response", () => {
    const one = progress({ unassigned: 1, assignees: [{ key: "none", name: "Unassigned", unassigned: 1, assigned: 0, written: 0, total: 1 }] });
    expect(waiting(one, { id: C, status: "closed" }, T)[0]!.text).toBe("1 response has no one to write it.");
  });
});
