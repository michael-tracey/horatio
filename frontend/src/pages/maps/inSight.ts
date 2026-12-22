/*
 * A place's card lies over the map, and one with a picture and a description is tall
 * enough to cover the very pin it is about, on a phone above all (#1608). These say how
 * far to move the map so that the pin is in what the card leaves clear: below it on a
 * phone, beside it on a wider screen. All in pixels, from the map's top left.
 */

/** Where the card ends: it starts at the map's top left. */
export type CardBox = { right: number; bottom: number };
export type Screen = { width: number; height: number };

// Room for the pin's mark, past the card's edge.
const CLEAR = 30;

/** How much of the map's left or of its top is given up to the card: one of them, whichever leaves more. */
export function givenUp(card: CardBox | null, screen: Screen): { left: number; top: number } {
  if (!card || !screen.width || !screen.height) return { left: 0, top: 0 };
  const beside = screen.width - card.right;
  const below = screen.height - card.bottom;
  return beside > below ? { left: Math.max(0, card.right), top: 0 } : { left: 0, top: Math.max(0, card.bottom) };
}

/** How far to move what is at this point, right and down, to bring it out from under the card: to the middle of the clear part, or nowhere if it is clear. */
export function toSight([x, y]: readonly [number, number], card: CardBox | null, screen: Screen): [number, number] {
  if (!card || x > card.right + CLEAR || y > card.bottom + CLEAR) return [0, 0];
  const { left, top } = givenUp(card, screen);
  return [left ? (left + screen.width) / 2 - x : 0, top ? (top + screen.height) / 2 - y : 0];
}
