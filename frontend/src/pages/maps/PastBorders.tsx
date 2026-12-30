import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import type { MapAreaOut } from "../../api/types";
import { useToast } from "../../components/Toast";
import { Button, ErrorText, Loading } from "../../components/ui";
import { useDates } from "../../dates";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import { PeriodDates } from "../troupe/PastHolders";
import { periodText } from "../troupe/periods";
import { claimantBody, claimantDraft, ClaimantFields, type ClaimantDraft } from "./ClaimantFields";
import { areaName, type Point } from "./mapEdit";
import { claimantText } from "./mapLayers";
import { ToolIcon } from "./mapParts";

/*
 * A domain claim's border through time (#1638), with who claimed it and whether it was
 * public (#1640), on its panel in the map's Edit tools, for staff alone. Horatio keeps the
 * old one whenever any of these changes; staff draw an older one with the tool that draws
 * every area, then say when it was the border and whose.
 */

type BorderPeriodIn = components["schemas"]["BorderPeriodIn"];
export type BorderPeriodOut = components["schemas"]["BorderPeriodOut"];

const at = "/api/maps/{map_id}/areas/{area_id}/borders";
const one = "/api/maps/{map_id}/areas/{area_id}/borders/{period_id}";

/** A claim's borders, by the API: each change answers with all of them. */
export const bordersApi = {
  list: (map_id: string, area_id: string) => unwrap(api.GET(at, { params: { path: { map_id, area_id } } })),
  add: (map_id: string, area_id: string, body: BorderPeriodIn) => unwrap(api.POST(at, { params: { path: { map_id, area_id } }, body })),
  change: (map_id: string, area_id: string, period_id: string, body: BorderPeriodIn) => unwrap(api.PUT(one, { params: { path: { map_id, area_id, period_id } }, body })),
  remove: (map_id: string, area_id: string, period_id: string) => unwrap(api.DELETE(one, { params: { path: { map_id, area_id, period_id } } })),
};

/** A border as the API takes it, to put it back. */
export const borderIn = (p: BorderPeriodOut): BorderPeriodIn => ({ starts_on: p.starts_on, ends_on: p.ends_on, points: p.points, ...claimantBody(claimantDraft(p)) });

/** Whose it was, in a few words: "Camarilla", "Jacques, Baron, secret". */
const whose = (p: BorderPeriodOut) => `${claimantText(p.claimant)}${p.public ? "" : ", secret"}`;

/** Saying what changed, with Undo. */
function useSaid() {
  const toast = useToast();
  const undo = useAction(async (back: () => Promise<unknown>) => {
    await back();
    toast({ message: "Undone." });
  });
  const said = (message: string, back: () => Promise<unknown>) => toast({ message, action: { label: "Undo", onClick: () => undo.mutate(back) } });
  return { said, error: undo.error };
}

/** The claim's borders, one after another, on its panel. */
export function PastBorders({ mapId, troupeId, area, onDraw }: { mapId: string; troupeId: string; area: MapAreaOut; onDraw: () => void }) {
  const { day } = useDates();
  const { said, error } = useSaid();
  // Asked again as the border moves, or its claimant changes.
  const list = useQuery({ queryKey: ["claim-borders", area.id, area.points, area.claimant, area.public], queryFn: () => bordersApi.list(mapId, area.id), placeholderData: (previous) => previous });
  const [dating, setDating] = useState<({ id: string; current: boolean; starts_on: string; ends_on: string } & ClaimantDraft) | null>(null);
  const change = useAction(async (d: NonNullable<typeof dating>) => {
    const was = list.data!.find((p) => p.id === d.id)!;
    await bordersApi.change(mapId, area.id, d.id, { starts_on: d.starts_on || null, ends_on: d.ends_on || null, ...claimantBody(d) });
    said(`Corrected a border of ${areaName(area)}.`, () => bordersApi.change(mapId, area.id, d.id, borderIn(was)));
  }, [["claim-borders", area.id]], { done: (_, d) => setDating((now) => kept(now, d, null)) });
  const remove = useAction(async (p: BorderPeriodOut) => {
    await bordersApi.remove(mapId, area.id, p.id);
    said(`Took out an older border of ${areaName(area)}.`, () => bordersApi.add(mapId, area.id, borderIn(p)));
  });
  return (
    <section aria-label="Its border through time" className="flex flex-col gap-2 border-t border-ash pt-3">
      <h4 className="font-display text-gold">Its border through time</h4>
      <p className="text-xs text-mist">
        Only staff see this list. Horatio keeps the old border and claimant whenever either changes. If players may look back through the map (Setup › The world), they see the public ones there.
      </p>
      {list.isPending ? (
        <Loading compact />
      ) : (
        <ul aria-label="Borders" className="flex flex-col divide-y divide-ash/60">
          {list.data?.map((p) => {
            const when = periodText(p, day, area);
            return (
              <li key={p.id} aria-label={when} className="flex flex-wrap items-center gap-x-2 py-1">
                <span className="min-w-0 flex-1 basis-40">
                  {when}
                  <span className="block text-mist wrap-anywhere">{whose(p)}</span>
                </span>
                {!dating && (
                  <span className="flex">
                    <Button
                      variant="ghost"
                      className="min-h-11"
                      aria-label={`Correct the border: ${when}`}
                      onClick={() => setDating({ id: p.id, current: p.current, starts_on: p.starts_on ?? "", ends_on: p.ends_on ?? "", ...claimantDraft(p) })}
                    >
                      Correct
                    </Button>
                    {!p.current && (
                      <Button variant="ghost" className="min-h-11" aria-label={`Take out the border: ${when}`} disabled={remove.isPending} onClick={() => remove.mutate(p)}>
                        Take out
                      </Button>
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {dating ? (
        <form
          aria-label="Correct the border"
          className="flex flex-col gap-3 rounded-md border border-ash p-3"
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate(dating);
          }}
        >
          <PeriodDates value={dating} current={dating.current} set={(c) => setDating({ ...dating, ...c })} />
          {/* The one it has now is the claim's own, changed above. */}
          {!dating.current && <ClaimantFields troupeId={troupeId} draft={dating} set={(c) => setDating((d) => d && { ...d, ...c })} />}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11" disabled={change.isPending}>
              Save the border
            </Button>
            <Button type="button" variant="ghost" className="min-h-11" onClick={() => setDating(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button variant="secondary" className="min-h-11 self-start" onClick={onDraw}>
          <ToolIcon name="shape" />
          Draw an older border
        </Button>
      )}
      <ErrorText error={list.error ?? change.error ?? remove.error ?? error} />
    </section>
  );
}

/** An older border just drawn: when it was the claim's, and who claimed it then, offered as it is now. */
export function NewOldBorder({ mapId, troupeId, area, points, onCancel, onDone }: { mapId: string; troupeId: string; area: MapAreaOut; points: Point[]; onCancel: () => void; onDone: () => void }) {
  const { said, error } = useSaid();
  const [dates, setDates] = useState({ starts_on: "", ends_on: "" });
  const [claimed, setClaimed] = useState(() => claimantDraft(area));
  const add = useAction(async () => {
    const before = await bordersApi.list(mapId, area.id);
    const after = await bordersApi.add(mapId, area.id, { starts_on: dates.starts_on || null, ends_on: dates.ends_on || null, points, ...claimantBody(claimed) });
    const added = after.find((p) => !before.some((b) => b.id === p.id))!;
    said(`Added an older border of ${areaName(area)}.`, () => bordersApi.remove(mapId, area.id, added.id));
  }, [["claim-borders", area.id]], { done: onDone });
  return (
    <form
      aria-label="The older border"
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate(undefined);
      }}
    >
      <h3 className="font-display text-base text-gold wrap-anywhere">An older border of {areaName(area)}</h3>
      <PeriodDates value={dates} current={false} set={(c) => setDates({ ...dates, ...c })} />
      <ClaimantFields troupeId={troupeId} draft={claimed} set={(c) => setClaimed((d) => ({ ...d, ...c }))} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={add.isPending || !dates.ends_on}>
          <ToolIcon name="save" />
          Save the older border
        </Button>
        <Button type="button" variant="ghost" className="min-h-11" onClick={onCancel}>
          <ToolIcon name="close" />
          Cancel
        </Button>
      </div>
      <ErrorText error={add.error ?? error} />
    </form>
  );
}
