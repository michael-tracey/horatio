import { describe, expect, it } from "vitest";
import type { UpkeepOut } from "../../api/types";
import { pending, upkeepSpent, upkeepStanding, withChoice } from "./upkeep";

const line = (more: Partial<UpkeepOut> = {}): UpkeepOut => ({
  flaw: "Tzimisce: Humble Gardener",
  name: "Humble Gardener",
  page: "Vol. 2, p. 278",
  action_kind: "general",
  actions: 1,
  delegable: false,
  unpaid_text: "Starts the next game with 1 Beast trait",
  paid: "no",
  delegate: "",
  waived: false,
  ...more,
});
const components = (more: Partial<UpkeepOut> = {}) => line({ flaw: "Tremere: Spell Components", name: "Spell Components", delegable: true, ...more });

describe("flaw upkeep (#1375)", () => {
  it("spends the actions of upkeep the character pays itself", () => {
    expect(upkeepSpent([line({ paid: "self" }), components()], "general")).toBe(1);
    expect(upkeepSpent([line({ paid: "self" }), components({ paid: "self" })], "general")).toBe(2);
    expect(upkeepSpent([components({ paid: "delegated", delegate: "Agnes" })], "general")).toBe(0);
    expect(upkeepSpent([line({ paid: "self" })], "influence_elite")).toBe(0);
  });

  it("sends every line with the one changed, and shows it while it saves", () => {
    const lines = [line(), components({ paid: "delegated", delegate: "Agnes" })];
    const sent = withChoice(lines, { flaw: "Tzimisce: Humble Gardener", paid: "self", delegate: "" });
    expect(sent).toEqual([
      { flaw: "Tzimisce: Humble Gardener", paid: "self", delegate: "" },
      { flaw: "Tremere: Spell Components", paid: "delegated", delegate: "Agnes" },
    ]);
    expect(pending(lines, sent).map((u) => u.paid)).toEqual(["self", "delegated"]);
    expect(pending(lines, undefined)[0]!.paid).toBe("no");
  });

  it("says how each stands for staff", () => {
    expect(upkeepStanding(line({ paid: "self" }))).toBe("paid (1 general action)");
    expect(upkeepStanding(components({ paid: "delegated", delegate: "Agnes" }))).toBe("done for them by Agnes");
    expect(upkeepStanding(line())).toBe("not paid: starts the next game with 1 Beast trait");
    expect(upkeepStanding(line({ waived: true }))).toBe("waived this cycle");
  });
});
