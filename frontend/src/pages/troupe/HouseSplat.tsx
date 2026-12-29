import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api, unwrap } from "../../api/client";
import { Segmented } from "../../components/Segmented";
import { useSearchParamsUpdate } from "../../useSearchParamsUpdate";
import { useSplats } from "../character/splats";

/**
 * Which splat's house rules are shown: a troupe keeps its prices, starting
 * points and downtime actions for each splat apart. Vampire always; any other
 * splat the troupe takes, such as Ghoul. The choice is in the address (`?splat=`),
 * so Costs, Starting points and Downtime actions keep it between them.
 */
export function useHouseSplat(troupeId: string): { splat: string; picker: ReactNode } {
  const [params, setParams] = useSearchParamsUpdate();
  const splats = useSplats();
  const troupe = useQuery({
    queryKey: ["troupe", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupeId } } })),
  });
  const offered = (splats.data ?? []).filter((s) => s.splat === "vampire" || troupe.data?.allowed_splats.includes(s.splat));
  const wanted = params.get("splat") ?? "vampire";
  const splat = offered.some((s) => s.splat === wanted) ? wanted : "vampire";
  const choose = (next: string) =>
    setParams(
      (p) => {
        if (next === "vampire") p.delete("splat");
        else p.set("splat", next);
        return p;
      },
      { replace: true },
    );
  const picker =
    offered.length > 1 ? (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-mist">House rules for</span>
        <Segmented label="House rules for" value={splat} options={offered.map((s) => ({ value: s.splat, label: s.label }))} onChange={choose} />
      </div>
    ) : null;
  return { splat, picker };
}
