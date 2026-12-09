/** A game's content warnings (issue #1380), worked out apart from the page for tests. */

/** As many as a game takes, and as long, as a player's lines (horatio.content_warnings). */
export const MAX_WARNINGS = 20;
export const MAX_WARNING_LENGTH = 100;

/** `text` added to the warnings, trimmed, unless blank or there already (in any case). */
export function withWarning(warnings: string[], text: string): string[] {
  const tidy = text.split(/\s+/).filter(Boolean).join(" ");
  if (!tidy || warnings.some((w) => w.toLowerCase() === tidy.toLowerCase())) return warnings;
  return [...warnings, tidy];
}

/** The troupe's lines and veils not yet among the warnings, to add with a tap. */
export function notYetWarned(suggestions: string[], warnings: string[]): string[] {
  const have = new Set(warnings.map((w) => w.toLowerCase()));
  return suggestions.filter((s) => !have.has(s.toLowerCase()));
}

/** Who to tell on stepping out of a scene: the lead storyteller, or any of them. */
export function stepOutLine(tell: string): string {
  const whom = tell ? `${tell} or any storyteller` : "any storyteller";
  return `You can step out of any scene at any time, without saying why: tell ${whom}.`;
}
