import { describe, expect, it } from "vitest";
import type { AssigneeOut } from "../../api/types";
import { asRoleName, assigneesIn, filterAssigned, playerWarning } from "./npcAssignments";
import { ASSIGNED_SHOWS, seesRoster } from "./roster";

const nadia: AssigneeOut = { id: "a1", user_id: "u1", handle: "nadia", display_name: "Nadia", as_role: "narrator" };
const paul: AssigneeOut = { id: "a2", user_id: "u2", handle: "paul", display_name: "Paul", as_role: "player" };
const abel: AssigneeOut = { id: "a3", user_id: "u3", handle: "abel", display_name: "Abel", as_role: "player" };

const rows = [
  { kind: "npc", assigned_to: [nadia], name: "Lucien" },
  { kind: "npc", assigned_to: [paul, nadia], name: "Marcel" },
  { kind: "npc", assigned_to: [], name: "Odile" },
  { kind: "pc", assigned_to: [], name: "Agnes" },
];

describe("NPCs assigned to narrators and players (#1341)", () => {
  it("keeps every NPC with no filter, those assigned to anyone, or to one person", () => {
    expect(filterAssigned(rows, "").map((r) => r.name)).toEqual(["Lucien", "Marcel", "Odile", "Agnes"]);
    expect(filterAssigned(rows, "any").map((r) => r.name)).toEqual(["Lucien", "Marcel"]);
    expect(filterAssigned(rows, "u2").map((r) => r.name)).toEqual(["Marcel"]);
    expect(filterAssigned(rows, "nobody")).toEqual([]);
  });

  it("offers everyone they're assigned to once, narrators first, then by name", () => {
    expect(assigneesIn([...rows, { kind: "npc", assigned_to: [abel], name: "Zoe" }]).map((a) => a.handle)).toEqual(["nadia", "abel", "paul"]);
  });

  it("tells narrators from players", () => {
    expect([asRoleName("narrator"), asRoleName("player")]).toEqual(["Narrator", "Player"]);
  });

  it("warns before an NPC goes to a player", () => {
    expect(playerWarning("paul")).toBe("@paul is a player, not a narrator. They'll see this NPC's sheet and can play it, which could give their own character an edge.");
  });

  it("shows the Roster to running staff, and to someone with NPCs assigned to them, on its NPCs alone", () => {
    expect(seesRoster(true, 0)).toBe(true);
    expect(seesRoster(false, 2)).toBe(true);
    expect(seesRoster(false, 0)).toBe(false);
    expect(seesRoster(false, undefined)).toBe(false);
    expect(ASSIGNED_SHOWS).toEqual(["npcs"]);
  });
});
