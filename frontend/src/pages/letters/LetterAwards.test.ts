import { describe, expect, it } from "vitest";
import { awardsBody, awardsMissing, NO_AWARDS } from "./LetterAwards";

const dates = { fromInput: (v: string) => new Date(v) };

describe("letter awards", () => {
  it("sends a forgery as the character it's forged as, and how (#1495)", () => {
    const forged = { ...NO_AWARDS, forged: true, forgedAs: "cora", forgedHow: "A scribe." };
    expect(awardsBody(forged, dates)).toMatchObject({ forged_as: "cora", forged_how: "A scribe.", hidden: null });
    expect(awardsBody({ ...forged, forged: false }, dates)).toMatchObject({ forged_as: null, forged_how: "" });
  });

  it("asks who it's from and how it's forged, and that it's signed as them, before it's sent", () => {
    const forged = { ...NO_AWARDS, forged: true };
    expect(awardsMissing(NO_AWARDS)).toBeNull();
    expect(awardsMissing(forged)).toBe("Choose who it's from.");
    expect(awardsMissing({ ...forged, forgedAs: "cora" })).toBe("Say how it's forged.");
    const ready = { ...forged, forgedAs: "cora", forgedHow: "A scribe." };
    expect(awardsMissing(ready)).toBeNull();
    expect(awardsMissing(ready, "unsigned")).toMatch(/signed as the character it's from/);
  });

  it("still asks a hidden letter for its date and how it's hidden", () => {
    expect(awardsMissing({ ...NO_AWARDS, hidden: true, trigger: "date" })).toBe("Choose the date it goes out.");
    expect(awardsMissing({ ...NO_AWARDS, hidden: true })).toBe("Say how it's hidden.");
  });
});
