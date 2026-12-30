import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "./api/client";
import type { TroupeOut } from "./api/types";
import { datesFor, useDates } from "./dates";

/*
 * Today, for what the troupe dates (#1746): when a place ends, a status is given, a breach
 * happens. The API judges those by the troupe's clock, so a day taken from the device, or from
 * the person's own time zone, can be the wrong one for part of every day.
 */

/** The day it is on the clock the troupe's rules go by (horatio.troupe_zones.rule_day): the zone it chose, or UTC. `null` is no troupe. */
export function ruleDay(troupe: Pick<TroupeOut, "time_zone_set"> | null, now: Date = new Date()): string {
  return datesFor({ time_zone: troupe?.time_zone_set ?? "UTC", date_format: "iso", clock: "24" }).toInput(now).slice(0, 10);
}

/**
 * What gives the troupe's day whenever it is asked, as the API writes a day: "2026-12-21". Until
 * the troupe is read, or if it can't be, the person's own day, which is as near as can be known.
 */
export function useTroupeDay(troupeId: string | null | undefined): () => string {
  const dates = useDates();
  const troupe = useQuery({
    queryKey: ["troupe", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupeId! } } })),
    enabled: !!troupeId,
  });
  return () => (troupeId && !troupe.data ? dates.toInput(new Date()).slice(0, 10) : ruleDay(troupe.data ?? null));
}
