/**
 * The round tracker on a scene (issue #1369; MET: VtM core pp. 276–282). The server
 * keeps the fight and works out who acts in each round; this orders the cards for the
 * round and says what the book's attack limits mean for one.
 */
import type { FightCardIn, FightCardOut, FightOut } from "../../api/types";
import { byInitiative, type Rank } from "./scene";

/** A change to a card: `by` is 1 unless said. */
export type CardChange = Partial<FightCardIn>;

/** The initiative a hold gives, the next round the character acts in (core p. 278). */
export const HOLD_BONUS = 5;

export type Attack = "physical" | "mental" | "social";
export const ATTACKS: readonly [Attack, string][] = [
  ["physical", "Physical"],
  ["mental", "Mental"],
  ["social", "Social"],
];

/**
 * The cards in the order they act this round: those with actions in it by initiative,
 * with +5 for a hold, then those sitting it out, in the order they were added.
 */
export function fightOrder(ids: string[], ranks: Record<string, Rank | undefined>, fight: FightOut): string[] {
  const cards = new Map(fight.cards.map((c) => [c.character_id, c]));
  const acting = ids.filter((id) => cards.get(id)?.acts ?? true);
  const boosted = Object.fromEntries(
    acting.map((id) => {
      const rank = ranks[id];
      return [id, rank && cards.get(id)?.bonus ? { ...rank, initiative: rank.initiative + HOLD_BONUS } : rank];
    }),
  );
  return [...byInitiative(acting, boosted), ...ids.filter((id) => !acting.includes(id))];
}

/** The first card in the order that acts this round and hasn't acted or held yet; null when they all have. */
export function upNext(order: string[], fight: FightOut): string | null {
  const cards = new Map(fight.cards.map((c) => [c.character_id, c]));
  return order.find((id) => {
    const card = cards.get(id);
    return !!card && card.acts && !card.acted && !card.holding;
  }) ?? null;
}

/** What the attack counter says: under the most the book allows a round, at it, or past it. */
export function attackState(count: number, most: number): "under" | "at" | "over" {
  return count > most ? "over" : count === most ? "at" : "under";
}

/** A card's fight state with a change applied, as the server will make it: shown before it answers. */
export function changed(card: FightCardOut, change: CardChange): FightCardOut {
  const next = { ...card };
  if (change.acted != null) {
    next.acted = change.acted;
    if (change.acted) next.holding = false;
  }
  if (change.holding != null) {
    next.holding = change.holding;
    if (change.holding) next.acted = false;
  }
  if (change.attacked) next[change.attacked] = Math.max(next[change.attacked] + (change.by ?? 1), 0);
  return next;
}

/** The Celerity rounds a card acts in, in words. */
export function celerityWords(card: FightCardOut): string {
  const n = card.celerity_rounds;
  const rounds = n === 0 ? "no Celerity rounds" : n === 1 ? "1 Celerity round" : `${n} Celerity rounds`;
  return card.set_by_staff ? `${rounds}, set by staff` : `${rounds}, from the sheet`;
}
