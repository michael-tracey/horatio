import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, Route, Routes, useNavigate, useSearchParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { QuestIn, QuestRequestOut, QueuedApproval } from "../../api/types";
import { Afresh } from "../../components/Afresh";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, PageTabs, Select, Textarea } from "../../components/ui";
import { WebLink } from "../../components/WebLink";
import { SubPageTrail } from "../../components/Breadcrumb";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { buildsFromLocation, changeFromRequest, requestKindText } from "../quests/locationQuests";
import { NewRequirements, useNewRequirements } from "../quests/NewRequirements";
import { offerText, outcomeText, questsCrumbs, questStatus, questType, requestStatus } from "../quests/quests";
import { LocationQuestBuilder } from "./LocationQuestBuilder";
import { QuestPage } from "./QuestPage";
import { RemoveNegative } from "./RemoveNegative";

type Show = "open" | "new" | "mine" | "any_narrator" | "to_send" | "answered";
const SHOWS: { value: Show; label: string }[] = [
  { value: "open", label: "To answer" },
  { value: "new", label: "Unassigned" },
  { value: "mine", label: "Assigned to me" },
  { value: "any_narrator", label: "Any narrator" },
  { value: "to_send", label: "Waiting to send" },
  { value: "answered", label: "Answered" },
];

/**
 * The troupe's quests, for its staff: the queue of quest requests, the quests
 * themselves, and building one. Narrators see what is assigned to them. Every page of it
 * but the requests has the trail back to Quests above it (#1344); `settings` is the tab's
 * Settings button, under it.
 */
export function QuestsTab({ troupeId, troupeName, running, settings }: { troupeId: string; troupeName: string; running: boolean; settings?: ReactNode }) {
  const base = `/troupes/${troupeId}/quests`;
  const navigate = useNavigate();
  return (
    <>
      <SubPageTrail crumbs={questsCrumbs(troupeId, troupeName)} />
      {settings}
      {/* New quest is something to do, so a button beside the parts of the page, not one of them. */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <PageTabs
          label="Quests"
          className="mb-0"
          tabs={[
            { to: base, label: "Requests", end: true },
            { to: `${base}/all`, label: "Quests" },
          ]}
        />
        {running && (
          <Button variant="secondary" onClick={() => navigate(`${base}/new`)}>
            New quest
          </Button>
        )}
      </div>
      <Routes>
        <Route index element={<Requests troupeId={troupeId} running={running} />} />
        <Route path="all" element={<QuestList troupeId={troupeId} />} />
        <Route path="new" element={<NewQuest troupeId={troupeId} />} />
        <Route path=":questId" element={<Afresh by="questId"><QuestPage troupeId={troupeId} /></Afresh>} />
      </Routes>
    </>
  );
}

function Requests({ troupeId, running }: { troupeId: string; running: boolean }) {
  const [show, setShow] = useState<Show>("open");
  const requests = useQuery({
    queryKey: ["quest-requests", troupeId, show],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/quest-requests", { params: { path: { troupe_id: troupeId }, query: { show } } })),
  });
  const loaded = useLoaded(requests);
  const staff = useQuery({
    queryKey: ["staff", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/staff", { params: { path: { troupe_id: troupeId } } })),
    enabled: running,
  });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Show requests">
        {SHOWS.map((s) => (
          <Button key={s.value} variant={s.value === show ? "secondary" : "ghost"} aria-pressed={s.value === show} onClick={() => setShow(s.value)}>
            {s.label}
          </Button>
        ))}
      </div>
      {loaded.instead ? (
        loaded.instead
      ) : loaded.data.length === 0 ? (
        <Empty>No quest requests here.</Empty>
      ) : (
        <ul className="flex flex-col gap-3">
          {loaded.data.map((r) => (
            <RequestCard key={r.id} request={r} troupeId={troupeId} staff={staff.data ?? []} />
          ))}
        </ul>
      )}
    </div>
  );
}

function RequestCard({ request: r, troupeId, staff }: { request: QuestRequestOut; troupeId: string; staff: { user_id: string; display_name: string }[] }) {
  const dates = useDates();
  const navigate = useNavigate();
  const [answering, setAnswering] = useState<"not_needed" | "refused" | "done" | null>(null);
  const [note, setNote] = useState("");
  const path = { params: { path: { request_id: r.id } } };
  const assign = useAction((value: string) =>
    unwrap(api.PUT("/api/quest-requests/{request_id}/assignment", { ...path, body: value === "any" ? { any_narrator: true } : { any_narrator: false, user_id: value || null } })),
  );
  const accept = useAction(() => unwrap(api.POST("/api/quest-requests/{request_id}/accept", path)));
  const read = useAction(() => unwrap(api.POST("/api/quest-requests/{request_id}/read", path)));
  const answer = useAction(async ({ outcome, words }: { outcome: "not_needed" | "refused" | "done"; words: string }) => {
    await unwrap(api.POST("/api/quest-requests/{request_id}/answer", { ...path, body: { outcome, note: words } }));
  }, [["quest-requests", troupeId]], { done: () => setAnswering(null) });
  const open = r.status === "new" || r.status === "working";
  const assigned = r.assigned_to_any_narrator ? "any" : (r.assigned_to_user_id ?? "");

  return (
    <li aria-label={`Request from ${r.character_name}`} className="rounded-lg border border-ash bg-dusk p-4 text-sm">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span>
          <span className="text-gold">{r.character_name}</span> <span className="text-mist">({r.player_name})</span> ·{" "}
          <time dateTime={r.created_at} className="text-mist">
            {dates.dateTime(r.created_at)}
          </time>
        </span>
        <Badge tone={r.status === "new" ? "gold" : "mist"}>
          {requestStatus(r.status)}
          {r.outcome ? `: ${outcomeText(r.outcome)}` : ""}
        </Badge>
      </div>
      <p className="whitespace-pre-line text-parchment">
        {requestKindText(r.kind) && <span className="mr-2 text-xs text-gold uppercase">{requestKindText(r.kind)}</span>}
        {r.objective}
      </p>
      {r.details.map_link && (
        <p className="mt-1">
          <WebLink url={r.details.map_link} className="text-gold hover:text-parchment">
            Open the map
          </WebLink>
        </p>
      )}
      {r.location && (
        <p className="mt-1 text-mist">
          Location:{" "}
          <Link to={`/troupes/${troupeId}/locations/${r.location.id}`} className="text-gold hover:text-parchment">
            {r.location.name}
          </Link>
        </p>
      )}
      {r.kind === "whose" && open && r.whose.length > 0 && (
        <div className="mt-1 text-mist">
          {r.whose.map((w) => (
            <p key={w.name}>
              {w.name} controls {w.locations.length ? w.locations.join(", ") : "no locations"}.
            </p>
          ))}
        </div>
      )}
      {r.kind === "whose" && open && r.whose.length === 0 && r.can_assign && <Empty>No character of the troupe goes by that name.</Empty>}
      {r.reason && <p className="mt-1 whitespace-pre-line text-mist">Why: {r.reason}</p>}
      {r.companions && <p className="mt-1 text-mist">Would bring: {r.companions}</p>}
      {r.note && <p className="mt-1">Answer: {r.note}</p>}
      <p className="mt-2 text-xs text-mist">
        {r.assigned_to_any_narrator ? "Assigned to any narrator" : r.assigned_to_name ? `Assigned to ${r.assigned_to_name}` : "Not assigned"}
        {r.read_by.length > 0 && ` · Read by ${r.read_by.join(", ")}`}
        {r.quest_id && (
          <>
            {" · "}
            <Link to={`/troupes/${troupeId}/quests/${r.quest_id}`} className="text-gold hover:text-parchment">
              {r.quest_name}
            </Link>{" "}
            ({questStatus(r.quest_status ?? "")})
          </>
        )}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {r.can_assign && (
          <Select aria-label={`Assign ${r.character_name}'s request to`} className="w-auto" value={assigned} onChange={(e) => assign.mutate(e.target.value)}>
            <option value="">Unassigned</option>
            <option value="any">Any narrator</option>
            {staff.map((s) => (
              <option key={s.user_id} value={s.user_id}>
                {s.display_name}
              </option>
            ))}
          </Select>
        )}
        {open && r.assigned_to_any_narrator && !r.can_assign && (
          <Button variant="secondary" onClick={() => accept.mutate(undefined)}>
            Accept
          </Button>
        )}
        {r.can_work && !r.quest_id && (
          <>
            {r.kind === "custom" && <Button onClick={() => navigate(`/troupes/${troupeId}/quests/new?request=${r.id}`)}>Build a quest</Button>}
            {buildsFromLocation(r.kind) && r.location && (
              <Button onClick={() => navigate(`/troupes/${troupeId}/quests/new?request=${r.id}`)}>Build a location quest</Button>
            )}
            {(r.kind === "whose" || r.kind === "repair") && (
              <Button variant="secondary" onClick={() => setAnswering("done")}>
                Answer it
              </Button>
            )}
            {r.kind === "undermine" && (
              <Button
                variant="ghost"
                disabled={answer.isPending}
                onClick={() =>
                  answer.mutate({
                    outcome: "refused",
                    words: "Your character doesn't know this place well enough to target it: they need to have been there, or to have its address (Vol. II Issue 1, p. 126).",
                  })
                }
              >
                Not known to the character
              </Button>
            )}
            <Button variant="secondary" onClick={() => setAnswering("not_needed")}>
              Not needed
            </Button>
            <Button variant="danger" onClick={() => setAnswering("refused")}>
              Refuse
            </Button>
          </>
        )}
        <Button variant="ghost" onClick={() => read.mutate(undefined)}>
          Mark read
        </Button>
      </div>
      {r.can_match && !r.location && <MatchLocation request={r} troupeId={troupeId} />}
      {r.kind === "repair" && open && r.location && r.can_assign && <Repair request={r} troupeId={troupeId} locationId={r.location.id} />}
      {answering && (
        <form
          className="mt-3 flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            answer.mutate({ outcome: answering, words: note });
          }}
        >
          <Field label={answering === "not_needed" ? "Why it isn't needed" : answering === "done" ? "Your answer" : "Why it is refused"}>
            <Textarea rows={2} required value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={answer.isPending}>
              {answering === "not_needed" ? "Answer: not needed" : answering === "done" ? "Send the answer" : "Refuse it"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setAnswering(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      <ErrorText error={assign.error ?? accept.error ?? answer.error ?? read.error} />
    </li>
  );
}

/** Staff match a request to acquire or undermine a place to the troupe's record, or make a new one from it. */
function MatchLocation({ request: r, troupeId }: { request: QuestRequestOut; troupeId: string }) {
  const [chosen, setChosen] = useState("");
  const [rating, setRating] = useState(1);
  const [qualities, setQualities] = useState<string[]>([]);
  const list = useQuery({
    queryKey: ["locations", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/locations", { params: { path: { troupe_id: troupeId } } })),
  });
  const catalogue = useQuery({
    queryKey: ["location-catalogue", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/locations/catalogue", { params: { path: { troupe_id: troupeId } } })),
    enabled: r.kind === "acquire",
  });
  const match = useAction((body: { location_id?: string; new?: { rating: number; qualities: { name: string; detail: string }[] } }) =>
    unwrap(api.PUT("/api/quest-requests/{request_id}/location", { params: { path: { request_id: r.id } }, body })),
  );
  const name = r.details.name ?? "the place";
  return (
    <div aria-label="Match to a location" role="group" className="mt-3 flex flex-col gap-2 border-t border-ash pt-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="The troupe's record of it">
          <Select value={chosen} onChange={(e) => setChosen(e.target.value)} className="w-auto">
            <option value="">Choose a location</option>
            {list.data?.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
                {l.when === "ended" ? " (ended)" : ""}
              </option>
            ))}
          </Select>
        </Field>
        <Button variant="secondary" disabled={!chosen || match.isPending} onClick={() => match.mutate({ location_id: chosen })}>
          Match
        </Button>
      </div>
      {r.kind === "acquire" && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Or a new standard location, rated">
            <Select value={rating} onChange={(e) => setRating(Number(e.target.value))} className="w-auto">
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="With the quality">
            <Select value="" onChange={(e) => e.target.value && setQualities([...qualities, e.target.value])} className="w-auto">
              <option value="">Add a quality</option>
              {catalogue.data?.qualities
                .filter((q) => q.kind === "standard" || q.kind === "supernatural")
                .map((q, i) => (
                  <option key={`${q.name}${i}`} value={q.name}>
                    {q.name}
                  </option>
                ))}
            </Select>
          </Field>
          {qualities.map((q, i) => (
            <Button key={i} variant="ghost" className="min-h-8 px-2" aria-label={`Leave out ${q}`} onClick={() => setQualities(qualities.filter((_, j) => j !== i))}>
              {q} ×
            </Button>
          ))}
          <Button variant="secondary" disabled={match.isPending} onClick={() => match.mutate({ new: { rating, qualities: qualities.map((q) => ({ name: q, detail: "" })) } })}>
            Make {name} a new location
          </Button>
        </div>
      )}
      <ErrorText error={match.error ?? list.error} />
    </div>
  );
}

/** A repair request: staff see which negatives the location has, and remove one, which answers it. */
function Repair({ request: r, troupeId, locationId }: { request: QuestRequestOut; troupeId: string; locationId: string }) {
  const location = useQuery({
    queryKey: ["location", locationId],
    queryFn: () => unwrap(api.GET("/api/locations/{location_id}", { params: { path: { location_id: locationId } } })),
  });
  const loaded = useLoaded(location, { compact: true });
  if (loaded.instead) return loaded.instead;
  return (
    <div className="mt-3 border-t border-ash pt-3">
      <RemoveNegative troupeId={troupeId} location={loaded.data} requestId={r.id} payer={r.character_id} />
    </div>
  );
}

function QuestList({ troupeId }: { troupeId: string }) {
  const [show, setShow] = useState<"open" | "ended" | "closed" | "all">("open");
  const found = useQuery({
    queryKey: ["troupe-quests", troupeId, show],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/quests", { params: { path: { troupe_id: troupeId }, query: { show } } })),
  });
  const loaded = useLoaded(found);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Show quests">
        {(
          [
            ["open", "Being built and under way"],
            ["ended", "Ended"],
            ["closed", "Closed"],
            ["all", "All"],
          ] as const
        ).map(([value, label]) => (
          <Button key={value} variant={value === show ? "secondary" : "ghost"} aria-pressed={value === show} onClick={() => setShow(value)}>
            {label}
          </Button>
        ))}
      </div>
      {loaded.instead ? (
        loaded.instead
      ) : loaded.data.length === 0 ? (
        <Empty>No quests here.</Empty>
      ) : (
        <ul className="flex flex-col gap-2">
          {loaded.data.map((q) => (
            <li key={q.id} className="rounded-md border border-ash bg-dusk p-3 text-sm">
              <Link to={`/troupes/${troupeId}/quests/${q.id}`} className="text-gold hover:text-parchment">
                {q.name}
              </Link>{" "}
              <span className="text-mist">
                · {questType(q)} · {questStatus(q.status)} · {q.leader_name ? `for ${q.leader_name}` : offerText(q.offer)}
                {q.assigned_to_any_narrator ? " · any narrator" : q.assigned_to_name ? ` · ${q.assigned_to_name}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The fields a quest is built with, as typed. */
export type QuestDraft = Omit<QuestIn, "scenarios" | "request_id">;

export function QuestFields({
  troupeId,
  draft,
  onChange,
  fromRequest,
  most = 5,
}: {
  troupeId: string;
  draft: QuestDraft;
  onChange: (change: Partial<QuestDraft>) => void;
  fromRequest?: boolean;
  // The highest difficulty offered: a location quest's can go past 5 (Vol. II Issue 1, p. 126).
  most?: number;
}) {
  const characters = useQuery({
    queryKey: ["quest-characters", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/quest-characters", { params: { path: { troupe_id: troupeId } } })),
  });
  const others = useQuery({
    queryKey: ["troupe-quests", troupeId, "all"],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/quests", { params: { path: { troupe_id: troupeId }, query: { show: "all" } } })),
    enabled: draft.offer === "unlocked",
  });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Quest name">
        <Input required value={draft.name} onChange={(e) => onChange({ name: e.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Category">
          <Select value={draft.category} onChange={(e) => onChange({ category: e.target.value as QuestDraft["category"] })}>
            <option value="simple">Simple</option>
            <option value="complex">Complex</option>
            <option value="epic">Epic</option>
          </Select>
        </Field>
        <Field label="Difficulty">
          <Select value={draft.difficulty} onChange={(e) => onChange({ difficulty: Number(e.target.value) })}>
            {Array.from({ length: Math.max(most, draft.difficulty) }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="sm:col-span-2">
        <Field label="Objective">
          <Textarea rows={3} value={draft.objective} onChange={(e) => onChange({ objective: e.target.value })} />
        </Field>
      </div>
      {!fromRequest && (
        <Field label="Leader">
          <Select value={draft.leader_id ?? ""} onChange={(e) => onChange({ leader_id: e.target.value || null })}>
            <option value="">No one yet</option>
            {characters.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Who it is for">
        <Select value={draft.offer} onChange={(e) => onChange({ offer: e.target.value as QuestDraft["offer"] })}>
          {(["character", "chosen", "unlocked", "troupe"] as const).map((o) => (
            <option key={o} value={o}>
              {offerText(o)}
            </option>
          ))}
        </Select>
      </Field>
      {draft.offer === "unlocked" && (
        <>
          <Field label="Unlocked by the quest">
            <Select value={draft.unlock_quest_id ?? ""} onChange={(e) => onChange({ unlock_quest_id: e.target.value || null })}>
              <option value="">Choose a quest</option>
              {others.data?.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Its scenario">
            <Input type="number" min={1} max={20} value={draft.unlock_scenario ?? ""} onChange={(e) => onChange({ unlock_scenario: e.target.value ? Number(e.target.value) : null })} />
          </Field>
        </>
      )}
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input type="checkbox" checked={!!draft.downtime_only} onChange={(e) => onChange({ downtime_only: e.target.checked })} />
        Downtime only
      </label>
      <div className="sm:col-span-2">
        <Field label="Notes for staff only">
          <Textarea rows={2} value={draft.staff_notes} onChange={(e) => onChange({ staff_notes: e.target.value })} />
        </Field>
      </div>
    </div>
  );
}

function NewQuest({ troupeId }: { troupeId: string }) {
  const [params] = useSearchParams();
  const requestId = params.get("request");
  const approvalId = params.get("approval");
  const request = useQuery({
    queryKey: ["quest-requests", troupeId, "open"],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/quest-requests", { params: { path: { troupe_id: troupeId }, query: { show: "open" } } })),
    enabled: !!requestId,
  });
  const approvals = useQuery({
    queryKey: ["approvals", troupeId, "pending", "merit_flaw"],
    queryFn: () =>
      unwrap(api.GET("/api/troupes/{troupe_id}/approvals", { params: { path: { troupe_id: troupeId }, query: { state: "pending", kind: "merit_flaw" } } })),
    enabled: !!approvalId,
  });
  const requestLoaded = useLoaded(request);
  const approvalsLoaded = useLoaded(approvals);
  const from = requestLoaded.data?.find((r) => r.id === requestId);
  const answering = approvalsLoaded.data?.find((a) => a.id === approvalId);
  const locationId = params.get("location");
  if (requestId && requestLoaded.instead) return requestLoaded.instead;
  if (approvalId && approvalsLoaded.instead) return approvalsLoaded.instead;
  if (from && buildsFromLocation(from.kind) && from.location) {
    return <LocationQuestBuilder troupeId={troupeId} locationId={from.location.id} request={from} start={changeFromRequest(from)} />;
  }
  if (!requestId && locationId) return <LocationQuestBuilder troupeId={troupeId} locationId={locationId} />;
  if (approvalId && !answering?.quest_suggestion) return <ErrorText error="That request is already answered." />;
  return <QuestBuilder key={approvalId ?? requestId ?? ""} troupeId={troupeId} from={from} answering={answering} />;
}

/** The plain quest builder: from nothing, from a quest request, or answering a merit or flaw request in the approvals queue. */
function QuestBuilder({ troupeId, from, answering }: { troupeId: string; from?: QuestRequestOut; answering?: QueuedApproval }) {
  const navigate = useNavigate();
  const suggested = answering?.quest_suggestion;
  const [draft, setDraft] = useState<QuestDraft>({
    name: suggested?.name ?? "",
    objective: suggested?.objective ?? "",
    category: suggested?.category ?? "simple",
    difficulty: suggested?.difficulty ?? 1,
    downtime_only: false,
    staff_notes: "",
    leader_id: answering?.character_id ?? null,
    offer: "character",
    unlock_quest_id: null,
    unlock_scenario: null,
  });
  const adding = useNewRequirements();
  const build = useAction(async () => {
    const made = await unwrap(
      api.POST("/api/troupes/{troupe_id}/quests", {
        params: { path: { troupe_id: troupeId } },
        body: { ...draft, request_id: from?.id ?? null, approval_id: answering?.id ?? null, requirements: adding.added.map((options) => ({ options })) },
      }),
    );
    navigate(`/troupes/${troupeId}/quests/${made.id}`);
  });
  return (
    <Card title={from ? `A quest for ${from.character_name}` : answering ? `A quest for ${answering.character_name}` : "New quest"}>
      {from && (
        <p className="mb-3 text-sm text-mist">
          From the request: “{from.objective}”. Left empty, its objective is the request's words.
        </p>
      )}
      {answering && (
        <p className="mb-3 text-sm text-mist">
          Answering the request: {suggested?.objective} Completing the quest approves it; failing or closing it declines it.
          {answering.discipline?.category === "flaws" && answering.discipline.to_rating < answering.discipline.from_rating
            ? " Buying off a flaw is a Complex quest at its points, or an Epic one for 5 points (Vol. II Issue 1, pp. 104-105)."
            : ""}
        </p>
      )}
      <form
        aria-label="Build a quest"
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (adding.mustWait()) return;
          build.mutate(undefined);
        }}
      >
        <QuestFields troupeId={troupeId} draft={draft} onChange={(change) => setDraft({ ...draft, ...change })} fromRequest={!!from || !!answering} />
        <NewRequirements adding={adding} type={draft} />
        <p className="text-sm text-mist">The quest's scenarios start empty, to fill in on its page.</p>
        <div>
          <Button type="submit" disabled={build.isPending}>
            Build the quest
          </Button>
        </div>
        <ErrorText error={build.error} />
      </form>
    </Card>
  );
}
