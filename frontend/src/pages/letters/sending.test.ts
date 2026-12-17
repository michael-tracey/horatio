import { describe, expect, it } from "vitest";
import { ciphertext, durationOf, endingFor, plainLines, sendingFor, shellQuoted } from "./sending";
import { firstLetter, sealFor } from "./signet";

describe("the animation as a letter is sent (#1475)", () => {
  it("is the envelope below Computer 3, the terminal from 3, fancier to 5, and none with less motion", () => {
    expect(sendingFor(0, false)).toEqual({ kind: "envelope" });
    expect(sendingFor(2, false)).toEqual({ kind: "envelope" });
    expect(sendingFor(3, false)).toEqual({ kind: "terminal", level: 3 });
    expect(sendingFor(4, false)).toEqual({ kind: "terminal", level: 4 });
    expect(sendingFor(5, false)).toEqual({ kind: "terminal", level: 5 });
    expect(sendingFor(7, false)).toEqual({ kind: "terminal", level: 5 });
    expect(sendingFor(2, true)).toEqual({ kind: "none" });
    expect(sendingFor(5, true)).toEqual({ kind: "none" });
  });

  it("lasts two to three and a half seconds", () => {
    expect(durationOf({ kind: "none" })).toBe(0);
    expect(durationOf({ kind: "envelope" })).toBe(2600);
    expect(durationOf({ kind: "terminal", level: 3 })).toBe(2600);
    expect(durationOf({ kind: "terminal", level: 4 })).toBe(3000);
    expect(durationOf({ kind: "terminal", level: 5 })).toBe(3500);
  });

  it("ends flying off where the letter goes by itself, in the sack where it waits, and with a courier where one carries it", () => {
    expect(endingFor({ state: "delivered" }, "at_once")).toBe("fly");
    expect(endingFor({ state: "queued" }, "delay")).toBe("fly");
    expect(endingFor({ state: "queued" }, "before_due")).toBe("sack");
    expect(endingFor({ state: "queued" }, "by_hand")).toBe("sack");
    expect(endingFor({ state: "waiting" }, "at_once")).toBe("sack");
    expect(endingFor({ state: "queued" }, "delay", "Maria")).toBe("courier");
  });

  it("types the letter's opening lines without their formatting", () => {
    expect(plainLines("# Dear Marcus\n\n**Meet** me at the [docks](https://x).\n> quoted\n- one\n- two\n- three\n- four")).toEqual([
      "Dear Marcus",
      "Meet me at the docks.",
      "quoted",
      "one",
      "two",
      "…",
    ]);
    expect(plainLines("x".repeat(60), 5, 10)).toEqual(["xxxxxxxxx…"]);
  });

  it("quotes names for the send command", () => {
    expect(shellQuoted("Marcus")).toBe("Marcus");
    expect(shellQuoted("Marcus Vale")).toBe('"Marcus Vale"');
    expect(shellQuoted('The "Prince"')).toBe('"The \\"Prince\\""');
  });

  it("scrambles ciphertext of the length asked", () => {
    expect(ciphertext(12, () => 0)).toBe("AAAAAAAAAAAA");
    expect(ciphertext(30)).toHaveLength(30);
  });
});

describe("the seal a letter goes out under", () => {
  const signet = { initial: "A", style: "gothic" as const, wax: "navy" as const };

  it("is the character's signet", () => {
    expect(sealFor(signet)).toEqual({ initial: "A", style: "gothic", wax: "navy" });
  });

  it("is never the real signet under an alias or unsigned (#1474)", () => {
    expect(sealFor(signet, { alias: "the Raven" })).toEqual({ initial: "T", style: "decorative", wax: "red" });
    expect(sealFor(signet, { unsigned: true })).toEqual({ initial: null, style: "decorative", wax: "red" });
  });

  it("takes a name's first letter", () => {
    expect(firstLetter("“Doc” Holloway")).toBe("D");
    expect(firstLetter("élodie")).toBe("É");
    expect(firstLetter("1999")).toBeNull();
  });
});
