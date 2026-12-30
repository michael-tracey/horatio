import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { Link, Route, Routes, useSearchParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { InfluenceChoicesOut, InfluenceEntryIn, InfluenceEntryOut } from "../../api/types";
import { SubPageTrail } from "../../components/Breadcrumb";
import { DateInput } from "../../components/DateInput";
import { EmptyState, FilterBar } from "../../components/EmptyState";
import { InfoButton } from "../../components/InfoButton";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Loading, Notice, PageTabs, Select } from "../../components/ui";
import { useConfirm } from "../../components/ConfirmDialog";
import { useWidePage } from "../../components/widePage";
import { useDates } from "../../dates";
import { keepTyped } from "../../draft";
import { useAction } from "../../hooks";
import { TYPE_NAMES } from "../../influence";
import { useLoaded } from "../../loaded";
import { BlockSources } from "./BlockSources";
import { cyclePath } from "./cycles";
import { EffectsCard, ResolveButton, TargetFields, targetBody, targetForm } from "./InfluenceEffects";
import { filtersFrom, influenceLogCrumbs, logQuery, NO_FILTERS, SOURCE_NAMES, sourceText, whoText, type LogFilters } from "./influenceLog";
import { allowanceWarning, another, cycleDate, specializationGroups, type EntryFields } from "./logInfluence";
import { WhoPicker } from "./WhoPicker";

const PAGE = 100;

// The charts draw with d3, which only they load (#706, #710).
const InfluenceCharts = lazy(() => import("./InfluenceCharts").then((m) => ({ default: m.InfluenceCharts })));

/**
 * Every influence action taken in the troupe, for its storytellers and
 * assistants, and the effects targeted actions have made. Players never see it. Its
 * effects and charts have the trail back to the log above them (#1344).
 */
export function InfluenceLogTab({ troupeId, troupeName }: { troupeId: string; troupeName: string }) {
  useWidePage();
  const base = `/troupes/${troupeId}/influence-log`;
  return (
    <>
      <SubPageTrail crumbs={influenceLogCrumbs(troupeId, troupeName)} />
      <PageTabs
        label="Influence log"
        tabs={[
          { to: base, label: "Log", end: true },
          { to: `${base}/effects`, label: "Effects and blocks" },
          { to: `${base}/charts`, label: "Charts" },
        ]}
      />
      <Routes>
        <Route index element={<Log troupeId={troupeId} />} />
        <Route path="effects" element={<EffectsCard troupeId={troupeId} />} />
        <Route
          path="charts"
          element={
            <Suspense fallback={<Loading />}>
              <InfluenceCharts troupeId={troupeId} />
            </Suspense>
          }
        />
      </Routes>
    </>
  );
}

function Log({ troupeId }: { troupeId: string }) {
  const dates = useDates();
  // ?needs=details, from the Waiting on you box, starts with only those; the Downtime
  // dashboard's trends link to one type's entries around a cycle (#1432).
  const [params] = useSearchParams();
  const [filters, setFilters] = useState<LogFilters>(() => filtersFrom(params));
  const [limit, setLimit] = useState(PAGE);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const path = { troupe_id: troupeId };
  const choices = useQuery({
    queryKey: ["influence-choices", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/influence-log/choices", { params: { path } })),
  });
  const query = { ...logQuery(filters, dates), limit };
  const log = useQuery({
    queryKey: ["influence-log", troupeId, query],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/influence-log", { params: { path, query } })),
  });
  const entriesLoaded = useLoaded(log);
  const merge = useAction(async (ids: string[]) => {
    const [keep, ...others] = ids;
    await unwrap(api.POST("/api/influence-entries/{entry_id}/merge", { params: { path: { entry_id: keep! } }, body: { entry_ids: others } }));
    setSelected((now) => now.filter((id) => !ids.includes(id)));
  });
  const remove = useAction((id: string) => unwrap(api.DELETE("/api/influence-entries/{entry_id}", { params: { path: { entry_id: id } } })));
  const [confirmed, confirming] = useConfirm();

  const loaded = useLoaded(choices);
  if (loaded.instead) return loaded.instead;
  const set = (change: Partial<LogFilters>) => {
    setFilters({ ...filters, ...change });
    setLimit(PAGE);
  };
  const types = loaded.data.types.filter((t) => !filters.type || t.type === filters.type);
  const actions = [...new Map(types.flatMap((t) => t.actions).map((a) => [a.key, a])).values()];
  const specializations = [...new Set(types.flatMap((t) => t.specializations))].sort();
  const filtering = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);
  const none = !filtering && entriesLoaded.data?.total === 0;
  // Merge into the oldest selected: the list is newest first.
  const toMerge = (entriesLoaded.data?.entries ?? []).filter((e) => selected.includes(e.id)).reverse();

  return (
    <div className="flex flex-col gap-4">
      <Card
        title="Influence log"
        info={<InfoButton label="About the influence log">Players never see this log, only their own characters' actions.</InfoButton>}
        actions={
          !adding && (
            <Button variant="secondary" onClick={() => setAdding(true)}>
              Log influence
            </Button>
          )
        }
      >
        {none && !adding ? (
          <EmptyState title="No influence actions logged yet.">
            Every influence action taken in this troupe goes here: those spent at a game log themselves, and downtime ones are logged with Log influence, above.
          </EmptyState>
        ) : (
          <p className="mb-3 text-sm text-mist">Every influence action taken in this troupe.</p>
        )}
        {adding && <EntryForm troupeId={troupeId} choices={loaded.data} onDone={() => setAdding(false)} />}
        <FilterBar count={entriesLoaded.data?.total} filtering={filtering}>
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-7">
            <Field label="Type">
              <Select value={filters.type} onChange={(e) => set({ type: e.target.value as LogFilters["type"], action: "" })}>
                <option value="">Both</option>
                <option value="elite">Elite</option>
                <option value="underworld">Underworld</option>
              </Select>
            </Field>
            <Field label="Specialisation">
              <Select value={filters.specialization} onChange={(e) => set({ specialization: e.target.value })}>
                <option value="">Any</option>
                {specializations.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </Select>
            </Field>
            <Field label="Character">
              <Select value={filters.who} onChange={(e) => set({ who: e.target.value })}>
                <option value="">Anyone</option>
                {loaded.data.characters.map((c) => (
                  <option key={c.id} value={`c:${c.id}`}>
                    {c.name}
                    {c.in_troupe ? "" : " (left the troupe)"}
                  </option>
                ))}
                {loaded.data.names.map((n) => (
                  <option key={n} value={`n:${n}`}>
                    {n} (not in Horatio)
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Action">
              <Select value={filters.action} onChange={(e) => set({ action: e.target.value })}>
                <option value="">Any</option>
                {actions.map((a) => (
                  <option key={a.key} value={a.key}>
                    {a.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Where from">
              <Select value={filters.source} onChange={(e) => set({ source: e.target.value as LogFilters["source"] })}>
                <option value="">Anywhere</option>
                {Object.entries(SOURCE_NAMES).map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="From">
              <DateInput value={filters.from} onChange={(e) => set({ from: e.target.value })} />
            </Field>
            <Field label="To">
              <DateInput value={filters.to} onChange={(e) => set({ to: e.target.value })} />
            </Field>
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={filters.needsDetails} onChange={(e) => set({ needsDetails: e.target.checked })} />
            Only those that need details
          </label>
        </FilterBar>
      </Card>
      {toMerge.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => merge.mutate(toMerge.map((e) => e.id))} disabled={merge.isPending}>
            Merge {toMerge.length} into {toMerge[0]!.short_id}
          </Button>
          <Button variant="ghost" onClick={() => setSelected([])}>
            Clear
          </Button>
        </div>
      )}
      <ErrorText error={merge.error ?? remove.error} />
      {confirming}
      {entriesLoaded.instead ? (
        entriesLoaded.instead
      ) : none ? null : entriesLoaded.data.entries.length === 0 ? (
        <Empty>No influence actions match these filters.</Empty>
      ) : (
        <>
          <p className="text-sm text-mist">
            {entriesLoaded.data.total} {entriesLoaded.data.total === 1 ? "entry" : "entries"}, newest first.
          </p>
          <ul className="flex flex-col gap-3">
            {entriesLoaded.data.entries.map((entry) =>
              editing === entry.id ? (
                <li key={entry.id}>
                  <Card title={`Edit ${entry.short_id}`}>
                    <EntryForm troupeId={troupeId} choices={loaded.data} entry={entry} onDone={() => setEditing(null)} />
                  </Card>
                </li>
              ) : (
                <EntryRow
                  key={entry.id}
                  troupeId={troupeId}
                  entry={entry}
                  selected={selected.includes(entry.id)}
                  onSelect={(on) => setSelected(on ? [...selected, entry.id] : selected.filter((i) => i !== entry.id))}
                  onEdit={() => setEditing(entry.id)}
                  onDelete={async () => {
                    const ask = { title: `Delete ${entry.short_id} from the influence log?`, body: "Downtime answers logged in it can be logged again.", action: "Delete" };
                    if (await confirmed(ask)) remove.mutate(entry.id);
                  }}
                />
              ),
            )}
          </ul>
          {entriesLoaded.data.total > entriesLoaded.data.entries.length && (
            <Button variant="secondary" className="self-start" onClick={() => setLimit(limit + PAGE)}>
              Show more
            </Button>
          )}
        </>
      )}
    </div>
  );
}

function EntryRow({
  troupeId,
  entry,
  selected,
  onSelect,
  onEdit,
  onDelete,
}: {
  troupeId: string;
  entry: InfluenceEntryOut;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const dates = useDates();
  return (
    <li className="flex flex-col gap-2 rounded-md border border-ash bg-dusk p-3 text-sm" aria-label={`Entry ${entry.short_id}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <input type="checkbox" aria-label={`Select ${entry.short_id}`} checked={selected} onChange={(e) => onSelect(e.target.checked)} />
        <strong className="text-gold">{entry.short_id}</strong>
        <time dateTime={entry.happened_at}>{dates.dateTime(entry.happened_at)}</time>
        <span>·</span>
        {entry.character_id ? (
          <Link to={`/characters/${entry.character_id}`} className="hover:text-gold">
            {whoText(entry)}
          </Link>
        ) : (
          <span>{whoText(entry)}</span>
        )}
        <span className="text-mist">
          · {TYPE_NAMES[entry.type]}
          {entry.specialization && `, ${entry.specialization}`} · {entry.action}
          {entry.target?.text && ` → ${entry.target.text}`}
        </span>
      </div>
      {entry.purpose && <p>{entry.purpose}</p>}
      <BlockSources troupeId={troupeId} entry={entry} />
      <div className="flex flex-wrap items-center gap-2 text-xs text-mist">
        {entry.times > 1 && <Badge tone="gold">Logged {entry.times} times</Badge>}
        {entry.blocks > 0 && <Badge>{entry.blocks === 1 ? "1 block" : `${entry.blocks} blocks`}</Badge>}
        {entry.needs_details && <Badge tone="blood">Needs details</Badge>}
        {entry.effect && <Badge tone={entry.effect.active ? "gold" : "mist"}>{entry.effect.active ? entry.effect.text : `${entry.effect.text}, over`}</Badge>}
        {entry.cycle_id && entry.source === "downtime" ? (
          <Link to={cyclePath(troupeId, entry.cycle_id)} className="hover:text-gold">
            {sourceText(entry)}
          </Link>
        ) : (
          <span>{sourceText(entry)}</span>
        )}
        {entry.logged_by_name && (
          <span>
            · logged by {entry.logged_by_name}, {dates.date(entry.logged_at)}
          </span>
        )}
        <span className="ml-auto flex gap-2">
          <ResolveButton entry={entry} />
          <Button variant="ghost" className="px-2 py-0" onClick={onEdit}>
            Edit
          </Button>
          <Button variant="ghost" className="px-2 py-0" onClick={onDelete}>
            Delete
          </Button>
        </span>
      </div>
    </li>
  );
}

/**
 * The Log influence tool (#134): add an entry by hand, for a PC, an NPC or a name
 * only, or change one. Opened on this page, on a character's page with the
 * character filled in, and beside a submission on the cycle page. Add another
 * keeps the date, cycle and character for the next entry in a batch.
 */
export function EntryForm({
  troupeId,
  choices,
  entry,
  characterId,
  cycleId,
  onDone,
}: {
  troupeId: string;
  choices: InfluenceChoicesOut;
  entry?: InfluenceEntryOut;
  /** Filled in for a new entry. */
  characterId?: string;
  cycleId?: string;
  onDone: () => void;
}) {
  const dates = useDates();
  const [form, setForm] = useState<EntryFields>({
    type: entry?.type ?? "elite",
    who: entry ? (entry.character_id ? `c:${entry.character_id}` : "name") : characterId ? `c:${characterId}` : "",
    name: entry && !entry.character_id ? entry.name : "",
    specialization: entry?.specialization ?? "",
    action_key: entry?.action_key ?? "",
    purpose: entry?.purpose ?? "",
    times: entry?.times ?? 1,
    blocks: entry?.blocks ?? 0,
    happened_at: dates.toInput(entry?.happened_at ?? new Date()),
    cycle_id: entry?.cycle_id ?? cycleId ?? "",
    needs_details: entry?.needs_details ?? false,
  });
  // The short id of the entry Add another last logged.
  const [logged, setLogged] = useState<string | null>(null);
  const [target, setTarget] = useState(targetForm(entry));
  const set = (change: Partial<EntryFields>) => setForm({ ...form, ...change });
  const type = choices.types.find((t) => t.type === form.type)!;
  const characterOf = form.who.startsWith("c:") ? form.who.slice(2) : "";
  const character = choices.characters.find((c) => c.id === characterOf);
  const standing = useQuery({
    queryKey: ["influence-standing", troupeId, characterOf, form.cycle_id],
    queryFn: () =>
      unwrap(
        api.GET("/api/troupes/{troupe_id}/influence-log/characters/{character_id}", {
          params: { path: { troupe_id: troupeId, character_id: characterOf }, query: { cycle_id: form.cycle_id || undefined } },
        }),
      ),
    enabled: !!characterOf,
  });
  const held = (characterOf && standing.data?.standings.find((s) => s.type === form.type)?.held) || [];
  const specializations = specializationGroups(held, type.specializations, form.specialization);
  const cycle = choices.cycles.find((c) => c.id === form.cycle_id);
  const warning =
    !entry && character?.kind === "pc" && cycle
      ? allowanceWarning(
          standing.data?.cycle.find((u) => u.type === form.type),
          form.times,
          character.name,
          cycle.name,
        )
      : null;
  const save = useAction(async (more: boolean) => {
    const body: InfluenceEntryIn = {
      type: form.type,
      happened_at: dates.fromInput(form.happened_at).toISOString(),
      character_id: characterOf || null,
      name: form.who === "name" ? form.name : "",
      specialization: form.specialization,
      action_key: form.action_key || null,
      purpose: form.purpose,
      times: form.times,
      blocks: form.blocks,
      cycle_id: form.cycle_id || null,
      needs_details: form.needs_details,
      target: targetBody(target, form.action_key),
    };
    const saved = entry
      ? await unwrap(api.PUT("/api/influence-entries/{entry_id}", { params: { path: { entry_id: entry.id } }, body }))
      : await unwrap(api.POST("/api/troupes/{troupe_id}/influence-log", { params: { path: { troupe_id: troupeId } }, body }));
    if (more) {
      setForm((now) => keepTyped(now, form, another(form)));
      setTarget((now) => keepTyped(now, target, targetForm(undefined)));
      setLogged(saved.short_id);
    }
  }, [["influence-log", troupeId], ["influence-history"], ["npc-influence"]], { done: (_, more) => !more && onDone() });
  // A character who has left can stay on an entry that already names them, but not be newly logged.
  const characters = choices.characters.filter((c) => c.in_troupe || `c:${c.id}` === form.who);
  const dateFrom = (value: string) => {
    const [kind, id] = value.split(":");
    const cycle = kind === "cycle" ? choices.cycles.find((c) => c.id === id) : undefined;
    const game = kind === "game" ? choices.games.find((g) => g.id === id) : undefined;
    if (cycle) set({ happened_at: dates.toInput(cycleDate(cycle)), cycle_id: form.cycle_id || cycle.id });
    else if (game) set({ happened_at: dates.toInput(game.starts_at) });
  };
  const ready = !!characterOf || (form.who === "name" && !!form.name.trim());

  return (
    <form
      aria-label={entry ? `Edit ${entry.short_id}` : "Log influence"}
      className="mb-4 flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(false);
      }}
    >
      {logged && <Notice>Logged {logged}. The next one keeps the date, cycle and who took it.</Notice>}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Who">
          <WhoPicker characters={characters} who={form.who} name={form.name} onChange={(who, name) => set({ who, name })} />
        </Field>
        <Field label="Type">
          <Select value={form.type} onChange={(e) => set({ type: e.target.value as EntryFields["type"], action_key: "" })}>
            {choices.types.map((t) => (
              <option key={t.type} value={t.type}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Specialisation">
          <Select value={form.specialization} onChange={(e) => set({ specialization: e.target.value })}>
            <option value="">None</option>
            {specializations.own.length > 0 && (
              <optgroup label={`${character?.name ?? "Their"}'s own`}>
                {specializations.own.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </optgroup>
            )}
            <optgroup label={specializations.own.length ? "Every other" : "Every specialisation"}>
              {specializations.others.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </optgroup>
          </Select>
        </Field>
        <Field label="Action">
          <Select value={form.action_key} onChange={(e) => set({ action_key: e.target.value })}>
            <option value="">Choose…</option>
            {type.actions.map((a) => (
              <option key={a.key} value={a.key}>
                {a.label}
              </option>
            ))}
          </Select>
        </Field>
        <TargetFields
          choices={choices}
          actionKey={form.action_key}
          type={form.type}
          form={target}
          onChange={(change) => setTarget({ ...target, ...change })}
        />
        <Field label={`When (${dates.zoneName()})`}>
          <DateInput type="datetime-local" value={form.happened_at} onChange={(e) => set({ happened_at: e.target.value })} />
        </Field>
        {(choices.cycles.length > 0 || choices.games.length > 0) && (
          <Field label="Or date it by">
            <Select value="" onChange={(e) => dateFrom(e.target.value)}>
              <option value="">A cycle or a game…</option>
              {choices.cycles.length > 0 && (
                <optgroup label="Cycles">
                  {choices.cycles.map((c) => (
                    <option key={c.id} value={`cycle:${c.id}`}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {choices.games.length > 0 && (
                <optgroup label="Games">
                  {choices.games.map((g) => (
                    <option key={g.id} value={`game:${g.id}`}>
                      {dates.gameStart(g.starts_at)}
                    </option>
                  ))}
                </optgroup>
              )}
            </Select>
          </Field>
        )}
        <Field label="Applies to this downtime">
          <Select value={form.cycle_id} onChange={(e) => set({ cycle_id: e.target.value })}>
            <option value="">None</option>
            {choices.cycles.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Times taken">
          <Input type="number" min={1} value={form.times} onChange={(e) => set({ times: Number(e.target.value) })} />
        </Field>
        <Field label="Blocks already on it">
          <Input type="number" min={0} value={form.blocks} onChange={(e) => set({ blocks: Number(e.target.value) })} />
        </Field>
      </div>
      <Field label="Purpose">
        <Input value={form.purpose} onChange={(e) => set({ purpose: e.target.value })} placeholder="To smooth over the confession of the Dark Horse Hacker" />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.needs_details} onChange={(e) => set({ needs_details: e.target.checked })} />
        Needs details
      </label>
      {warning && <Notice>{warning}</Notice>}
      <ErrorText error={save.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending || !ready}>
          {entry ? "Save" : "Log it"}
        </Button>
        {!entry && (
          <Button type="button" variant="secondary" disabled={save.isPending || !ready} onClick={() => save.mutate(true)}>
            Add another
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onDone}>
          {logged ? "Done" : "Cancel"}
        </Button>
      </div>
      {!entry && <p className="text-xs text-mist">Add another logs this one and starts the next with the same date, cycle and who.</p>}
    </form>
  );
}
