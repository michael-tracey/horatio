import type { CatchUp } from "../../api/types";

/**
 * Catch-up XP (#1235): a character more than the troupe's gap below its XP ceiling gets
 * extra XP with each award, until it is within the gap. Worked out as the server works it
 * out (horatio.catch_up_xp.extra), so staff see who gets it before they award; the server
 * works it out again and has the final say.
 */

/** A new troupe's setting: off, a gap of 30, 2 XP more. */
export const CATCH_UP_DEFAULTS: CatchUp = { on: false, gap: 30, extra: "plus", plus: 2 };

/**
 * The catch-up XP for one award: `given` is the XP the character had been given before it,
 * `award` what the award gives it after any cap, and `ceiling` the ceiling the award is held
 * to. The plus, or the award again, stopping at the gap; nothing with no ceiling (null).
 */
export function catchUpExtra(setting: CatchUp | null | undefined, given: number, award: number, ceiling: number | null | undefined): number {
  if (!setting?.on || ceiling == null || award <= 0) return 0;
  const room = ceiling - setting.gap - (given + award);
  if (room <= 0) return 0;
  return Math.min(setting.extra === "plus" ? setting.plus : award, room);
}

/** What the extra is: "2 XP more" or "double". */
export function extraText(setting: Pick<CatchUp, "extra" | "plus">): string {
  return setting.extra === "plus" ? `${setting.plus} XP more` : "double";
}

/** The setting in a sentence: "2 XP more with each award, for a character more than 30 XP below the XP ceiling, until it is within 30." */
export function catchUpText(setting: CatchUp): string {
  if (!setting.on) return "Off: every character gets the same from each award.";
  const extra = setting.extra === "plus" ? `${setting.plus} XP more with each award` : "Double XP with each award";
  return `${extra}, for a character more than ${setting.gap} XP below the XP ceiling, until it is within ${setting.gap}.`;
}

/** Who gets catch-up, in a line: "Catch-up XP: Mara 3, Nico 2." */
export function caughtUpLine(
  found: { name: string; amount: number }[],
): string {
  return `Catch-up XP: ${found.map((f) => `${f.name} ${f.amount}`).join(", ")}.`;
}
