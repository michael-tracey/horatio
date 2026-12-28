import { describe, expect, it } from "vitest";
import { besideBook, bodyOf, changedNumbers, formOf, type NpcNumbers } from "./npcNumbers";

const numbers: NpcNumbers = {
  health: [{ name: "Health levels", now: 12, book: 8, own: 12 }],
  willpower: { now: 0, book: 0, own: null },
  resource_name: "Rage",
  resource_size: { now: 10, book: 10, own: null },
  resource_per_turn: { now: 0, book: 3, own: 0 },
  tracks: [{ id: "a1", name: "Armour", boxes: 3 }],
  heals: "1 normal a round",
  resists: "",
  members: { 2: "Rook" },
};

describe("an NPC's own numbers", () => {
  it("fills the form with what is set, and saves it back as it was", () => {
    const form = formOf(numbers);
    expect(form.health).toEqual({ "Health levels": "12" });
    expect(form.willpower).toBe("");
    expect(bodyOf(form)).toEqual({
      health: { "Health levels": 12 },
      willpower: null,
      resource_size: null,
      resource_per_turn: 0,
      tracks: [{ id: "a1", name: "Armour", boxes: 3 }],
      heals: "1 normal a round",
      resists: "",
      members: { 2: "Rook" },
    });
  });

  it("goes back to Horatio's number when a box is emptied", () => {
    const form = formOf(numbers);
    expect(bodyOf({ ...form, health: { "Health levels": " " }, members: { 2: " " } })).toMatchObject({ health: {}, members: {} });
  });

  it("shows Horatio's number beside one staff set", () => {
    expect(changedNumbers(numbers, "book")).toEqual(["Health 12 (8 by the book)", "Rage a turn 0 (3 by the book)"]);
    expect(besideBook(numbers.willpower)).toBe("");
    expect(besideBook({ now: 4, book: 4, own: 4 })).toBe("");
    expect(besideBook(undefined)).toBe("");
    expect(changedNumbers(undefined, "sheet")).toEqual([]);
  });
});
