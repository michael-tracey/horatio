import { describe, expect, it } from "vitest";
import { assigneeOf, byCharacter, byStep, filterFromParams, filterParams, keywordsOf, kindsOf, questionsOf, responsesCount, shows } from "./responsesList";

const item = (id: string, character: string, over: Partial<Parameters<typeof assigneeOf>[0]> = {}) => ({
  id,
  character_id: character.toLowerCase(),
  character_name: character,
  question: "Downtime action",
  status: "unassigned",
  assigned_to_user_id: null,
  assigned_to_any_narrator: false,
  keyword: "Narrative",
  step: 5,
  step_name: "Downtime actions",
  resolution: Number(id),
  ...over,
});

describe("responses list", () => {
  it("says who a response is with", () => {
    expect(assigneeOf(item("1", "Agnes"))).toBe("none");
    expect(assigneeOf(item("1", "Agnes", { assigned_to_any_narrator: true }))).toBe("any");
    expect(assigneeOf(item("1", "Agnes", { assigned_to_user_id: "u1", status: "assigned" }))).toBe("u1");
  });

  it("filters by status, assignee and question together", () => {
    const elite = item("1", "Agnes", { question: "Elite influence action", assigned_to_user_id: "u1", status: "assigned" });
    const any = { status: "all" as const, assignee: "", question: "", keyword: "" };
    expect(shows(elite, any)).toBe(true);
    expect(shows(elite, { ...any, status: "unassigned" })).toBe(false);
    expect(shows(elite, { ...any, assignee: "u1" })).toBe(true);
    expect(shows(elite, { ...any, assignee: "none" })).toBe(false);
    expect(shows(elite, { ...any, question: "Elite influence action" })).toBe(true);
    expect(shows(elite, { ...any, question: "Downtime action" })).toBe(false);
    expect(shows(elite, { ...any, keyword: "Narrative" })).toBe(true);
    expect(shows(elite, { ...any, keyword: "Feed" })).toBe(false);
  });

  it("filters by the kind the cycle's progress counts it under (#1431)", () => {
    const quest = item("1", "Agnes", { progress_kind: "quest" });
    const any = { status: "all" as const, assignee: "", question: "", keyword: "" };
    expect(shows(quest, { ...any, kind: "quest" })).toBe(true);
    expect(shows(quest, { ...any, kind: "general" })).toBe(false);
    expect(shows(quest, { ...any, kind: "" })).toBe(true);
    expect(kindsOf([quest, item("2", "Bram", { progress_kind: "general" }), item("3", "Corin", { progress_kind: "quest" })])).toEqual(["quest", "general"]);
  });

  it("reads its filter from the address and writes it back, leaving out what means any", () => {
    expect(filterFromParams(new URLSearchParams("status=unassigned&assignee=any&kind=general"))).toEqual({
      status: "unassigned",
      assignee: "any",
      question: "",
      keyword: "",
      kind: "general",
    });
    expect(filterFromParams(new URLSearchParams("status=nonsense")).status).toBe("all");
    expect(filterParams({ status: "assigned", assignee: "u1" }).toString()).toBe("status=assigned&assignee=u1");
    // A change keeps the rest of the filter, and "all" or empty clears its part.
    const now = new URLSearchParams("status=assigned&assignee=u1&cycle=c1");
    expect(filterParams({ status: "all" }, now).toString()).toBe("assignee=u1&cycle=c1");
    expect(filterParams({ assignee: "" }, now).toString()).toBe("status=assigned&cycle=c1");
  });

  it("lists keywords and steps in the resolution order", () => {
    const items = [
      item("3", "Agnes", { keyword: "Observe", step: 6, step_name: "Observes" }),
      item("1", "Bram", { keyword: "Cancel", step: 4, step_name: "Cancels" }),
      item("2", "Agnes", { keyword: "Feed" }),
    ];
    expect(keywordsOf(items)).toEqual(["Cancel", "Feed", "Observe"]);
    expect(byStep(items).map((g) => [g.step, g.items.map((i) => i.id)])).toEqual([
      [4, ["1"]],
      [5, ["2"]],
      [6, ["3"]],
    ]);
  });

  it("groups by character in the order given, and lists each question once", () => {
    const items = [item("1", "Agnes"), item("2", "Agnes", { question: "Nominations?" }), item("3", "Bram")];
    expect(byCharacter(items).map((g) => [g.name, g.items.map((i) => i.id)])).toEqual([
      ["Agnes", ["1", "2"]],
      ["Bram", ["3"]],
    ]);
    expect(questionsOf(items)).toEqual(["Downtime action", "Nominations?"]);
  });

  it("counts responses", () => {
    expect(responsesCount(1)).toBe("1 response");
    expect(responsesCount(3)).toBe("3 responses");
  });
});
