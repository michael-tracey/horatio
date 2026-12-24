/** How a news story fades from the map (#1639), the parts with no screen: horatio.map_news has the rule. */

/** The longest a story takes to fade: ten years (horatio.map_dates.MOST_FADE). */
export const MOST_DAYS = 3650;

/** Why these days, as typed, can't be how long something fades, or null when they can. */
export function daysProblem(days: string): string | null {
  const n = Number(days);
  return days.trim() && Number.isInteger(n) && n >= 1 && n <= MOST_DAYS ? null : `Give the days it fades over, from 1 to ${MOST_DAYS}. Till then it fades as the troupe's stories do.`;
}

/** Whether something counted from this day, "1994-06-01", and fading over so many days, has faded away by `on`. Never for one with no day given: it counts from its publishing. */
export function goneBy(from: string, days: number, on: string): boolean {
  if (!from) return false;
  const [start, now] = [from, on].map((day) => Date.parse(`${day}T00:00:00Z`));
  return !Number.isNaN(start) && (now! - start!) / 86_400_000 >= days;
}
