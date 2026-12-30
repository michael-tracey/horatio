import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FightCardOut, FightOut } from "../../api/types";
import { clearDevice } from "../../offline/keep";
import { addTick, dropTick, leaveTicks, loadTicks, saveTicks, ticksOf, tickSent, withTicks, type Tick } from "./fightTicks";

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

const fight = (cards: FightCardOut[], extra: Partial<FightOut> = {}): FightOut => ({
  id: "f1",
  turn: 1,
  round: 0,
  round_name: "Everyman round",
  last_round: 1,
  started_by_id: null,
  cards,
  limits: { physical: 2, mental: 1, social: 1 },
  ...extra,
});

const tick = (change: Tick["change"], extra: Partial<Tick> = {}): Tick => ({ id: "t", character: "wren", change, fight: "f1", turn: 1, round: 0, ...extra });
const more = tick({ attacked: "physical", by: 1 });
const fewer = tick({ attacked: "physical", by: -1 });

const memory = new Map<string, string>();
const storage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
} as unknown as Storage;

beforeEach(() => {
  memory.clear();
  vi.stubGlobal("localStorage", storage);
});

describe("withTicks", () => {
  const physical = (shown: FightOut) => shown.cards[0]!.physical;

  it("shows what is waiting over the server's fight, on its own card", () => {
    const shown = withTicks(fight([card("wren"), card("rook")]), [more, more, more, fewer, tick({ holding: true })]);
    expect(shown.cards[0]).toMatchObject({ physical: 2, holding: true });
    expect(shown.cards[1]).toEqual(card("rook"));
  });

  it("doesn't count an attack twice when the server had it and its answer was lost", () => {
    const sent = { ...more, was: 2 };
    // It never arrived, then it had: 2 either way once the one fewer is on it.
    expect(physical(withTicks(fight([card("wren", { physical: 2 })]), [sent, fewer]))).toBe(2);
    expect(physical(withTicks(fight([card("wren", { physical: 3 })]), [sent, fewer]))).toBe(2);
  });

  it("leaves out ticks from another round or another fight", () => {
    const cards = [card("wren")];
    expect(physical(withTicks(fight(cards, { round: 1 }), [more]))).toBe(0);
    expect(physical(withTicks(fight(cards, { turn: 2 }), [more]))).toBe(0);
    expect(physical(withTicks(fight(cards, { id: "f2" }), [more]))).toBe(0);
  });
});

describe("the ticks kept on the device", () => {
  it("keeps each from the tap until the server has it, with the count it was sent at", () => {
    const now = fight([card("wren")]);
    const first = addTick("s1", null, now, "wren", { attacked: "physical", by: 1 });
    const second = addTick("s1", null, now, "wren", { attacked: "physical", by: -1 });
    tickSent("s1", null, first.id, 0);
    // What the page would find if it were reloaded here.
    expect(loadTicks("s1", null)).toEqual([
      { ...first, was: 0, again: true },
      { ...second, again: true },
    ]);
    dropTick("s1", null, first.id);
    expect(ticksOf("s1", null)).toEqual([second]);
    dropTick("s1", null, second.id);
    expect(ticksOf("s1", null)).toEqual([]);
    expect(memory.size).toBe(0);
  });

  it("is read back when the scene is opened again, but not after signing out", () => {
    const scene = "0193f1c2-7a6b-7c3d-8e9f-0a1b2c3d4e5f";
    const made = addTick(scene, null, fight([card("wren")]), "wren", { acted: true });
    leaveTicks(scene, null);
    expect(ticksOf(scene, null)).toEqual([{ ...made, again: true }]);
    clearDevice({ ...storage, length: memory.size, key: (i: number) => [...memory.keys()][i] ?? null } as Storage);
    leaveTicks(scene, null);
    expect(ticksOf(scene, null)).toEqual([]);
  });

  it("reads back nothing from what it can't read", () => {
    memory.set("horatio.fight.s3", "not json");
    expect(loadTicks("s3", null)).toEqual([]);
    memory.set("horatio.fight.s3", JSON.stringify([null, { id: 1 }]));
    expect(loadTicks("s3", null)).toEqual([]);
    saveTicks("s3", null, [more]);
    expect(loadTicks("s3", null)).toHaveLength(1);
  });
});
