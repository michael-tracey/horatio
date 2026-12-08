import { describe, expect, it } from "vitest";
import type { InfluenceActionOut, InfluenceEntryOut, NpcInfluenceRowOut } from "../../api/types";
import { copyLast, downtimeText, ready, rowWarnings, savedText, shownRows, spendBody, spendFor, takesSpends, useText, type Spend } from "./npcInfluence";

const ELITE: InfluenceActionOut[] = [
  { key: "bureaucratic_errors", name: "Bureaucratic Errors", label: "3: Bureaucratic Errors", level: 3, conflict: false },
  { key: "smooth_over", name: "Smooth Over", label: "4: Smooth Over", level: 4, conflict: false },
  { key: "defend", name: "Defend", label: "Defend", level: null, conflict: true },
];
const ACTIONS = { elite: ELITE, underworld: [] };

function row(name: string, change: Partial<NpcInfluenceRowOut> = {}): NpcInfluenceRowOut {
  return {
    character_id: name.toLowerCase(),
    name,
    types: [
      { type: "elite", rating: 2, specializations: ["Finance"], actions: 2, logged: 0 },
      { type: "underworld", rating: 0, specializations: [], actions: 0, logged: 0 },
    ],
    assigned_to: [],
    downtime: null,
    entries: [],
    previous: [],
    ...change,
  };
}

function spend(characterId: string, action_key: string, change: Partial<Spend> = {}): Spend {
  return { ...spendFor(row("x")), character_id: characterId, action_key, ...change };
}

function entry(change: Partial<InfluenceEntryOut>): InfluenceEntryOut {
  return {
    id: "e1",
    short_id: "E1",
    type: "elite",
    happened_at: "2026-11-01T19:00:00Z",
    character_id: "lucien",
    name: "Lucien",
    current_name: null,
    left_troupe: false,
    specialization: "",
    action_key: "defend",
    action: "Defend",
    conflict: true,
    purpose: "",
    times: 1,
    blocks: 0,
    source: "npc",
    cycle_id: "c0",
    cycle_name: "October",
    play_event_id: null,
    reference: null,
    needs_details: false,
    logged_by_id: null,
    logged_by_name: null,
    logged_at: "2026-11-01T19:00:00Z",
    response_ids: [],
    blocked_by: [],
    ...change,
  };
}

describe("a cycle's NPC influence tab (#1363)", () => {
  it("starts a spend in the type the NPC has most of", () => {
    const sal = row("Sal", {
      types: [
        { type: "elite", rating: 0, specializations: [], actions: 0, logged: 0 },
        { type: "underworld", rating: 3, specializations: [], actions: 3, logged: 0 },
      ],
    });
    expect(spendFor(sal)).toMatchObject({ character_id: "sal", type: "underworld", action_key: "", times: 1 });
  });

  it("warns of an action above the NPC's rating, counting its own specialisation", () => {
    const lucien = row("Lucien");
    const spends = [spend("lucien", "bureaucratic_errors", { specialization: "Finance" }), spend("lucien", "smooth_over")];
    expect(rowWarnings(lucien, spends, ACTIONS, "November")).toEqual([
      "Lucien: 4: Smooth Over needs Elite 4, or 3 with one of its Elite specialisations; it has Elite 2.",
    ]);
  });

  it("warns when the spends take an NPC past its actions, counting what the log holds already", () => {
    const lucien = row("Lucien", {
      types: [
        { type: "elite", rating: 2, specializations: [], actions: 2, logged: 1 },
        { type: "underworld", rating: 0, specializations: [], actions: 0, logged: 0 },
      ],
    });
    expect(rowWarnings(lucien, [spend("lucien", "defend", { times: 2 }), spend("marcel", "defend")], ACTIONS, "November")).toEqual([
      "Lucien has 2 Elite actions in November, and this makes 3.",
    ]);
    expect(rowWarnings(lucien, [spend("lucien", "defend")], ACTIONS, "November")).toEqual([]);
  });

  it("leaves assigned NPCs to their assignees: they take no spends, and aren't copied", () => {
    const assigned = row("Lucien", { assigned_to: ["Nina"], downtime: "not_started", previous: [entry({})] });
    const free = row("Marcel", { previous: [entry({ id: "e2", action_key: "smooth_over", purpose: "Bail", times: 2 })] });
    expect(takesSpends(assigned)).toBe(false);
    expect(copyLast([assigned, free]).map((s) => [s.character_id, s.action_key, s.purpose, s.times])).toEqual([["marcel", "smooth_over", "Bail", 2]]);
  });

  it("sends a target only with a targeted action", () => {
    const boost = spend("lucien", "boost", { target: { who: "c:marcel", entry: "", type: "", activity: "" } });
    expect(spendBody(boost).target).toMatchObject({ character_id: "marcel" });
    expect(spendBody(spend("lucien", "smooth_over")).target).toBeNull();
  });

  it("is ready to save once it has an action", () => {
    expect(ready(spend("lucien", ""))).toBe(false);
    expect(ready(spend("lucien", "defend"))).toBe(true);
  });

  it("finds NPCs by name, and by the influence they hold", () => {
    const rows = [row("Lucien"), row("Gutter Sal", { types: [{ type: "underworld", rating: 2, specializations: [], actions: 2, logged: 0 }] })];
    expect(shownRows(rows, "sal", "").map((r) => r.name)).toEqual(["Gutter Sal"]);
    expect(shownRows(rows, "", "elite").map((r) => r.name)).toEqual(["Lucien"]);
  });

  it("says what each NPC has used, where an assigned one's downtime stands, and what was saved", () => {
    expect(useText({ type: "elite", rating: 3, specializations: [], actions: 3, logged: 1 })).toBe("Elite 3 · 1 of 3 actions used");
    expect(downtimeText("submitted")).toBe("Downtime submitted");
    expect(downtimeText("not_taking_part")).toBe("Not in this cycle");
    expect(downtimeText(null)).toBeNull();
    expect(savedText(["E1", "E2", "E3"], ["E4"])).toBe("Logged E1, E2 and E3; added to E4.");
    expect(savedText([], ["E4"])).toBe("Added to E4.");
  });
});
