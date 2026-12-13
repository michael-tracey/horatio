/**
 * Merits and flaws that change the Attributes & focuses, Skills and Backgrounds steps (#192, part 3):
 * which to offer on each, and the cross-step notices for what they give. What a merit
 * gives, and whether a pick is spent for nothing, is the server's to say (the creation
 * pools' `freed_by` and `given`, and the free traits a held merit offers); this words
 * it, and says which step it lands on.
 */

import type { CatalogueOut, CreationOut } from "../../../api/types";
import { pageText } from "../../troupe/bookPage";
import { inOrder, listed, stepFor, type NoticeSource, type StepNotice } from "./notices";

const merits = (names: string[]) => names.map((name) => ({ category: "merits", name }));
const flaws = (names: string[]) => names.map((name) => ({ category: "flaws", name }));

/** Merits that add a focus to choose (Versatile, Expanded Consciousness, Angelic Visage) or give one, and the flaw that takes one away. */
export const FOCUS_MERITS = [
  ...merits([
    "Versatile",
    "Expanded Consciousness",
    "Angelic Visage",
    "Extrasensory Perceptions",
    "Dust in the Wind",
    "Art Imitates Life",
    "Beauty of the Beholder",
  ]),
  ...flaws(["Stolen Potential"]),
];

/** Merits that make dots in a skill free, Chosen of Cappadocius' specialisations, and the skill Skill Aptitude raises. */
export const SKILL_MERITS = merits([
  "All the Best Toys",
  "Artist's Blessing",
  "Blood of the Tzimisce",
  "Seasoned Traveler",
  "Chosen of Cappadocius",
  "Skill Aptitude",
  "Art Imitates Life",
]);

/** Merits that make dots in a background free, or place the dots the player chooses (Ventrue Royalty); and the flaws that set the Generation. */
export const BACKGROUND_MERITS = [
  ...merits(["Consecrated Grove", "Diva", "Personal Cult", "Ventrue Royalty"]),
  ...flaws(["Lesser Generation 1", "Lesser Generation 2", "Thin Blooded"]),
];

const causes = (refs: { name?: string | null }[]): string[] => [...new Set(refs.map((r) => r.name).filter((n): n is string => !!n))];

/**
 * A creation pick spent on a trait a merit now gives free (Personal Cult makes Herd
 * free to 5): the pick is kept, marked where it was placed, and can go elsewhere.
 */
export const freedPicks: NoticeSource = ({ creation, steps }) =>
  creation.pools.flatMap((pool) =>
    pool.traits
      .filter((t) => t.freed_by && t.freed_by.length > 0)
      .map((t): StepNotice | null => {
        const placed = stepFor(steps, pool.category)?.key;
        if (!placed) return null;
        const by = causes(t.freed_by!);
        return {
          key: `freed/${pool.category}/${t.name}/${t.detail}`,
          message: `${listed(by)} makes ${t.name} free: your pick on ${t.name} can go elsewhere.`,
          on: inOrder(steps, [placed, ...t.freed_by!.map((b) => stepFor(steps, b.category)?.key)]),
          fix: placed,
          trait: { category: pool.category, name: t.name },
        };
      })
      .filter((n): n is StepNotice => n !== null),
  );

/**
 * A merit that gives free traits the player chooses (Ventrue Royalty's backgrounds,
 * Chosen of Cappadocius' specialisations) with some still to choose. It is shown on the
 * step the gift lands on, which is where it is chosen, and on Merits & flaws. It does
 * not hold back finishing, so it says it can wait.
 */
export const unchosenFree: NoticeSource = ({ sheet, steps }) =>
  sheet.traits.flatMap((t): StepNotice[] => {
    const open = (t.free_choices ?? []).filter((o) => !o.complete && !o.locked);
    if (!open.length || (t.rating ?? 0) <= 0) return [];
    const lands = inOrder(steps, open.map((o) => stepFor(steps, o.category)?.key));
    const here = stepFor(steps, t.category)?.key;
    const on = inOrder(steps, [here, ...lands]);
    if (!on.length) return [];
    return [
      {
        key: `free/${t.category}/${t.name}/${t.detail}`,
        // Finishing does not wait on it: the choice stays open until a home troupe accepts.
        message: `${t.name}: choose the ${listed(open.map((o) => o.category_name.toLowerCase()))} it gives. This can wait until a home troupe accepts the character.`,
        on,
        fix: lands[0] ?? on[0]!,
        canWait: true,
      },
    ];
  });

/**
 * The traits merits give in a category, held without a pick: why a pick cannot go on
 * each, by name ("Diva gives you Fame 2 free."). Shown as held on the step.
 */
export function givenIn(creation: CreationOut, category: string): Record<string, { rating: number; text: string }> {
  const found: Record<string, { rating: number; text: string }> = {};
  for (const g of creation.given ?? []) {
    if (g.category !== category) continue;
    const by = causes(g.because);
    found[g.name] = { rating: g.rating, text: `${by.length ? `${listed(by)} gives` : "You are given"} you ${g.name}${g.rating > 1 ? ` ${g.rating}` : ""} free.` };
  }
  return found;
}

/**
 * A step's categories that a trait held leaves with no picks at all, so the step does not
 * show them, and why: "Stolen Potential: no Mental focus (p. 265)." (#310).
 */
export function takenAway(creation: CreationOut, catalogue: CatalogueOut, categories: string[]): string[] {
  return categories
    .filter((category) => !creation.pools.some((p) => p.category === category))
    .flatMap((category) => {
      const by = creation.budget_changes.filter((c) => c.category === category).flatMap((c) => c.because);
      if (!by.length) return [];
      const name = catalogue.categories.find((c) => c.key === category)?.name ?? category;
      const pages = [...new Set(by.map((b) => catalogue.traits.find((t) => t.category === b.category && t.name === b.name)?.page_reference).filter((p): p is string => !!p))];
      return [`${listed(causes(by))}: no ${name.charAt(0)}${name.slice(1).toLowerCase()}${pages.length ? ` (${pages.map(pageText).join(", ")})` : ""}.`];
    });
}

/**
 * How high a merit lets each trait of a category go, past its usual maximum, by name:
 * "Up to 6: Skill Aptitude." (#1452). Under "" is what raises every trait of the
 * category ("Every skill up to 6: Obsessive Study."). For the step the dots go on.
 */
export function raisedIn(creation: CreationOut, catalogue: CatalogueOut, category: string): Record<string, string> {
  const found: Record<string, string[]> = {};
  for (const r of creation.raised ?? []) {
    if (r.category !== category) continue;
    const by = listed(causes(r.because));
    const one = (catalogue.categories.find((c) => c.key === category)?.name ?? category).toLowerCase().replace(/s$/, "");
    const what = r.name ? (r.detail ? `${r.detail} up to` : "Up to") : `Every ${one} up to`;
    (found[r.name] ??= []).push(`${what} ${r.max}${by ? `: ${by}` : ""}.`);
  }
  return Object.fromEntries(Object.entries(found).map(([name, texts]) => [name, texts.join(" ")]));
}
