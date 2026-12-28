import type { CatalogueOut, TraitOut } from "../../api/types";
import { withClanNames } from "../../clanNames";
import { usePlannedOpened, usePlannedUnavailable, useUnavailable } from "../../hooks";
import { toChange, type CartLine } from "./cart";
import { byKind, takeable } from "./traitFilter";

/** What a character can take in one category of a part of the sheet. */
export type Choices = {
  key: string;
  name: string;
  /** The category's whole list. */
  traits: TraitOut[];
  /** Refused now, with the reason: shown greyed. */
  refused: Record<string, string>;
  /** Those reasons without the trait, the same for all refused alike, to count them by (whyNot). */
  general?: Record<string, string>;
  /** Opened past the character's Generation by a merit, with its price: "Hard as Steel: 20 XP". */
  opened?: Record<string, string>;
  /** Not held, and not refused now: what the chip counts. */
  canTake: TraitOut[];
  /** How many the character holds, counting the cart. */
  held: number;
  /** Whether the answers have come. */
  ready: boolean;
};

/**
 * Categories a character sees only once it can take something there or holds
 * some: rituals, for a dot in a discipline with rituals or a merit that opens them.
 */
export const SHOWN_WHEN_OPEN = new Set(["rituals"]);

/**
 * What the character can take in each category, judged on the sheet as the cart
 * would leave it, so a discipline dot in the cart opens its techniques straight
 * away.
 */
export function useChoices(
  characterId: string,
  catalogue: CatalogueOut,
  categories: string[],
  held: { category: string; name: string; detail: string }[],
  lines: CartLine[],
  enabled = true,
): Choices[] {
  const changes = lines.map(toChange);
  const planned = usePlannedUnavailable(characterId, categories, changes, enabled);
  const opened = usePlannedOpened(characterId, categories, changes, enabled);
  return categories.map((key) => {
    // A house merit given by staff only, or archived, is not the player's to pick.
    const traits = catalogue.traits.filter((t) => t.category === key && t.house?.offered !== false);
    const reasons = Object.entries(planned.data?.[key] ?? {});
    const refused = Object.fromEntries(reasons.map(([name, r]) => [name, r.message]));
    const mine = held.filter((h) => h.category === key);
    return {
      key,
      name: catalogue.categories.find((c) => c.key === key)?.name ?? key,
      traits,
      refused,
      general: Object.fromEntries(reasons.map(([name, r]) => [name, r.general])),
      opened: opened.data?.[key] ?? {},
      canTake: takeable(traits, refused, mine),
      held: mine.length,
      ready: !!planned.data,
    };
  });
}

/**
 * What "What this character can take" leaves out of a category's list. For merits
 * and flaws, only what no choice there could allow: one refused because of another
 * held stays, greyed with the reason, so unticking the other frees it. For powers,
 * what is refused now. Either way only what is refused now, with the reason its row
 * gives: one that something held (or in the cart) allows is there to take.
 */
export function useBarred(characterId: string, choices: Choices | undefined): Record<string, string> | undefined {
  const kinded = !!choices && byKind(choices.traits);
  const empty = useUnavailable(characterId, choices?.key ?? "", kinded, { asIf: "empty" });
  if (!choices?.ready) return undefined;
  if (!kinded) return choices.refused;
  return empty.data && Object.fromEntries(Object.entries(choices.refused).filter(([name]) => name in empty.data));
}

/**
 * Why the traits named can't be taken, each reason with how many it covers, commonest
 * first. Those refused alike count together (`general`); a reason that says the same
 * of all it covers is given as their rows give it, so one trait's names the trait.
 */
export function whyNot(names: string[], refused: Record<string, string>, general: Record<string, string> = {}): { reason: string; count: number }[] {
  const alike = new Map<string, string[]>();
  for (const name of names) {
    const reason = refused[name] ?? "";
    const key = general[name] ?? reason;
    alike.set(key, [...(alike.get(key) ?? []), reason]);
  }
  return [...alike]
    .map(([key, reasons]) => ({ reason: new Set(reasons).size === 1 ? reasons[0]! : key, count: reasons.length }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Categories to point to from the sheet: ones the character holds nothing in but
 * could take something from now. The first category is left out, as Add opens on it.
 */
export function openToYou(choices: Choices[]): Choices[] {
  return choices.slice(1).filter((c) => c.ready && c.held === 0 && c.canTake.length > 0);
}

/** The chips to show: every category, but rituals only once open (SHOWN_WHEN_OPEN). */
export function shownChips(choices: Choices[], current: string): Choices[] {
  return choices.filter((c) => c.key === current || !SHOWN_WHEN_OPEN.has(c.key) || (c.ready && (c.held > 0 || c.canTake.length > 0)));
}

/**
 * Where a search finds nothing in the current category: what it finds in the
 * others, whether the character can take it or not.
 */
export function foundElsewhere(choices: Choices[], current: string, query: string, held: { category: string; name: string; detail: string }[]) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return choices
    .filter((c) => c.key !== current)
    .flatMap((c) =>
      c.traits
        .filter((t) => withClanNames(t.name).toLowerCase().includes(q) && (!!t.repeatable || !held.some((h) => h.category === c.key && h.name === t.name && !h.detail)))
        .map((t) => ({ category: c, trait: t, canTake: c.canTake.includes(t) })),
    );
}
