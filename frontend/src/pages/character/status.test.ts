import { describe, expect, it } from "vitest";
import type { DerivedOut, EndingOut, PatronChoiceOut } from "../../api/types";
import { capText, datedBanText, derivedLines, endingText, findPatrons, heldText, jurisdictionText, outsiderText, patronLabel, sectDatesText, sourceText, suppressedText, takenText } from "./status";

const day = (d: string) => `day ${d}`;
const ending = (over: Partial<EndingOut>): EndingOut => ({
  text: "",
  not_before: null,
  games_left: 0,
  while_held: null,
  this_game: false,
  boonbreaker: false,
  ...over,
});

describe("what a status does while held (#1620)", () => {
  const lost = { name: "Notoriety", page: "264" };

  it("is nothing for fleeting status with Notoriety, and says why", () => {
    expect(heldText("Go armed to any gathering.", "Fleeting", lost)).toBe("Held: no bonus, with Notoriety (MET: VTM p. 264). Spending it still works.");
    expect(heldText("Go armed to any gathering.", "Fleeting", null)).toBe("Held: Go armed to any gathering.");
    // A view kept on the phone from before says nothing of it.
    expect(heldText("Go armed to any gathering.", "Fleeting", undefined)).toBe("Held: Go armed to any gathering.");
  });

  it("stands for abiding, innate and negative status, and where there was none to lose", () => {
    for (const type of ["Abiding", "Innate", "Negative"]) expect(heldText("A bonus.", type, lost)).toBe("Held: A bonus.");
    expect(heldText("None.", "Fleeting", lost)).toBe("Held: None.");
    expect(heldText("", "Fleeting", lost)).toBeNull();
  });
});

describe("a Boonbreaker's Disgraced (#717)", () => {
  it("lasts while the mark stands, as its text says", () => {
    expect(endingText(ending({ boonbreaker: true, text: "While a Boonbreaker (p. 397)." }), day)).toBe("While a Boonbreaker (p. 397).");
  });
});

describe("the fleeting cap", () => {
  it("says why it is not the usual, and nothing when it is", () => {
    expect(capText(["a lesser ban: 3", "Tainted Embrace: 1 less"])).toBe("Cap: a lesser ban: 3 · Tainted Embrace: 1 less");
    expect(capText([])).toBe("");
  });
  it("says how a character no sect has Accepted holds status", () => {
    expect(outsiderText({ outsider_sect: "Camarilla", outsider_through: "Emissary to the Camarilla" })).toBe(
      "Accepted by no sect. As Emissary to the Camarilla allows, it holds fleeting Camarilla status.",
    );
  });
});

describe("status taken away", () => {
  it("says what holding Bloodhunted takes", () => {
    expect(takenText("Agnes", "Bloodhunted")).toBe(
      "Agnes holds Bloodhunted: its titles, social age and merits give it no status while it does, and it holds no fleeting status.",
    );
  });
});

describe("endingText", () => {
  it("says the games and the day, whichever is later", () => {
    expect(endingText(ending({ games_left: 2, not_before: "2026-11-26" }), day)).toBe(
      "Ends after 2 more games, and not before day 2026-11-26",
    );
    expect(endingText(ending({ games_left: 1 }), day)).toBe("Ends after 1 more game");
  });

  it("says what a status lasting while another is held waits on", () => {
    expect(endingText(ending({ while_held: "Warned", games_left: 2 }), day)).toBe(
      "Lasts while Warned is held; then ends after 2 more games",
    );
  });

  it("ends with the game it was given at", () => {
    expect(endingText(ending({ this_game: true, games_left: 1 }), day)).toBe("Ends with the game it was given at");
  });
});

describe("suppressedText", () => {
  it("says why, and when the fleeting status comes back", () => {
    expect(
      suppressedText({ text: "for defying a Commander", reason: "Defied the Prince", ending: ending({ games_left: 2, not_before: "2026-11-26" }) }, day),
    ).toBe("Fleeting status suppressed for defying a Commander (Defied the Prince): back after 2 more games, and not before day 2026-11-26.");
    expect(suppressedText({ text: "while it holds Vulgar", reason: "", ending: ending({ this_game: true, games_left: 1 }) }, day)).toBe(
      "Fleeting status suppressed while it holds Vulgar: back when the game ends.",
    );
  });
});

const derived = (name: string, source: string, kind: DerivedOut["kind"] = "title", over: Partial<DerivedOut> = {}): DerivedOut => ({
  name,
  type: "Abiding",
  source,
  kind,
  troupe_id: kind === "title" ? "t1" : null,
  troupe_name: kind === "title" ? "Court" : null,
  condition: "",
  ...over,
});

describe("derived status", () => {
  it("says where each comes from", () => {
    expect(sourceText(derived("Noble", "Harpy"), "Court")).toBe("the title Harpy");
    expect(sourceText(derived("Noble", "Harpy"), "Elsewhere")).toBe("the title Harpy in Court");
    expect(sourceText(derived("Authority", "Seneschal", "title", { condition: "while the Prince is absent" }), "Court")).toBe(
      "the title Seneschal (while the Prince is absent)",
    );
    expect(sourceText(derived("Confirmed", "Elder", "social_age"), "Court")).toBe("the social age Elder");
    expect(sourceText(derived("Loyalist", "Loyalist", "faction"), "Court")).toBe("the Loyalist faction");
    expect(sourceText(derived("Architect", "Founder", "merit"), "Court")).toBe("Founder");
  });

  it("is a line per status, naming every source, abiding before innate", () => {
    const lines = derivedLines(
      [
        derived("Architect", "Founder", "merit", { type: "Innate" }),
        derived("Authority", "Prince"),
        derived("Confirmed", "Prince"),
        derived("Confirmed", "Elder", "social_age"),
      ],
      "Court",
    );
    expect(lines).toEqual([
      { name: "Authority", type: "Abiding", sources: ["the title Prince"] },
      { name: "Confirmed", type: "Abiding", sources: ["the title Prince", "the social age Elder"] },
      { name: "Architect", type: "Innate", sources: ["Founder"] },
    ]);
  });
});

const patron = (name: string, title = ""): PatronChoiceOut => ({ id: name, name, kind: "pc", title });

describe("patrons", () => {
  it("shows the title held", () => {
    expect(patronLabel(patron("Elena Varga", "Prince"))).toBe("Elena Varga (Prince)");
    expect(patronLabel(patron("Tomas Reyes"))).toBe("Tomas Reyes");
  });

  it("finds by name or title, names starting with it first", () => {
    const all = [patron("Ava Prince"), patron("Elena Varga", "Prince"), patron("Tomas Reyes")];
    expect(findPatrons(all, "prince").map((p) => p.name)).toEqual(["Ava Prince", "Elena Varga"]);
    expect(findPatrons(all, "tom").map((p) => p.name)).toEqual(["Tomas Reyes"]);
    expect(findPatrons(all, "")).toHaveLength(3);
  });
});

describe("jurisdictionText (#1381)", () => {
  const j = { troupe_name: "Lords of the Night", last_check_in: "2026-10-01", within: false };
  it("warns of a character not checked in for 30 days, never refusing", () => {
    expect(jurisdictionText("Agnes", j, day)).toBe(
      "Agnes last checked in at Lords of the Night on day 2026-10-01. Status is used only on characters in the user's jurisdiction in the last 30 days (MET: VTM p. 314): be sure Agnes was.",
    );
    expect(jurisdictionText("Agnes", { ...j, last_check_in: null }, day)).toMatch(/^Agnes has never checked in at Lords of the Night\./);
  });
  it("says nothing within the 30 days, or with no record", () => {
    expect(jurisdictionText("Agnes", { ...j, within: true }, day)).toBeNull();
    expect(jurisdictionText("Agnes", null, day)).toBeNull();
  });
});

describe("sectDatesText and datedBanText (#1381)", () => {
  it("puts the dates in a line", () => {
    expect(sectDatesText({ joined_on: "2026-03-03", former_sect: "Sabbat", left_on: "2026-02-01" }, day)).toBe("Joined day 2026-03-03 · before that Sabbat, left day 2026-02-01");
    expect(sectDatesText({ joined_on: null, former_sect: null, left_on: null }, day)).toBeNull();
  });
  it("says when a ban lapses", () => {
    expect(datedBanText("Agnes", { by_sheet: true, lapses_on: "2027-03-03" }, day)).toBe("It applies by Agnes's sect dates, until day 2027-03-03: then it lapses by itself.");
    expect(datedBanText("Agnes", { by_sheet: false, lapses_on: null }, day)).toBe("It does not apply: Agnes's sect dates say so.");
  });
});
