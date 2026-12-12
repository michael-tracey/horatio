import { describe, expect, it } from "vitest";
import type { TimelineEntry, TimelineGame } from "../../api/types";
import { changeText, groupByGame, monthsBack, nextMonth } from "./timeline";

const game = (id: string): TimelineGame => ({
  id,
  troupe_id: "t",
  troupe_name: "Lords of the Night",
  starts_at: "2025-03-01T19:00:00Z",
  ends_at: "2025-03-01T23:00:00Z",
  venue: null,
});

const entry = (id: string, game_id: string | null): TimelineEntry => ({
  id,
  at: "2025-03-01T20:00:00Z",
  action: "test",
  message: id,
  actor_id: null,
  actor_name: null,
  character_id: null,
  character_name: null,
  player_id: null,
  player_name: null,
  data: {},
  game_id,
  change: null,
});

describe("the timeline's grouping by game", () => {
  const games = [game("g2"), game("g1")];

  it("puts each run of changes under the game it came after, and the first under none", () => {
    const groups = groupByGame([entry("a", "g2"), entry("b", "g2"), entry("c", "g1"), entry("d", null)], games);
    expect(groups.map((g) => [g.game?.id ?? null, g.entries.map((e) => e.id)])).toEqual([
      ["g2", ["a", "b"]],
      ["g1", ["c"]],
      [null, ["d"]],
    ]);
  });

  it("keeps a game under one heading across pages read one after another", () => {
    const first = [entry("a", "g2"), entry("b", "g1")];
    const second = [entry("c", "g1"), entry("d", "g1")];
    expect(groupByGame([...first, ...second], games).map((g) => g.entries.length)).toEqual([1, 3]);
  });

  it("has nothing to group in an empty log", () => {
    expect(groupByGame([], games)).toEqual([]);
  });
});

describe("months to jump to", () => {
  it("runs on into the next year", () => {
    expect(nextMonth("2025-12")).toBe("2026-01");
    expect(nextMonth("2025-03")).toBe("2025-04");
  });

  it("lists every month back to the character's first, newest first", () => {
    expect(monthsBack("2026-02", "2025-11")).toEqual(["2026-02", "2026-01", "2025-12", "2025-11"]);
    expect(monthsBack("2025-11", "2025-11")).toEqual(["2025-11"]);
  });
});

describe("a change's before and after", () => {
  it("says what it cost, or gave back", () => {
    expect(changeText({ name: "Dominate", before: "2", after: "3", xp: 6 })).toBe("Dominate 2 → 3 · 6 XP");
    expect(changeText({ name: "Brawl", before: "3", after: "2", xp: -4 })).toBe("Brawl 3 → 2 · 4 XP back");
    expect(changeText({ name: "XP", before: "6", after: "8", xp: null })).toBe("XP 6 → 8");
  });
});
