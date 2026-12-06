import { describe, expect, it } from "vitest";
import { characterCrumbs, characterPageCrumbs, homeOf, trailViewer, type TrailViewer } from "./characterTrail";

const npc = { id: "n1", name: "Ottaviano", kind: "npc", player_id: "st1", home_troupe_id: "t1", owner_troupe_id: "t1", assigned_to_you: false };
const pc = { id: "c1", name: "Hollis", kind: "pc", player_id: "p1", home_troupe_id: "t1", owner_troupe_id: null, assigned_to_you: false };
const staff: TrailViewer = { mine: false, running: true, assigned: false };
const owner: TrailViewer = { mine: true, running: false, assigned: false };
const visitor: TrailViewer = { mine: false, running: false, assigned: false };
const assignee: TrailViewer = { mine: false, running: false, assigned: true };
const trail = (crumbs: { label: string; to: string }[] | null) => crumbs?.map((c) => [c.label, c.to]) ?? null;

describe("characterCrumbs: where it lives, not the way the person came (#1345)", () => {
  it("leads the troupe's staff to an NPC through the Roster's NPCs", () => {
    expect(trail(characterCrumbs(npc, staff, "The Night Court"))).toEqual([
      ["The Night Court", "/troupes/t1"],
      ["Roster", "/troupes/t1/roster"],
      ["NPCs", "/troupes/t1/roster/npcs"],
    ]);
  });

  it("leads its home troupe's staff to a player character through the Roster's Characters", () => {
    expect(trail(characterCrumbs(pc, staff, "The Night Court"))).toEqual([
      ["The Night Court", "/troupes/t1"],
      ["Roster", "/troupes/t1/roster"],
      ["Characters", "/troupes/t1/roster/characters"],
    ]);
  });

  it("gives its own player none, even one who is also its troupe's staff: they keep their way back", () => {
    expect(characterCrumbs(pc, owner, "The Night Court")).toBeNull();
    expect(characterCrumbs(pc, { ...owner, running: true }, "The Night Court")).toBeNull();
  });

  it("gives a visiting troupe's staff none, the Roster above it not being theirs to open", () => {
    expect(characterCrumbs(pc, visitor, "The Night Court")).toBeNull();
  });

  it("leads someone assigned an NPC to it through the Roster's NPCs, which shows them theirs (#1341)", () => {
    expect(trail(characterCrumbs(npc, assignee, "The Night Court"))?.at(-1)).toEqual(["NPCs", "/troupes/t1/roster/npcs"]);
    // Only an NPC is ever assigned.
    expect(characterCrumbs(pc, assignee, "The Night Court")).toBeNull();
  });

  it("gives none to a character with no home troupe yet, whoever looks", () => {
    const asking = { ...pc, home_troupe_id: null };
    expect(characterCrumbs(asking, staff, "The Night Court")).toBeNull();
  });

  it("names the troupe plainly until its name has loaded", () => {
    expect(characterCrumbs(npc, staff, undefined)?.[0]).toEqual({ label: "Troupe", to: "/troupes/t1" });
  });
});

describe("characterPageCrumbs", () => {
  it("leads from a character's own sub-page through its page's trail, then the character", () => {
    expect(trail(characterPageCrumbs(npc, staff, "The Night Court"))).toEqual([
      ["The Night Court", "/troupes/t1"],
      ["Roster", "/troupes/t1/roster"],
      ["NPCs", "/troupes/t1/roster/npcs"],
      ["Ottaviano", "/characters/n1"],
    ]);
  });

  it("is none where the page has none, so the sub-page keeps its own way back", () => {
    expect(characterPageCrumbs(pc, owner, "The Night Court")).toBeNull();
    expect(characterPageCrumbs(pc, visitor, "The Night Court")).toBeNull();
  });
});

describe("trailViewer", () => {
  it("is its player's own only for a PC: an NPC's player_id is the storyteller who made it", () => {
    expect(trailViewer(pc, "p1", undefined, false).mine).toBe(true);
    expect(trailViewer(npc, "st1", { my_role: "storyteller" }, false)).toEqual({ mine: false, running: true, assigned: false });
  });

  it("knows an NPC assigned to them from its record, a narrator in its troupe (#1341)", () => {
    expect(trailViewer({ ...npc, assigned_to_you: true }, "n9", { my_role: "narrator" }, false)).toEqual({ mine: false, running: false, assigned: true });
  });

  it("opens the Roster for the troupe's running staff and the custodian, not its narrators or anyone else", () => {
    expect(trailViewer(pc, "x", { my_role: "lead_storyteller" }, false).running).toBe(true);
    expect(trailViewer(pc, "x", { my_role: "assistant_storyteller" }, false).running).toBe(true);
    expect(trailViewer(pc, "x", { my_role: "narrator" }, false).running).toBe(false);
    expect(trailViewer(pc, "x", { my_role: null }, false).running).toBe(false);
    expect(trailViewer(pc, "x", { my_role: null }, true).running).toBe(true);
    // A troupe it can't open at all (archived, to someone without custodian access).
    expect(trailViewer(pc, "x", undefined, false).running).toBe(false);
  });
});

describe("homeOf", () => {
  it("is a PC's home troupe, or the troupe that keeps an NPC", () => {
    expect(homeOf(pc)).toBe("t1");
    expect(homeOf({ home_troupe_id: null, owner_troupe_id: "t2" })).toBe("t2");
    expect(homeOf({ home_troupe_id: null, owner_troupe_id: null })).toBeNull();
  });
});
