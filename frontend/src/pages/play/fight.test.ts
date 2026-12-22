import { describe, expect, it } from "vitest";
import type { FightCardOut, FightOut } from "../../api/types";
import { attackState, celerityWords, changed, fightOrder, upNext } from "./fight";
import type { Rank } from "./scene";

const card = (id: string, extra: Partial<FightCardOut> = {}): FightCardOut => ({
  character_id: id,
  acts: true,
  acted: false,
  holding: false,
  bonus: false,
  celerity_rounds: 0,
  sheet_celerity_rounds: 0,
  set_by_staff: false,
  physical: 0,
  mental: 0,
  social: 0,
  ...extra,
});

const fightWith = (cards: FightCardOut[], round = 0): FightOut => ({
  id: "f1",
  turn: 1,
  round,
  round_name: round === 0 ? "Everyman round" : "First Celerity round",
  last_round: 1,
  started_by_id: null,
  cards,
  limits: { physical: 2, mental: 1, social: 1 },
});

const rank = (initiative: number): Rank => ({ initiative, mental: 0, physical: 0, social: 0 });

describe("fightOrder", () => {
  it("puts those acting this round first, by initiative, with +5 for a hold", () => {
    const ranks = { a: rank(10), b: rank(8), c: rank(12) };
    const fight = fightWith([card("a"), card("b", { bonus: true }), card("c", { acts: false })], 1);
    // b's 8 + 5 beats a's 10; c sits the round out, last.
    expect(fightOrder(["a", "b", "c"], ranks, fight)).toEqual(["b", "a", "c"]);
  });

  it("keeps a card the server doesn't know yet in the round", () => {
    expect(fightOrder(["a", "new"], { a: rank(3), new: rank(9) }, fightWith([card("a")]))).toEqual(["new", "a"]);
  });
});

describe("upNext", () => {
  it("is the first acting card that has neither acted nor held", () => {
    const fight = fightWith([card("a", { acted: true }), card("b", { holding: true }), card("c", { acts: false }), card("d")]);
    expect(upNext(["a", "b", "c", "d"], fight)).toBe("d");
    expect(upNext(["a", "b", "c"], fight)).toBeNull();
  });
});

describe("attackState", () => {
  it("warns at the book's limit and past it", () => {
    expect([0, 1, 2, 3].map((n) => attackState(n, 2))).toEqual(["under", "under", "at", "over"]);
  });
});

describe("changed", () => {
  it("ticks Acted or Holds, one taking back the other, and counts attacks no lower than 0", () => {
    const held = changed(card("a", { acted: true }), { holding: true });
    expect([held.acted, held.holding]).toEqual([false, true]);
    expect(changed(held, { acted: true }).holding).toBe(false);
    expect(changed(card("a"), { attacked: "social" }).social).toBe(1);
    expect(changed(card("a"), { attacked: "mental", by: -1 }).mental).toBe(0);
  });
});

describe("celerityWords", () => {
  it("says how many Celerity rounds and where the count comes from", () => {
    expect(celerityWords(card("a", { celerity_rounds: 2 }))).toBe("2 Celerity rounds, from the sheet");
    expect(celerityWords(card("a", { celerity_rounds: 0, set_by_staff: true }))).toBe("no Celerity rounds, set by staff");
  });
});
