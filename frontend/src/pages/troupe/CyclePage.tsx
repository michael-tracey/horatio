import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Link, Navigate, Route, Routes, useLocation, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { ClanName } from "../../clanNames";
import { Breadcrumb } from "../../components/Breadcrumb";
import { ClanNames } from "../../components/ClanNames";
import type { CycleOut, QuestionIn } from "../../api/types";
import { SectionLabel } from "../../components/Headings";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Notice, Select, Textarea } from "../../components/ui";
import { LinkButton } from "../../components/LinkButton";
import { PartPicker } from "../../components/PartPicker";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { useTitle } from "../../title";
import { cycleCrumbs, cyclePath, cycleStatus, downtimesCrumbs, kindLabels, myWorkCrumbs, pastDue, timeLeft } from "./cycles";
import { AimedTab } from "./AimedTab";
import { CycleProjectsTab } from "./CycleProjectsTab";
import { closeFacts, completeFacts, projectFacts } from "./delivery";
import { DeliveryTab } from "./DeliveryTab";
import { ExportCard } from "./CycleExport";
import { FeedingTab } from "./FeedingTab";
import { NominationsReview } from "../nominations/NominationsReview";
import { useLoaded } from "../../loaded";
import { ParticipantsTab } from "./ParticipantsTab";
import { ResponsesTab } from "./ResponsesTab";
import { MyWork, useWorkCycles } from "./WorkTab";
import { NpcInfluenceTab } from "./NpcInfluenceTab";

/** A downtime cycle, inside its troupe's Between games › Downtimes (#776). Narrators, who
 * don't run cycles, see only their own work in it (#789). Above its name, the trail back
 * (#1344): "‹Troupe› › Downtimes ›" on its overview, and the cycle too on its other parts. */
export function CyclePage({ troupeId, troupeName, clanName, running = true }: { troupeId: string; troupeName: string; clanName?: ClanName | null; running?: boolean }) {
  return running ? <RunCycle troupeId={troupeId} troupeName={troupeName} clanName={clanName} /> : <NarratorCycle troupeId={troupeId} troupeName={troupeName} />;
}

function RunCycle({ troupeId, troupeName, clanName }: { troupeId: string; troupeName: string; clanName?: ClanName | null }) {
  const { cycleId = "", "*": rest = "" } = useParams();
  const { search, hash } = useLocation();
  const cycle = useCycle(cycleId);
  const heading = useId();
  // The cycle's name in the tab's title, between its tab and the troupe's (#775):
  // "Responses · Harvest Moon · Downtimes · ‹troupe› · Horatio".
  const named = useRef<HTMLHeadingElement>(null);
  useTitle(cycle.data?.troupe_id === troupeId ? cycle.data.name : null, named);
  const loaded = useLoaded(cycle);
  if (loaded.instead) return loaded.instead;
  const c = loaded.data;
  // A cycle is only ever shown under its own troupe.
  if (c.troupe_id !== troupeId) return <Navigate to={`${cyclePath(c.troupe_id, c.id, rest)}${search}${hash}`} replace />;
  const base = cyclePath(troupeId, c.id);
  return (
    <ClanNames name={clanName}>
      {/* A region rather than a <section>, so the cards inside stay the nearest sections to their headings. */}
      <div role="region" aria-labelledby={heading}>
        {/* On a phone the way back is a chip, kept a little apart from the heading under it (#1325). */}
        <Breadcrumb crumbs={rest ? cycleCrumbs(troupeId, troupeName, c) : downtimesCrumbs(troupeId, troupeName)} className="mb-1" />
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id={heading} ref={named} className="font-display text-xl text-parchment">
            {c.name}
          </h2>
          <Badge tone={c.status === "open" ? "gold" : "mist"}>{cycleStatus(c.status)}</Badge>
        </div>
        <PartPicker
          label="Cycle"
          parts={[
            { to: base, label: "Overview", end: true },
            { to: `${base}/form`, label: "Form" },
            { to: `${base}/participants`, label: "Participants" },
            // A troupe that doesn't track feeding has no Feeding tab.
            ...(c.feeding ? [{ to: `${base}/feeding`, label: "Feeding" }] : []),
            { to: `${base}/responses`, label: "Responses" },
            // What is the viewer's own to write in this cycle, as Between games › My work opens it (#789).
            { to: `${base}/work`, label: "My work" },
            { to: `${base}/aimed`, label: "Aimed at" },
            { to: `${base}/projects`, label: "Projects" },
            // The troupe's NPCs' influence, entered many at once once the cycle opens (#1363).
            ...(c.status !== "draft" ? [{ to: `${base}/npc-influence`, label: "NPC influence" }] : []),
            { to: `${base}/delivery`, label: "Delivery" },
            // A troupe that uses Player Nominations or Remembrances reviews and publishes them here.
            ...(c.player_nominations || c.remembrances ? [{ to: `${base}/nominations`, label: c.player_nominations ? "Nominations" : "Remembrances" }] : []),
          ]}
        >
          <Routes>
            <Route index element={<Overview cycle={c} />} />
            <Route path="form" element={<FormEditor cycle={c} />} />
            <Route path="participants" element={<ParticipantsTab cycle={c} />} />
            <Route path="feeding" element={<FeedingTab cycle={c} />} />
            <Route path="responses" element={<ResponsesTab cycle={c} />} />
            <Route path="work" element={<MyWork troupeId={troupeId} canLog />} />
            <Route path="aimed" element={<AimedTab cycle={c} />} />
            <Route path="projects" element={<CycleProjectsTab cycle={c} />} />
            <Route path="npc-influence" element={<NpcInfluenceTab cycle={c} />} />
            <Route path="delivery" element={<DeliveryTab cycle={c} />} />
            {(c.player_nominations || c.remembrances) && <Route path="nominations" element={<NominationsReview cycle={c} />} />}
          </Routes>
        </PartPicker>
      </div>
    </ClanNames>
  );
}

/** A narrator's cycle: their own work in it and nothing else (#789). Narrators don't
 * run cycles, so its name and status come from their list of cycles to answer, and its
 * trail leads back to My work, where they open it, not to Downtimes (#1344). */
function NarratorCycle({ troupeId, troupeName }: { troupeId: string; troupeName: string }) {
  const { cycleId = "", "*": rest = "" } = useParams();
  const { search, hash } = useLocation();
  const heading = useId();
  const named = useRef<HTMLHeadingElement>(null);
  const cycles = useWorkCycles(troupeId);
  const c = cycles.data?.find((w) => w.id === cycleId);
  useTitle(c?.name, named);
  const loaded = useLoaded(cycles);
  if (loaded.instead) return loaded.instead;
  if (!c) return <Empty>Nothing in this cycle is for you to answer.</Empty>;
  // Their work is all of the cycle a narrator sees, so any other page of it opens there.
  if (rest !== "work") return <Navigate to={`${cyclePath(troupeId, c.id, "work")}${search}${hash}`} replace />;
  return (
    <div role="region" aria-labelledby={heading}>
      <Breadcrumb crumbs={myWorkCrumbs(troupeId, troupeName)} className="mb-1" />
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id={heading} ref={named} className="font-display text-xl text-parchment">
          {c.name}
        </h2>
        <Badge tone={c.status === "open" ? "gold" : "mist"}>{cycleStatus(c.status)}</Badge>
      </div>
      <MyWork troupeId={troupeId} />
    </div>
  );
}

/** An old `/cycles/:cycleId/...` link, from a bookmark or an old notice: on to the
 * same page of the cycle under its troupe (#776). */
export function OldCycleLink() {
  const { cycleId = "", "*": rest = "" } = useParams();
  const { search, hash } = useLocation();
  const cycle = useCycle(cycleId);
  const loaded = useLoaded(cycle);
  if (loaded.instead) return loaded.instead;
  return <Navigate to={`${cyclePath(loaded.data.troupe_id, loaded.data.id, rest)}${search}${hash}`} replace />;
}

function useCycle(cycleId: string) {
  return useQuery({
    queryKey: ["cycle", cycleId],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}", { params: { path: { cycle_id: cycleId } } })),
  });
}

function Overview({ cycle }: { cycle: CycleOut }) {
  const path = { params: { path: { cycle_id: cycle.id } } };
  const progress = useQuery({
    queryKey: ["progress", cycle.id],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/progress", path)),
    enabled: cycle.status !== "draft",
  });
  // What is still to deliver, to say before marking the cycle complete.
  const deliveries = useQuery({
    queryKey: ["deliveries", cycle.id],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/deliveries", path)),
    enabled: cycle.status === "closed",
  });
  // Projects that would start over, to say before marking the cycle complete (#507).
  const projects = useQuery({
    queryKey: ["cycle-projects", cycle.id],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/projects", path)),
    enabled: cycle.status === "closed",
  });
  const [confirming, setConfirming] = useState<"close" | "complete" | null>(null);
  const open = useAction(() => unwrap(api.POST("/api/cycles/{cycle_id}/open", path)));
  const [toCeiling, setToCeiling] = useState(true);
  const close = useAction(() => unwrap(api.POST("/api/cycles/{cycle_id}/close", { ...path, body: { add_to_ceiling: toCeiling } })), [["cycle", cycle.id]], { done: () => setConfirming(null) });
  const complete = useAction(() => unwrap(api.POST("/api/cycles/{cycle_id}/complete", path)), [["cycle", cycle.id]], { done: () => setConfirming(null) });
  const dates = useDates();
  const p = progress.data;
  const now = new Date();
  const facts =
    confirming === "close" && p
      ? closeFacts({
          participants: p.participants,
          submitted: p.submitted,
          due: dates.deadline(cycle.closes_at),
          lateUntil: new Date(cycle.grace_ends_at) > now ? dates.deadline(cycle.grace_ends_at) : null,
          isPast: pastDue(cycle, now),
        })
      : confirming === "complete" && p && deliveries.data
        ? [
            ...completeFacts({
              unwritten: p.responses - p.written,
              responses: p.responses,
              undelivered: deliveries.data.participants.filter((d) => d.due).length,
            }),
            ...projectFacts(projects.data ?? []),
          ]
        : null;

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Card title="Where it stands">
        <dl className="grid grid-cols-2 gap-y-1 text-sm">
          <dt className="text-mist">Due</dt>
          <dd>{dates.deadline(cycle.closes_at)}</dd>
          <dt className="text-mist">Accepted until</dt>
          <dd>{dates.deadline(cycle.grace_ends_at)}</dd>
          <dt className="text-mist">XP for completing</dt>
          <dd>
            <CompletionXp cycle={cycle} />
          </dd>
        </dl>
        {facts ? (
          <section aria-label={confirming === "close" ? "Close submissions?" : "Mark complete?"} className="mt-4 rounded-md border border-gold/60 p-3">
            <p className="font-medium">{confirming === "close" ? "Close submissions?" : "Mark complete?"}</p>
            <ul className="mt-1 text-sm">
              {facts.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                disabled={close.isPending || complete.isPending}
                onClick={() => (confirming === "close" ? close : complete).mutate(undefined)}
              >
                {confirming === "close" ? "Yes, close submissions" : "Yes, mark complete"}
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(null)}>
                Cancel
              </Button>
            </div>
          </section>
        ) : (
          <div className="mt-4 flex flex-wrap gap-2">
            {cycle.status === "draft" && (
              <Button onClick={() => open.mutate(undefined)}>Open for submissions</Button>
            )}
            {cycle.status === "open" && (
              <>
                <Button variant="secondary" disabled={!p} onClick={() => setConfirming("close")}>
                  Close submissions
                </Button>
                {cycle.completion_xp > 0 && (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={toCeiling} onChange={(e) => setToCeiling(e.target.checked)} />
                    Also add {cycle.completion_xp} XP to the troupe's ceiling
                  </label>
                )}
              </>
            )}
            {cycle.status === "closed" && (
              <>
                <LinkButton to="delivery">Deliver results</LinkButton>
                <Button variant="secondary" disabled={!p || !deliveries.data} onClick={() => setConfirming("complete")}>
                  Mark complete
                </Button>
              </>
            )}
          </div>
        )}
        {cycle.status === "draft" && (
          <p className="mt-3 text-xs text-mist">Opening fixes who takes part and how many actions each character has.</p>
        )}
        <ErrorText error={open.error ?? close.error ?? complete.error} />
      </Card>
      {p && (
        <Card title="Progress">
          {cycle.status === "open" ? (
            // While players are writing, what matters is who has submitted.
            <>
              <p className="text-sm">
                {p.submitted} of {p.participants} submitted
              </p>
              <Bar label="Submitted" done={p.submitted} total={p.participants} />
              <p className="mt-2 text-sm text-mist">{timeLeft(cycle.closes_at, cycle.grace_ends_at, (at) => dates.due(at))}</p>
              {p.submitted < p.participants && (
                <Link to="participants?show=not-submitted" className="mt-2 inline-block text-sm text-gold hover:underline">
                  See who hasn't submitted
                </Link>
              )}
            </>
          ) : (
            <>
              <p className="text-sm">
                {p.submitted} of {p.participants} submitted · {p.written} of {p.responses} responses written
              </p>
              <Bar label="Responses written" done={p.written} total={p.responses} />
            </>
          )}
          {Object.keys(p.by_assignee).length > 0 && (
            <>
              <SectionLabel className="mt-4 mb-1">By who</SectionLabel>
              <ProgressRows rows={p.by_assignee} />
            </>
          )}
          {Object.keys(p.by_action_kind).length > 0 && (
            <>
              <SectionLabel className="mt-4 mb-1">By kind</SectionLabel>
              <ProgressRows rows={p.by_action_kind} labels={kindLabels(Object.keys(p.by_action_kind), cycle.action_kinds ?? {})} />
            </>
          )}
        </Card>
      )}
      {/* An archive of the cycle to keep (#1430), once it has opened. */}
      {cycle.status !== "draft" && <ExportCard cycle={cycle} />}
    </div>
  );
}

/** What submitting earns each character; changeable until the cycle closes. */
function CompletionXp({ cycle }: { cycle: CycleOut }) {
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(cycle.completion_xp);
  const save = useAction(async () => {
    await unwrap(api.PATCH("/api/cycles/{cycle_id}", { params: { path: { cycle_id: cycle.id } }, body: { completion_xp: amount } }));
  }, [["cycle", cycle.id]], { done: () => setEditing(false) });
  const changeable = cycle.status === "draft" || cycle.status === "open";
  if (!editing) {
    return (
      <span className="inline-flex items-center gap-2">
        {cycle.completion_xp}
        {changeable && (
          <button
            type="button"
            className="text-xs text-mist underline hover:text-parchment"
            onClick={() => {
              setAmount(cycle.completion_xp);
              setEditing(true);
            }}
          >
            Edit
          </button>
        )}
      </span>
    );
  }
  return (
    <form
      className="flex flex-wrap items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <Input aria-label="XP for completing" type="number" min={0} max={100} required value={amount} onChange={(e) => setAmount(Number(e.target.value))} className="h-8 w-20 py-0" />
      <Button type="submit" className="min-h-8 px-2" disabled={save.isPending}>
        Save
      </Button>
      <Button type="button" variant="ghost" className="min-h-8 px-2" onClick={() => setEditing(false)}>
        Cancel
      </Button>
      {cycle.status === "open" && <span className="w-full text-xs text-mist">Characters who have already submitted keep what they got.</span>}
      <ErrorText error={save.error} />
    </form>
  );
}

function Bar({ label, done, total }: { label: string; done: number; total: number }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} className="mt-2 h-2 overflow-hidden rounded bg-ash">
      <div className="h-full bg-gold" style={{ width: `${total ? (100 * done) / total : 0}%` }} />
    </div>
  );
}

/** Written of total, by who or by kind. A row is named as `labels` names its key, or
 * else as the key reads: a staff member's name as they wrote it, not capitalised. */
function ProgressRows({ rows, labels = {} }: { rows: Record<string, { written?: number; total?: number }>; labels?: Record<string, string> }) {
  return (
    <ul className="text-sm">
      {Object.entries(rows).map(([name, r]) => (
        <li key={name} className="flex justify-between">
          <span>{labels[name] ?? name}</span>
          <span>
            {r.written ?? 0} / {r.total ?? 0}
          </span>
        </li>
      ))}
    </ul>
  );
}

const ANSWER_TYPES = [
  ["long_text", "Long text"],
  ["short_text", "Short text"],
  ["choice", "Choice"],
  ["number", "Number"],
  ["yes_no", "Yes / no"],
] as const;

/** The Quest action, as a new form has it while the troupe runs quests. */
const QUEST_ACTION: QuestionIn = {
  kind: "quest",
  action_kind: "general",
  prompt: "Quest",
  help_text: "Choose a quest your character takes part in, and say what they do towards it.",
  answer_type: "long_text",
  options: [],
  required: false,
};

/** The Produce action (#1374), as a new form has it while the troupe has downtime production. */
const PRODUCE_ACTION: QuestionIn = {
  kind: "produce",
  action_kind: "general",
  prompt: "Produce",
  help_text: "Make something your character's powers, rituals or skills let them make, for the storytellers to approve.",
  answer_type: "long_text",
  options: [],
  required: false,
};

const QUESTION_TITLES: Record<QuestionIn["kind"], string> = { action: "Action", custom: "Custom question", quest: "Quest action", produce: "Produce action" };

function FormEditor({ cycle }: { cycle: CycleOut }) {
  const [questions, setQuestions] = useState<QuestionIn[]>(cycle.questions);
  const save = useAction(() =>
    unwrap(api.PUT("/api/cycles/{cycle_id}/questions", { params: { path: { cycle_id: cycle.id } }, body: questions })),
  );
  const editable = cycle.status === "draft" || cycle.status === "open";
  const update = (i: number, change: Partial<QuestionIn>) => setQuestions(questions.map((q, j) => (j === i ? { ...q, ...change } : q)));
  const move = (i: number, by: number) => {
    const next = [...questions];
    const [q] = next.splice(i, 1);
    next.splice(i + by, 0, q!);
    setQuestions(next);
  };

  return (
    <div className="flex flex-col gap-4">
      {cycle.status === "open" && <Notice>The cycle is open: players see changes straight away.</Notice>}
      {questions.map((q, i) => (
        <Card
          key={q.id ?? `new${i}`}
          title={q.kind === "action" ? `Action: ${q.action_kind?.replace(/_/g, " ")}` : QUESTION_TITLES[q.kind]}
          actions={
            editable && (
              <span className="flex gap-1">
                <Button variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
                  ↑
                </Button>
                <Button variant="ghost" disabled={i === questions.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
                  ↓
                </Button>
                <Button variant="ghost" onClick={() => setQuestions(questions.filter((_, j) => j !== i))}>
                  Remove
                </Button>
              </span>
            )
          }
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Prompt">
              <Input disabled={!editable} value={q.prompt} onChange={(e) => update(i, { prompt: e.target.value })} />
            </Field>
            <Field label="Answer type">
              <Select disabled={!editable} value={q.answer_type} onChange={(e) => update(i, { answer_type: e.target.value as QuestionIn["answer_type"] })}>
                {ANSWER_TYPES.map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Help text">
              <Textarea rows={2} disabled={!editable} value={q.help_text ?? ""} onChange={(e) => update(i, { help_text: e.target.value })} />
            </Field>
            {q.answer_type === "choice" && (
              <Field label="Options, one per line">
                <Textarea rows={2} disabled={!editable} value={(q.options ?? []).join("\n")} onChange={(e) => update(i, { options: e.target.value.split("\n") })} />
              </Field>
            )}
            {(q.kind === "quest" || q.kind === "produce") && (
              <Field label="Spends" hint={`Which of the character's actions a ${q.kind === "quest" ? "Quest" : "Produce"} action uses.`}>
                <Select disabled={!editable} value={q.action_kind ?? "general"} onChange={(e) => update(i, { action_kind: e.target.value })}>
                  {Object.entries(cycle.action_kinds ?? {}).map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {q.kind === "action" || q.kind === "quest" || q.kind === "produce" ? (
              <Field label="Most answers" hint="Blank: as many as the character's actions allow.">
                <Input
                  type="number"
                  min={1}
                  disabled={!editable}
                  value={q.max_answers ?? ""}
                  onChange={(e) => update(i, { max_answers: e.target.value ? Number(e.target.value) : null })}
                />
              </Field>
            ) : (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" disabled={!editable} checked={!!q.required} onChange={(e) => update(i, { required: e.target.checked })} />
                Must be answered
              </label>
            )}
          </div>
        </Card>
      ))}
      {editable && (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setQuestions([...questions, { kind: "custom", prompt: "New question", answer_type: "long_text", help_text: "", options: [], required: false }])}>
            Add a custom question
          </Button>
          {cycle.quests_enabled && !questions.some((q) => q.kind === "quest") && (
            <Button variant="secondary" onClick={() => setQuestions([...questions, { ...QUEST_ACTION }])}>
              Add the Quest action
            </Button>
          )}
          {cycle.downtime_production && !questions.some((q) => q.kind === "produce") && (
            <Button variant="secondary" onClick={() => setQuestions([...questions, { ...PRODUCE_ACTION }])}>
              Add the Produce action
            </Button>
          )}
          <Button onClick={() => save.mutate(undefined)} disabled={save.isPending}>
            Save form
          </Button>
        </div>
      )}
      <ErrorText error={save.error} />
      {save.isSuccess && <Notice>Saved.</Notice>}
    </div>
  );
}
