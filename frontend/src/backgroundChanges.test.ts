import { describe, expect, it } from "vitest";
import { changedText } from "./backgroundChanges";

const dates = { date: (at: Date | string) => new Date(at).toISOString().slice(0, 10) };
const starts = "2026-11-07T12:00:00Z";
const crafts = { id: "c", source: "crafts", delta: 1, starts_at: starts, ends_at: null, games_left: 0, reason_shown: false };

describe("changedText", () => {
  it("says a month's boost and where it came from", () => {
    expect(changedText({ trait: "Resources", detail: "", rating: 2, now: 3, changes: [crafts] }, dates)).toBe("Resources 3 (+1 this month, Crafts)");
  });

  it("says how long overtaxed Resources take to come back", () => {
    const overtaxed = { id: "o", source: "overtaxed", delta: -2, starts_at: starts, ends_at: "2027-02-07T12:00:00Z", games_left: 6, reason_shown: false };
    expect(changedText({ trait: "Resources", detail: "", rating: 3, now: 2, changes: [crafts, overtaxed] }, dates, new Date(starts))).toBe(
      "Resources 2 (+1 this month, Crafts; −2 overtaxed, until 2027-02-07, or 6 more games if that is later)",
    );
  });

  it("says when a lowered background's next dot comes back, and why if shown (#1373)", () => {
    const lowered = {
      id: "l",
      source: "lowered",
      delta: -2,
      starts_at: starts,
      ends_at: "2026-12-07T12:00:00Z",
      games_left: 2,
      recovery: "book",
      reason: "Their gang was broken up",
      reason_shown: true,
    };
    const at = new Date(starts);
    expect(changedText({ trait: "Allies", detail: "", rating: 3, now: 1, changes: [lowered] }, dates, at)).toBe(
      "Allies 1 (−2 lowered, a dot back on 2026-12-07, or after 2 more games if that is later — Their gang was broken up)",
    );
    const later = new Date("2026-12-08T12:00:00Z");
    expect(changedText({ trait: "Allies", detail: "", rating: 3, now: 1, changes: [{ ...lowered, reason: null }] }, dates, later)).toBe("Allies 1 (−2 lowered, a dot back after 2 more games)");
    const dated = { ...lowered, recovery: "date", games_left: 0, reason: null };
    expect(changedText({ trait: "Retainers", detail: "Igor", rating: 2, now: 0, changes: [dated] }, dates, at)).toBe("Retainers (Igor) 0 (−2 lowered, all back on 2026-12-07)");
    const held = { ...lowered, recovery: "staff", ends_at: null, games_left: 0, reason: null };
    expect(changedText({ trait: "Herd", detail: "", rating: 2, now: 0, changes: [held] }, dates, at)).toBe("Herd 0 (−2 lowered, until staff give it back)");
  });

  it("says how long an Elysium's Fame lasts (#1379)", () => {
    const club = { id: "c", source: "elysium", delta: 1, starts_at: starts, ends_at: "2026-12-07T12:00:00Z", games_left: 2, reason_shown: false };
    expect(changedText({ trait: "Fame", detail: "", rating: 1, now: 2, changes: [club] }, dates, new Date(starts))).toBe(
      "Fame 2 (+1 from an Elysium, until 2026-12-07, or 2 more games if that is later)",
    );
  });
});
