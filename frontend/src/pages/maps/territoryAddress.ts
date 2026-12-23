import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, unwrap } from "../../api/client";
import type { MapOut, TerritoryOut } from "../../api/types";
import type { SearchParamsChange } from "../../useSearchParamsUpdate";
import type { Place } from "./mapLayers";

/**
 * The feeding territory the map's address asks for (territoryLinks.ts, #1623), once the map
 * is there to show it: `?territory=` brings the map to it with its card open, and `?draw=`
 * starts staff drawing it, or shows it if it is drawn by now. `draw` leaves the address
 * with the drawing, so opening the page again doesn't start another.
 *
 * Returns what to say when it can't be done. A shape the viewer may not see isn't in the
 * map they are given (horatio.maps.seen), so it reads the same as one that isn't there.
 */
export function useTerritoryAddress({
  map,
  troupeId,
  params,
  update,
  ready,
  editable,
  drawing,
  onShow,
  onDraw,
}: {
  map: MapOut;
  troupeId: string;
  params: URLSearchParams;
  update: (change: SearchParamsChange, options?: { replace?: boolean }) => void;
  /** The map is on the screen; and its tools can start. */
  ready: boolean;
  editable: boolean;
  /** A territory chosen beforehand is being drawn. */
  drawing: boolean;
  onShow: (place: Place) => void;
  onDraw: (territory: TerritoryOut) => void;
}): string | null {
  const show = params.get("territory");
  const draw = params.get("draw");
  const wanted = show ?? draw;
  const area = wanted ? map.areas.find((a) => a.kind === "territory" && a.territory_id === wanted) : undefined;
  const draws = !show && !!draw && map.can_edit;
  const list = useQuery({
    queryKey: ["feeding-territories", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/feeding-territories", { params: { path: { troupe_id: troupeId } } })),
    enabled: draws && !area,
  });
  const territory = draws ? list.data?.find((t) => t.id === draw) : undefined;

  // Each address is followed once: what is done on the map after that stays.
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    if (!wanted) return setDone(null);
    if (!ready || done === wanted) return;
    if (area) onShow({ what: "area", area });
    else if (territory && editable) onDraw(territory);
    else return;
    setDone(wanted);
  }, [wanted, ready, editable, done, area?.id, territory?.id]);

  const was = useRef(false);
  useEffect(() => {
    if (was.current && !drawing)
      update(
        (now) => {
          now.delete("draw");
          return now;
        },
        { replace: true },
      );
    was.current = drawing;
  }, [drawing]);

  if (!wanted || !ready || done === wanted || area) return null;
  if (!draws) return "That feeding territory isn't drawn on this map.";
  return list.isFetching || territory ? null : "That feeding territory isn't on the troupe's list, so it can't be drawn.";
}
