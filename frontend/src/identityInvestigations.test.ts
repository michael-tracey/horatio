import { describe, expect, it } from "vitest";
import type { InvestigationOut } from "./api/types";
import { identityChoiceText, investigationText, testText } from "./identityInvestigations";

const base: InvestigationOut = {
  target_id: "t",
  target_name: "Basil",
  identity: "Mr Smith",
  identity_name: "Mr Smith",
  actions: 1,
  dots: 2,
  spent: 1,
  enough: false,
  pools: null,
  test: null,
  broken: null,
  page: "88",
};

describe("investigating an identity (#1376)", () => {
  it("says how far the tally has got against the identity's dots", () => {
    expect(investigationText(base)).toBe("Basil's Mr Smith (2 dots): this counts for 1 action; 1 of 2 spent so far.");
    expect(investigationText({ ...base, actions: 2, spent: 3 })).toBe("Basil's Mr Smith (2 dots): this counts for 2 actions; 3 of 2 spent so far.");
  });

  it("says nothing of a tally once a test used it up", () => {
    const test = {
      id: "x",
      result: "holds",
      actions: 2,
      investigator_name: "Agnes",
      cycle_name: "October 2026",
      here: true,
    };
    expect(investigationText({ ...base, test })).toBe("Basil's Mr Smith (2 dots): this counted for 1 action.");
    expect(testText(test)).toBe("Tested in October 2026: the cover held after 2 actions.");
    expect(testText({ ...test, result: "broken", actions: 1, cycle_name: null })).toBe("Tested: the cover was broken after 1 action.");
  });

  it("names no identity, and one gone from the sheet", () => {
    expect(
      investigationText({
        ...base,
        identity: null,
        identity_name: "no identity",
        dots: null,
        spent: 3,
      }),
    ).toBe("Basil, with no identity to find: this counts for 1 action; 3 actions spent so far.");
    expect(investigationText({ ...base, dots: null })).toBe("Basil's Mr Smith, no longer on the sheet: this counts for 1 action.");
  });

  it("offers each identity with its dots", () => {
    expect(identityChoiceText({ name: "Mr Smith", dots: 2 })).toBe("Mr Smith (2 dots)");
    expect(identityChoiceText({ name: "", dots: 1 })).toBe("Alternate Identity (1 dot)");
  });
});
