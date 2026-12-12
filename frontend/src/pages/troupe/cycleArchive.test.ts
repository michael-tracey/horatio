import { describe, expect, it } from "vitest";
import { characterNote, includesUnanswered, leftOutLine, markdownHref, paragraphs, printPath, summaryLine } from "./cycleArchive";

describe("a cycle's archive (#1430)", () => {
  it("includes unanswered actions unless asked not to", () => {
    expect(markdownHref("c1", true)).toBe("/api/cycles/c1/archive/markdown");
    expect(markdownHref("c1", false)).toBe("/api/cycles/c1/archive/markdown?include_unanswered=false");
    expect(printPath("c1", true)).toBe("/print/cycles/c1");
    expect(printPath("c1", false)).toBe("/print/cycles/c1?include_unanswered=false");
    expect(includesUnanswered(new URLSearchParams(""))).toBe(true);
    expect(includesUnanswered(new URLSearchParams("include_unanswered=false"))).toBe(false);
  });

  it("sums the cycle up and says how many it left out", () => {
    expect(summaryLine({ participants: 12, actions: 40, written: 35, waiting: 5 })).toBe("12 participants · 40 actions · 35 written · 5 waiting");
    expect(summaryLine({ participants: 1, actions: 1, written: 0, waiting: 1 })).toBe("1 participant · 1 action · 0 written · 1 waiting");
    expect(leftOutLine(1)).toBe("1 unanswered action is left out of this export.");
    expect(leftOutLine(3)).toBe("3 unanswered actions are left out of this export.");
  });

  it("says when a character submitted nothing, or had actions left out", () => {
    expect(characterNote({ submitted: false, actions: [], left_out: 0 })).toBe("No downtime submitted.");
    expect(characterNote({ submitted: true, actions: [], left_out: 2 })).toBe("2 unanswered actions left out.");
    expect(characterNote({ submitted: true, actions: [{ question: "Q", label: "", answer: "", response: null }], left_out: 0 })).toBeNull();
  });

  it("keeps paragraphs, dropping blank ones", () => {
    expect(paragraphs("One\nline two\r\n\r\n  \n\nTwo 🦇\n\n")).toEqual(["One\nline two", "Two 🦇"]);
    expect(paragraphs("   ")).toEqual([]);
  });
});
