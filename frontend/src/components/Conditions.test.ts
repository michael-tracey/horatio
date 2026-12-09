import { describe, expect, it } from "vitest";
import type { ConditionPreset } from "../api/types";
import { fromPreset, pageText, sourceLine, toBody } from "./Conditions";

const VOID: ConditionPreset = {
  key: "fear_the_void_below",
  name: "Fear the Void Below",
  source: "Daimoinon: Fear the Void Below",
  effect: "A promise bound by the power.",
  page: "p. 127",
  ends: "clock",
  games: 2,
  months: 1,
  hidden: false,
  flaw: null,
};

const blank = { preset: "", name: "", effect: "", source: "", source_by: "Prince Vallois", page: "", flaw: "", hidden: false, ends: "staff" as const, games: "", months: "", ends_on: "" };

describe("a condition from the book", () => {
  it("fills in its name, page and clock, keeping who put it there", () => {
    const d = fromPreset(VOID, blank);
    expect(d).toMatchObject({ preset: "fear_the_void_below", name: "Fear the Void Below", page: "p. 127", ends: "clock", games: "2", months: "1", source_by: "Prince Vallois" });
  });

  it("sends only what its kind of end needs", () => {
    const clock = toBody(fromPreset(VOID, blank), { sceneId: "s1" });
    expect(clock).toMatchObject({ ends: "clock", games: 2, months: 1, ends_on: null, scene_id: "s1", response_id: null, preset: "fear_the_void_below", flaw: null });
    const day = toBody({ ...blank, name: "Marked", ends: "date", ends_on: "2027-01-08", games: "2" }, { responseId: "r1" });
    expect(day).toMatchObject({ ends: "date", ends_on: "2027-01-08", games: null, months: null, response_id: "r1", preset: null });
  });
});

describe("pages and sources", () => {
  it("reads a bare page number as a page", () => {
    expect(pageText("261")).toBe("p. 261");
    expect(pageText("Vol. 2, p. 284")).toBe("Vol. 2, p. 284");
  });

  it("joins the source, who put it there and the page", () => {
    expect(sourceLine({ source: "Dominate: Conditioning", source_by: "Prince Vallois", page: "pp. 135-136" })).toBe("Dominate: Conditioning · put there by Prince Vallois · pp. 135-136");
    expect(sourceLine({ source: "", page: "" })).toBe("");
  });
});
