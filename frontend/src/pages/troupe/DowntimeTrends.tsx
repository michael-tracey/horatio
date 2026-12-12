import { useQuery } from "@tanstack/react-query";
import { scaleBand, scaleLinear } from "d3-scale";
import { useId } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { TrendCycleOut } from "../../api/types";
import { AxisBottom, AxisLeft, ChartFrame, formatValue, Legend, plotArea, series, useMarks, type ChartTable } from "../../charts";
import { EmptyState } from "../../components/EmptyState";
import { Segmented } from "../../components/Segmented";
import { Badge, Button, ErrorText, Loading, Notice } from "../../components/ui";
import { useDates } from "../../dates";
import { TYPE_NAMES, type InfluenceType } from "../../influence";
import { useSearchParamsUpdate } from "../../useSearchParamsUpdate";
import { cycleStatus } from "./cycles";
import { outOf } from "./downtimeDashboard";
import {
  anyInfluence,
  BASELINES,
  baselineOf,
  breakdown,
  chartsLink,
  comparison,
  cycleWindow,
  focusCycle,
  logLink,
  measures,
  num,
  RECENT,
  shownCycles,
  summaryLinks,
  typeTotal,
  type Baseline,
  type BreakdownRow,
  type Comparison,
  type MeasureRow,
} from "./downtimeTrends";

/*
 * The troupe's trends across downtime cycles (#1432), below the Downtime dashboard: one
 * cycle (the newest, or one staff pick) compared with the baseline they choose, its
 * measures, Elite and Underworld side by side, and a summary of each cycle linking to
 * its work. Loaded with the dashboard, lazily, as it draws with the chart kit.
 */

/** Elite and Underworld wear the colours they wear on the influence log's charts. */
const TYPE_SLOT = { elite: 1, underworld: 2 } as const;
const TYPES: InfluenceType[] = ["elite", "underworld"];

export function DowntimeTrends({ troupeId }: { troupeId: string }) {
  const heading = useId();
  const dates = useDates();
  const trends = useQuery({
    queryKey: ["downtime-trends", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/downtime-trends", { params: { path: { troupe_id: troupeId } } })),
  });
  const [params, updateParams] = useSearchParamsUpdate();
  // Each choice is kept in the address, so a link or a reload keeps it.
  const set = (key: string, value: string | null) =>
    updateParams(
      (now) => {
        if (value === null) now.delete(key);
        else now.set(key, value);
        return now;
      },
      { replace: true },
    );
  const mode = baselineOf(params.get("baseline"));
  const all = params.get("cycles") === "all";

  const header = (
    <div className="min-w-0">
      <h2 id={heading} className="font-display text-xl text-parchment">
        Trends across cycles
      </h2>
      <p className="text-sm text-mist">How the troupe's downtimes are changing from one cycle to the next.</p>
    </div>
  );
  if (trends.isPending) return <Loading />;
  if (trends.error) return <ErrorText error={trends.error} />;
  const cycles = trends.data.cycles;
  if (cycles.length === 0) {
    return (
      <section aria-labelledby={heading} className="flex flex-col gap-3">
        {header}
        <EmptyState title="No trends yet.">Once the troupe's first cycle opens, how each cycle compares with the ones before it shows here.</EmptyState>
      </section>
    );
  }
  const shown = shownCycles(cycles, all);
  const focus = focusCycle(shown, params.get("trend"))!;
  const compared = comparison(cycles, focus, mode);
  const days = cycleWindow(cycles, focus, (iso) => dates.toInput(iso).slice(0, 10));
  const most = Math.max(1, ...shown.flatMap((c) => TYPES.map((t) => c[t].actions)));
  const marks = { focus: focus.id, base: new Set(compared.cycles.map((c) => c.id)) };

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        {header}
        <div className="flex flex-wrap items-center gap-2">
          <Segmented<Baseline> label="Compare with" value={mode} options={BASELINES} onChange={(b) => set("baseline", b === "previous" ? null : b)} />
          {cycles.length > RECENT && (
            <Segmented
              label="Cycles shown"
              value={all ? "all" : "recent"}
              options={[
                { value: "recent", label: `Last ${RECENT}` },
                { value: "all", label: `All ${cycles.length}` },
              ]}
              onChange={(v) => set("cycles", v === "all" ? "all" : null)}
            />
          )}
        </div>
      </div>
      <ComparedLine focus={focus} compared={compared} />
      {cycles.length === 1 && <Notice>Only one cycle so far. Trends show from the second cycle on, compared with the ones before.</Notice>}
      <ul aria-label="Measures compared" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {measures(focus, compared.cycles, troupeId).map((m) => (
          <MeasureCard key={m.key} measure={m} compared={compared} />
        ))}
      </ul>
      <div className="grid gap-4 lg:grid-cols-2">
        <Columns
          title="Taking part, by cycle"
          description={`Participants and the downtimes they submitted in each cycle, oldest first. ${focus.name} is shaded; the cycles it is compared with are outlined.`}
          cycles={shown}
          marks={marks}
          series={[
            { key: "participants", label: "Participants", slot: 1, value: (c) => c.participants },
            { key: "submitted", label: "Submitted", slot: 3, value: (c) => c.submitted, of: (c) => c.participants },
          ]}
        />
        <Columns
          title="Writing, by cycle"
          description={`Responses to write and those written in each cycle, oldest first. ${focus.name} is shaded; the cycles it is compared with are outlined.`}
          cycles={shown}
          marks={marks}
          series={[
            { key: "responses", label: "Responses", slot: 1, value: (c) => c.responses },
            { key: "written", label: "Written", slot: 3, value: (c) => c.written, of: (c) => c.responses },
          ]}
        />
      </div>

      <section aria-label="Elite and Underworld influence" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-base text-gold">Elite and Underworld influence</h3>
            <p className="text-sm text-mist">
              Actions taken, from the influence log: one logged without a cycle counts in the cycle it fell in. Elite and Underworld are counted apart, never added
              together.
            </p>
          </div>
          <nav aria-label="Influence" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <Link to={chartsLink(troupeId)} className="text-gold hover:underline">
              Influence charts
            </Link>
            <Link to={`/troupes/${troupeId}/influence-log`} className="text-gold hover:underline">
              Influence log
            </Link>
          </nav>
        </div>
        {anyInfluence(shown) ? (
          <div className="grid gap-4 lg:grid-cols-2">
            {TYPES.map((t) => (
              <TypePanel key={t} type={t} troupeId={troupeId} focus={focus} compared={compared} shown={shown} most={most} marks={marks} days={days} />
            ))}
          </div>
        ) : (
          <EmptyState title={all || cycles.length <= RECENT ? "No influence logged in any cycle yet." : `No influence logged in the last ${RECENT} cycles.`}>
            Elite and Underworld actions show here, each on its own, once they are in the influence log: logged from downtime answers, spent at games or entered by
            staff.
          </EmptyState>
        )}
      </section>

      <CycleSummaries troupeId={troupeId} cycles={shown} focus={focus} onCompare={(id) => set("trend", id === cycles.at(-1)!.id ? null : id)} />
    </section>
  );
}

/** Which cycle is compared, and with what: always said, whichever baseline is chosen. */
function ComparedLine({ focus, compared }: { focus: TrendCycleOut; compared: Comparison }) {
  const dates = useDates();
  return (
    <div aria-label="Comparison" role="group" className="flex flex-col gap-1 rounded-lg border border-ash bg-dusk px-4 py-3 text-sm">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <strong className="text-parchment">{focus.name}</strong>
        <Badge tone={focus.status === "open" ? "gold" : "mist"}>{cycleStatus(focus.status)}</Badge>
        <span className="text-mist">
          {focus.status === "open" ? "closes" : "closed"} {dates.date(focus.closes_at)}
        </span>
      </p>
      <p className={compared.fellBack ? "text-parchment" : "text-mist"}>{compared.says}</p>
      {focus.status === "open" && <p className="text-xs text-mist">{focus.name} is still taking submissions, so its numbers grow until it closes.</p>}
    </div>
  );
}

/** One measure in the compared cycle: now, its baseline, and the change. The card links to its work. */
function MeasureCard({ measure, compared }: { measure: MeasureRow; compared: Comparison }) {
  const base = compared.cycles.length > 1 ? "Average" : compared.cycles[0]?.name;
  return (
    <li>
      <Link to={measure.to} className="group flex h-full flex-col gap-1 rounded-lg border border-ash bg-dusk p-4 hover:border-gold/60">
        <span className="text-sm text-mist group-hover:text-parchment">{measure.label}</span>
        <strong className="font-display text-2xl text-parchment tabular-nums">{measure.now}</strong>
        {measure.change === null ? (
          <span className="text-sm text-mist">Nothing to compare with yet.</span>
        ) : (
          <>
            <span className="text-sm text-parchment tabular-nums">
              {measure.change} <span className="text-mist">{compared.short}</span>
            </span>
            {measure.points && (
              <span className="text-sm text-parchment tabular-nums">
                {measure.points} <span className="text-mist">of the share</span>
              </span>
            )}
            <span className="text-xs text-mist tabular-nums">
              {base}: {measure.base}
            </span>
          </>
        )}
        <span className="text-xs text-mist">{measure.about}</span>
      </Link>
    </li>
  );
}

type Marks = { focus: string; base: ReadonlySet<string> };
type Series = { key: string; label: string; slot: number; value: (c: TrendCycleOut) => number; of?: (c: TrendCycleOut) => number };

/** A column with a rounded data end and a square baseline end. */
function columnPath(x: number, y: number, w: number, h: number): string {
  if (h <= 0) return "";
  const r = Math.min(3, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

const truncate = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

/**
 * Some measures of each cycle as columns side by side, oldest first, with the compared
 * cycle shaded and its baseline's cycles outlined. `most` sets the scale's top, so two
 * charts drawn to the same `most` can be read against each other.
 */
function Columns({ title, description, cycles, marks, series: shownSeries, most, empty }: { title: string; description: string; cycles: TrendCycleOut[]; marks: Marks; series: Series[]; most?: number; empty?: string }) {
  const mark = useMarks();
  const top = most ?? Math.max(1, ...cycles.flatMap((c) => shownSeries.map((s) => s.value(c))));
  const table: ChartTable = {
    columns: [{ key: "cycle", label: "Cycle" }, ...shownSeries.map((s) => ({ key: s.key, label: s.label, numeric: true }))],
    rows: cycles.map((c) => ({
      cycle: c.name,
      ...Object.fromEntries(shownSeries.map((s) => [s.key, s.of ? outOf(s.value(c), s.of(c)) : s.value(c)])),
    })),
  };
  const nothing = cycles.every((c) => shownSeries.every((s) => s.value(c) === 0));
  return (
    <ChartFrame
      title={title}
      description={description}
      height={220}
      table={table}
      state={nothing ? "empty" : "ready"}
      empty={empty ?? "Nothing in these cycles yet."}
      legend={<Legend items={shownSeries.map((s) => ({ key: s.key, label: s.label, colour: series(s.slot) }))} />}
    >
      {({ width, height }) => {
        const p = plotArea(width, height, { left: 36, top: 12 });
        const x = scaleBand(
          cycles.map((c) => c.id),
          [p.left, p.left + p.width],
        ).padding(0.2);
        const inner = scaleBand(
          shownSeries.map((s) => s.key),
          [0, x.bandwidth()],
        ).paddingInner(0.12);
        const y = scaleLinear([0, top], [p.top + p.height, p.top]).nice();
        const every = Math.max(1, Math.ceil((cycles.length * 72) / Math.max(1, p.width)));
        const name = new Map(cycles.map((c) => [c.id, c.name]));
        return (
          <>
            {cycles.map((c) => {
              const at = (x(c.id) ?? 0) - (x.step() * x.padding()) / 2;
              if (c.id === marks.focus) return <rect key={`m-${c.id}`} x={at} y={p.top} width={x.step()} height={p.height} rx={4} fill="var(--chart-grid)" />;
              if (marks.base.has(c.id))
                return <rect key={`m-${c.id}`} x={at + 1} y={p.top + 1} width={x.step() - 2} height={p.height - 2} rx={4} fill="none" stroke="var(--chart-axis)" strokeDasharray="4 3" />;
              return null;
            })}
            {/* Counts are whole: no ticks between them. */}
            <AxisLeft scale={y} x={p.left} grid={p.width} count={Math.min(4, top)} format={(v: number) => (Number.isInteger(v) ? String(v) : "")} />
            {cycles.flatMap((c) =>
              shownSeries.map((s) => {
                const v = s.value(c);
                const w = Math.min(22, inner.bandwidth());
                const cx = (x(c.id) ?? 0) + (inner(s.key) ?? 0) + inner.bandwidth() / 2;
                const tip = {
                  title: c.name,
                  rows: shownSeries.map((t) => ({ label: t.label, value: t.of ? outOf(t.value(c), t.of(c)) : formatValue(t.value(c)), colour: series(t.slot) })),
                };
                return (
                  <g key={`${c.id}-${s.key}`} {...mark(tip, { x: cx, y: y(v) })}>
                    <rect x={cx - inner.bandwidth() / 2} y={p.top} width={inner.bandwidth()} height={p.height} fill="transparent" />
                    <path d={columnPath(cx - w / 2, y(v), w, y(0) - y(v))} fill={series(s.slot)} />
                  </g>
                );
              }),
            )}
            <AxisBottom scale={x} y={p.top + p.height} format={(id: string) => (cycles.findIndex((c) => c.id === id) % every ? "" : truncate(name.get(id) ?? "", 11))} />
          </>
        );
      }}
    </ChartFrame>
  );
}

/** One influence type in the compared cycle: its actions, by category and specialisation, against the baseline. Never the other type's. */
function TypePanel({
  type,
  troupeId,
  focus,
  compared,
  shown,
  most,
  marks,
  days,
}: {
  type: InfluenceType;
  troupeId: string;
  focus: TrendCycleOut;
  compared: Comparison;
  shown: TrendCycleOut[];
  most: number;
  marks: Marks;
  days: { from?: string; to: string };
}) {
  const total = typeTotal(focus, compared.cycles, type);
  const name = TYPE_NAMES[type];
  const base = compared.cycles.length > 1 ? "Average" : compared.cycles[0]?.name;
  const none = shown.every((c) => c[type].actions === 0);
  return (
    <section aria-label={`${name} influence`} className="flex min-w-0 flex-col gap-3 rounded-lg border border-ash bg-dusk p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="text-base text-parchment">{name}</h4>
        <Link to={logLink(troupeId, type, days)} className="text-sm text-gold hover:underline">
          {name} entries around {focus.name}
        </Link>
      </div>
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <strong className="font-display text-2xl text-parchment tabular-nums" aria-label={`${name} actions in ${focus.name}`}>
          {total.actions}
        </strong>
        <span className="text-sm text-mist">
          {total.actions === 1 ? "action" : "actions"} in {focus.name}, in {total.entries} log {total.entries === 1 ? "entry" : "entries"}
        </span>
      </p>
      {total.change === null ? (
        <p className="text-sm text-mist">Nothing to compare with yet.</p>
      ) : (
        <p className="text-sm tabular-nums">
          {total.change} <span className="text-mist">{compared.short}</span>
          <span className="text-xs text-mist">
            {" "}
            · {base}: {num(total.base ?? 0)}
          </span>
        </p>
      )}
      <Columns
        title={`${name} actions, by cycle`}
        description={`${name} actions in each cycle, oldest first, on the same scale as the other type's.`}
        cycles={shown}
        marks={marks}
        most={most}
        empty={`No ${name} actions logged in these cycles.`}
        series={[{ key: type, label: `${name} actions`, slot: TYPE_SLOT[type], value: (c) => c[type].actions }]}
      />
      {!none && (
        <>
          <BreakdownTable caption={`${name} by category`} first="Category" rows={breakdown(focus, compared.cycles, type, "categories")} type={type} compared={compared} />
          <BreakdownTable
            caption={`${name} by specialisation`}
            first="Specialisation"
            rows={breakdown(focus, compared.cycles, type, "specializations")}
            type={type}
            compared={compared}
            link={(r) => logLink(troupeId, type, days, r.key || undefined)}
          />
        </>
      )}
    </section>
  );
}

/** A type's actions in the compared cycle by category or specialisation: count, share of the type's, baseline and change. */
function BreakdownTable({
  caption,
  first,
  rows,
  type,
  compared,
  link,
}: {
  caption: string;
  first: string;
  rows: BreakdownRow[];
  type: InfluenceType;
  compared: Comparison;
  link?: (row: BreakdownRow) => string;
}) {
  const base = compared.cycles.length > 1 ? "Average" : (compared.cycles[0]?.name ?? "Before");
  const comparing = compared.cycles.length > 0;
  return (
    <div className="min-w-0">
      <h5 className="text-sm text-gold">{caption}</h5>
      {rows.length === 0 ? (
        <p className="text-sm text-mist">No {TYPE_NAMES[type]} actions in this cycle or its baseline.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{caption}</caption>
            <thead>
              <tr className="border-b border-ash text-xs text-mist">
                <th scope="col" className="py-1 pr-2 font-normal">
                  {first}
                </th>
                <th scope="col" className="py-1 pr-2 text-right font-normal">
                  Actions
                </th>
                <th scope="col" className="py-1 pr-2 text-right font-normal">
                  Of {TYPE_NAMES[type]}
                </th>
                {comparing && (
                  <>
                    <th scope="col" className="py-1 pr-2 text-right font-normal">
                      {truncate(base, 14)}
                    </th>
                    <th scope="col" className="py-1 text-right font-normal">
                      Change
                    </th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-b border-ash/60 last:border-0">
                  <td className="py-1 pr-2">
                    {link ? (
                      <Link to={link(r)} className="text-gold hover:underline">
                        {r.label}
                      </Link>
                    ) : (
                      r.label
                    )}
                  </td>
                  <td className="py-1 pr-2 text-right tabular-nums">{r.actions}</td>
                  <td className="py-1 pr-2 text-right tabular-nums">{r.share}</td>
                  {comparing && (
                    <>
                      <td className="py-1 pr-2 text-right tabular-nums">{r.base}</td>
                      <td className="py-1 text-right whitespace-nowrap tabular-nums">{r.change}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Each cycle shown, newest first: its measures, Elite and Underworld apart, and links to its work. */
function CycleSummaries({ troupeId, cycles, focus, onCompare }: { troupeId: string; cycles: TrendCycleOut[]; focus: TrendCycleOut; onCompare: (id: string) => void }) {
  const dates = useDates();
  return (
    <section aria-label="Cycle summaries" className="flex flex-col gap-2">
      <h3 className="text-base text-gold">Cycle summaries</h3>
      <ul className="grid gap-3 md:grid-cols-2">
        {[...cycles].reverse().map((c) => (
          <li key={c.id} aria-label={c.name} className="flex flex-col gap-2 rounded-lg border border-ash bg-dusk p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <h4 className="text-parchment">{c.name}</h4>
                <Badge tone={c.status === "open" ? "gold" : "mist"}>{cycleStatus(c.status)}</Badge>
                <span className="text-xs text-mist">
                  {c.status === "open" ? "closes" : "closed"} {dates.date(c.closes_at)}
                </span>
              </div>
              {c.id === focus.id ? (
                <Badge tone="gold">Compared above</Badge>
              ) : (
                <Button variant="secondary" onClick={() => onCompare(c.id)} aria-label={`Compare ${c.name}`}>
                  Compare
                </Button>
              )}
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt className="text-mist">Participants</dt>
              <dd className="text-right tabular-nums">{c.participants}</dd>
              <dt className="text-mist">Submitted</dt>
              <dd className="text-right tabular-nums">{outOf(c.submitted, c.participants)}</dd>
              <dt className="text-mist">Responses</dt>
              <dd className="text-right tabular-nums">{c.responses}</dd>
              <dt className="text-mist">Written</dt>
              <dd className="text-right tabular-nums">{outOf(c.written, c.responses)}</dd>
              {TYPES.map((t) => (
                <Term key={t} term={`${TYPE_NAMES[t]} actions`} value={c[t].actions} />
              ))}
            </dl>
            <nav aria-label={`${c.name}'s pages`} className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {summaryLinks(troupeId, c.id).map((l) => (
                <Link key={l.label} to={l.to} className="text-gold hover:underline">
                  {l.label}
                </Link>
              ))}
            </nav>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Term({ term, value }: { term: string; value: number }) {
  return (
    <>
      <dt className="text-mist">{term}</dt>
      <dd className="text-right tabular-nums">{value}</dd>
    </>
  );
}
