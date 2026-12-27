/**
 * Combat maneuvers in a challenge (issue #1370; MET: VTM core pp. 280–284). A
 * maneuver is declared before the test and costs a point of Willpower, one a round
 * (p. 280). A Strength or Dexterity focus makes one of four free once a combat; an
 * ally's Assist Attacker makes one free (p. 282); Courageous makes one free, held
 * once a game or spent (p. 315). Pure functions, so the rules are tested apart from
 * the screen. The free uses are kept on the phone, as the challenge is: a combat is
 * the fight staff are running in a scene, or else the game, until the player says a
 * new fight has started.
 */

import type { ManeuverRule } from "../../api/types";

export type ManeuverKey =
  | "burst-of-speed"
  | "blinding-attack"
  | "disarm"
  | "grapple"
  | "knock-out"
  | "quick-draw"
  | "knock-down"
  | "fighting-blind"
  | "pierce-the-heart";

/** A Physical focus that makes some maneuvers free once a combat (p. 280). */
export type FreeFocus = "Strength" | "Dexterity";

export type Maneuver = {
  key: ManeuverKey;
  name: string;
  page: number;
  /** What it does to the attacker's test pool. */
  pool: number;
  /** What it does to the damage, if anything. */
  damage: string | null;
  /** The focuses that make it free once a combat. */
  free: FreeFocus[];
  /** What it does, in a line. */
  summary: string;
  /** Usable with any kind of action, not only a Physical attack (Fighting Blind, p. 280). */
  anyAction?: boolean;
  /** A Stamina-focused target can't suffer it unless the attacker's Physical is higher (p. 280). */
  staminaResists?: boolean;
};

/** The core book's combat maneuvers, in its order (pp. 280–281). */
export const MANEUVERS: readonly Maneuver[] = [
  {
    key: "burst-of-speed",
    name: "Burst of Speed",
    page: 280,
    pool: 0,
    damage: null,
    free: ["Dexterity"],
    summary: "Take your simple action at once, out of turn; your standard action stays on your initiative.",
  },
  {
    key: "blinding-attack",
    name: "Blinding Attack",
    page: 280,
    pool: 0,
    damage: "3 less damage (at least 0)",
    free: [],
    summary: "They're blinded until they spend two simple actions clearing their eyes.",
  },
  {
    key: "disarm",
    name: "Disarm",
    page: 281,
    pool: -2,
    damage: null,
    free: ["Strength", "Dexterity"],
    summary: "They drop one item in their hands you choose; picking it up is a standard action. Dexterity-focused with a hand free, you can end up holding it.",
  },
  {
    key: "grapple",
    name: "Grapple",
    page: 281,
    pool: 0,
    damage: "3 less damage (at least 0)",
    free: ["Strength"],
    summary: "They can't move or take a Physical standard action until they escape: a simple action and an opposed Brawl or Melee challenge.",
  },
  {
    key: "knock-out",
    name: "Knock Out",
    page: 281,
    pool: -2,
    damage: null,
    free: [],
    summary: "Unconscious for 10 minutes. Only in a fight's first round, on someone not expecting an attack; vampires can't be knocked out.",
    staminaResists: true,
  },
  {
    key: "quick-draw",
    name: "Quick Draw",
    page: 281,
    pool: 0,
    damage: null,
    free: ["Dexterity"],
    summary: "Draw one weapon or small item without using a simple action.",
  },
  {
    key: "knock-down",
    name: "Knock Down",
    page: 281,
    pool: 0,
    damage: "1 less damage (at least 0)",
    free: ["Strength"],
    summary: "They fall prone: they can crawl a step with an action, or stand and move a step with a simple action.",
    staminaResists: true,
  },
  {
    key: "fighting-blind",
    name: "Fighting Blind",
    page: 281,
    pool: 0,
    damage: null,
    free: ["Dexterity"],
    summary: "Act against someone you can't see; without it, an attack misses. It works with any kind of action.",
    anyAction: true,
  },
  {
    key: "pierce-the-heart",
    name: "Pierce the Heart",
    page: 281,
    pool: -3,
    damage: null,
    free: ["Strength"],
    summary: "With a melee or ranged weapon, on someone Incapacitated: kills a mortal, and stakes a vampire if the weapon has the staking quality. It stakes a Stock NPC whatever its damage.",
  },
];

export function maneuver(key: ManeuverKey): Maneuver {
  return MANEUVERS.find((m) => m.key === key)!;
}

/**
 * How a maneuver is paid for: a point of Willpower (p. 280); a focus's free one, once
 * a combat (p. 280); an ally's Assist Attacker, one a challenge (p. 282); Courageous
 * held, once a game while following someone with Authority or Commander, or spent
 * (p. 315).
 */
export type Paid = "willpower" | "focus:Strength" | "focus:Dexterity" | "assist" | "courageous-held" | "courageous-spent";

/** A maneuver in a challenge, and how it was paid for. */
export type Applied = { key: ManeuverKey; paid: Paid };

/** The free uses spent: each focus's once a combat, and Courageous held once a game. */
export type Uses = {
  /** The combat they count in: the fight staff are running, or the game, or a new fight the player started. */
  combat: string;
  focuses: FreeFocus[];
  /** The game Courageous held was used in. */
  game: string | null;
};

/** Where the phone is now: in a fight staff are running, or the game. */
export type Where = {
  /** The fight's id, while staff run one the character is in. */
  fight: string | null;
  /** The game's id; null before its first tap. */
  game: string | null;
};

/** The combat the free uses count in now, unless the player has said a new fight started. */
export function combatOf(where: Where): string {
  return where.fight ? `fight:${where.fight}` : `game:${where.game ?? "none"}`;
}

/**
 * The free uses as they stand here: a new fight, or a new game, starts them again. A
 * game has no id until its first tap, which may be the Willpower a maneuver costs:
 * what was used before it counts in the game it turns out to be.
 */
export function current(kept: Uses | null, where: Where): Uses {
  const combat = combatOf(where);
  const game = where.game ?? "none";
  const named = (key: string) => (where.game ? key.replace(/^game:none(?=#|$)/, `game:${where.game}`) : key);
  const was = kept ? named(kept.combat) : null;
  // A fight the player started by hand belongs to the combat it was started in.
  const same = !!kept && was !== null && (was === combat || was.startsWith(`${combat}#`));
  return {
    combat: same ? was : combat,
    focuses: same ? kept.focuses : [],
    game: kept && (kept.game === game || (kept.game === "none" && where.game)) ? game : null,
  };
}

/** The player says a new fight has started: the focuses' free maneuvers come back. */
export function newFight(uses: Uses, where: Where, now: number): Uses {
  return { ...uses, combat: `${combatOf(where)}#${now}`, focuses: [] };
}

/** What the character can bring to paying: its Physical focuses, Courageous, and Willpower. */
export type Means = {
  focuses: readonly string[];
  /** Holds Courageous, unspent. */
  courageous: boolean;
  /** The flaw that takes what Courageous does while held, "Notoriety (MET: VTM p. 264)": only spending it is left (#1620). */
  heldLost?: string | null;
  willpower: number | undefined;
};

/** Whether the challenge is a Physical attack, which any maneuver can go with (p. 280). */
export function physicalAttack(poolKey: string): boolean {
  return poolKey.startsWith("attack:");
}

/**
 * The maneuvers a challenge can take: every one with a Physical attack, and only
 * Fighting Blind with any other action the character takes (p. 280). None while
 * defending: a maneuver is the one acting's. Less what the character's flaws rule
 * out (#1616: Lead Foot's Burst of Speed).
 */
export function offered(c: { pool: { key: string }; kind: "static" | "opposed"; role: "attacker" | "defender" }, rules: readonly ManeuverRule[] = []): Maneuver[] {
  if (c.kind === "opposed" && c.role === "defender") return [];
  if (barsAll(rules)) return [];
  return MANEUVERS.filter((m) => (physicalAttack(c.pool.key) || m.anyAction) && !rules.some((r) => r.bars.includes(m.name)));
}

/** Whether a flaw rules out every maneuver, an ally's free one included (Untrained Combatant, p. 405). */
export function barsAll(rules: readonly ManeuverRule[]): boolean {
  return rules.some((r) => r.bars_all);
}

/**
 * The ways open to pay for a maneuver now, the free ones first. One maneuver a
 * challenge is paid by the character, and one more can come free from an ally's
 * Assist Attacker (pp. 282–283).
 */
export function ways(m: Maneuver, applied: readonly Applied[], uses: Uses, means: Means, gameId: string | null, assisted: boolean): Paid[] {
  const own = applied.some((a) => a.paid !== "assist");
  const out: Paid[] = [];
  if (assisted && !applied.some((a) => a.paid === "assist")) out.push("assist");
  if (own) return out;
  for (const focus of m.free) if (means.focuses.includes(focus) && !uses.focuses.includes(focus)) out.push(`focus:${focus}`);
  if (means.courageous && !means.heldLost && uses.game !== (gameId ?? "none")) out.push("courageous-held");
  if (means.courageous) out.push("courageous-spent");
  out.push("willpower");
  return out;
}

/** A way to pay, in words, for its choice. */
export function paidName(paid: Paid): string {
  switch (paid) {
    case "willpower":
      return "Spend 1 Willpower";
    case "focus:Strength":
      return "Free: Strength focus, once a combat";
    case "focus:Dexterity":
      return "Free: Dexterity focus, once a combat";
    case "assist":
      return "Free: an ally assists";
    case "courageous-held":
      return "Free: Courageous, once a game";
    case "courageous-spent":
      return "Spend Courageous";
  }
}

/** The page a way to pay comes from. */
export function paidPage(paid: Paid): number {
  return paid === "assist" ? 282 : paid.startsWith("courageous") ? 315 : 280;
}

/** The free uses once a maneuver is paid for: a focus's, or Courageous held. */
export function spend(uses: Uses, paid: Paid, gameId: string | null): Uses {
  if (paid === "focus:Strength" || paid === "focus:Dexterity") return { ...uses, focuses: [...uses.focuses, paid === "focus:Strength" ? "Strength" : "Dexterity"] };
  if (paid === "courageous-held") return { ...uses, game: gameId ?? "none" };
  return uses;
}

/** The free uses once a maneuver taken off is given back: what was paid comes back, if it was a free use. */
export function giveBack(uses: Uses, paid: Paid): Uses {
  if (paid === "focus:Strength") return { ...uses, focuses: uses.focuses.filter((f) => f !== "Strength") };
  if (paid === "focus:Dexterity") return { ...uses, focuses: uses.focuses.filter((f) => f !== "Dexterity") };
  if (paid === "courageous-held") return { ...uses, game: null };
  return uses;
}

/** What the maneuvers do to the attacker's test pool, together. */
export function poolChange(applied: readonly Applied[]): number {
  return applied.reduce((sum, a) => sum + maneuver(a.key).pool, 0);
}

/** "Disarm −2 (p. 281)": a maneuver's change to the pool, for the pool's breakdown. */
export function poolText(m: Maneuver): string {
  return m.pool ? `${m.name} ${m.pool > 0 ? "+" : "−"}${Math.abs(m.pool)}` : m.name;
}

/** Help in a big fight, one tactic a challenge (pp. 282–283). */
export type Help = "none" | "ally" | "stock";

/** What a Stock NPC's help adds: +1 to the attack, or to a Dodge-based defence (p. 283). */
export const STOCK_HELP = 1;

/** Kept on the phone, read safely: storage can be blocked, empty or hold something else. */
export function readUses(raw: string | null): Uses | null {
  try {
    const u = JSON.parse(raw ?? "null") as Uses | null;
    if (!u || typeof u !== "object" || typeof u.combat !== "string" || !Array.isArray(u.focuses)) return null;
    const focuses = u.focuses.filter((f): f is FreeFocus => f === "Strength" || f === "Dexterity");
    return { combat: u.combat, focuses, game: typeof u.game === "string" ? u.game : null };
  } catch {
    return null;
  }
}
