// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { keepNotepad } from "../pages/play/notepad";
import { keepTaps } from "./keep";
import { unsentHere } from "./unsent";

const ROSA = "0193f1c2-7a6b-7c3d-8e9f-0a1b2c3d4e5f";
const BRAM = "0193f1c2-7a6b-7c3d-8e9f-0a1b2c3d4e60";
const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const taps = (n: number) => localStorage.setItem(`horatio.play.${ROSA}`, JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: String(i) }))));
const writes = (character: string, name: string, text = "Owes Mara", who = ME) => keepNotepad(character, who, { text, name });

afterEach(() => localStorage.clear());

describe("what signing out would lose (#1770)", () => {
  it("is nothing, with nothing waiting", () => {
    expect(unsentHere(ME)).toBeNull();
  });

  it("is the taps", () => {
    taps(1);
    expect(unsentHere(ME)).toBe("1 tap hasn't been sent");
    taps(3);
    expect(unsentHere(ME)).toBe("3 taps haven't been sent");
  });

  it("is what was written in a notepad, by its character's name, or how many there are", () => {
    writes(ROSA, "Rosa");
    expect(unsentHere(ME)).toBe("what you wrote in Rosa's notepad hasn't been saved");
    writes(BRAM, "Bram");
    expect(unsentHere(ME)).toBe("what you wrote in 2 notepads hasn't been saved");
  });

  it("is both", () => {
    taps(2);
    writes(ROSA, "Rosa");
    expect(unsentHere(ME)).toBe("2 taps haven't been sent and what you wrote in Rosa's notepad hasn't been saved");
  });

  it("is a notepad kept before it was known whose it was, which signing out clears", () => {
    localStorage.setItem(`horatio.play.notepad.${ROSA}`, "Owes Mara");
    expect(unsentHere(ME)).toBe("what you wrote in a notepad hasn't been saved");
  });

  it("is never someone else's taps (#1782)", () => {
    keepTaps(ROSA, OTHER, [{ id: "theirs" }]);
    expect(unsentHere(ME)).toBeNull();
    taps(1);
    expect(unsentHere(ME)).toBe("1 tap hasn't been sent");
  });

  it("is never an emptied notepad, or someone else's", () => {
    writes(ROSA, "Rosa", " \n");
    writes(BRAM, "Bram", "Theirs", OTHER);
    expect(unsentHere(ME)).toBeNull();
  });
});
