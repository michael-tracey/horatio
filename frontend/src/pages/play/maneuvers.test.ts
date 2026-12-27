import { describe, expect, it } from "vitest";
import type { ManeuverRule } from "../../api/types";
import { added, load, readChallenge, restart } from "./challenge";
import {
  barsAll,
  combatOf,
  current,
  giveBack,
  maneuver,
  MANEUVERS,
  newFight,
  offered,
  poolChange,
  poolText,
  readUses,
  spend,
  ways,
  type Means,
  type Uses,
  type Where,
} from "./maneuvers";

const inGame: Where = { fight: null, game: "g1" };
const inFight: Where = { fight: "f1", game: "g1" };
const fresh = (where: Where = inGame): Uses => current(null, where);
const dexterous: Means = { focuses: ["Dexterity", "Wits"], courageous: false, willpower: 5 };

describe("the book's maneuvers (core pp. 280–281)", () => {
  it("are the nine, each with its pool change", () => {
    expect(MANEUVERS.map((m) => [m.name, m.pool])).toEqual([
      ["Burst of Speed", 0],
      ["Blinding Attack", 0],
      ["Disarm", -2],
      ["Grapple", 0],
      ["Knock Out", -2],
      ["Quick Draw", 0],
      ["Knock Down", 0],
      ["Fighting Blind", 0],
      ["Pierce the Heart", -3],
    ]);
  });

  it("are free with the focuses the book names", () => {
    const freeWith = (focus: "Strength" | "Dexterity") => MANEUVERS.filter((m) => m.free.includes(focus)).map((m) => m.name);
    expect(freeWith("Strength")).toEqual(["Disarm", "Grapple", "Knock Down", "Pierce the Heart"]);
    expect(freeWith("Dexterity")).toEqual(["Burst of Speed", "Disarm", "Quick Draw", "Fighting Blind"]);
  });

  it("change the damage where the book says, and a Stamina focus resists two", () => {
    expect(maneuver("grapple").damage).toMatch(/^3 less/);
    expect(maneuver("blinding-attack").damage).toMatch(/^3 less/);
    expect(maneuver("knock-down").damage).toMatch(/^1 less/);
    expect(MANEUVERS.filter((m) => m.staminaResists).map((m) => m.name)).toEqual(["Knock Out", "Knock Down"]);
  });

  it("add up, and say their change for the pool's breakdown", () => {
    expect(poolChange([{ key: "disarm", paid: "willpower" }, { key: "pierce-the-heart", paid: "assist" }])).toBe(-5);
    expect(poolText(maneuver("disarm"))).toBe("Disarm −2");
    expect(poolText(maneuver("grapple"))).toBe("Grapple");
  });
});

describe("which challenges take a maneuver", () => {
  it("any with a Physical attack; only Fighting Blind with another action; none defending", () => {
    expect(offered(load({ key: "attack:Melee", name: "Melee attack", parts: [], versus: "Physical + Dodge" }, 8, ""))).toHaveLength(9);
    expect(offered(load({ key: "skill:Investigation", name: "Investigation", parts: [], versus: null }, 6, "")).map((m) => m.name)).toEqual(["Fighting Blind"]);
    expect(offered(load({ key: "dodge", name: "Dodge", parts: [], versus: null }, 6, ""))).toEqual([]);
  });
});

describe("what a flaw rules out (#1616)", () => {
  const attack = load({ key: "attack:Melee", name: "Melee attack", parts: [], versus: "Physical + Dodge" }, 8, "");
  const search = load({ key: "skill:Investigation", name: "Investigation", parts: [], versus: null }, 6, "");
  const rule = (more: Partial<ManeuverRule>): ManeuverRule => ({ source: "A flaw", note: "", bars_all: false, bars: [], on_help: false, ...more });

  it("is every maneuver for Untrained Combatant, Fighting Blind with another action too", () => {
    const untrained = [rule({ bars_all: true })];
    expect(barsAll(untrained)).toBe(true);
    expect(offered(attack, untrained)).toEqual([]);
    expect(offered(search, untrained)).toEqual([]);
  });

  it("is only Burst of Speed for Lead Foot", () => {
    const leadFoot = [rule({ bars: ["Burst of Speed"] })];
    expect(barsAll(leadFoot)).toBe(false);
    expect(offered(attack, leadFoot).map((m) => m.key)).toEqual(MANEUVERS.map((m) => m.key).filter((k) => k !== "burst-of-speed"));
    expect(offered(search, leadFoot)).toHaveLength(1);
  });

  it("is nothing for Overconfident, whose rule is a reminder about help", () => {
    expect(offered(attack, [rule({ on_help: true })])).toHaveLength(9);
  });
});

describe("paying for a maneuver", () => {
  it("is free once a combat with the focus, then Willpower", () => {
    let uses = fresh();
    const disarm = maneuver("disarm");
    expect(ways(disarm, [], uses, dexterous, "g1", false)).toEqual(["focus:Dexterity", "willpower"]);
    uses = spend(uses, "focus:Dexterity", "g1");
    expect(ways(disarm, [], uses, dexterous, "g1", false)).toEqual(["willpower"]);
    // Grapple is Strength's, so a Dexterity focus never makes it free.
    expect(ways(maneuver("grapple"), [], fresh(), dexterous, "g1", false)).toEqual(["willpower"]);
  });

  it("gives each focus its own free one", () => {
    const both: Means = { ...dexterous, focuses: ["Strength", "Dexterity"] };
    const uses = spend(fresh(), "focus:Strength", "g1");
    expect(ways(maneuver("disarm"), [], uses, both, "g1", false)).toEqual(["focus:Dexterity", "willpower"]);
  });

  it("allows one paid by the character a challenge, and one more from an ally's assist", () => {
    const one = [{ key: "disarm" as const, paid: "willpower" as const }];
    expect(ways(maneuver("grapple"), one, fresh(), dexterous, "g1", false)).toEqual([]);
    expect(ways(maneuver("grapple"), one, fresh(), dexterous, "g1", true)).toEqual(["assist"]);
    expect(ways(maneuver("grapple"), [...one, { key: "knock-down", paid: "assist" }], fresh(), dexterous, "g1", true)).toEqual([]);
    // The assist's free one can come first, and the character's own after it.
    expect(ways(maneuver("disarm"), [{ key: "grapple", paid: "assist" }], fresh(), dexterous, "g1", true)).toEqual(["focus:Dexterity", "willpower"]);
  });

  it("offers Courageous held once a game, and spent", () => {
    const brave: Means = { focuses: [], courageous: true, willpower: 0 };
    let uses = fresh();
    expect(ways(maneuver("grapple"), [], uses, brave, "g1", false)).toEqual(["courageous-held", "courageous-spent", "willpower"]);
    uses = spend(uses, "courageous-held", "g1");
    expect(ways(maneuver("grapple"), [], uses, brave, "g1", false)).toEqual(["courageous-spent", "willpower"]);
    // With Notoriety it does nothing while held, so only spending it is offered (#1620).
    expect(ways(maneuver("grapple"), [], fresh(), { ...brave, heldLost: "Notoriety (MET: VTM p. 264)" }, "g1", false)).toEqual(["courageous-spent", "willpower"]);
    // The next game, it's back.
    expect(ways(maneuver("grapple"), [], current(uses, { fight: null, game: "g2" }), brave, "g2", false)).toContain("courageous-held");
  });

  it("gives a free use back when the maneuver is taken off", () => {
    const used = spend(fresh(), "focus:Dexterity", "g1");
    expect(giveBack(used, "focus:Dexterity").focuses).toEqual([]);
    expect(giveBack(used, "willpower")).toEqual(used);
  });
});

describe("what a combat is", () => {
  it("is the fight staff are running, or else the game", () => {
    expect(combatOf(inFight)).toBe("fight:f1");
    expect(combatOf(inGame)).toBe("game:g1");
  });

  it("starts the focuses' free ones again with a new fight, a fight ended, or a new game", () => {
    const used = spend(fresh(inFight), "focus:Dexterity", "g1");
    expect(current(used, inFight).focuses).toEqual(["Dexterity"]);
    expect(current(used, { fight: "f2", game: "g1" }).focuses).toEqual([]);
    expect(current(used, inGame).focuses).toEqual([]);
    const outside = spend(fresh(), "focus:Dexterity", "g1");
    expect(current(outside, { fight: null, game: "g2" }).focuses).toEqual([]);
  });

  it("keeps them through the game's first tap, which gives the game its id", () => {
    const before: Where = { fight: null, game: null };
    const used = spend(spend(current(null, before), "focus:Dexterity", null), "courageous-held", null);
    const after = current(used, inGame);
    expect(after.focuses).toEqual(["Dexterity"]);
    expect(after.game).toBe("g1");
    // A started fight keeps its mark, too.
    expect(current(newFight(used, before, 5), inGame).combat).toBe("game:g1#5");
    // After a Reset there is no game until the next tap: a new combat, and a new game.
    const reset = current(spend(current(null, inGame), "focus:Dexterity", "g1"), before);
    expect(reset.focuses).toEqual([]);
  });

  it("starts them again when the player says a new fight has started, and keeps that fight", () => {
    const used = spend(fresh(), "focus:Dexterity", "g1");
    const started = newFight(used, inGame, 1000);
    expect(started.focuses).toEqual([]);
    const again = spend(started, "focus:Dexterity", "g1");
    expect(current(again, inGame).focuses).toEqual(["Dexterity"]);
  });
});

describe("a challenge's maneuvers", () => {
  it("are counted in the pool, and go with a restart", () => {
    const c = { ...load({ key: "attack:Brawl", name: "Brawl", parts: [], versus: null }, 8, ""), mine: 7, maneuvers: [{ key: "disarm" as const, paid: "willpower" as const }], help: "stock" as const };
    expect(added(c)).toBe(-1);
    const again = restart(c);
    expect(again.mine).toBe(8);
    expect(again.maneuvers).toEqual([]);
    expect(again.help).toBe("none");
  });

  it("are none in a challenge kept from before them, and unknown ones are dropped", () => {
    const kept = { ...load({ key: "attack:Brawl", name: "Brawl", parts: [], versus: null }, 8, "") } as Partial<ReturnType<typeof load>>;
    delete kept.maneuvers;
    delete kept.help;
    expect(readChallenge(JSON.stringify(kept))).toMatchObject({ maneuvers: [], help: "none" });
    const odd = { ...kept, maneuvers: [{ key: "headbutt", paid: "willpower" }, { key: "grapple", paid: "assist" }], help: "lots" };
    expect(readChallenge(JSON.stringify(odd))).toMatchObject({ maneuvers: [{ key: "grapple", paid: "assist" }], help: "none" });
  });

  it("reads the kept free uses safely", () => {
    expect(readUses("nonsense")).toBeNull();
    expect(readUses(JSON.stringify({ combat: "game:g1", focuses: ["Dexterity", "Wits"], game: 3 }))).toEqual({ combat: "game:g1", focuses: ["Dexterity"], game: null });
  });
});
