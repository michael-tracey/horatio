/** Items made in downtime and used up at games (#1374): an item's uses left, in words. */

/** What a use is called, as the server keeps it. */
export const USE_UNITS = ["use", "dose", "point", "item"] as const;
export type UseUnit = (typeof USE_UNITS)[number];

/** "3 doses", "1 use". */
export function usesText(uses: number, unit: string | null | undefined): string {
  const word = unit || "use";
  return `${uses} ${uses === 1 ? word : `${word}s`}`;
}

/** An item's uses left as its card says it: "2 doses left", or "Used up". Null for an item that isn't used up. */
export function usesLeftText(uses: number | null | undefined, unit: string | null | undefined): string | null {
  if (uses == null) return null;
  return uses === 0 ? "Used up" : `${usesText(uses, unit)} left`;
}

/** Using one of an item's uses at a game: "use:<id>", −1 (#1374). It changes no tracker. */
export const USE = "use:";

/** A use as the log reads it until the server has it. */
export function useText(name: string | null | undefined): string {
  return `Used ${name || "an item"}`;
}
