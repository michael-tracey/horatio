import { describe, expect, it } from "vitest";
import { besideBook, bodyOf, changedNumbers, formOf, takeIn, type NpcNumbers } from "./npcNumbers";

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

  it("keeps what was typed since the save when the numbers are read again, and takes in the rest (#1704)", () => {
    const sent = { ...formOf(numbers), willpower: "4 ", tracks: [...formOf(numbers).tracks, { id: "new-1", name: "Hide ", boxes: "2" }] };
    const typed = {
      ...sent,
      resists: "ignores 2 damage",
      members: { 2: "Rook", 3: "Wren" },
      tracks: [...sent.tracks.slice(0, 1), { ...sent.tracks[1]!, boxes: "4" }, { id: "new-2", name: "Ward", boxes: "1" }],
    };
    const now = formOf({
      ...numbers,
      willpower: { now: 4, book: 0, own: 4 },
      heals: "2 normal a round",
      tracks: [...numbers.tracks, { id: "b2", name: "Hide", boxes: 2 }],
    });
    expect(takeIn(sent, sent, now)).toEqual(now);
    const form = takeIn(typed, sent, now);
    expect(form).toEqual({
      ...now,
      resists: "ignores 2 damage",
      members: { 2: "Rook", 3: "Wren" },
      tracks: [now.tracks[0], { id: "b2", name: "Hide ", boxes: "4" }, { id: "new-2", name: "Ward", boxes: "1" }],
    });
    // The server gives a new track its id.
    expect(bodyOf(form).tracks!.map((t) => t.id)).toEqual(["a1", "b2", ""]);
  });

  it("takes in a name taken off meanwhile, and one emptied here stays empty", () => {
    const was = { ...formOf(numbers), members: { 2: "Rook", 3: "Wren" } };
    const now = { ...formOf(numbers), members: { 3: "Wren" } };
    expect(takeIn(was, was, now).members).toEqual({ 3: "Wren" });
    expect(takeIn({ ...was, members: { 2: "Rook", 3: "" } }, was, now).members).toEqual({ 3: "" });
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
