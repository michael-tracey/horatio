/**
 * The taps on a fight's cards the server hasn't answered yet (issue #1597): Acted, Holds,
 * an attack more or fewer, the Celerity rounds. Each shows at once, over the server's
 * fight, and they go one at a time, so a page reloaded soon after a few quick taps still
 * has some to send. They are kept on the device until the server has them, as the Play
 * View's taps are (tracker.ts), for whoever made them (#1789), and sent when they open the
 * scene again. Each function here is told whose: `who`, or null where nobody is known.
 *
 * They aren't kept to send later: a fight needs a connection, and one tapped without
 * fails at once and says so (useFightTicks.ts).
 */
import type { FightCardOut, FightOut } from "../../api/types";
import { readOwn, writeOwn } from "../../offline/keep";
import { tapId } from "./tracker";
import { changed, type CardChange } from "./fight";

export type Tick = {
  id: string;
  character: string;
  change: CardChange;
  /** The fight, turn and round it was made in: it is for those alone. */
  fight: string;
  turn: number;
  round: number;
  /** Sent, with no answer yet: the count it was made at, for an attack. The server may have counted it since. */
  was?: number;
  /** Read back after a reload, so sent again. */
  again?: boolean;
};

const KEY = "horatio.fight.";
const NONE: Tick[] = [];

/** The ticks a person had waiting for a scene when its page was last left. */
export function loadTicks(sceneId: string, who: string | null, storage: Storage | undefined = globalThis.localStorage): Tick[] {
  try {
    const parsed: unknown = JSON.parse(readOwn(KEY + sceneId, who, storage) ?? "[]");
    if (!Array.isArray(parsed)) return NONE;
    const ticks = (parsed as Tick[]).filter((t) => t && typeof t.id === "string" && typeof t.character === "string" && typeof t.fight === "string" && !!t.change);
    return ticks.length ? ticks.map((t) => ({ ...t, again: true })) : NONE;
  } catch {
    return NONE;
  }
}

export function saveTicks(sceneId: string, who: string | null, ticks: Tick[], storage: Storage | undefined = globalThis.localStorage): void {
  // A private window keeps nothing: they last as long as the page.
  writeOwn(KEY + sceneId, who, ticks.length ? JSON.stringify(ticks) : null, storage);
}

// --- The ticks waiting, by scene and person, for as long as the page is open ---

const waiting = new Map<string, Tick[]>();
const of = (sceneId: string, who: string | null) => `${sceneId}.${who ?? ""}`;
const listeners = new Set<() => void>();

function set(sceneId: string, who: string | null, ticks: Tick[]) {
  waiting.set(of(sceneId, who), ticks.length ? ticks : NONE);
  for (const listener of listeners) listener();
}

export function subscribeTicks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A person's ticks waiting for a scene, oldest first: with those from before a reload, the first time it is asked. */
export function ticksOf(sceneId: string, who: string | null): Tick[] {
  const now = waiting.get(of(sceneId, who));
  if (now) return now;
  const kept = loadTicks(sceneId, who);
  waiting.set(of(sceneId, who), kept);
  return kept;
}

/** The scene's page is left: what is still waiting is read back from the device next time, so signing out, which clears it there, clears it here too. */
export function leaveTicks(sceneId: string, who: string | null): void {
  waiting.delete(of(sceneId, who));
}

/** A new tick on a card, kept before anything is sent. */
export function addTick(sceneId: string, who: string | null, fight: FightOut, character: string, change: CardChange): Tick {
  const tick: Tick = { id: tapId(), character, change, fight: fight.id, turn: fight.turn, round: fight.round };
  const ticks = [...ticksOf(sceneId, who), tick];
  saveTicks(sceneId, who, ticks);
  set(sceneId, who, ticks);
  return tick;
}

/** The tick is on its way: keep the count it was made at, in case the page goes before the answer. */
export function tickSent(sceneId: string, who: string | null, id: string, was: number): void {
  const ticks = ticksOf(sceneId, who).map((t) => (t.id === id ? { ...t, was } : t));
  saveTicks(sceneId, who, ticks);
  set(sceneId, who, ticks);
}

/** The server has the tick, or it couldn't be saved and the page has said so. */
export function dropTick(sceneId: string, who: string | null, id: string): void {
  const ticks = ticksOf(sceneId, who).filter((t) => t.id !== id);
  saveTicks(sceneId, who, ticks);
  set(sceneId, who, ticks);
}

/** Whoever made them isn't signed in: none goes until they are again, as if the page had been reloaded since.
 * `unsent` is one the server never counted: it is kept as it was before it was tried. */
export function holdTicks(sceneId: string, who: string | null, unsent?: Tick): void {
  if (!waiting.has(of(sceneId, who))) return;
  const ticks = ticksOf(sceneId, who).map((t) => ({ ...(t.id === unsent?.id ? unsent : t), again: true }));
  saveTicks(sceneId, who, ticks);
  set(sceneId, who, ticks);
}

// --- Showing them --------------------------------------------------------------

/** Whether a tick is for the fight as it stands: its Celerity rounds last the fight, the rest its round. */
function stands(tick: Tick, fight: FightOut): boolean {
  return tick.fight === fight.id && ("celerity_rounds" in tick.change || (tick.turn === fight.turn && tick.round === fight.round));
}

/** A card with a tick on it, by the server's rule: an attack sent already counts only if the counter hasn't moved from where it was made. */
function ticked(card: FightCardOut, tick: Tick): FightCardOut {
  const { attacked } = tick.change;
  return attacked && tick.was !== undefined && card[attacked] !== tick.was ? card : changed(card, tick.change);
}

/** The server's fight with the ticks it hasn't answered on top. */
export function withTicks(fight: FightOut, ticks: Tick[]): FightOut {
  const standing = ticks.filter((t) => stands(t, fight));
  if (standing.length === 0) return fight;
  return { ...fight, cards: fight.cards.map((card) => standing.reduce((c, t) => (t.character === c.character_id ? ticked(c, t) : c), card)) };
}
