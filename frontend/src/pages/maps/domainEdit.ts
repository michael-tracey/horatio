import type { MapAreaOut, MapOut } from "../../api/types";
import type { Point } from "./mapEdit";

/*
 * Domain editors (#1542), the parts with no screen: which domains on a map the viewer
 * edits and how far, which areas their tools may change, and a point added to a shape.
 * The server checks every change again (horatio.maps.may_edit_domain).
 */

export type EditorLevel = "feeding" | "borders";

/** How far the viewer edits the domain: its feeding grounds, its borders too, or not at all. */
export function levelOf(map: Pick<MapOut, "editing">, domainId: string | null | undefined): EditorLevel | null {
  if (!domainId) return null;
  return map.editing.find((d) => d.domain_id === domainId)?.level ?? null;
}

/** The viewer edits a domain on the map, and isn't staff, who edit every one. */
export function editsDomain(map: Pick<MapOut, "can_edit" | "editing">): boolean {
  return !map.can_edit && map.editing.length > 0;
}

/**
 * Whether the viewer's tools may change the area: staff, any; a domain's editor, the
 * border of a domain they edit at the borders level, and the feeding territories
 * inside a domain they edit.
 */
export function mayEditArea(map: Pick<MapOut, "can_edit" | "editing">, area: Pick<MapAreaOut, "id" | "kind"> & { domain_id?: string | null }): boolean {
  if (map.can_edit) return true;
  if (area.kind === "claim") return levelOf(map, area.id) === "borders";
  if (area.kind === "territory") return levelOf(map, area.domain_id) !== null;
  return false;
}

/** A shape with a point added after the one at `at`: halfway to the next, to drag where it goes. */
export function addPoint(points: readonly Point[], at: number): Point[] {
  const here = points[at];
  const next = points[(at + 1) % points.length];
  if (!here || !next) return [...points];
  const middle: Point = [(here[0] + next[0]) / 2, (here[1] + next[1]) / 2];
  return [...points.slice(0, at + 1), middle, ...points.slice(at + 1)];
}

export const LEVEL_WORDS: Record<EditorLevel, string> = {
  feeding: "Feeding grounds",
  borders: "Borders and feeding grounds",
};
