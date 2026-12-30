import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { CycleOut, InfluenceChoicesOut, InfluenceEntryOut, NpcInfluenceRowOut, NpcSpendsSavedOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { useConfirm } from "../../components/ConfirmDialog";
import { Dialog } from "../../components/Dialog";
import { EmptyState } from "../../components/EmptyState";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Notice, Select } from "../../components/ui";
import { useAction } from "../../hooks";
import { TYPE_NAMES, type InfluenceType } from "../../influence";
import { useLoaded } from "../../loaded";
import { cyclePath } from "./cycles";
import { TargetFields } from "./InfluenceEffects";
import { EntryForm } from "./InfluenceLogTab";
import { specializationGroups } from "./logInfluence";
import { BLANK, copyLast, downtimeText, ready, rowWarnings, savedText, shownRows, spendBody, spendFor, takesSpends, useText, type Spend, type SpendFields } from "./npcInfluence";

/**
 * A cycle's NPC influence (#1363): the troupe's NPCs' spends, entered many at once.
 * Each NPC with influence has a row: its ratings, its own specialisations, and how
 * many of its actions this cycle the log already holds. Staff add spends to rows, give
 * the selected NPCs one spend each, or copy what they spent in the cycle before, then
 * save them all at once into the influence log as NPC influence. Going past an NPC's
 * actions, or above its rating, is warned of but saved. Assigned NPCs are shown with
 * whom they are assigned to and take no spends: those people spend in their downtime.
 */
export function NpcInfluenceTab({ cycle }: { cycle: CycleOut }) {
  const started = cycle.status !== "draft";
  const tab = useQuery({
    queryKey: ["npc-influence", cycle.id],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/npc-influence", { params: { path: { cycle_id: cycle.id } } })),
    enabled: started,
  });
  const choices = useQuery({
    queryKey: ["influence-choices", cycle.troupe_id],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/influence-log/choices", { params: { path: { troupe_id: cycle.troupe_id } } })),
    enabled: started,
  });
  const tabLoaded = useLoaded(tab);
  const choicesLoaded = useLoaded(choices);
  if (!started) return <Empty>NPCs' influence is entered once the cycle opens.</Empty>;
  if (tabLoaded.instead) return tabLoaded.instead;
  if (choicesLoaded.instead) return choicesLoaded.instead;
  return <Spends cycle={cycle} rows={tabLoaded.data.rows} previous={tabLoaded.data.previous_cycle} choices={choicesLoaded.data} />;
}

function Spends({ cycle, rows, previous, choices }: { cycle: CycleOut; rows: NpcInfluenceRowOut[]; previous: { id: string; name: string } | null; choices: InfluenceChoicesOut }) {
  const [spends, setSpends] = useState<Spend[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [text, setText] = useState("");
  const [type, setType] = useState<"" | InfluenceType>("");
  const [giving, setGiving] = useState(false);
  const [result, setResult] = useState<NpcSpendsSavedOut | null>(null);
  const actions = Object.fromEntries(choices.types.map((t) => [t.type, t.actions])) as Record<InfluenceType, (typeof choices.types)[number]["actions"]>;
  const save = useAction(async () => {
    const saved = await unwrap(api.POST("/api/cycles/{cycle_id}/npc-influence", { params: { path: { cycle_id: cycle.id } }, body: { spends: spends.map(spendBody) } }));
    setResult(saved);
    setSpends((now) => now.filter((s) => !spends.some((sent) => sent.key === s.key)));
  });

  const shown = shownRows(rows, text, type);
  const choosable = shown.filter(takesSpends);
  const allChosen = choosable.length > 0 && choosable.every((r) => selected.has(r.character_id));
  const toCopy = copyLast(rows);
  const change = (key: string, change: Partial<Spend>) => setSpends(spends.map((s) => (s.key === key ? { ...s, ...change } : s)));
  const add = (made: Spend[]) => {
    setSpends([...spends, ...made]);
    setResult(null);
  };
  const count = spends.length;

  return (
    <Card title="NPC influence">
      <p className="text-sm text-mist">
        Enter what the troupe's NPCs spend their influence on this cycle, many at once. They go into the influence log as NPC influence. NPCs assigned to someone are spent by that
        person in their downtime.
      </p>
      {rows.length === 0 ? (
        <EmptyState title="No NPCs with influence.">Give one of the troupe's NPCs Influences: The Elite or The Underworld on its sheet, and it shows here.</EmptyState>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <Field label="Find an NPC">
              <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Name" />
            </Field>
            <Field label="Influence">
              <Select value={type} onChange={(e) => setType(e.target.value as "" | InfluenceType)}>
                <option value="">Either</option>
                <option value="elite">Elite</option>
                <option value="underworld">Underworld</option>
              </Select>
            </Field>
            <Button
              variant="secondary"
              disabled={choosable.length === 0}
              onClick={() => setSelected(allChosen ? new Set() : new Set([...selected, ...choosable.map((r) => r.character_id)]))}
            >
              {allChosen ? "Clear the selection" : "Select all shown"}
            </Button>
            {previous && toCopy.length > 0 && (
              <Button variant="secondary" onClick={() => add(toCopy)}>
                Copy {previous.name}'s NPC spends
              </Button>
            )}
          </div>

          {selected.size > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-sm">{selected.size} selected</span>
              <Button variant="secondary" aria-expanded={giving} onClick={() => setGiving(!giving)}>
                Give the selected a spend
              </Button>
            </div>
          )}
          {giving && selected.size > 0 && (
            <GivePanel
              choices={choices}
              count={selected.size}
              onGive={(fields) => {
                add(rows.filter((r) => selected.has(r.character_id) && takesSpends(r)).map((r) => spendFor(r, fields)));
                setGiving(false);
              }}
              onCancel={() => setGiving(false)}
            />
          )}

          {shown.length === 0 ? (
            <Empty>No NPC matches.</Empty>
          ) : (
            <ul className="mt-4 divide-y divide-ash border-y border-ash">
              {shown.map((row) => (
                <NpcRow
                  key={row.character_id}
                  cycle={cycle}
                  row={row}
                  choices={choices}
                  spends={spends.filter((s) => s.character_id === row.character_id)}
                  warnings={rowWarnings(row, spends, actions, cycle.name)}
                  selected={selected.has(row.character_id)}
                  onSelect={(on) => {
                    const next = new Set(selected);
                    if (on) next.add(row.character_id);
                    else next.delete(row.character_id);
                    setSelected(next);
                  }}
                  onAdd={() => add([spendFor(row)])}
                  onChange={change}
                  onRemove={(key) => setSpends(spends.filter((s) => s.key !== key))}
                />
              ))}
            </ul>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button disabled={count === 0 || !spends.every(ready) || save.isPending} onClick={() => save.mutate(undefined)}>
              {count === 0 ? "Save" : `Save ${count} ${count === 1 ? "spend" : "spends"}`}
            </Button>
            {count > 0 && (
              <Button variant="ghost" onClick={() => setSpends([])}>
                Clear unsaved spends
              </Button>
            )}
            {count > 0 && !spends.every(ready) && <span className="text-sm text-mist">Choose an action for each spend.</span>}
          </div>
          <ErrorText error={save.error} />
          {result && (
            <div role="status" className="mt-3 flex flex-col gap-2 text-sm text-gold">
              <p>{savedText(result.made, result.added_to)}</p>
              {result.warnings.length > 0 && (
                <ul className="list-disc pl-5 text-mist">
                  {result.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function NpcRow({
  cycle,
  row,
  choices,
  spends,
  warnings,
  selected,
  onSelect,
  onAdd,
  onChange,
  onRemove,
}: {
  cycle: CycleOut;
  row: NpcInfluenceRowOut;
  choices: InfluenceChoicesOut;
  spends: Spend[];
  warnings: string[];
  selected: boolean;
  onSelect: (on: boolean) => void;
  onAdd: () => void;
  onChange: (key: string, change: Partial<Spend>) => void;
  onRemove: (key: string) => void;
}) {
  const open = takesSpends(row);
  const state = downtimeText(row.downtime);
  const base = cyclePath(cycle.troupe_id, cycle.id);
  return (
    <li aria-label={row.name} className={`flex flex-col gap-2 py-3 ${open ? "" : "rounded-md bg-gold/5 px-2"}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {open && <Checkbox label={`Select ${row.name}`} hideLabel checked={selected} onChange={onSelect} />}
        <Link to={`/characters/${row.character_id}`} className="font-medium hover:text-gold">
          {row.name}
        </Link>
        {row.types
          .filter((t) => t.rating > 0 || t.logged > 0)
          .map((t) => (
            <span key={t.type} className="text-xs text-mist">
              {useText(t)}
              {t.specializations.length > 0 && ` (${t.specializations.join(", ")})`}
            </span>
          ))}
      </div>
      {!open && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone="gold">Assigned to {row.assigned_to.join(", ")}</Badge>
          {state &&
            (row.downtime === "submitted" ? (
              <Link to={`${base}/responses`} className="text-mist hover:text-gold">
                {state}
              </Link>
            ) : row.downtime === "not_taking_part" ? (
              <span className="text-mist">{state}</span>
            ) : (
              <Link to={`${base}/participants`} className="text-mist hover:text-gold">
                {state}
              </Link>
            ))}
          <span className="text-xs text-mist">They spend its influence in its downtime.</span>
        </div>
      )}
      {row.entries.length > 0 && <Saved troupeId={cycle.troupe_id} choices={choices} entries={row.entries} />}
      {open && (
        <>
          {spends.map((spend) => (
            <SpendEditor key={spend.key} row={row} choices={choices} spend={spend} onChange={(change) => onChange(spend.key, change)} onRemove={() => onRemove(spend.key)} />
          ))}
          {warnings.map((w) => (
            <Notice key={w}>{w} You can still save it.</Notice>
          ))}
          <div>
            <Button variant="ghost" className="px-2 py-0" onClick={onAdd}>
              Add a spend for {row.name}
            </Button>
          </div>
        </>
      )}
    </li>
  );
}

/** The NPC's spends entered here for this cycle already, to edit or remove. */
function Saved({ troupeId, choices, entries }: { troupeId: string; choices: InfluenceChoicesOut; entries: InfluenceEntryOut[] }) {
  const [editing, setEditing] = useState<InfluenceEntryOut | null>(null);
  const remove = useAction((id: string) => unwrap(api.DELETE("/api/influence-entries/{entry_id}", { params: { path: { entry_id: id } } })));
  const [confirmed, confirming] = useConfirm();
  return (
    <>
      <ul className="flex flex-col gap-1 text-sm">
        {entries.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-x-2">
            <span className="font-mono text-xs text-mist">{e.short_id}</span>
            <span>
              {TYPE_NAMES[e.type]}: {e.action}
              {e.specialization && ` (${e.specialization})`}
              {e.times > 1 && ` ×${e.times}`}
            </span>
            {e.target && <span className="text-mist">at {e.target.name || e.target.activity}</span>}
            {e.purpose && <span className="text-mist">· {e.purpose}</span>}
            {e.needs_details && <Badge tone="blood">Needs details</Badge>}
            <Button variant="ghost" className="px-2 py-0" onClick={() => setEditing(e)}>
              Edit
            </Button>
            <Button
              variant="ghost"
              className="px-2 py-0"
              onClick={async () => {
                if (await confirmed({ title: `Remove ${e.short_id}?`, body: "It comes off the influence log.", action: "Remove" })) remove.mutate(e.id);
              }}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <ErrorText error={remove.error} />
      {confirming}
      <Dialog title={editing ? `Edit ${editing.short_id}` : ""} open={!!editing} onClose={() => setEditing(null)} wide>
        {editing && <EntryForm troupeId={troupeId} choices={choices} entry={editing} onDone={() => setEditing(null)} />}
      </Dialog>
    </>
  );
}

/** The fields of one spend: on an NPC's row, or what Give the selected gives each. */
function SpendFieldset({
  choices,
  fields,
  held,
  ownLabel,
  label,
  onChange,
}: {
  choices: InfluenceChoicesOut;
  fields: SpendFields;
  held: Record<string, string[]>;
  ownLabel: string;
  label: string;
  onChange: (change: Partial<SpendFields>) => void;
}) {
  const type = choices.types.find((t) => t.type === fields.type)!;
  const groups = specializationGroups(held[fields.type] ?? [], type.specializations, fields.specialization);
  return (
    <fieldset aria-label={label} className="grid flex-1 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      <Field label="Type">
        <Select value={fields.type} onChange={(e) => onChange({ type: e.target.value as InfluenceType, action_key: "", specialization: "" })}>
          {choices.types.map((t) => (
            <option key={t.type} value={t.type}>
              {t.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Action">
        <Select value={fields.action_key} onChange={(e) => onChange({ action_key: e.target.value })}>
          <option value="">Choose…</option>
          {type.actions.map((a) => (
            <option key={a.key} value={a.key}>
              {a.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Specialisation">
        <Select value={fields.specialization} onChange={(e) => onChange({ specialization: e.target.value })}>
          <option value="">None</option>
          {groups.own.length > 0 && (
            <optgroup label={ownLabel}>
              {groups.own.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </optgroup>
          )}
          <optgroup label={groups.own.length ? "Every other" : "Every specialisation"}>
            {groups.others.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </optgroup>
        </Select>
      </Field>
      <Field label="Purpose">
        <Input value={fields.purpose} onChange={(e) => onChange({ purpose: e.target.value })} placeholder="To keep the police off the docks" />
      </Field>
      <Field label="Times">
        <Input type="number" min={1} max={100} value={fields.times} onChange={(e) => onChange({ times: Math.max(1, Number(e.target.value) || 1) })} />
      </Field>
      <TargetFields choices={choices} actionKey={fields.action_key} type={fields.type} form={fields.target} onChange={(change) => onChange({ target: { ...fields.target, ...change } })} />
    </fieldset>
  );
}

function SpendEditor({ row, choices, spend, onChange, onRemove }: { row: NpcInfluenceRowOut; choices: InfluenceChoicesOut; spend: Spend; onChange: (change: Partial<Spend>) => void; onRemove: () => void }) {
  const held = Object.fromEntries(row.types.map((t) => [t.type, t.specializations]));
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-md border border-ash p-2">
      <SpendFieldset choices={choices} fields={spend} held={held} ownLabel={`${row.name}'s own`} label={`A spend for ${row.name}`} onChange={onChange} />
      <Button variant="ghost" className="px-2" onClick={onRemove} aria-label={`Remove this spend for ${row.name}`}>
        ✕
      </Button>
    </div>
  );
}

function GivePanel({ choices, count, onGive, onCancel }: { choices: InfluenceChoicesOut; count: number; onGive: (fields: SpendFields) => void; onCancel: () => void }) {
  const [fields, setFields] = useState<SpendFields>(BLANK);
  return (
    <div className="mt-3 flex flex-col gap-2 rounded-md border border-gold/40 p-3">
      <p className="text-sm">One spend each for the {count} selected NPCs. You can change any of them before saving.</p>
      <SpendFieldset choices={choices} fields={fields} held={{}} ownLabel="" label="The spend to give" onChange={(change) => setFields({ ...fields, ...change })} />
      <div className="flex flex-wrap gap-2">
        <Button disabled={!fields.action_key} onClick={() => onGive(fields)}>
          Give {count === 1 ? "it" : `all ${count}`} this spend
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
