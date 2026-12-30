import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { api, unwrap } from "../../api/client";
import type { CycleOut, StaffMember, WorkItemOut } from "../../api/types";
import { ResponseEditor } from "../../components/ResponseEditor";
import { useToast } from "../../components/Toast";
import { Button, Empty, ErrorText, Select } from "../../components/ui";
import { useWidePage } from "../../components/widePage";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import { roleLabel } from "./roles";
import { useSearchParamsUpdate } from "../../useSearchParamsUpdate";
import { useLoaded } from "../../loaded";
import { kindLabels } from "./cycles";
import {
  assigneeOf,
  byCharacter,
  byStep,
  filterFromParams,
  filterParams,
  keywordsOf,
  kindsOf,
  questionsOf,
  responsesCount,
  shows,
  STATUS_NAMES,
  type ResponseFilter,
  type Status,
} from "./responsesList";

/**
 * Every response in a cycle, for storytellers and assistants to share out and
 * write: by character, each folding away, filtered by status, by who has it, by
 * question and by kind, and ticked to assign several in one go. The filter is in the
 * address, so the Downtime dashboard links straight to the work it counts (#1431).
 */
export function ResponsesTab({ cycle }: { cycle: CycleOut }) {
  useWidePage();
  const [params, updateParams] = useSearchParamsUpdate();
  const filter = filterFromParams(params);
  // By character, or in the troupe's resolution order, step by step (#509).
  const [inOrder, setInOrder] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const items = useQuery({
    queryKey: ["responses", cycle.id],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/responses", { params: { path: { cycle_id: cycle.id } } })),
  });
  const staff = useQuery({
    queryKey: ["staff", cycle.troupe_id],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/staff", { params: { path: { troupe_id: cycle.troupe_id } } })),
  });
  // A link to one response, from the Aimed at tab or an item's history (#508), shows it once the list is here.
  const { hash } = useLocation();
  const loaded = !!items.data;
  useEffect(() => {
    if (loaded && hash.startsWith("#response-")) document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [loaded, hash]);
  const found = useLoaded(items);
  if (found.instead) return found.instead;

  // What is ticked is always among what shows: a new filter starts afresh.
  const setFilter = (next: Partial<ResponseFilter>) => {
    updateParams((now) => filterParams(next, now), { replace: true });
    setSelected(new Set());
  };
  const all = found.data;
  const shown = all.filter((i) => shows(i, filter));
  const groups = inOrder
    ? byStep(shown).map((g) => ({ characterId: `step-${g.step}`, name: `${g.step}. ${g.name}`, items: g.items }))
    : byCharacter(shown);
  const questions = questionsOf(all);
  const keywords = keywordsOf(all);
  const kinds = kindsOf(all);
  const kindNames = kindLabels(kinds.includes(filter.kind) || !filter.kind ? kinds : [...kinds, filter.kind], cycle.action_kinds ?? {});
  const members = staff.data ?? [];
  const tick = (ids: string[], on: boolean) =>
    setSelected((now) => {
      const next = new Set(now);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const shownIds = shown.map((i) => i.id);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        {(["all", "unassigned", "assigned", "written"] as const).map((f: Status) => (
          <Button
            key={f}
            variant={f === filter.status ? "secondary" : "ghost"}
            // The chosen one says so to screen readers too, not by its look alone (#1447).
            aria-pressed={f === filter.status}
            onClick={() => setFilter({ status: f })}
          >
            {STATUS_NAMES[f]} ({f === "all" ? all.length : all.filter((i) => i.status === f).length})
          </Button>
        ))}
      </div>
      {all.length > 0 && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex max-w-full flex-col gap-1 text-sm text-mist">
            Who has it
            <Select className="w-auto max-w-full" value={filter.assignee} onChange={(e) => setFilter({ assignee: e.target.value })}>
              <option value="">Anyone</option>
              <AssigneeOptions staff={members} />
            </Select>
          </label>
          {questions.length > 1 && (
            <label className="flex max-w-full flex-col gap-1 text-sm text-mist">
              Question
              <Select className="w-auto max-w-full" value={filter.question} onChange={(e) => setFilter({ question: e.target.value })}>
                <option value="">Every question</option>
                {questions.map((q) => (
                  <option key={q} value={q}>
                    {q}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {(kinds.length > 1 || filter.kind) && (
            <label className="flex max-w-full flex-col gap-1 text-sm text-mist">
              Kind
              <Select className="w-auto max-w-full" value={filter.kind} onChange={(e) => setFilter({ kind: e.target.value })}>
                <option value="">Every kind</option>
                {Object.entries(kindNames).map(([k, name]) => (
                  <option key={k} value={k}>
                    {name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {keywords.length > 1 && (
            <label className="flex max-w-full flex-col gap-1 text-sm text-mist">
              Keyword
              <Select className="w-auto max-w-full" value={filter.keyword} onChange={(e) => setFilter({ keyword: e.target.value })}>
                <option value="">Every keyword</option>
                {keywords.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <label className="flex max-w-full flex-col gap-1 text-sm text-mist">
            Order
            <Select
              className="w-auto max-w-full"
              value={inOrder ? "order" : "character"}
              onChange={(e) => {
                setInOrder(e.target.value === "order");
                setFolded(new Set());
              }}
            >
              <option value="character">By character</option>
              <option value="order">In resolution order</option>
            </Select>
          </label>
          {groups.length > 1 && (
            <Button
              variant="ghost"
              onClick={() => setFolded(folded.size === groups.length ? new Set() : new Set(groups.map((g) => g.characterId)))}
            >
              {folded.size === groups.length ? "Unfold all" : "Fold all"}
            </Button>
          )}
        </div>
      )}
      {shown.length === 0 ? (
        <Empty>{all.length === 0 ? "No responses yet: they come as players submit their downtimes." : "No responses match."}</Empty>
      ) : (
        <>
          <Tick label="Select all shown" ids={shownIds} selected={selected} onChange={tick} />
          {groups.map((group) => {
            const open = !folded.has(group.characterId);
            const written = group.items.filter((i) => i.status === "written").length;
            const ids = group.items.map((i) => i.id);
            return (
              <section key={group.characterId} aria-label={group.name} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-ash pb-1">
                  <Tick label={inOrder ? `Select all at step ${group.name}` : `Select all of ${group.name}'s`} ids={ids} selected={selected} onChange={tick} hidden />
                  <button
                    type="button"
                    aria-expanded={open}
                    className="flex min-h-10 flex-1 items-center gap-2 text-left font-medium text-gold hover:text-parchment"
                    onClick={() => {
                      const next = new Set(folded);
                      if (!next.delete(group.characterId)) next.add(group.characterId);
                      setFolded(next);
                    }}
                  >
                    <span aria-hidden="true" className="inline-block w-3 text-mist">
                      {open ? "▾" : "▸"}
                    </span>
                    {group.name}
                    <span className="text-xs font-normal text-mist">
                      {written} of {responsesCount(group.items.length)} written
                    </span>
                  </button>
                </div>
                {open &&
                  group.items.map((item) => (
                    <div key={item.id} className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-4 pointer-coarse:size-5"
                        aria-label={`Select ${item.character_name}: ${item.question}`}
                        checked={selected.has(item.id)}
                        onChange={(e) => tick([item.id], e.target.checked)}
                      />
                      <div className="min-w-0 flex-1">
                        <ResponseEditor item={item} troupeId={cycle.troupe_id} canLog extra={<AssignSelect item={item} staff={members} />} />
                      </div>
                    </div>
                  ))}
              </section>
            );
          })}
        </>
      )}
      {selected.size > 0 && <AssignSelected cycle={cycle} ids={[...selected]} staff={members} onUntick={(ids) => tick(ids, false)} />}
    </div>
  );
}

/** A tick for several responses at once: ticked when all are, part-ticked when some are. */
function Tick({
  label,
  ids,
  selected,
  onChange,
  hidden = false,
}: {
  label: string;
  ids: string[];
  selected: Set<string>;
  onChange: (ids: string[], on: boolean) => void;
  /** Say the label to screen readers only. */
  hidden?: boolean;
}) {
  const ticked = ids.filter((id) => selected.has(id)).length;
  const all = ids.length > 0 && ticked === ids.length;
  return (
    <label className="flex items-center gap-2 text-sm text-mist">
      <input
        type="checkbox"
        className="pointer-coarse:size-5"
        checked={all}
        ref={(box) => {
          if (box) box.indeterminate = ticked > 0 && !all;
        }}
        onChange={() => onChange(ids, !all)}
      />
      <span className={hidden ? "sr-only" : undefined}>{label}</span>
    </label>
  );
}

/** Any narrator, then each staff member with their role, as choices of who has a response. */
function AssigneeOptions({ staff, unassigned = "Unassigned" }: { staff: StaffMember[]; unassigned?: string }) {
  return (
    <>
      <option value="none">{unassigned}</option>
      <option value="any">Any narrator</option>
      {staff.map((s) => (
        <option key={s.user_id} value={s.user_id}>
          {s.display_name} ({roleLabel(s.role)})
        </option>
      ))}
    </>
  );
}

const assignment = (value: string) => (value === "any" ? { any_narrator: true } : { any_narrator: false, user_id: value === "none" ? null : value });

function assigneeName(value: string, staff: StaffMember[]): string {
  if (value === "any") return "any narrator";
  if (value === "none") return "no one";
  return staff.find((s) => s.user_id === value)?.display_name ?? "them";
}

/** The ticked responses, assigned to one person in one go, from a bar at the foot of the screen. */
function AssignSelected({ cycle, ids, staff, onUntick }: { cycle: CycleOut; ids: string[]; staff: StaffMember[]; onUntick: (ids: string[]) => void }) {
  const [to, setTo] = useState("");
  const toast = useToast();
  const assign = useAction(async (value: string) => {
    const done = await unwrap(
      api.PUT("/api/cycles/{cycle_id}/responses/assignment", {
        params: { path: { cycle_id: cycle.id } },
        body: { response_ids: ids, ...assignment(value) },
      }),
    );
    // Only those sent are unticked, and at once: any ticked meanwhile stay for the next (#1739).
    toast({ message: `${done.assigned === 1 ? "1 response" : `${done.assigned} responses`} now with ${assigneeName(value, staff)}.` });
    setTo((now) => kept(now, value, ""));
    onUntick(ids);
  });
  return (
    <div data-toast-clear className="sticky bottom-(--troupe-bar-h) z-10 -mx-4 flex flex-col gap-2 border-t border-ash bg-night px-4 py-3 sm:mx-0 sm:rounded-md sm:border md:pb-safe-3">
      <form
        aria-label="Assign selected"
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          assign.mutate(to);
        }}
      >
        <span className="text-sm text-parchment">{ids.length} selected</span>
        <Select aria-label="Assign selected to" className="w-auto max-w-full" required value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="" disabled>
            Assign to…
          </option>
          <AssigneeOptions staff={staff} unassigned="No one (unassign)" />
        </Select>
        <Button type="submit" disabled={!to || assign.isPending}>
          Assign {ids.length}
        </Button>
        <Button type="button" variant="ghost" onClick={() => onUntick(ids)}>
          Clear
        </Button>
      </form>
      <ErrorText error={assign.error} />
    </div>
  );
}

function AssignSelect({ item, staff }: { item: WorkItemOut; staff: StaffMember[] }) {
  const assign = useAction((value: string) =>
    unwrap(
      api.PUT("/api/responses/{response_id}/assignment", {
        params: { path: { response_id: item.id } },
        body: assignment(value),
      }),
    ),
  );
  return (
    <>
      <Select aria-label="Assign to" className="w-auto max-w-full" value={assigneeOf(item)} onChange={(e) => assign.mutate(e.target.value)}>
        <AssigneeOptions staff={staff} />
      </Select>
      {assign.error && <ErrorText error={assign.error} />}
    </>
  );
}
