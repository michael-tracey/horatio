import { useMemo } from "react";
import type { MapOut } from "../../api/types";
import { Notice } from "../../components/ui";
import { overlapping, overlapWords } from "./borders";
import type { Point } from "./mapEdit";

/** A feeding territory's shape overlaps others on the map (#1624): which, before it is saved and after. It never stops a save. */
export function OverlapWarning({ map, points, id }: { map: MapOut; points: Point[]; /** The shape's own, once it is drawn. */ id?: string }) {
  const words = useMemo(() => overlapWords(overlapping(map, points, id)), [map.areas, points, id]);
  if (!words) return null;
  return (
    <div role="note" aria-label="Overlap">
      <Notice>{words} You can leave it so, or drag its points to the other's border.</Notice>
    </div>
  );
}
