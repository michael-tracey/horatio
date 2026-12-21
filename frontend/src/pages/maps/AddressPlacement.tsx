import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { PlacementMapOut, PlacementOut } from "../../api/types";
import { Button, ErrorText } from "../../components/ui";
import { useAction } from "../../hooks";

// While its address is looked up, asked again this often.
const WAITING_MS = 2000;

const NOT_PLACED: readonly PlacementOut["lookup"][] = ["not_found", "outside", "failed", "busy"];

/** The map screen, open on a map, ready to place the location with a tap. */
export function placeLink(placement: Pick<PlacementOut, "troupe_id" | "location_id">, on: PlacementMapOut): string {
  return `/troupes/${placement.troupe_id}/map?map=${on.id}&place=${placement.location_id}`;
}

/** The maps named, as words: "Toronto", "Toronto and Downtown". */
function mapNames(maps: readonly PlacementMapOut[]): string {
  const names = maps.map((m) => m.name);
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Where a Haven or a location is on the troupe's maps, from its address (#1523), under
 * its address on the Haven and location forms: while it is looked up, if it can't be
 * found ("Place it by hand"), the maps it isn't on yet, and "Place from the new
 * address" for a pin moved by hand before the address changed. Says nothing when there
 * is nothing to say: no maps, or world maps not switched on here.
 */
export function AddressPlacement({ locationId }: { locationId: string }) {
  const placement = useQuery({
    queryKey: ["placement", locationId],
    queryFn: () =>
      unwrap(
        api.GET("/api/locations/{location_id}/placement", {
          params: { path: { location_id: locationId } },
        }),
      ),
    refetchInterval: (q) => (q.state.data?.lookup === "waiting" ? WAITING_MS : false),
    retry: false,
  });
  const again = useAction(() =>
    unwrap(
      api.POST("/api/locations/{location_id}/placement/from-address", {
        params: { path: { location_id: locationId } },
      }),
    ),
  );
  const p = placement.data;
  if (!p) return null;
  const notPlaced = NOT_PLACED.includes(p.lookup);
  const byHand = notPlaced ? p.by_hand : null;
  // Maps it isn't on, to place it by hand; not a real-world map it is about to be placed on.
  const unplaced = p.unplaced.filter((m) => m.id !== byHand?.id && !(m.kind === "world" && (p.lookup === "waiting" || p.lookup === "found")));
  if (!p.message && !byHand && unplaced.length === 0 && p.moved.length === 0) return null;
  const link = "inline-flex min-h-11 items-center text-gold underline hover:text-parchment";
  return (
    <div aria-live="polite" aria-label="On the map" role="group" className="flex flex-col gap-1 text-xs">
      {p.message && <p className={notPlaced ? "text-gold" : "text-mist"}>{p.message}</p>}
      {byHand && (
        <Link to={placeLink(p, byHand)} className={link}>
          Place it by hand
        </Link>
      )}
      {p.moved.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-mist">Its pin on {mapNames(p.moved)} was put there by hand, so it stayed where it was when the address changed.</p>
          <Button variant="secondary" className="min-h-11" disabled={again.isPending} onClick={() => again.mutate(undefined)}>
            Place from the new address
          </Button>
        </div>
      )}
      {unplaced.map((m) => (
        <Link key={m.id} to={placeLink(p, m)} className={link}>
          Place it on {m.name}
        </Link>
      ))}
      <ErrorText error={again.error} />
    </div>
  );
}
