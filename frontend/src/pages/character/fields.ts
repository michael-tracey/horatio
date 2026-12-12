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
      another: "Add another",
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

/** The checks that ask a merit or flaw's missing detail (bns_met_vampire_checks.toml). */
const DETAIL_CHECKS = new Set(["merits/needs-detail", "flaws/needs-detail"]);

/** A problem on the sheet as its viewer reads it. One asking for a missing detail says
 * who can fill it in to someone who can't (#1433), rather than asking them to. */
export function missingDetail(problem: { key?: string | null; name: string; message: string }, viewer: { fillsIn: boolean; npc: boolean }): string {
  if (viewer.fillsIn || !problem.key || !DETAIL_CHECKS.has(problem.key)) return problem.message;
  const who = viewer.npc ? "The staff who run it can fill it in." : "Its player or the troupe's staff can fill it in.";
  return `${detailNeeded(problem.name)}: whom or what it is about. ${who}`;
}
