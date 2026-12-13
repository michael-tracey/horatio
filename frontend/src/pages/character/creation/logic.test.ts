import { describe, expect, it } from "vitest";
import type { CatalogueOut } from "../../../api/types";
import { asksDetail, detailAsked, detailNeed, fieldSkills, loneChoice, onceOnly, takenDetails } from "../fields";
import { addCopy, canTapDots, choiceName, choose, clear, move, copyKey, fieldProblems, identityChoices, isRanking, keyed, keysOf, left, nextCopy, pastBudgetText, picksLeft, pointsText, rank, seatPicks, tapDots, togglePoints, traitOf, xpText, xpWith } from "./logic";

const SKILLS = { 4: 1, 3: 2, 2: 3, 1: 4 };
const ATTRIBUTES = { 7: 1, 5: 1, 3: 1 };

describe("tapDots", () => {
  // A ghoul's 5 discipline dots, as many on one discipline as it likes.
  it("sets a rating while the dots it adds are left", () => {
    expect(tapDots({ Auspex: 3 }, 5, "Celerity", 2)).toEqual({ Auspex: 3, Celerity: 2 });
  });

  it("refuses a rating the dots left cannot pay for", () => {
    const picks = { Auspex: 3 };
    expect(tapDots(picks, 5, "Celerity", 3)).toBe(picks);
    expect(canTapDots(picks, 5, "Celerity", 3)).toBe(false);
  });

  it("counts a trait's own dots as freed when it moves", () => {
    expect(canTapDots({ Auspex: 3, Celerity: 2 }, 5, "Auspex", 2)).toBe(true);
    expect(tapDots({ Auspex: 3, Celerity: 1 }, 5, "Auspex", 4)).toEqual({ Auspex: 4, Celerity: 1 });
  });

  it("clears a trait when its own rating is tapped again", () => {
    expect(tapDots({ Auspex: 3 }, 5, "Auspex", 3)).toEqual({});
  });
});

describe("choose", () => {
  it("places a trait in an empty slot", () => {
    expect(choose({}, SKILLS, 4, null, "Brawl")).toEqual({ picks: { Brawl: 4 }, key: "Brawl" });
  });

  it("puts a trait in place of the one in the slot", () => {
    expect(choose({ Brawl: 4, Dodge: 3 }, SKILLS, 4, "Brawl", "Melee").picks).toEqual({ Dodge: 3, Melee: 4 });
  });

  it("moves a trait picked at another rating, outside a ranking too", () => {
    expect(choose({ Brawl: 4 }, SKILLS, 3, null, "Brawl")).toEqual({ picks: { Brawl: 3 }, key: "Brawl", holder: null });
  });

  it("does nothing at a rating with no picks, or none left", () => {
    expect(choose({}, ATTRIBUTES, 6, null, "Physical").picks).toEqual({});
    const full = { Athletics: 3, Dodge: 3 };
    expect(choose(full, SKILLS, 3, null, "Stealth").picks).toBe(full);
  });

  it("swaps in a ranking when the trait is placed at another rating", () => {
    expect(choose({ Physical: 7, Mental: 3 }, ATTRIBUTES, 7, "Physical", "Mental").picks).toEqual({ Mental: 7, Physical: 3 });
  });

  it("moves a ranked trait to an empty slot, leaving its old one empty", () => {
    expect(choose({ Physical: 5 }, ATTRIBUTES, 7, null, "Physical").picks).toEqual({ Physical: 7 });
  });

  it("takes a ranked slot from its holder for a trait not yet placed", () => {
    expect(choose({ Physical: 7 }, ATTRIBUTES, 7, "Physical", "Social").picks).toEqual({ Social: 7 });
    expect(choose({ Dexterity: 1 }, { 1: 1 }, 1, "Dexterity", "Strength").picks).toEqual({ Strength: 1 });
  });

  it("gives a skill bought by field a key of its own the second time", () => {
    expect(choose({ Performance: 3 }, SKILLS, 1, null, "Performance", true)).toEqual({ picks: { Performance: 3, [copyKey("Performance", 2)]: 1 }, key: copyKey("Performance", 2) });
  });

  it("keeps the slot as it is when its own trait is chosen again", () => {
    const picks = { [copyKey("Performance", 2)]: 1 };
    expect(choose(picks, SKILLS, 1, copyKey("Performance", 2), "Performance", true)).toEqual({ picks, key: copyKey("Performance", 2) });
  });

  it("counts what is left", () => {
    expect(left({ Athletics: 3 }, SKILLS, 3)).toBe(1);
  });
});

describe("move", () => {
  it("moves a pick to an empty slot, leaving the one it left empty", () => {
    expect(move({ Brawl: 3, Dodge: 3 }, SKILLS, 4, null, "Brawl")).toEqual({ picks: { Dodge: 3, Brawl: 4 }, key: "Brawl", holder: null });
  });

  it("swaps with the pick in the slot when it fits where the move left", () => {
    expect(move({ Brawl: 3, Dodge: 4 }, SKILLS, 4, "Dodge", "Brawl")).toEqual({ picks: { Brawl: 4, Dodge: 3 }, key: "Brawl", holder: "swapped" });
  });

  it("takes the pick in the slot off when it can't go where the move left", () => {
    const barredAt3 = (name: string, rating: number) => !(name === "Dodge" && rating === 3);
    expect(move({ Brawl: 3, Dodge: 4 }, SKILLS, 4, "Dodge", "Brawl", barredAt3)).toEqual({ picks: { Brawl: 4 }, key: "Brawl", holder: "off" });
  });

  it("takes the pick in the slot off when the move came from beyond the slots", () => {
    // Thin Blooded took the pick at 2 away; Celerity's is kept there until it moves.
    expect(move({ Celerity: 2, Auspex: 1 }, { 1: 1 }, 1, "Auspex", "Celerity")).toEqual({ picks: { Celerity: 1 }, key: "Celerity", holder: "off" });
  });

  it("keeps a skill's field with it, as its key", () => {
    const second = copyKey("Performance", 2);
    expect(move({ Performance: 3, [second]: 1 }, SKILLS, 2, null, second).picks).toEqual({ Performance: 3, [second]: 2 });
  });

  it("does nothing at the rating it is at, or with no slot free", () => {
    const picks = { Brawl: 3, Dodge: 4 };
    expect(move(picks, SKILLS, 3, null, "Brawl").picks).toBe(picks);
    expect(move(picks, SKILLS, 4, null, "Brawl").picks).toBe(picks);
    expect(move(picks, SKILLS, 5, null, "Brawl").picks).toBe(picks);
  });
});

describe("rank", () => {
  const ATTRIBUTES = { 7: 1, 5: 1, 3: 1 };
  it("places an attribute at a rank no one holds", () => {
    expect(rank({ Physical: 7 }, ATTRIBUTES, "Social", 5)).toEqual({ picks: { Physical: 7, Social: 5 }, holder: null, how: null });
  });
  it("swaps two attributes when one takes the other's rank", () => {
    expect(rank({ Physical: 7, Social: 5, Mental: 3 }, ATTRIBUTES, "Mental", 7)).toEqual({ picks: { Physical: 3, Social: 5, Mental: 7 }, holder: "Physical", how: "swapped" });
  });
  it("leaves the holder without a rank where it can't go (Childlike's Physical at 7)", () => {
    const notPhysical7 = (name: string, rating: number) => !(name === "Physical" && rating === 7);
    expect(rank({ Mental: 7, Physical: 5 }, ATTRIBUTES, "Mental", 5, notPhysical7)).toEqual({ picks: { Mental: 5 }, holder: "Physical", how: "off" });
  });
  it("takes the rank from its holder for an attribute not ranked yet", () => {
    expect(rank({ Physical: 7 }, ATTRIBUTES, "Social", 7)).toEqual({ picks: { Social: 7 }, holder: "Physical", how: "off" });
  });
  it("does nothing for the rank it has, or one the rules don't give", () => {
    const picks = { Physical: 7 };
    expect(rank(picks, ATTRIBUTES, "Physical", 7).picks).toBe(picks);
    expect(rank(picks, ATTRIBUTES, "Physical", 6).picks).toBe(picks);
  });
});

describe("seatPicks", () => {
  it("keeps each pick in the slot it was in", () => {
    expect(seatPicks([null, "Dodge", null], ["Dodge", "Melee"], 3)).toEqual(["Melee", "Dodge", null]);
  });

  it("empties the slot of a pick taken back", () => {
    expect(seatPicks(["Brawl", "Dodge"], ["Dodge"], 2)).toEqual([null, "Dodge"]);
  });

  it("puts picks beyond the slots after them", () => {
    expect(seatPicks([], ["Celerity", "Auspex"], 1)).toEqual(["Celerity", "Auspex"]);
    expect(seatPicks([], ["Celerity"], 0)).toEqual(["Celerity"]);
  });
});

describe("picksLeft", () => {
  it("says what is left, rating by rating", () => {
    expect(picksLeft({ Brawl: 4, Dodge: 3, Athletics: 3, Melee: 1 }, SKILLS)).toBe("6 picks left: three at 2 and three at 1");
    expect(picksLeft({ Physical: 7, Social: 5 }, ATTRIBUTES)).toBe("1 pick left: one at 3");
  });

  it("is nothing once every pick is placed", () => {
    expect(picksLeft({ Physical: 7, Social: 5, Mental: 3 }, ATTRIBUTES)).toBeNull();
  });
});

describe("isRanking", () => {
  it("is a ranking when every rating has one pick", () => {
    expect(isRanking(ATTRIBUTES)).toBe(true);
    expect(isRanking(SKILLS)).toBe(false);
    expect(isRanking({ 2: 1, 1: 2 })).toBe(false);
  });
});

describe("clear", () => {
  it("takes a row's pick back", () => {
    expect(clear({ Brawl: 4, Dodge: 3 }, "Brawl")).toEqual({ Dodge: 3 });
  });

  it("leaves picks alone for a row with none", () => {
    const picks = { Dodge: 3 };
    expect(clear(picks, "Brawl")).toBe(picks);
  });
});

describe("togglePoints", () => {
  it("adds within the budget and refuses past it", () => {
    const picks = togglePoints({}, 7, "Abyssal Horror", 3);
    expect(picks).toEqual({ "Abyssal Horror": 3 });
    expect(togglePoints(picks, 7, "Additional Uncommon Discipline", 5)).toBe(picks);
  });

  it("removes on a second toggle", () => {
    expect(togglePoints({ "Acute Sense": 1 }, 7, "Acute Sense", 1)).toEqual({});
  });
});

describe("pointsText", () => {
  it("says the points used of the budget", () => {
    expect(pointsText(3, 7, false)).toBe("3 of 7 points");
    expect(pointsText(7, 7, true)).toBe("7 of 7 points");
  });

  it("says flaws past the budget pay XP only up to it (p. 85)", () => {
    expect(pointsText(9, 7, true)).toBe("9 points, 7 XP paid out");
    expect(pointsText(11, 10, true)).toBe("11 points, 10 XP paid out");
    expect(pastBudgetText("Flaws", 7)).toBe("Flaws past 7 points need the Storyteller's OK, and give no more XP (p. 85).");
  });
});

describe("xpWith", () => {
  const xp = { starting: 30, merits: 3, flaws: 1, flaw_budget: 7, left: 28 };

  it("is the saved XP while the picks are as saved", () => {
    expect(xpWith(xp, { merits: 3, flaws: 1 }, { merits: 3, flaws: 1 })).toEqual(xp);
  });

  it("takes merits picked since from what is left, and adds flaws up to the budget", () => {
    expect(xpWith(xp, { merits: 3, flaws: 1 }, { merits: 7, flaws: 1 })).toEqual({ ...xp, merits: 7, left: 24 });
    expect(xpWith(xp, { merits: 3, flaws: 1 }, { merits: 3, flaws: 9 })).toEqual({ ...xp, flaws: 7, left: 34 });
    expect(xpWith(xp, { merits: 3, flaws: 1 }, { merits: 0, flaws: 0 })).toEqual({ ...xp, merits: 0, flaws: 0, left: 30 });
  });

  it("says it in a line", () => {
    expect(xpText(xp)).toBe("30 XP to start, 3 on merits, 1 from flaws: 28 left.");
    expect(xpText({ ...xp, merits: 0, flaws: 0, left: 30 })).toBe("30 XP to start: 30 left.");
  });
});

describe("identityChoices", () => {
  const catalogue = {
    categories: [
      { key: "sect", name: "Sect", group: "Identity", rated: false, max_rating: null },
      { key: "faction", name: "Faction", group: "Identity", rated: false, max_rating: null, requires: { category: "sect", name: "Sabbat" } },
      { key: "skills", name: "Skills", group: "Abilities", rated: true, max_rating: 5 },
    ],
    traits: [
      { category: "sect", name: "Sabbat" },
      { category: "sect", name: "Camarilla" },
      { category: "faction", name: "Orthodox" },
      { category: "skills", name: "Brawl" },
    ],
  } as unknown as CatalogueOut;
  const keys = (traits: { category: string; name: string }[]) => identityChoices(catalogue, { traits }).map((c) => c.key);

  it("offers faction only to the Sabbat", () => {
    expect(keys([])).toEqual(["sect"]);
    expect(keys([{ category: "sect", name: "Camarilla" }])).toEqual(["sect"]);
    expect(keys([{ category: "sect", name: "Sabbat" }])).toEqual(["sect", "faction"]);
  });
});

describe("more than one field of a skill", () => {
  const fielded = (name: string) => detailNeed({ name, needs_field: ["Crafts", "Performance", "Science"].includes(name), instance: null });

  it("keys the second field apart from the first, and finds the trait again", () => {
    const key = nextCopy(["Performance"], "Performance");
    expect(key).toBe(copyKey("Performance", 2));
    expect(traitOf(key)).toBe("Performance");
    expect(traitOf("Performance")).toBe("Performance");
    expect(nextCopy(["Performance", key], "Performance")).toBe(copyKey("Performance", 3));
  });

  it("counts each field's pick against the ratings", () => {
    const { picks } = choose({ Performance: 3 }, SKILLS, 3, null, "Performance", true);
    expect(picks).toEqual({ Performance: 3, [copyKey("Performance", 2)]: 3 });
    expect(left(picks, SKILLS, 3)).toBe(0);
    expect(keysOf(picks, "Performance")).toEqual(["Performance", copyKey("Performance", 2)]);
  });

  it("gives saved fields of one skill a key each, and their fields", () => {
    const saved = keyed([
      { name: "Performance", detail: "Singing", pick: 2 },
      { name: "Brawl", detail: "", pick: 4 },
      { name: "Performance", detail: "Dance", pick: 1 },
    ]);
    expect(saved.picks).toEqual({ Brawl: 4, Performance: 2, [copyKey("Performance", 2)]: 1 });
    expect(saved.details).toEqual({ Brawl: "", Performance: "Singing", [copyKey("Performance", 2)]: "Dance" });
  });

  it("says which picks still need a field, and which repeat one", () => {
    const picks = { Brawl: 4, Performance: 2, [copyKey("Performance", 2)]: 1, Science: 3 };
    const problems = fieldProblems(picks, { Performance: "Singing", [copyKey("Performance", 2)]: " singing " }, fielded);
    expect(Object.keys(problems).sort()).toEqual([copyKey("Performance", 2), "Science"]);
    expect(problems.Science).toEqual({ message: "Science needs a field.", twice: false });
    expect(problems[copyKey("Performance", 2)]!.twice).toBe(true);
    expect(fieldProblems({ Performance: 2 }, { Performance: "Singing" }, fielded)).toEqual({});
  });

  it("asks a name of each Retainer, and a different one for the second", () => {
    const named = (name: string) => detailNeed({ name, needs_field: false, instance: name === "Retainers" ? "Retainer" : null });
    const picks = { Retainers: 3, [copyKey("Retainers", 2)]: 2, Haven: 1 };
    expect(fieldProblems(picks, { Retainers: "Bocephus" }, named)).toEqual({ [copyKey("Retainers", 2)]: { message: "Name each Retainer.", twice: false } });
    expect(fieldProblems(picks, { Retainers: "Bocephus", [copyKey("Retainers", 2)]: "bocephus" }, named)[copyKey("Retainers", 2)]).toEqual({
      message: "Retainers: bocephus is picked already; give this one another name.",
      twice: true,
    });
  });

  it("takes the skills that need a field from the rules", () => {
    const catalogue = {
      traits: [
        { category: "skills", name: "Crafts", needs_field: true },
        { category: "skills", name: "Brawl", needs_field: false },
      ],
    } as unknown as CatalogueOut;
    expect([...fieldSkills(catalogue)]).toEqual(["Crafts"]);
    expect(fieldSkills(undefined).size).toBe(0);
  });

  it("asks a merit or flaw that turns on a particular what it is about (#1412)", () => {
    const intolerance = { name: "Intolerance", needs_field: false, instance: null, needs_detail: true, detail_asks: "Intolerant of whom?", detail_example: "Tremere" };
    expect(detailNeed(intolerance)).toMatchObject({ kind: "detail", label: "Intolerant of whom?", placeholder: "Such as Tremere", missing: "Intolerance needs its detail" });
    expect(fieldProblems({ Intolerance: 1 }, {}, () => detailNeed(intolerance))).toEqual({ Intolerance: { message: "Intolerance needs its detail.", twice: false } });
    expect(detailNeed({ name: "Rugged", needs_field: false, instance: null })).toBeNull();
    const catalogue = {
      traits: [
        { category: "flaws", name: "Intolerance", needs_detail: true },
        { category: "merits", name: "Rugged" },
      ],
    } as unknown as CatalogueOut;
    expect(asksDetail(catalogue, "flaws", "Intolerance")?.name).toBe("Intolerance");
    expect(asksDetail(catalogue, "merits", "Rugged")).toBeUndefined();
  });

  it("asks an optional detail of a merit that only asks it, never needing it (#1412)", () => {
    const power = { name: "Infernal Power", needs_field: false, instance: null, detail_asks: "Which infernal gift?", detail_example: "Demonic Fire" };
    expect(detailNeed(power)).toBeNull();
    expect(detailAsked(power)).toEqual({ label: "Which infernal gift?", hint: "Optional.", placeholder: "Such as Demonic Fire" });
    expect(detailAsked({ needs_detail: true, detail_asks: "Intolerant of whom?" })).toBeNull();
    expect(detailAsked({})).toBeNull();
  });
});

describe("choiceName", () => {
  it("names a custom archetype by what its player called it", () => {
    expect(choiceName({ category: "archetype", name: "Other…", detail: "The Penitent Thief" })).toBe("The Penitent Thief");
  });

  it("keeps the listed name otherwise, or when no name was given", () => {
    expect(choiceName({ category: "archetype", name: "Fighter", detail: "" })).toBe("Fighter");
    expect(choiceName({ category: "archetype", name: "Other…", detail: " " })).toBe("Other…");
    expect(choiceName({ category: "merits", name: "Other…", detail: "x" })).toBe("Other…");
  });
});

describe("a merit taken more than once (#1434)", () => {
  const EXPERTISE = "Thaumaturgic Expertise";

  it("takes another copy under a key of its own, within the budget", () => {
    const one = togglePoints({}, 7, EXPERTISE, 1);
    const two = addCopy(one, 7, EXPERTISE, 1);
    expect(two).toEqual({ picks: { [EXPERTISE]: 1, [copyKey(EXPERTISE, 2)]: 1 }, key: copyKey(EXPERTISE, 2) });
    expect(addCopy({ Rugged: 7 }, 7, EXPERTISE, 1)).toEqual({ picks: { Rugged: 7 }, key: null });
  });

  it("takes the merit's own key again once its first copy is removed (#1452)", () => {
    const left = { [copyKey(EXPERTISE, 2)]: 1 };
    expect(addCopy(left, 7, EXPERTISE, 1)).toEqual({ picks: { [copyKey(EXPERTISE, 2)]: 1, [EXPERTISE]: 1 }, key: EXPERTISE });
  });

  it("unticked, takes back every copy", () => {
    const two = addCopy(togglePoints({ Rugged: 1 }, 7, EXPERTISE, 1), 7, EXPERTISE, 1).picks;
    expect(togglePoints(two, 7, EXPERTISE, 1)).toEqual({ Rugged: 1 });
  });

  it("knows what its other copies are for", () => {
    const held = [
      { category: "merits", name: EXPERTISE, detail: "Thaumaturgy: Lure of Flames", rating: 1 },
      { category: "merits", name: EXPERTISE, detail: "", rating: 1 },
      { category: "merits", name: EXPERTISE, detail: "Thaumaturgy: Path of Conjuring", rating: 0 },
    ];
    expect(takenDetails("merits", EXPERTISE, held)).toEqual(["Thaumaturgy: Lure of Flames"]);
  });

  it("suggests the one path held it can be for, not the clan's own or another copy's", () => {
    const choices = ["Thaumaturgy: Lure of Flames", "Thaumaturgy: Movement of the Mind", "Thaumaturgy: Path of Blood"];
    const sheet = (...paths: string[]) => ({
      in_clan: { disciplines: ["Auspex", "Dominate", "Thaumaturgy: Path of Blood"] },
      traits: [
        { category: "merits", name: EXPERTISE, detail: "", rating: 1 },
        { category: "disciplines", name: "Thaumaturgy: Path of Blood", detail: "", rating: 3 },
        ...paths.map((name) => ({ category: "disciplines", name, detail: "", rating: 1 })),
      ],
    });
    const trait = { category: "merits", name: EXPERTISE };
    expect(loneChoice(trait, choices, sheet("Thaumaturgy: Lure of Flames"))).toBe("Thaumaturgy: Lure of Flames");
    expect(loneChoice(trait, choices, sheet("Thaumaturgy: Lure of Flames", "Thaumaturgy: Movement of the Mind"))).toBeNull();
    expect(loneChoice(trait, choices, sheet())).toBeNull();
    const named = sheet("Thaumaturgy: Lure of Flames", "Thaumaturgy: Movement of the Mind");
    named.traits.push({ category: "merits", name: EXPERTISE, detail: "Thaumaturgy: Lure of Flames", rating: 1 });
    expect(loneChoice(trait, choices, named)).toBe("Thaumaturgy: Movement of the Mind");
  });

  it("says why one bought once only can't be bought again, with its page", () => {
    expect(onceOnly({ name: "Thaumaturgically Gifted", once_only: true, page_reference: "Vol. 2 Issue 1, p. 27" })).toBe(
      "Thaumaturgically Gifted may only be purchased once (Vol. 2 Issue 1, p. 27).",
    );
    expect(onceOnly({ name: "Rugged", page_reference: "253" })).toBeNull();
  });
});
