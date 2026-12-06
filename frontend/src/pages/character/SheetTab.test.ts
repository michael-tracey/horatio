import { describe, expect, it } from "vitest";
import type { CatalogueOut, SheetTraitOut } from "../../api/types";
import { canRaise, groupTraits, limitText, swapOptions } from "./SheetTab";

const trait = (category: string, category_name: string, group: string, name: string): SheetTraitOut => ({
  id: name,
  category,
  category_name,
  group,
  name,
  detail: "",
  rating: 1,
  free_rating: 0,
  min_rating: 0,
  pending_from: null,
  granted_rating: 0,
  granted_by: [],
  free_choices: [],
  note: "",
});

describe("groupTraits", () => {
  it("groups by sheet group, in the rule set's category order", () => {
    const catalogue = {
      categories: [
        { key: "clan", name: "Clan", group: "Identity", rated: false, max_rating: null },
        { key: "skills", name: "Skills", group: "Skills", rated: true, max_rating: 10 },
      ],
    } as CatalogueOut;

    const groups = groupTraits(
      [trait("skills", "Skills", "Skills", "Brawl"), trait("clan", "Clan", "Identity", "Brujah")],
      catalogue,
    );

    expect([...groups.keys()]).toEqual(["Identity", "Skills"]);
    expect(groups.get("Skills")?.get("Skills")?.map((t) => t.name)).toEqual(["Brawl"]);
  });
});

describe("swapOptions", () => {
  const catalogue = {
    categories: [
      { key: "focus_physicals", name: "Physical Focus", group: "Attributes", rated: true, max_rating: null, change_cost: 10 },
      { key: "skills", name: "Skills", group: "Skills", rated: true, max_rating: 10, change_cost: null },
    ],
    traits: [
      { category: "focus_physicals", name: "Strength" },
      { category: "focus_physicals", name: "Dexterity" },
      { category: "focus_physicals", name: "Stamina" },
      { category: "skills", name: "Brawl" },
    ],
  } as unknown as CatalogueOut;

  it("offers the other focuses, at the category's cost", () => {
    const strength = trait("focus_physicals", "Physical Focus", "Attributes", "Strength");
    expect(swapOptions(strength, [strength], catalogue)).toEqual({ cost: 10, others: ["Dexterity", "Stamina"] });
  });

  it("offers nothing for a focus a merit gives", () => {
    const strength = { ...trait("focus_physicals", "Physical Focus", "Attributes", "Strength"), granted_rating: 1, granted_by: ["Dust in the Wind"] };
    expect(swapOptions(strength, [strength], catalogue)).toBeNull();
  });

  it("offers nothing for categories that cannot be swapped", () => {
    const brawl = trait("skills", "Skills", "Skills", "Brawl");
    expect(swapOptions(brawl, [brawl], catalogue)).toBeNull();
  });
});

describe("limitText", () => {
  it("says what the merit limit counts", () => {
    expect(limitText({ category: "merits", name: "Merits", used: 3, limit: 7 })).toBe("Merits: 3 of 7 points used");
  });

  it("counts flaws only up to the XP they can pay out", () => {
    expect(limitText({ category: "flaws", name: "Flaws", used: 9, limit: 7 })).toBe("Flaws: 7 of 7 XP paid out");
  });
});

describe("canRaise", () => {
  const celerity = { ...trait("disciplines", "Disciplines", "Disciplines", "Celerity"), rating: 3 };
  const sheet = { npc: false, retired: false, locked: false, fixed: false };
  it("is the player's own sheet, unlocked", () => {
    expect(canRaise(celerity, sheet)).toBe(true);
  });
  it("is not a locked, retired or someone else's sheet", () => {
    // Someone else's sheet and a retired one are both locked for a PC.
    expect(canRaise(celerity, { ...sheet, locked: true })).toBe(false);
    expect(canRaise(celerity, { ...sheet, locked: true, retired: true })).toBe(false);
  });
  it("is not a trait worked out from others, or one awaiting approval", () => {
    expect(canRaise(celerity, { ...sheet, fixed: true })).toBe(false);
    expect(canRaise({ ...celerity, pending_from: 2 }, sheet)).toBe(false);
  });
  it("is staff running an NPC, until it retires", () => {
    // An NPC's sheet tab has no player, so it is locked, but its staff raise it on Build.
    expect(canRaise(celerity, { ...sheet, npc: true, locked: true })).toBe(true);
    expect(canRaise(celerity, { ...sheet, npc: true, locked: true, retired: true })).toBe(false);
  });
});
