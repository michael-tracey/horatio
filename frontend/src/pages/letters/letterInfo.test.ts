// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LETTER_FIGURES, LETTER_INFO } from "./letterInfo";

// The troupe's letters settings as the API has them: every one is an option with its (i),
// or a number set with a choice.
const openapi = JSON.parse(readFileSync(new URL("../../../openapi.json", import.meta.url), "utf8"));
const settings = Object.keys(openapi.components.schemas.LetterSettingsOut.properties);

describe("the letters options' (i) (#1493)", () => {
  it("has a few words for every option of the troupe's letters settings, and for nothing else", () => {
    const figures: readonly string[] = LETTER_FIGURES;
    expect(Object.keys(LETTER_INFO).sort()).toEqual(settings.filter((key) => !figures.includes(key)).sort());
    expect(LETTER_FIGURES.every((key) => settings.includes(key))).toBe(true);
  });

  it("ends each with the option's default", () => {
    for (const [option, words] of Object.entries(LETTER_INFO)) expect(words, option).toMatch(/ by default\.$/);
  });
});
