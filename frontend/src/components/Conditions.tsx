import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../api/client";
import type { ConditionIn, ConditionPreset, ConditionsOut, LastingConditionOut } from "../api/types";
import { useAction } from "../hooks";
import { useLoaded } from "../loaded";
import { Checkbox } from "./Checkbox";
import { Dialog } from "./Dialog";
import { RadioList } from "./RadioList";
import { Badge, Button, Card, ErrorText, Field, Input, Select, Textarea } from "./ui";

type Ends = ConditionIn["ends"];

export const conditionsKey = (characterId: string) => ["conditions", characterId];

/** A character's lasting conditions (#1372), as the viewer may see them: running staff all of them, with the book's presets. */
export function useConditions(characterId: string, enabled = true) {
  return useQuery({
    queryKey: conditionsKey(characterId),
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/conditions", { params: { path: { character_id: characterId } } })),
    enabled,
    retry: false,
  });
}

/** A trait's page as the rules keep it: "261" is "p. 261"; "Vol. 2, p. 284" stays. */
export function pageText(page: string): string {
  return /^\d/.test(page) ? `p. ${page}` : page;
}

/** "Daimoinon: Fear the Void Below · p. 127", or "" with neither. */
export function sourceLine(c: { source: string; page: string; source_by?: string }): string {
  const by = c.source_by ? `put there by ${c.source_by}` : "";
  return [c.source, by, c.page].filter(Boolean).join(" · ");
}

/**
 * The conditions on the character now, and those it has had, on its sheet (#1372):
 * what a power or ritual left on it that outlasts the game, each with when it ends.
 * Running staff see the hidden ones too, put one on, and end one early. Shown to
 * anyone else only while there is something to show.
 */
export function ConditionsCard({ characterId, name }: { characterId: string; name: string }) {
  const found = useConditions(characterId);
  const [adding, setAdding] = useState(false);
  const data = found.data;
  if (!data) return null;
  const on = data.conditions.filter((c) => !c.over);
  const ended = data.conditions.filter((c) => c.over);
  if (!data.can_manage && data.conditions.length === 0) return null;
  return (
    <Card
      dense
      title="Conditions"
      actions={
        data.can_manage && (
          <Button variant="ghost" onClick={() => setAdding(true)}>
            Put one on
          </Button>
        )
      }
    >
      <section aria-label={`Conditions on ${name}`} className="flex flex-col gap-2 text-sm">
        {on.length === 0 && <p className="text-mist">None on {name} now.</p>}
        <ul className="flex flex-col gap-2">
          {on.map((c) => (
            <ConditionRow key={c.id} characterId={characterId} condition={c} canEnd={data.can_manage} />
          ))}
        </ul>
        {ended.length > 0 && (
          <details className="text-mist">
            <summary className="cursor-pointer">Ended ({ended.length})</summary>
            <ul className="mt-1 flex flex-col gap-1">
              {ended.map((c) => (
                <li key={c.id}>
                  <span className="text-parchment">{c.name}</span>
                  {c.hidden && " (hidden)"} · {c.standing}
                  {c.ended_how === "staff" ? ", by staff" : ""}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
      <ConditionDialog characterId={characterId} name={name} open={adding} onClose={() => setAdding(false)} />
    </Card>
  );
}

function ConditionRow({ characterId, condition: c, canEnd }: { characterId: string; condition: LastingConditionOut; canEnd: boolean }) {
  const [ending, setEnding] = useState(false);
  const end = useAction(() =>
    unwrap(api.POST("/api/characters/{character_id}/conditions/{condition_id}/end", { params: { path: { character_id: characterId, condition_id: c.id } } })),
  );
  const source = sourceLine(c);
  return (
    <li data-condition={c.name} className="flex flex-col gap-0.5 border-b border-ash/60 pb-2 last:border-0 last:pb-0">
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-gold">{c.name}</span>
        {c.hidden && <Badge>Hidden from the player</Badge>}
      </span>
      <span className="text-mist">{c.standing}</span>
      {c.effect && <span>{c.effect}</span>}
      {c.flaw && (
        <span>
          Has the flaw {c.flaw} while it lasts{c.flaw_page ? ` (${pageText(c.flaw_page)})` : ""}.
        </span>
      )}
      {source && <span className="text-xs text-mist">{source}</span>}
      {canEnd && c.added_by && <span className="text-xs text-mist">Put on by {c.added_by}</span>}
      {canEnd &&
        (ending ? (
          <span className="flex flex-wrap items-center gap-2">
            <span>End {c.name} now?</span>
            <Button variant="secondary" className="min-h-8 px-2" disabled={end.isPending} onClick={() => end.mutate(undefined)}>
              End it
            </Button>
            <Button variant="ghost" className="min-h-8 px-2" onClick={() => setEnding(false)}>
              Keep it
            </Button>
          </span>
        ) : (
          <Button variant="ghost" className="min-h-8 self-start px-0" aria-label={`End ${c.name}`} onClick={() => setEnding(true)}>
            End early
          </Button>
        ))}
      <ErrorText error={end.error} />
    </li>
  );
}

/** A flaw a condition gives for a while, with the character's flaws: "Death Sight, until …" (#1372). */
export function TemporaryFlaws({ characterId }: { characterId: string }) {
  const found = useConditions(characterId);
  const flaws = (found.data?.conditions ?? []).filter((c) => !c.over && c.flaw);
  if (flaws.length === 0) return null;
  return (
    <ul aria-label="Flaws for a while" className="mt-2 flex flex-col gap-1 border-t border-ash pt-2 text-sm">
      {flaws.map((c) => (
        <li key={c.id} className="flex flex-wrap items-baseline gap-x-2">
          <span>{c.flaw}</span>
          <span className="text-xs text-mist">
            for a while, from {c.name}: {c.standing.toLowerCase()}. No XP.
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Putting a condition on a character, in a dialog: from its sheet, a downtime
 * response (`responseId`) or a scene card (`sceneId`). A preset from the book fills it in.
 */
export function ConditionDialog({
  characterId,
  name,
  open,
  onClose,
  responseId,
  sceneId,
}: {
  characterId: string;
  name: string;
  open: boolean;
  onClose: () => void;
  responseId?: string;
  sceneId?: string;
}) {
  return (
    <Dialog title={`A condition on ${name}`} open={open} onClose={onClose} wide>
      <ConditionLoader characterId={characterId} onDone={onClose} responseId={responseId} sceneId={sceneId} />
    </Dialog>
  );
}

function ConditionLoader({ characterId, onDone, responseId, sceneId }: { characterId: string; onDone: () => void; responseId?: string; sceneId?: string }) {
  const found = useConditions(characterId);
  const loaded = useLoaded(found);
  if (loaded.instead) return loaded.instead;
  if (!loaded.data.can_manage) return <p className="text-sm text-mist">Only running staff put a condition on a character.</p>;
  return <ConditionForm data={loaded.data} characterId={characterId} onDone={onDone} responseId={responseId} sceneId={sceneId} />;
}

type Draft = {
  preset: string;
  name: string;
  effect: string;
  source: string;
  source_by: string;
  page: string;
  flaw: string;
  hidden: boolean;
  ends: Ends;
  games: string;
  months: string;
  ends_on: string;
};

const EMPTY: Draft = { preset: "", name: "", effect: "", source: "", source_by: "", page: "", flaw: "", hidden: false, ends: "clock", games: "2", months: "1", ends_on: "" };

export function fromPreset(p: ConditionPreset, now: Draft): Draft {
  return {
    ...now,
    preset: p.key,
    name: p.name,
    effect: p.effect,
    source: p.source,
    page: p.page,
    flaw: p.flaw ?? "",
    hidden: p.hidden,
    ends: p.ends,
    games: p.games ? String(p.games) : "",
    months: p.months ? String(p.months) : "",
  };
}

/** The draft as the server takes it. */
export function toBody(d: Draft, from: { responseId?: string; sceneId?: string }): ConditionIn {
  const n = (s: string) => (s.trim() ? Number(s) : null);
  return {
    name: d.name,
    effect: d.effect,
    source: d.source,
    source_by: d.source_by,
    page: d.page,
    preset: d.preset || null,
    flaw: d.flaw || null,
    hidden: d.hidden,
    ends: d.ends,
    games: d.ends === "clock" ? n(d.games) : null,
    months: d.ends === "clock" ? n(d.months) : null,
    ends_on: d.ends === "date" ? d.ends_on || null : null,
    response_id: from.responseId ?? null,
    scene_id: from.sceneId ?? null,
  };
}

function ConditionForm({ data, characterId, onDone, responseId, sceneId }: { data: ConditionsOut; characterId: string; onDone: () => void; responseId?: string; sceneId?: string }) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const save = useAction(async () => {
    await unwrap(api.POST("/api/characters/{character_id}/conditions", { params: { path: { character_id: characterId } }, body: toBody(draft, { responseId, sceneId }) }));
  }, [conditionsKey(characterId)], { done: onDone });
  const ready = !!draft.name.trim() && (draft.ends !== "clock" || !!(draft.games.trim() || draft.months.trim())) && (draft.ends !== "date" || !!draft.ends_on);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate(undefined);
      }}
    >
      <Field label="From the book" hint="Fills in its name, page and how long it lasts. Change any of it after.">
        <Select
          value={draft.preset}
          onChange={(e) => {
            const p = data.presets.find((x) => x.key === e.target.value);
            setDraft((d) => (p ? fromPreset(p, d) : { ...d, preset: "" }));
          }}
        >
          <option value="">None: my own</option>
          {data.presets.map((p) => (
            <option key={p.key} value={p.key}>
              {p.name} ({p.page})
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          <Input value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={200} />
        </Field>
        <Field label="Page" hint="Such as p. 127.">
          <Input value={draft.page} onChange={(e) => set({ page: e.target.value })} maxLength={60} />
        </Field>
        <Field label="Source" hint="The power, or anything else.">
          <Input value={draft.source} onChange={(e) => set({ source: e.target.value })} maxLength={200} />
        </Field>
        <Field label="Put there by" hint="The character who used it, if any.">
          <Input value={draft.source_by} onChange={(e) => set({ source_by: e.target.value })} maxLength={200} />
        </Field>
      </div>
      <Field label="What it does">
        <Textarea value={draft.effect} onChange={(e) => set({ effect: e.target.value })} maxLength={2000} rows={2} />
      </Field>
      <Field label="A flaw for a while" hint="Shown with the character's flaws until it ends. It costs and gives no XP (MET: VTM p. 235).">
        <Select value={draft.flaw} onChange={(e) => set({ flaw: e.target.value })}>
          <option value="">No flaw</option>
          {data.flaws.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </Select>
      </Field>
      <RadioList<Ends>
        label="It ends"
        value={draft.ends}
        onChange={(ends) => set({ ends })}
        options={[
          {
            value: "clock",
            label: "After games or months, whichever is longer",
            hint: "Games its character comes to; for an NPC, its troupe's.",
            children: draft.ends === "clock" && (
              <span className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                <Input type="number" min={0} max={100} className="w-20" aria-label="Games" value={draft.games} onChange={(e) => set({ games: e.target.value })} />
                games or
                <Input type="number" min={0} max={120} className="w-20" aria-label="Months" value={draft.months} onChange={(e) => set({ months: e.target.value })} />
                months
              </span>
            ),
          },
          {
            value: "date",
            label: "On a day",
            children: draft.ends === "date" && <Input type="date" className="mt-1 w-auto" aria-label="Ends on" value={draft.ends_on} onChange={(e) => set({ ends_on: e.target.value })} />,
          },
          { value: "staff", label: "When staff end it", hint: "As Conditioning stays until it is broken." },
        ]}
      />
      <Checkbox
        label="Hidden from the player"
        hint="Only running staff see it: never its player, a narrator, or whoever an NPC is assigned to. For an implanted command its victim doesn't know of."
        checked={draft.hidden}
        onChange={(hidden) => set({ hidden })}
      />
      <ErrorText error={save.error} />
      <Button type="submit" className="self-start" disabled={!ready || save.isPending}>
        Put it on
      </Button>
    </form>
  );
}

/** A button that opens the dialog: on a downtime response or a scene card. */
export function PutConditionButton({ characterId, name, responseId, sceneId, className }: { characterId: string; name: string; responseId?: string; sceneId?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" className={className ?? "self-start px-0"} onClick={() => setOpen(true)} aria-label={`Put a condition on ${name}`}>
        Put a condition on {name}…
      </Button>
      <ConditionDialog characterId={characterId} name={name} open={open} onClose={() => setOpen(false)} responseId={responseId} sceneId={sceneId} />
    </>
  );
}
