import { useQuery } from "@tanstack/react-query";
import { useId, type MouseEvent } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { CycleSummaryOut, CycleTerritoriesOut, MapAreaOut, TerritoryUseOut } from "../../api/types";
import { Button, ErrorText, Loading, Notice, Select } from "../../components/ui";
import type { SearchParamsChange } from "../../useSearchParamsUpdate";
import { cyclePath } from "../troupe/cycles";
import { fedText, notDrawn, patrolText, plate, PLATE_BELOW, PLATE_FONT, PLATE_HEIGHT, poacherText, SIGN_SIZE, SIGNS, signsOf, type FeedingMark, type FeedingSign } from "./feedingMarks";
import type { Chosen } from "./mapLayers";

/*
 * Staff see a downtime cycle's feeding on the map (#1626). The page's address says which
 * cycle (`?feeding=<cycle id>`), so the cycle's Feeding tab can link to it. Nobody else is
 * offered it, and the server refuses them: it is asked for by the Feeding tab's own rule.
 */

/** Shows the cycle's feeding on the map, or none (""). */
const showing =
  (cycleId: string): SearchParamsChange =>
  (now) => {
    if (cycleId) now.set("feeding", cycleId);
    else now.delete("feeding");
    return now;
  };

export type CycleFeeding = {
  /** The viewer may choose a cycle here. */
  offered: boolean;
  /** The troupe's cycles that have opened, the latest first; undefined while they load. */
  cycles: CycleSummaryOut[] | undefined;
  /** The one asked for, "" for none. */
  asked: string;
  choose: (cycleId: string) => void;
  data: CycleTerritoriesOut | undefined;
  error: unknown;
};

/** The cycle's feeding the address asks for, for staff at their own map of a troupe that plays feeding territories (`offered`). */
export function useCycleFeeding(troupeId: string, offered: boolean, params: URLSearchParams, update: (change: SearchParamsChange, options?: { replace?: boolean }) => void): CycleFeeding {
  const asked = offered ? (params.get("feeding") ?? "") : "";
  const cycles = useQuery({
    queryKey: ["cycles", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/cycles", { params: { path: { troupe_id: troupeId } } })),
    enabled: offered,
  });
  const opened = cycles.data?.filter((c) => c.status !== "draft");
  const known = !!opened?.some((c) => c.id === asked);
  const feeding = useQuery({
    queryKey: ["feeding", asked, "territories"],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/feeding/territories", { params: { path: { cycle_id: asked } } })),
    enabled: known,
  });
  return {
    offered,
    cycles: opened,
    asked,
    choose: (cycleId) => update(showing(cycleId), { replace: true }),
    data: known ? feeding.data : undefined,
    error: cycles.error ?? (known ? feeding.error : null),
  };
}

/** Among the layers: which cycle's feeding to show, off to begin with. */
export function ChooseCycle({ feeding }: { feeding: CycleFeeding }) {
  const id = useId();
  const { cycles } = feeding;
  if (!cycles) return null;
  return (
    <div className="mt-2 flex flex-col gap-1 border-t border-ash pt-3 text-sm">
      <label htmlFor={id}>Feeding in a cycle</label>
      {cycles.length ? (
        <Select id={id} className="min-h-11" value={cycles.some((c) => c.id === feeding.asked) ? feeding.asked : ""} onChange={(e) => feeding.choose(e.target.value)}>
          <option value="">Off</option>
          {cycles.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      ) : (
        <p className="text-mist">No downtime cycle has opened yet.</p>
      )}
    </div>
  );
}

function Sign({ sign }: { sign: FeedingSign }) {
  return (
    <span className="inline-flex items-center gap-1">
      <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke={`var(--color-${SIGNS[sign].colour})`} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" className="size-4 shrink-0">
        <path d={SIGNS[sign].icon} />
      </svg>
      {SIGNS[sign].word}
    </span>
  );
}

const TAB_LINK = "inline-flex min-h-11 items-center text-gold underline hover:text-parchment";

/** Over the map while a cycle's feeding is on it: whose, what the marks mean, and the way to put it away. `then`: the map is on a day gone by, which has none. */
export function FeedingBar({ feeding, troupeId, then }: { feeding: CycleFeeding; troupeId: string; then: boolean }) {
  const { asked, cycles, data, error } = feeding;
  if (!asked) return null;
  const cycle = cycles?.find((c) => c.id === asked);
  const hide = (
    <Button variant="secondary" className="min-h-11" onClick={() => feeding.choose("")}>
      Hide feeding
    </Button>
  );
  if (error || (cycles && !cycle))
    return (
      <div className="flex flex-wrap items-center gap-3">
        {error ? <ErrorText error={error} /> : <Notice>That downtime cycle isn't one of this troupe's, or hasn't opened yet.</Notice>}
        {hide}
      </div>
    );
  if (!cycle || !data) return <Loading compact />;
  return (
    <section aria-label="Feeding in a cycle" className="flex flex-col gap-1 rounded-lg border border-ash bg-dusk p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-48 flex-1 text-parchment">
          Feeding in <strong className="font-display text-base text-gold wrap-anywhere">{cycle.name}</strong>
        </p>
        <Link to={cyclePath(troupeId, cycle.id, "feeding")} className={TAB_LINK}>
          Open the Feeding tab
        </Link>
        {hide}
      </div>
      {then ? (
        <p className="text-mist">A cycle's feeding is shown on today's map only: it comes back with today.</p>
      ) : (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-mist">
          <span>How many fed, of its vessels.</span>
          {(["crowded", "poached", "patrolled"] as const).map((s) => (
            <Sign key={s} sign={s} />
          ))}
          <span>Submitted downtimes only.</span>
        </p>
      )}
    </section>
  );
}

/** What came of a territory in the cycle, naming everyone: on its card, in the List and beside the map. */
export function FeedingAbout({ use, cycleName }: { use: TerritoryUseOut; cycleName: string }) {
  const signs = signsOf(use);
  const patrols = patrolText(use);
  return (
    <div role="group" aria-label={`Feeding in ${cycleName}`} className="flex flex-col gap-1">
      <p className="text-parchment wrap-anywhere">{fedText(use)}</p>
      {signs.length > 0 && (
        <p className="flex flex-wrap gap-x-3 gap-y-1">
          {signs.map((s) => (
            <Sign key={s} sign={s} />
          ))}
        </p>
      )}
      {!!use.fed?.length && (
        <ul aria-label="Who fed here" className="list-disc pl-5 text-mist">
          {use.fed.map((f) => (
            <li key={f.character_id} className="wrap-anywhere">
              <span className="text-parchment">{f.character_name}</span>
              {f.poaching && `, ${poacherText(f, !!patrols)}`}
            </li>
          ))}
        </ul>
      )}
      {patrols && <p className="text-mist wrap-anywhere">{patrols}</p>}
    </div>
  );
}

/** The use of a territory's shape, on its card and in the List: nothing for any other area, or one the cycle says nothing of. */
export function AreaFeeding({ area, data, troupeId }: { area: MapAreaOut; data: CycleTerritoriesOut; troupeId?: string }) {
  const use = area.kind === "territory" ? data.territories.find((t) => t.id === area.territory_id) : undefined;
  if (!use) return null;
  return (
    <div className="mt-1 flex flex-col border-t border-ash pt-2">
      <p className="text-mist wrap-anywhere">In {data.cycle_name}:</p>
      <FeedingAbout use={use} cycleName={data.cycle_name} />
      {troupeId && (
        <Link to={cyclePath(troupeId, data.cycle_id, "feeding")} className={TAB_LINK}>
          Open the Feeding tab
        </Link>
      )}
    </div>
  );
}

/** By the map: the territories with no shape on it, so none is missed. */
export function NotOnTheMap({ data, areas }: { data: CycleTerritoriesOut; areas: readonly MapAreaOut[] }) {
  const id = useId();
  const missing = notDrawn(areas, data.territories);
  if (!missing.length) return null;
  return (
    <section aria-labelledby={id} className="rounded-lg border border-ash bg-dusk p-3 text-sm">
      <h3 id={id} className="font-display text-base text-gold">
        Feeding territories not on this map
      </h3>
      <ul className="flex flex-col divide-y divide-ash">
        {missing.map((use) => (
          <li key={use.id} aria-label={use.name} className="py-2">
            <p className="font-display text-gold wrap-anywhere">{use.name}</p>
            <FeedingAbout use={use} cycleName={data.cycle_name} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The plates on a picture map. `px` is a screen pixel in the picture's own; `puts` takes a tap that is placing a pin. Each territory's own button says it in words. */
export function FeedingPlates({
  marks,
  image,
  px,
  onChoose,
  puts,
}: {
  marks: readonly FeedingMark[];
  image: { width: number; height: number };
  px: number;
  onChoose: (chosen: Chosen) => void;
  puts: (e: MouseEvent) => boolean;
}) {
  return marks.map((m) => {
    const at = plate(m);
    return (
      <g
        key={m.id}
        aria-hidden
        data-feeding={m.id}
        transform={`translate(${m.x * image.width},${m.y * image.height}) scale(${px}) translate(${-at.width / 2},${PLATE_BELOW})`}
        className="cursor-pointer"
        onClick={(e) => {
          e.stopPropagation();
          if (!puts(e)) onChoose({ what: "area", id: m.id });
        }}
      >
        <rect width={at.width} height={PLATE_HEIGHT} rx={5} fill="var(--color-night)" stroke="var(--color-parchment)" strokeWidth={1.5} />
        <text x={at.text} y={PLATE_HEIGHT / 2} style={{ font: PLATE_FONT }} textAnchor="middle" dominantBaseline="central" fill="var(--color-parchment)">
          {m.count}
        </text>
        {m.signs.map((sign, i) => (
          <path
            key={sign}
            data-sign={sign}
            d={SIGNS[sign].icon}
            transform={`translate(${at.signs[i]},${(PLATE_HEIGHT - SIGN_SIZE) / 2}) scale(${SIGN_SIZE / 24})`}
            fill="none"
            stroke={`var(--color-${SIGNS[sign].colour})`}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
      </g>
    );
  });
}
