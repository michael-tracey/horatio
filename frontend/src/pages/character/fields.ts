/**
 * Traits that need a detail. Skills bought once per field, such as Performance:
 * Singing (MET: VTM p. 92), traits bought once for each of several, each
 * named, such as Retainers and Alternate Identity (pp. 98-99, 104), and merits and
 * flaws whose effect turns on a particular, such as whom Intolerance is of (#1412).
 * Which they are comes from the rules (the catalogue's `needs_field`, `instance`
 * and `needs_detail`), so the sheet, the cart and the creation wizard all read the
 * one list.
 */

import type { CatalogueOut, TraitOut } from "../../api/types";

/** The hint in every field box. */
export const FIELD_PLACEHOLDER = "Such as Singing";

/** What a skill held without its field says. */
export function fieldNeeded(name: string): string {
  return `${name} needs a field`;
}

/** The names of the skills that need a field. */
export function fieldSkills(catalogue: CatalogueOut | undefined): Set<string> {
  return new Set((catalogue?.traits ?? []).filter((t) => t.needs_field).map((t) => t.name));
}

/** What a trait's detail must say, in words for its box. */
export type DetailNeed = {
  kind: "field" | "name" | "detail";
  label: string;
  hint: string;
  placeholder: string;
  /** Said when it is missing, without a full stop. */
  missing: string;
  /** The button for one more. */
  another: string;
};

const NAME_PLACEHOLDERS: Record<string, string> = {
  Retainers: "Such as Bocephus",
  "Alternate Identity": "Such as Dr. Ellen Marsh, coroner",
};

/** What a merit or flaw held without its detail says (#1412). */
export function detailNeeded(name: string): string {
  return `${name} needs its detail`;
}

/** The trait as the catalogue gives it: what decides whether it needs a detail. */
type Needing = Pick<TraitOut, "name" | "needs_field" | "instance"> & Partial<Pick<TraitOut, "needs_detail" | "detail_asks" | "detail_example">>;

/** What the trait's detail must be, or null for one that needs none. */
export function detailNeed(trait: Needing | undefined | null): DetailNeed | null {
  if (trait?.instance) {
    const one = trait.instance;
    return {
      kind: "name",
      label: "Name",
      hint: `Each ${one} is bought on its own, with its own dots, up to 5.`,
      placeholder: NAME_PLACEHOLDERS[trait.name] ?? "A name",
      missing: `Name each ${one}`,
      another: `Add another ${one}`,
    };
  }
  if (trait?.needs_field) {
    return { kind: "field", label: "Field", hint: "Bought once per field.", placeholder: FIELD_PLACEHOLDER, missing: fieldNeeded(trait.name), another: "Add another field" };
  }
  if (trait?.needs_detail) {
    return {
      kind: "detail",
      label: trait.detail_asks ?? "Detail",
      hint: `What ${trait.name} is about, named when it is taken.`,
      placeholder: trait.detail_example ? `Such as ${trait.detail_example}` : "",
      missing: detailNeeded(trait.name),
      another: `Take ${trait.name} again`,
    };
  }
  return null;
}

/** For a merit or flaw that asks its detail without needing it (Infernal Power's gift,
 * #1412): its box's words. Null for any other trait. */
export function detailAsked(trait: Pick<TraitOut, "needs_detail" | "detail_asks" | "detail_example"> | undefined | null): Pick<DetailNeed, "label" | "hint" | "placeholder"> | null {
  if (!trait?.detail_asks || trait.needs_detail) return null;
  return { label: trait.detail_asks, hint: "Optional.", placeholder: trait.detail_example ? `Such as ${trait.detail_example}` : "" };
}

/** The catalogue's entry for a merit or flaw held for a particular, which the sheet
 * asks to name when it is held without one (#1412). */
export function asksDetail(catalogue: CatalogueOut | undefined, category: string, name: string): TraitOut | undefined {
  return catalogue?.traits.find((t) => t.category === category && t.name === name && t.needs_detail);
}

/** Traits bought once for each of several (Retainers), by category and name. */
export function isInstance(catalogue: CatalogueOut | undefined, category: string, name: string): boolean {
  return !!catalogue?.traits.some((t) => t.category === category && t.name === name && t.instance);
}

/** A merit or flaw that may be taken more than once, each copy for another particular
 * named in its detail: Thaumaturgic Expertise for another path (MET: VTM p. 243, #1434). */
export function isRepeatable(trait: Pick<TraitOut, "repeatable"> | undefined | null): boolean {
  return !!trait?.repeatable;
}

/** Why a merit its own words allow once only can't be taken again, with its page:
 * "Thaumaturgically Gifted may only be purchased once (Vol. 2 Issue 1, p. 27)." Null
 * for any other trait. */
export function onceOnly(trait: Pick<TraitOut, "name" | "once_only" | "page_reference"> | undefined | null): string | null {
  if (!trait?.once_only) return null;
  return `${trait.name} may only be purchased once${trait.page_reference ? ` (${trait.page_reference})` : ""}.`;
}

/** The details the other copies of a repeatable trait are held for, on the sheet or in
 * the cart: a second Thaumaturgic Expertise can't be for the path the first is (#1434). */
export function takenDetails(category: string, name: string, held: { category: string; name: string; detail: string; rating?: number | null }[]): string[] {
  return [...new Set(held.filter((h) => h.category === category && h.name === name && h.detail && h.rating !== 0).map((h) => h.detail))];
}

/**
 * For a merit held without the path it is for, from before it was asked (Thaumaturgic
 * Expertise): the one it can be for, if the character holds exactly one (#1434). The
 * paths it could be for that are held, less the clan's own in-clan disciplines and
 * those its other copies are for. The sheet's box starts on it, for the player to
 * confirm: nothing on the sheet changes until they do.
 */
export function loneChoice(
  trait: { category: string; name: string },
  choices: string[] | null | undefined,
  sheet: { traits: { category: string; name: string; detail: string; rating?: number | null }[]; in_clan?: { disciplines: string[] } | null },
): string | null {
  if (!choices?.length) return null;
  const options = new Set(choices);
  const own = new Set(sheet.in_clan?.disciplines ?? []);
  const taken = new Set(takenDetails(trait.category, trait.name, sheet.traits));
  const held = [...new Set(sheet.traits.filter((t) => t.category === "disciplines" && (t.rating ?? 0) > 0).map((t) => t.name))].filter(
    (n) => options.has(n) && !own.has(n) && !taken.has(n),
  );
  return held.length === 1 ? held[0]! : null;
}

/** The checks that ask a merit or flaw's missing detail (bns_met_vampire_checks.toml). */
const DETAIL_CHECKS = new Set(["merits/needs-detail", "flaws/needs-detail"]);

/** A problem on the sheet as its viewer reads it. One asking for a missing detail says
 * who can fill it in to someone who can't (#1433), rather than asking them to. */
export function missingDetail(problem: { key?: string | null; name: string; message: string }, viewer: { fillsIn: boolean; npc: boolean }): string {
  if (viewer.fillsIn || !problem.key || !DETAIL_CHECKS.has(problem.key)) return problem.message;
  const who = viewer.npc ? "The staff who run it can fill it in." : "Its player or the troupe's staff can fill it in.";
  return `${detailNeeded(problem.name)}: whom or what it is about. ${who}`;
}
