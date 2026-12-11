import { describe, expect, it } from "vitest";
import type { EquipmentItemOut } from "../api/types";
import { datesFor } from "../dates";
import { cardGrid, cardItems, cardOf, firstTicked, printedOn } from "./itemCards";

const dates = datesFor({ time_zone: "UTC", date_format: "day_month", clock: "12" });
const NOW = new Date("2026-12-09T12:00:00Z");

function item(more: Partial<EquipmentItemOut>): EquipmentItemOut {
  return {
    id: "1",
    character_id: "agnes",
    character_name: "Agnes",
    character_kind: "pc",
    player_name: "player",
    name: "Silver Dagger",
    kind: "melee",
    kind_name: "Melee weapon",
    grade: "standard",
    special: false,
    special_troupe_name: null,
    qualities: [],
    crafted: false,
    archaic: false,
    effects: [],
    description: "",
    staff_note: null,
    facts: { hands: null, damage: null, shots: null, range: null, aggravated_against: [] },
    modifiers: [],
    attacks: [],
    status: "held",
    troupe_id: "t",
    troupe_name: "Lords of the Night",
    given_by_name: "storyteller",
    given_at: "2026-11-01T12:00:00Z",
    from_sheet: false,
    can_change: false,
    discarded: null,
    expiry: null,
    uses_unit: "",
    blood_of_name: "",
    ...more,
  };
}

const DAGGER = item({
  grade: "special",
  qualities: [
    { name: "Concealable", detail: "", effect: "Can't be seen when hidden", play: "Hidden until searched", page: "517" },
    { name: "Silver", detail: "", effect: "Silver-edged", play: "Aggravated damage to werewolves", page: "517" },
  ],
  facts: { hands: 1, damage: 1, shots: null, range: "2 steps", aggravated_against: ["werewolves"] },
  effects: [{ name: "Blessed", effect: "+1 against the Sabbat" }],
  description: " Her sire's. ",
  staff_note: "Cursed",
});

describe("an item's card", () => {
  it("gives its statistics and qualities as the Play View does, whose it is, and no staff note", () => {
    expect(cardOf(DAGGER, "Lords of the Night", dates, NOW)).toEqual({
      id: "1",
      name: "Silver Dagger",
      kind: "Special melee weapon",
      facts: "1 hand · 1 damage · range 2 steps",
      qualities: ["Concealable: Hidden until searched", "Silver: Aggravated damage to werewolves"],
      effects: ["Blessed: +1 against the Sabbat"],
      description: "Her sire's.",
      bloodOf: "",
      uses: null,
      holder: "Agnes",
      troupe: "Lords of the Night",
      expiry: null,
      expiryNote: "",
    });
    expect(JSON.stringify(cardOf(DAGGER, null, dates, NOW))).not.toContain("Cursed");
  });

  it("says when it expires, and what happens then", () => {
    const blessing = item({
      name: "Blessing",
      kind: "miscellaneous",
      kind_name: "Miscellaneous gear",
      expiry: { kind: "games", on: null, games_left: 2, cycle_name: null, cycle_closes_at: null, note: "The blessing fades." },
    });
    const card = cardOf(blessing, null, dates, NOW);
    expect([card.expiry, card.expiryNote]).toEqual(["Expires after 2 more games", "The blessing fades."]);
  });

  it("gives its uses left as of the day it's printed, in its unit, or Used up (#1404)", () => {
    const vial = (uses_left: number, uses_unit: string) => cardOf(item({ name: "Vial", kind: "miscellaneous", uses_left, uses_unit }), null, dates, NOW).uses;
    expect(vial(3, "dose")).toBe("3 doses left on 9 Dec 2026");
    expect(vial(1, "use")).toBe("1 use left on 9 Dec 2026");
    expect(vial(0, "dose")).toBe("Used up");
  });

  it("names whose blood a Blood of item is (#1404)", () => {
    const blood = cardOf(item({ name: "Blood of Bram", blood_of_name: "Bram", uses_left: 2, uses_unit: "point" }), null, dates, NOW);
    expect([blood.bloodOf, blood.uses]).toEqual(["Blood of Bram", "2 points left on 9 Dec 2026"]);
  });
});

describe("the cards to print", () => {
  it("are the items held, each holder's weapons first, then armour, then the rest", () => {
    const items = [
      item({ id: "car", name: "Sports Car", kind: "miscellaneous" }),
      item({ id: "vest", name: "Flak Vest", kind: "protective" }),
      item({ id: "gone", name: "Old Knife", status: "discarded" }),
      item({ id: "stake", name: "Stake", character_id: "bram", character_name: "Bram" }),
      item({ id: "dagger", name: "Silver Dagger" }),
    ];
    expect(cardItems(items).map((i) => i.id)).toEqual(["dagger", "vest", "car", "stake"]);
  });

  it("leave out a used-up item at first, unless it's asked for on its own (#1404)", () => {
    const items = [item({ id: "dagger" }), item({ id: "empty", name: "Empty Vial", uses_left: 0, uses_unit: "dose" }), item({ id: "vial", uses_left: 2 })];
    expect(firstTicked(items)).toEqual(["dagger", "vial"]);
    expect(firstTicked(items, ["empty"])).toEqual(["empty"]);
  });

  it("go three index cards or eight playing cards to a US Letter page", () => {
    expect(cardGrid("index", "letter")).toEqual({ columns: 1, rows: 3, perPage: 3 });
    expect(cardGrid("small", "letter")).toEqual({ columns: 2, rows: 4, perPage: 8 });
  });

  it("are dated the day they're printed", () => {
    expect(printedOn(dates, NOW)).toBe("9 Dec 2026");
  });
});
