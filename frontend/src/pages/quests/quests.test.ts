import { describe, expect, it } from "vitest";
import { emptyDraft, guidanceText, halfRule, halfRuleText, questsCrumbs, meetsNow, optionFrom, optionsFrom, questChoiceText, questType, refusedWhy, requestStatus, requirementsMetText, resultText, testedText, usedCounts } from "./quests";

describe("quest requirements", () => {
  it("builds a trait with a specialisation, and influence to expend", () => {
    expect(optionFrom({ ...emptyDraft("trait"), name: " Science ", specialization: "Biology" })).toEqual({
      kind: "trait",
      category: "skills",
      name: "Science",
      rating: 1,
      specialization: "Biology",
    });
    expect(optionFrom({ ...emptyDraft("influence"), level: "6", area: "High Society" })).toEqual({
      kind: "influence",
      type: "elite",
      level: 6,
      area: "High Society",
    });
  });

  it("says what is missing, and in which alternative", () => {
    expect(optionFrom(emptyDraft("trait"))).toBe("Name the trait.");
    expect(optionFrom({ ...emptyDraft("pool"), amount: "x" })).toBe("Give the amount as a number.");
    expect(optionsFrom([{ ...emptyDraft("trait"), name: "Medicine", rating: "3" }, emptyDraft("text")])).toBe("Alternative 2: Say what is needed.");
  });

  it("names who meets an alternative now", () => {
    const checks = [
      { name: "Agnes", meets: [true, false] },
      { name: "Bram", meets: [false, null] },
    ];
    expect(meetsNow(checks, 0)).toEqual(["Agnes"]);
    expect(meetsNow(checks, 1)).toEqual([]);
  });
});

describe("quest words", () => {
  it("writes a quest's type as the troupe does", () => {
    expect(questType({ category: "complex", difficulty: 2 })).toBe("Complex 2");
    expect(questType({ category: "simple", difficulty: 4, downtime_only: true })).toBe("Simple 4 · Downtime only");
  });

  it("offers a quest to a Quest action with where the party stands", () => {
    const quest = { name: "The Lost Journal", category: "complex", difficulty: 2, downtime_only: true, scenario: 1, scenario_count: 2 };
    expect(questChoiceText({ ...quest, role: "invited" })).toBe("The Lost Journal: Complex 2 · Downtime only · scenario 1 of 2 · choosing it joins the party");
    expect(questChoiceText({ ...quest, downtime_only: false, role: "leader", scenario: null })).toBe("The Lost Journal: Complex 2");
  });

  it("gives the book's numbers as a guide", () => {
    expect(guidanceText({ requirements: 4, scenarios: 2 })).toBe("The book gives this 4 requirements and 2 scenarios.");
    expect(guidanceText({ requirements: 1, scenarios: 1 })).toBe("The book gives this 1 requirement and 1 scenario.");
  });

  it("says where a request stands and how a scenario went", () => {
    expect(requestStatus("waiting")).toBe("Waiting");
    expect(requestStatus("working")).toBe("Being worked on");
    expect(resultText({ number: 2, result: "passed" })).toBe("Scenario 2: passed");
  });
});

describe("requirements met, at a glance", () => {
  it("counts the met ones, or says there are none yet", () => {
    expect(requirementsMetText([{ met: true }, { met: false }, { met: false }, { met: true }])).toBe("2 of 4 requirements met");
    expect(requirementsMetText([{ met: false }])).toBe("0 of 1 requirement met");
    expect(requirementsMetText([])).toBe("No requirements yet");
  });
});

describe("the trail to Quests (#1344)", () => {
  it("leads back to the troupe, then its Quests, from the list of quests, a quest or a new one", () => {
    expect(questsCrumbs("t1", "The Night Court")).toEqual([{ label: "The Night Court", to: "/troupes/t1" }, { label: "Quests", to: "/troupes/t1/quests" }]);
  });
});

describe("running a scenario", () => {
  it("passes when at least half the party succeed (p. 101)", () => {
    expect(halfRule(["win", "tie", "loss"])).toBe("passed");
    expect(halfRule(["tie", "loss"])).toBe("passed");
    expect(halfRule(["win", "loss", "loss"])).toBe("failed");
    expect(halfRuleText(["win", "tie", "loss"])).toBe("2 of 3 succeed: it passes");
    expect(testedText("Bram", "tie")).toBe("Bram tied");
  });

  it("holds back a consequence already suffered until every one has been", () => {
    const plain = (key: string) => ({ key, amount: 0, backgrounds: [], needs: null });
    const notoriety = plain("notoriety");
    const magnet = plain("trouble_magnet");
    const item = { key: "item", amount: 0, backgrounds: [], needs: "item" };
    const all = [notoriety, magnet, item];
    const none = { items: [], backgrounds: [] };
    const used = usedCounts(["notoriety", null]);
    expect(refusedWhy(notoriety, all, used, none)).toBe("suffered already");
    expect(refusedWhy(magnet, all, used, none)).toBeNull();
    // The item one counts only for a member with an item, so it never holds the others back.
    expect(refusedWhy(item, all, {}, none)).toBe("nothing to lose");
    expect(refusedWhy(notoriety, all, usedCounts(["notoriety", "trouble_magnet"]), none)).toBeNull();
  });
});
