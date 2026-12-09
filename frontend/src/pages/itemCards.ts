import type { EquipmentItemOut } from "../api/types";
import type { Dates } from "../dates";
import type { Paper } from "../paper";
import { fitGrid } from "./badgeLayout";
import { combatFirst, factsText, kindText, playText } from "./troupe/equipment";
import { expiryText } from "./troupe/expiry";

/**
 * The sizes an item card prints at (#1377), landscape: the book's 3 × 5 in index card
 * (MET: VTM p. 515), or a playing card's, more to a page.
 */
export const CARD_SIZES = {
  index: { label: "Index card, 5 × 3 in", width: 5, height: 3 },
  small: { label: "Playing card, 3.5 × 2.5 in", width: 3.5, height: 2.5 },
} as const;

export type CardSize = keyof typeof CARD_SIZES;

/** How many cards of a size go across and down the paper, and so to a page. */
export function cardGrid(size: CardSize, paper: Paper) {
  const { width, height } = CARD_SIZES[size];
  return fitGrid(width, height, paper);
}

/** What an item's card says: its statistics and qualities as the Play View gives them,
 * whose it is, and when it expires. Never the staff note. */
export type ItemCard = {
  id: string;
  name: string;
  /** "Special melee weapon". */
  kind: string;
  /** "1 hand · 1 damage · range 2 steps"; empty for gear with none. */
  facts: string;
  /** Each quality as it plays: "Silver: Aggravated damage to werewolves". */
  qualities: string[];
  /** The troupe's own special effects: "Blessed: +1 against the Sabbat". */
  effects: string[];
  description: string;
  /** Whose it is. */
  holder: string;
  troupe: string | null;
  /** "Expires after 2 more games", with what happens then. */
  expiry: string | null;
  expiryNote: string;
};

/** An item's card, for `troupe` (the holder's home troupe). */
export function cardOf(item: EquipmentItemOut, troupe: string | null, dates: Dates, now: Date = new Date()): ItemCard {
  return {
    id: item.id,
    name: item.name,
    kind: kindText(undefined, item),
    facts: factsText(item.facts),
    qualities: item.qualities.map(playText),
    effects: item.effects.map((e) => `${e.name}: ${e.effect}`),
    description: item.description.trim(),
    holder: item.character_name,
    troupe,
    expiry: item.expiry ? expiryText(item.expiry, dates, now) : null,
    expiryNote: item.expiry?.note ?? "",
  };
}

/** The items to print: those held, weapons then armour then the rest, by holder. */
export function cardItems(items: EquipmentItemOut[]): EquipmentItemOut[] {
  const held = items.filter((i) => i.status === "held");
  const holders = [...new Set(held.map((i) => i.character_id))];
  return holders.flatMap((holder) => combatFirst(held.filter((i) => i.character_id === holder)));
}

/** Today, as a printed card dates itself: "9 Dec 2026". */
export function printedOn(dates: Dates, now: Date = new Date()): string {
  return dates.day(dates.toInput(now).slice(0, 10));
}
