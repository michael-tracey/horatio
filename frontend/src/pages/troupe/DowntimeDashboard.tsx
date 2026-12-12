import { useQuery } from "@tanstack/react-query";
import { useId, type MouseEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { api, unwrap } from "../../api/client";
import type { Progress } from "../../api/types";
import { ChartFrame, Legend, series, useMarks, type ChartTable } from "../../charts";
import { EmptyState } from "../../components/EmptyState";
import { Segmented } from "../../components/Segmented";
import { Badge, ErrorText, Loading, Notice } from "../../components/ui";
import { useDates } from "../../dates";
import { useSearchParamsUpdate } from "../../useSearchParamsUpdate";
import { cyclePath, cycleStatus, kindLabels, timeLeft } from "./cycles";
import { deliveryPlan } from "./delivery";
import {
  assigneeRows,
  currentCycle,
  cycleLinks,
  dashboardCycles,
  kindRows,
  nothingWaiting,
  outOf,
  percent,
  rowLine,
  STATE_NAMES,
  STATES,
  tiles,
  waiting,
  type Row,
  type State,
  type Tile,
} from "./downtimeDashboard";
import { DowntimeTrends } from "./DowntimeTrends";

/*
 * The Downtime dashboard (#1431): the first thing a troupe's storytellers and assistant
 * storytellers see in Downtimes, above the list of cycles. It says how the current cycle
 * is going, and links each measure to the work it counts. It draws with the chart kit, so
 * it loads apart (lazy), with d3. The troupe's trends across cycles (#1432) follow it.
 */

/** Each state keeps one categorical slot in every bar here. */
const STATE_SLOT: Record<State, number> = { written: 3, assigned: 1, unassigned: 4 };

type CycleSummary = { id: string; name: string; status: string; closes_at: string; grace_ends_at: string };

export function DowntimeDashboard({ troupeId }: { troupeId: string }) {
  const heading = useId();
  const cycles = useQuery({
    queryKey: ["cycles", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/cycles", { params: { path: { troupe_id: troupeId } } })),
  });
  const [params, updateParams] = useSearchParamsUpdate();
  if (cycles.isPending) return <Loading />;
  if (cycles.error) return <ErrorText error={cycles.error} />;
  const shown = dashboardCycles(cycles.data);
  const current = currentCycle(cycles.data, params.get("cycle"));
  const draft = cycles.data.find((c) => c.status === "draft");
  return (
    <>
      <section aria-labelledby={heading} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="font-sans text-xs tracking-wide text-mist uppercase">{current?.status === "complete" ? "Last cycle" : "Current cycle"}</p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h2 id={heading} className="font-display text-xl text-parchment">
                {current ? current.name : "Downtime dashboard"}
              </h2>
              {current && <Badge tone={current.status === "open" ? "gold" : "mist"}>{cycleStatus(current.status)}</Badge>}
            </div>
          </div>
          {shown.length > 1 && current && (
            <Segmented
              label="Cycle under way"
              value={current.id}
              options={shown.map((c) => ({ value: c.id, label: c.name }))}
              onChange={(id) =>
                updateParams(
                  (now) => {
                    now.set("cycle", id);
                    return now;
                  },
                  { replace: true },
                )
              }
            />
          )}
        </div>
        {current ? (
          <CurrentCycle troupeId={troupeId} cycle={current} />
        ) : draft ? (
          <EmptyState
            title={`${draft.name} is a draft.`}
            action={
              <Link to={cyclePath(troupeId, draft.id)} className="text-sm text-gold hover:underline">
                Go to the draft
              </Link>
            }
          >
            Once it opens for submissions, how it's going shows here: who has submitted, and which responses are still to assign and write.
          </EmptyState>
        ) : (
          <EmptyState title="Nothing to follow yet.">
            Once the troupe's first cycle opens, how it's going shows here: who has submitted, and which responses are still to assign and write.
          </EmptyState>
        )}
      </section>
      {/* The troupe's trends across cycles (#1432). */}
      <DowntimeTrends troupeId={troupeId} />
    </>
  );
}

function CurrentCycle({ troupeId, cycle }: { troupeId: string; cycle: CycleSummary }) {
  const path = { params: { path: { cycle_id: cycle.id } } };
  const dates = useDates();
  const progress = useQuery({
    queryKey: ["progress", cycle.id],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/progress", path)),
  });
  // The cycle itself, for what the troupe's rules call each kind of action.
  const detail = useQuery({
    queryKey: ["cycle", cycle.id],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}", path)),
  });
  // Once closed, what is written and ready to go to the players.
  const deliveries = useQuery({
    queryKey: ["deliveries", cycle.id],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/deliveries", path)),
    enabled: cycle.status === "closed",
  });
  if (progress.isPending) return <Loading />;
  if (progress.error) return <ErrorText error={progress.error} />;
  const p = progress.data;
  const labels = kindLabels(
    p.kinds.map((k) => k.kind),
    detail.data?.action_kinds ?? {},
  );
  const ready = deliveries.data ? deliveryPlan(deliveries.data.participants).ready.length : undefined;
  const lines = waiting(p, cycle, troupeId, ready);
  const when =
    cycle.status === "open"
      ? timeLeft(cycle.closes_at, cycle.grace_ends_at, (at) => dates.due(at))
      : cycle.status === "closed"
        ? "Closed to submissions: responses are being written and delivered."
        : "Complete: every response delivered.";
  return (
    <>
      <div className="flex flex-col gap-2">
        <p className="text-sm text-mist">{when}</p>
        <nav aria-label="This cycle" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {cycleLinks(troupeId, cycle.id).map((l) => (
            <Link key={l.label} to={l.to} className="text-gold hover:underline">
              {l.label}
            </Link>
          ))}
        </nav>
      </div>
      {p.participants === 0 && <Notice>No one is taking part in this cycle, so there is nothing to submit or write.</Notice>}
      <ul aria-label="At a glance" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {tiles(p, troupeId, cycle.id).map((t) => (
          <TileCard key={t.key} tile={t} />
        ))}
      </ul>
      {cycle.status === "open" && p.responses > 0 && (
        <p className="text-xs text-mist">Responses come in as players submit, so the number of responses grows until the cycle closes.</p>
      )}
      <WaitingCard p={p} status={cycle.status} lines={lines} />
      <div className="grid gap-4 lg:grid-cols-2">
        <StateChart
          title="Responses by kind"
          description="Each kind of action or question in the form, by where its responses stand. Choose a kind for its responses."
          rows={kindRows(p, labels, troupeId, cycle.id)}
        />
        <StateChart
          title="Responses by who has them"
          description="Who each response is with, whether written or still to write: Unassigned, Any narrator (any of the troupe's narrators can take it) or a staff member. Choose one for their responses."
          rows={assigneeRows(p, troupeId, cycle.id)}
        />
      </div>
    </>
  );
}

/** One measure: its count out of what, the percentage, a bar, and what it means. The whole tile is its link. */
function TileCard({ tile }: { tile: Tile }) {
  const p = percent(tile.count, tile.of);
  return (
    <li>
      <Link to={tile.to} className="group flex h-full flex-col gap-1 rounded-lg border border-ash bg-dusk p-4 hover:border-gold/60">
        <span className="text-sm text-mist group-hover:text-parchment">{tile.label}</span>
        <span className="flex flex-wrap items-baseline gap-x-1.5">
          <strong className="font-display text-2xl text-parchment tabular-nums">{tile.count}</strong>
          <span className="text-sm text-mist tabular-nums">
            of {tile.of} {tile.unit}
          </span>
          {p !== null && <span className="text-sm text-parchment tabular-nums">· {p}%</span>}
        </span>
        <span
          role="progressbar"
          aria-label={tile.label}
          aria-valuemin={0}
          aria-valuemax={tile.of}
          aria-valuenow={tile.count}
          aria-valuetext={outOf(tile.count, tile.of)}
          className="h-1.5 overflow-hidden rounded bg-ash"
        >
          <span className="block h-full bg-gold" style={{ width: `${p ?? 0}%` }} />
        </span>
        <span className="text-xs text-mist">{tile.of === 0 ? `No ${tile.unit} yet.` : tile.about}</span>
      </Link>
    </li>
  );
}

function WaitingCard({ p, status, lines }: { p: Progress; status: string; lines: ReturnType<typeof waiting> }) {
  return (
    <section aria-label="Still waiting" className="rounded-lg border border-ash bg-dusk p-4 sm:p-5">
      <h3 className="text-base text-gold">Still waiting</h3>
      {lines.length === 0 ? (
        <p className="mt-1 text-sm text-mist">{nothingWaiting(p, status)}</p>
      ) : (
        <ul className="mt-2 divide-y divide-ash text-sm">
          {lines.map((l) => (
            <li key={l.key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
              <span>{l.text}</span>
              <Link to={l.to} className="text-gold hover:underline">
                {l.link}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A link inside a chart's SVG that goes where a router Link would, without reloading the page. */
function ChartLink({ to, label, children }: { to: string; label: string; children: ReactNode }) {
  const navigate = useNavigate();
  const go = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} onClick={go} aria-label={label} className="chart-link">
      {children}
    </a>
  );
}

const ROW = 46;
const BAR = 14;
/** About how wide a character of the chart's 12px labels is, to shorten a long name. */
const CHAR = 7;

function shorten(text: string, room: number): string {
  const most = Math.max(4, Math.floor(room / CHAR));
  return text.length > most ? `${text.slice(0, most - 1)}…` : text;
}

/**
 * Responses by kind or by who has them (#1431): a bar each, written, then assigned,
 * then unassigned, as long as its share of the largest, with "3 of 5 written (60%)"
 * beside its name, which links to that row's responses.
 */
function StateChart({ title, description, rows }: { title: string; description: string; rows: Row[] }) {
  const mark = useMarks();
  const most = Math.max(1, ...rows.map((r) => r.total));
  const table: ChartTable = {
    columns: [
      { key: "label", label: "Of" },
      ...STATES.map((s) => ({ key: s, label: STATE_NAMES[s], numeric: true })),
      { key: "total", label: "Responses", numeric: true },
      { key: "done", label: "Written", numeric: true },
    ],
    rows: rows.map((r) => ({ label: r.label, ...Object.fromEntries(STATES.map((s) => [s, r[s]])), total: r.total, done: `${percent(r.written, r.total) ?? 0}%` })),
  };
  return (
    <ChartFrame
      title={title}
      description={description}
      height={rows.length * ROW}
      table={table}
      state={rows.length === 0 ? "empty" : "ready"}
      empty="No responses yet: they come as players submit their downtimes."
      legend={<Legend items={STATES.map((s) => ({ key: s, label: STATE_NAMES[s], colour: series(STATE_SLOT[s]), mark: "rect" as const }))} />}
    >
      {({ width }) =>
        rows.map((r, i) => {
          const top = i * ROW;
          const line = rowLine(r);
          const room = width - line.length * 6.5 - 12;
          let x = 0;
          const tip = {
            title: r.label,
            rows: STATES.filter((s) => r[s] > 0).map((s) => ({ label: STATE_NAMES[s].toLowerCase(), value: outOf(r[s], r.total), colour: series(STATE_SLOT[s]) })),
          };
          const length = (width * r.total) / most;
          return (
            <g key={r.key}>
              <ChartLink to={r.to} label={r.label}>
                <title>{`${r.label}: ${line}`}</title>
                <text x={0} y={top + 14} style={{ fill: "var(--color-gold)", fontSize: 12 }}>
                  {shorten(r.label, room)}
                </text>
              </ChartLink>
              <text x={width} y={top + 14} textAnchor="end" style={{ fill: "var(--chart-ink-secondary)", fontSize: 11, fontVariantNumeric: "tabular-nums" }}>
                {line}
              </text>
              <g {...mark(tip, { x: Math.min(width - 20, length), y: top + 20 })}>
                <rect x={0} y={top + 20} width={width} height={BAR} fill="transparent" />
                {STATES.map((s) => {
                  const w = (width * r[s]) / most;
                  const at = x;
                  x += w;
                  return w > 0 ? <rect key={s} x={at} y={top + 20} width={Math.max(1, w - 1.5)} height={BAR} rx={2} fill={series(STATE_SLOT[s])} /> : null;
                })}
              </g>
            </g>
          );
        })
      }
    </ChartFrame>
  );
}
