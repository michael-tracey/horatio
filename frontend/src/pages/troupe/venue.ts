/**
 * A game's venue (backend: horatio.venues, issue #1379): what a Play View or a game's
 * page makes of it.
 */
import type { GameVenueOut } from "../../api/types";

/** An Elysium's prohibitions, one a line, as staff wrote them: blank lines and list marks dropped. */
export function prohibitionLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
    .filter((line) => line.length > 0);
}

/** The venue's quality that takes a Beast trait off once a game (Soothing, Vol. II Issue 1 p. 132), if it has one. */
export function soothingQuality(venue: GameVenueOut | null | undefined): GameVenueOut["qualities"][number] | undefined {
  return venue?.qualities.find((q) => q.effect === "remove_beast");
}

/** Its reminders for the night, such as Intimidating Ground's Willpower to violate it. */
export function reminders(venue: GameVenueOut | null | undefined): GameVenueOut["qualities"] {
  return venue?.qualities.filter((q) => q.effect === "reminder") ?? [];
}
