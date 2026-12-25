import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, unwrap } from "../../api/client";
import type { Change, QuestRequestOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { Button, Card, ErrorText, Field, Input, Loading, Notice, Select, Textarea } from "../../components/ui";
import { useAction } from "../../hooks";
import { CHANGE_KINDS, emptyChange, modifiersText, NEGATIVES, questName, type ChangeKind } from "../quests/locationQuests";
import { emptyDraft, guidanceText, requirementLabel, requirementStarted, soFarText, type Option, type OptionDraft } from "../quests/quests";
import { RequirementFields } from "../quests/RequirementBuilder";

type Category = "simple" | "complex" | "epic";

function bookGuidance(category: string, difficulty: number): { requirements: number; scenarios: number } {
  const per: Record<string, [number, number]> = { simple: [1, 0], complex: [2, 1], epic: [3, 2] };
  const [r, s] = per[category] ?? [1, 0];
  return { requirements: r * difficulty, scenarios: Math.max(1, s * difficulty) };
}

/**
 * Building a quest that changes a location when it is completed (Vol. II Issue 1,
 * pp. 118-129): from a player's request, or from the location's page. The server
 * works out the category and difficulty, with their reasons, and the requirements
 * the location's qualities suggest; staff pick from them, add their own beside them
 * (#1654), and can change the rest. Their own stay when the suggestions are worked out again.
 */
export function LocationQuestBuilder({ troupeId, locationId, request, start }: { troupeId: string; locationId: string; request?: QuestRequestOut; start?: Change | null }) {
  const navigate = useNavigate();
  const [change, setChange] = useState<Change>(start ?? emptyChange());
  const [leaderId, setLeaderId] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [objective, setObjective] = useState(request?.objective ?? "");
  const [category, setCategory] = useState<Category | null>(null);
  const [difficulty, setDifficulty] = useState<number | null>(null);
  const [dropped, setDropped] = useState<number[]>([]);
  const [added, setAdded] = useState<Option[][]>([]);
  // The requirement being filled in, and whether the quest was to be built without it.
  const [drafts, setDrafts] = useState<OptionDraft[]>([emptyDraft()]);
  const [unadded, setUnadded] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const soFar = useRef<HTMLParagraphElement>(null);
  const location = useQuery({
    queryKey: ["location", locationId],
    queryFn: () => unwrap(api.GET("/api/locations/{location_id}", { params: { path: { location_id: locationId } } })),
  });
  const catalogue = useQuery({
    queryKey: ["location-catalogue", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/locations/catalogue", { params: { path: { troupe_id: troupeId } } })),
  });
  const characters = useQuery({
    queryKey: ["quest-characters", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/quest-characters", { params: { path: { troupe_id: troupeId } } })),
    enabled: !request,
  });
  const plan = useQuery({
    queryKey: ["location-quest-plan", locationId, change, leaderId, request?.id],
    queryFn: () =>
      unwrap(
        api.POST("/api/locations/{location_id}/quest-plan", {
          params: { path: { location_id: locationId } },
          body: { change, leader_id: leaderId || null, request_id: request?.id ?? null },
        }),
      ),
  });
  const build = useAction(async () => {
    const p = plan.data!;
    const made = await unwrap(
      api.POST("/api/troupes/{troupe_id}/location-quests", {
        params: { path: { troupe_id: troupeId } },
        body: {
          location_id: locationId,
          change,
          request_id: request?.id ?? null,
          leader_id: request ? null : leaderId || null,
          name: name ?? questName(change, location.data?.name ?? ""),
          objective,
          category: category ?? p.category,
          difficulty: difficulty ?? p.difficulty,
          downtime_only: false,
          staff_notes: "",
          requirements: [...p.suggestions.filter((_, i) => !dropped.includes(i)).map((s) => s.options), ...added].map((options) => ({ options })),
        },
      }),
    );
    navigate(`/troupes/${troupeId}/quests/${made.id}`);
  });
  if (location.isPending || catalogue.isPending) return <Loading />;
  if (location.error || catalogue.error) return <ErrorText error={location.error ?? catalogue.error} />;
  const l = location.data;
  const set = (c: Partial<Change>) => {
    setChange({ ...change, ...c });
    setCategory(null);
    setDifficulty(null);
    setDropped([]);
  };
  const p = plan.data;
  const picked = p?.suggestions.filter((_, i) => !dropped.includes(i)).length ?? 0;
  const shownCategory = category ?? p?.category ?? "simple";
  const shownDifficulty = difficulty ?? p?.difficulty ?? l.rating;
  const qualities = catalogue.data.qualities.filter((q) => q.kind !== "elysium" && (q.kind !== "iconic" || l.kind === "iconic"));

  return (
    <Card title={request ? `A location quest for ${request.character_name}` : `A quest for ${l.name}`}>
      {request && <p className="mb-3 text-sm text-mist">From the request: “{request.objective}”{request.reason ? ` Why: ${request.reason}` : ""}</p>}
      <form
        aria-label="Build a location quest"
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (requirementStarted(drafts)) {
            setUnadded(true);
            addButton.current?.focus();
            return;
          }
          build.mutate(undefined);
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="What the quest does">
            <Select value={change.kind} disabled={!!request} onChange={(e) => set({ ...emptyChange(e.target.value as ChangeKind) })}>
              {CHANGE_KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </Select>
          </Field>
          {!request && (
            <Field label="Leader">
              <Select value={leaderId} onChange={(e) => setLeaderId(e.target.value)}>
                <option value="">No one yet</option>
                {characters.data?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {change.kind === "swap" && (
            <Field label="The quality it loses">
              <Select value={change.swap_out} onChange={(e) => set({ swap_out: e.target.value })}>
                <option value="">Choose</option>
                {[...new Set(l.qualities.map((q) => q.name))].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {(change.kind === "quality" || change.kind === "swap") && (
            <>
              <Field label="The quality it gains">
                <Select value={change.quality} onChange={(e) => set({ quality: e.target.value })}>
                  <option value="">Choose</option>
                  {qualities.map((q, i) => (
                    <option key={`${q.name}${i}`} value={q.name}>
                      {q.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {qualities.find((q) => q.name === change.quality)?.detail && (
                <Field label={qualities.find((q) => q.name === change.quality)!.detail}>
                  <Input value={change.detail} onChange={(e) => set({ detail: e.target.value })} />
                </Field>
              )}
            </>
          )}
          {change.kind === "negative" && (
            <>
              <Field label="Negative quality">
                <Select value={change.negative} onChange={(e) => set({ negative: e.target.value })}>
                  <option value="">Choose</option>
                  {NEGATIVES.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              </Field>
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input type="checkbox" checked={!!change.secret} onChange={(e) => set({ secret: e.target.checked })} />
                Secret from the controller
              </label>
            </>
          )}
          {change.kind === "infiltrate" && (
            <Field label="Its victory condition" hint="One goal: steal, plant or rescue.">
              <Input value={change.victory} onChange={(e) => set({ victory: e.target.value })} />
            </Field>
          )}
        </div>
        {plan.error ? (
          <ErrorText error={plan.error} />
        ) : !p ? (
          <Loading />
        ) : (
          <>
            {p.refusal && (
              <div role="alert">
                <Notice>{p.refusal}</Notice>
              </div>
            )}
            <p className="text-sm">
              On success, {p.change}.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Category" hint={p.category_note || undefined}>
                <Select value={shownCategory} onChange={(e) => setCategory(e.target.value as Category)}>
                  <option value="simple">Simple</option>
                  <option value="complex">Complex</option>
                  <option value="epic">Epic</option>
                </Select>
              </Field>
              <Field label="Difficulty" hint={`From ${l.name}: ${modifiersText(p.modifiers)}.`}>
                <Select value={shownDifficulty} onChange={(e) => setDifficulty(Number(e.target.value))}>
                  {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </>
        )}
        <fieldset aria-label="Requirements" className="flex flex-col gap-1 text-sm">
          <legend className="mb-1 font-sans text-xs tracking-wide text-mist uppercase">Requirements</legend>
          {p && (
            <>
              <p className="text-mist">
                {p.suggestions.length === 0 ? "Its qualities suggest none; add your own below." : "Those ticked will be on the quest. Untick one to leave it off, or add your own below."}
              </p>
              {p.suggestions.map((s, i) => (
                <Checkbox
                  key={i}
                  label={
                    <>
                      {s.label} <span className="text-mist">({s.source})</span>
                    </>
                  }
                  checked={!dropped.includes(i)}
                  onChange={(on) => setDropped(on ? dropped.filter((d) => d !== i) : [...dropped, i])}
                />
              ))}
            </>
          )}
          {added.length > 0 && (
            <ul aria-label="Requirements you added" className="flex flex-col gap-1">
              {added.map((options, i) => (
                <li key={i} className="flex items-center justify-between gap-2">
                  <span className="min-w-0 break-words">
                    {requirementLabel(options)} <span className="text-mist">(added)</span>
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    className="shrink-0"
                    aria-label={`Remove ${requirementLabel(options)}`}
                    onClick={() => {
                      setAdded(added.filter((_, j) => j !== i));
                      // Its button goes with it.
                      soFar.current?.focus();
                    }}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {p?.fewer.map((f) => (
            <p key={f} className="text-gold">
              {f}
            </p>
          ))}
          <p ref={soFar} tabIndex={-1} role="status" className="text-mist">
            {p && `${guidanceText(bookGuidance(shownCategory, shownDifficulty))} ${soFarText(picked + added.length)}`}
          </p>
        </fieldset>
        <RequirementFields
          drafts={drafts}
          onChange={(next) => {
            setDrafts(next);
            setUnadded(false);
          }}
          onAdd={(options) => setAdded([...added, options])}
          unadded={unadded ? "This requirement isn't on the quest yet. Add it, or clear it, then build the quest." : null}
          addRef={addButton}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Quest name">
            <Input required value={name ?? questName(change, l.name)} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Objective">
              <Textarea rows={2} value={objective} onChange={(e) => setObjective(e.target.value)} />
            </Field>
          </div>
        </div>
        <div>
          <Button type="submit" disabled={build.isPending || !p || !!p.refusal}>
            Build the quest
          </Button>
        </div>
        <ErrorText error={build.error} />
      </form>
    </Card>
  );
}
