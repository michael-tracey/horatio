/** The bulk award screen's sums (issue #55), apart from the screen so they can be tested. */

export type Amounts = Record<string, number>;

/** Everyone at the set amount. */
export function everyone(ids: string[], amount: number): Amounts {
  return Object.fromEntries(ids.map((id) => [id, amount]));
}

/** One character's amount moved by `by`, never below 0. */
export function nudge(amounts: Amounts, id: string, by: number): Amounts {
  return { ...amounts, [id]: Math.max(0, (amounts[id] ?? 0) + by) };
}

/** Who gets something, and how much in all. */
export function totals(amounts: Amounts): { characters: number; total: number } {
  const given = Object.values(amounts).filter((n) => n > 0);
  return { characters: given.length, total: given.reduce((a, b) => a + b, 0) };
}

/**
 * One character's award held to the troupe's XP ceiling (#1236), as the server holds it
 * (horatio.xp_range.cap_award): never past it, nothing for one already at or above it.
 * With no ceiling (null), all of it.
 */
export function capAward(given: number, asked: number, ceiling: number | null): { amount: number; held: number } {
  const amount = ceiling === null ? asked : Math.min(asked, Math.max(0, ceiling - given));
  return { amount, held: asked - amount };
}

/** Every character's award held to the ceiling: what each gets, and what is held back. */
export function capAll(amounts: Amounts, given: Amounts, ceiling: number | null): { gets: Amounts; held: Amounts } {
  const gets: Amounts = {};
  const held: Amounts = {};
  for (const [id, asked] of Object.entries(amounts)) {
    const capped = capAward(given[id] ?? 0, asked, ceiling);
    gets[id] = capped.amount;
    if (capped.held) held[id] = capped.held;
  }
  return { gets, held };
}

/** A character's line when the ceiling holds some back: "4 of 6: at the ceiling". */
export function heldLine(asked: number, held: number): string {
  return `${asked - held} of ${asked}: at the ceiling`;
}
