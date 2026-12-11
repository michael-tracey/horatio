import type { NpcKind } from "./npcKinds";

/** The disciplines and paths a kind's discipline specializations may take: its own
 * list, with "Thaumaturgy: *" standing for every Thaumaturgy path, or all of them. */
/**
 * The V20 LARP SRD's specialisation for an infernal Stock NPC of any kind, which
 * opens every Dark Thaumaturgy ritual to it (horatio.rules.stock).
 */
export const INFERNAL_INVESTMENT = "Infernal Investment";

export function allowedPowers(kind: Pick<NpcKind, "any_discipline" | "specializations" | "numina">, disciplines: string[]): string[] {
  const own = kind.numina.map((n) => n.name);
  if (kind.any_discipline) return [...own, ...disciplines];
  const listed = disciplines.filter((d) => kind.specializations.some((p) => (p.endsWith(": *") ? d.startsWith(p.slice(0, -1)) : p === d)));
  return [...own, ...listed];
}

/** The elder specialisation (Issue 1 p. 113; #1382), for an Epic supernatural Stock NPC: its discipline specialisations give elder powers. */
export const ELDER = "Elder";

/** A giant monster's sizes (Issue 1 p. 113), as the server has them (horatio.rules.stock.SIZES). */
export const SIZES: { key: "alpha" | "beta" | "delta" | "omega"; name: string; like: string; attacks: number | null }[] = [
  { key: "alpha", name: "Alpha", like: "a small car", attacks: 3 },
  { key: "beta", name: "Beta", like: "a large car or truck", attacks: 5 },
  { key: "delta", name: "Delta", like: "a semi-trailer or a house", attacks: 10 },
  { key: "omega", name: "Omega", like: "a large building, such as a skyscraper", attacks: null },
];

/** "Takes 2 Physical attacks a round"; "Takes any number of Physical attacks a round". */
export function attacksText(attacks: number | null | undefined): string {
  return attacks == null ? "Takes any number of Physical attacks a round" : `Takes ${attacks} Physical attack${attacks === 1 ? "" : "s"} a round`;
}

/** "Celerity up to 3": a discipline reached to its dots. */
export function expandPower(name: string, dots: number): string {
  return `${name} up to ${dots}`;
}

/** The most members a group of Stock NPCs has (#1056), as the server allows (horatio.rules.stock.GROUP_MAX). */
export const GROUP_MAX = 20;
