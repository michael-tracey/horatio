import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, unwrap } from "../../api/client";
import type { TeacherRuleIn, TeacherRuleOut } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { EmptyState } from "../../components/EmptyState";
import { RowEditor, useRowEditor } from "../../components/RowEditor";
import { SettingCard, useSaveOnChange } from "../../components/SettingCard";
import { Toggle } from "../../components/Toggle";
import { Button, ErrorText, Field, Input, Loading, Select } from "../../components/ui";
import { useAction } from "../../hooks";
import { TraitList } from "./HouseEffects";
import { Blocks } from "./OwnChecks";
import { namesIn } from "./ownChecks";
import { EMPTY, EXAMPLES, draftOf, teachable, toBody, topOf, waitText, type Draft, type WhichHow } from "./teacherRules";
import { useCatalogue } from "../../catalogue";
import { CardHeading } from "../../components/Headings";
import { SETTINGS } from "./setupRegistry";

function numbers(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

const sameRule = (a: TeacherRuleOut | "new", b: TeacherRuleOut | "new") => (a === "new" || b === "new" ? a === b : a.id === b.id);

/**
 * The troupe's teacher rules, in the Settings at the top of Characters › Approvals (#785): kinds of trait that
 * need a teacher here beyond out-of-clan disciplines, whose own setting is above them.
 * None by default, and then nothing changes. Storytellers add one, change it or remove it; each change goes in the
 * troupe's log, and the players' House rules tab lists them.
 */
export function TeacherRules({ troupeId, canEdit }: { troupeId: string; canEdit: boolean }) {
  const editor = useRowEditor<TeacherRuleOut | "new">(sameRule);
  const editing = editor.open;
  const [removing, setRemoving] = useState<TeacherRuleOut | null>(null);
  const list = useQuery({
    queryKey: ["teacher-rules", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/teacher-rules", { params: { path: { troupe_id: troupeId } } })),
  });
  const remove = useAction(
    (id: string) => unwrap(api.DELETE("/api/troupes/{troupe_id}/teacher-rules/{rule_id}", { params: { path: { troupe_id: troupeId, rule_id: id } } })),
    [["teacher-rules", troupeId]],
    { done: () => setRemoving(null) },
  );

  return (
    <SettingCard
      setting={SETTINGS.teacherRules}
      readOnly={!canEdit}
      actions={
        canEdit &&
        !editing && (
          <Button variant="secondary" ref={editor.fallback} onClick={(e) => editor.toggle("new", e.currentTarget)}>
            Add a rule
          </Button>
        )
      }
    >
      <DisciplineTeachers troupeId={troupeId} canEdit={canEdit} />
      {editing === "new" && (
        <RowEditor className="mb-4">
          <TeacherRuleEditor troupeId={troupeId} editing="new" onClose={editor.close} />
        </RowEditor>
      )}
      {list.isPending && <Loading />}
      <ErrorText error={list.error} />
      {list.data?.length === 0 && editing !== "new" && (
        <EmptyState title="No teacher rules.">{canEdit ? "Nothing else needs a teacher. Add a rule to ask one for more." : "Nothing else needs a teacher."}</EmptyState>
      )}
      {list.data && list.data.length > 0 && (
        <ul className="divide-y divide-ash" aria-label="Teacher rules">
          {list.data.map((r) => (
            <li key={r.id} className="flex flex-col gap-1 py-2.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="min-w-48 flex-1 text-sm text-parchment">{r.text}</span>
                {canEdit && (
                  <span className="flex shrink-0 flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      className="min-h-8 px-3"
                      aria-label={`Edit: ${r.text}`}
                      aria-expanded={editor.isOpen(r)}
                      onClick={(e) => editor.toggle(r, e.currentTarget)}
                    >
                      Edit
                    </Button>
                    <Button variant="ghost" className="min-h-8 px-2" aria-label={`Remove: ${r.text}`} onClick={() => setRemoving(r)}>
                      Remove
                    </Button>
                  </span>
                )}
              </div>
              {r.problem && <p className="text-xs text-blood-bright">Not applied: {r.problem}</p>}
              {editor.isOpen(r) && (
                <RowEditor className="pt-2">
                  <TeacherRuleEditor troupeId={troupeId} editing={r} onClose={editor.close} />
                </RowEditor>
              )}
            </li>
          ))}
        </ul>
      )}
      <Dialog title="Remove this rule?" open={removing !== null} onClose={() => setRemoving(null)}>
        <p className="text-sm">{removing?.text}</p>
        <p className="mt-2 text-sm text-mist">It stops applying at once. Purchases already waiting keep their teacher.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            onClick={() => {
              if (removing) remove.mutate(removing.id);
            }}
          >
            Remove it
          </Button>
          <Button variant="ghost" onClick={() => setRemoving(null)}>
            Keep it
          </Button>
        </div>
        <ErrorText error={remove.error} />
      </Dialog>
    </SettingCard>
  );
}

/** The book's teachers for out-of-clan disciplines (MET: VtM core p. 112): on or off, and how long each Willpower is out. */
function DisciplineTeachers({ troupeId, canEdit }: { troupeId: string; canEdit: boolean }) {
  const path = { params: { path: { troupe_id: troupeId } } };
  const troupe = useQuery({ queryKey: ["troupe", troupeId], queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", path)) });
  const save = useSaveOnChange((body: { on: boolean; games: number; months: number }) => unwrap(api.PUT("/api/troupes/{troupe_id}/discipline-teachers", { ...path, body })));
  if (!troupe.data) return null;
  const now = { on: troupe.data.discipline_teachers, games: troupe.data.discipline_teacher_games, months: troupe.data.discipline_teacher_months };
  if (!canEdit)
    return (
      <p className="mb-3 text-sm">
        {now.on
          ? `Out-of-clan disciplines need a teacher who has them in-clan, who spends 1 Willpower for each power, back one at a time, each ${waitText(now.games, now.months)}.`
          : "Out-of-clan disciplines need no teacher picked here, and cost no one Willpower."}
      </p>
    );
  return (
    <div className="mb-4 flex flex-col gap-3 border-b border-ash pb-4 text-sm">
      <Toggle
        label="Out-of-clan disciplines need a teacher"
        hint="One who has it in-clan at the level learned or more, and spends 1 Willpower for each power (MET: VtM core p. 112). Off, the player may write a teacher's name, and no Willpower is spent."
        checked={now.on}
        disabled={save.isPending}
        onChange={(on) => save.mutate({ ...now, on })}
      />
      {now.on && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Games before each Willpower returns" hint="Games the teacher attends.">
              <Select value={now.games} disabled={save.isPending} onChange={(e) => save.mutate({ ...now, games: Number(e.target.value) })}>
                {numbers(now.months ? 0 : 1, 12).map((n) => (
                  <option key={n} value={n}>
                    {n === 0 ? "None" : n}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Months before each Willpower returns" hint="Whichever is longer, the games or the months.">
              <Select value={now.months} disabled={save.isPending} onChange={(e) => save.mutate({ ...now, months: Number(e.target.value) })}>
                {numbers(now.games ? 0 : 1, 12).map((n) => (
                  <option key={n} value={n}>
                    {n === 0 ? "None" : n}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <p className="text-xs text-mist">They return one at a time. Willpower already out keeps the wait it had.</p>
        </>
      )}
      <ErrorText error={save.error} />
    </div>
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

function usePreview(troupeId: string, body: TeacherRuleIn | null) {
  const settled = useDebounced(body, 300);
  return useQuery({
    queryKey: ["teacher-rule-preview", troupeId, settled],
    queryFn: () => unwrap(api.POST("/api/troupes/{troupe_id}/teacher-rules/preview", { params: { path: { troupe_id: troupeId } }, body: settled! })),
    enabled: settled !== null,
    placeholderData: keepPreviousData,
  });
}

const WHICH: { how: WhichHow; label: string }[] = [
  { how: "traits", label: "These traits" },
  { how: "prefix", label: "Names starting with…" },
  { how: "all", label: "All of them" },
];

function TeacherRuleEditor({ troupeId, editing, onClose }: { troupeId: string; editing: TeacherRuleOut | "new"; onClose: () => void }) {
  const unreadable = editing !== "new" && draftOf(editing) === null;
  const [draft, setDraft] = useState<Draft>(editing === "new" ? EMPTY : (draftOf(editing) ?? EMPTY));
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const troupe = useQuery({
    queryKey: ["troupe", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupeId } } })),
  });
  const catalogue = useCatalogue(draft.splat, troupeId);
  const built = toBody(draft);
  const body = "body" in built ? built.body : null;
  const preview = usePreview(troupeId, body);
  const save = useAction(async () => {
    if (!body) return;
    if (editing === "new") await unwrap(api.POST("/api/troupes/{troupe_id}/teacher-rules", { params: { path: { troupe_id: troupeId } }, body }));
    else await unwrap(api.PUT("/api/troupes/{troupe_id}/teacher-rules/{rule_id}", { params: { path: { troupe_id: troupeId, rule_id: editing.id } }, body }));
  }, [["teacher-rules", troupeId]], { done: onClose });
  const splats = ["vampire", ...(troupe.data?.allowed_splats ?? []).filter((s) => s !== "vampire")];
  const cat = catalogue.data;
  const problem = "problem" in built ? built.problem : preview.data?.problem;
  const text = body ? preview.data?.text : "";
  const title = editing === "new" ? "A new teacher rule" : "Edit the teacher rule";

  return (
    <section aria-label={title} className="flex flex-col gap-4 rounded-md border border-gold/40 p-3 sm:p-4">
      <CardHeading>{title}</CardHeading>
      {unreadable && <p className="text-sm text-blood-bright">The form cannot show this rule's condition. Build it again, or keep it as it is.</p>}
      {!cat && <Loading />}
      <ErrorText error={catalogue.error} />
      {cat && (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          {editing === "new" && (
            <Field label="Start from an example (optional)">
              <Select
                value=""
                onChange={(e) => {
                  const found = EXAMPLES.find((x) => x.label === e.target.value);
                  if (found) setDraft({ ...found.draft, splat: draft.splat });
                }}
                className="sm:w-[28rem]"
              >
                <option value="">Choose…</option>
                {EXAMPLES.map((x) => (
                  <option key={x.label}>{x.label}</option>
                ))}
              </Select>
            </Field>
          )}

          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className="mb-1 text-sm text-mist">Which traits</legend>
            {splats.length > 1 && (
              <Field label="For">
                <Select value={draft.splat} onChange={(e) => setDraft({ ...draft, splat: e.target.value, names: [], blocks: [] })}>
                  {splats.map((s) => (
                    <option key={s} value={s}>
                      {s[0]!.toUpperCase() + s.slice(1)} characters
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Kind of trait">
              <Select value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value, names: [] })}>
                {teachable(cat).map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Which">
              <Select value={draft.how} onChange={(e) => set("how", e.target.value as WhichHow)}>
                {WHICH.map((h) => (
                  <option key={h.how} value={h.how}>
                    {h.label}
                  </option>
                ))}
              </Select>
            </Field>
            {draft.how === "traits" && (
              <TraitList name="Rule" label="Traits" options={namesIn(cat, draft.category)} names={draft.names} onChange={(names) => set("names", names)} />
            )}
            {draft.how === "prefix" && (
              <Field label="Names starting with">
                <Input value={draft.prefix} maxLength={200} placeholder="Lore:" onChange={(e) => set("prefix", e.target.value)} />
              </Field>
            )}
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-sm text-mist">For whom, and when</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="For whom">
                <Select value={draft.everyone ? "everyone" : "some"} onChange={(e) => set("everyone", e.target.value === "everyone")}>
                  <option value="everyone">Everyone</option>
                  <option value="some">Only characters who…</option>
                </Select>
              </Field>
              <Field label="When">
                <Select value={draft.always ? "always" : "after"} onChange={(e) => set("always", e.target.value === "always")}>
                  <option value="after">After character creation only</option>
                  <option value="always">Always, during creation too</option>
                </Select>
              </Field>
            </div>
            {!draft.everyone && (
              <Blocks
                name="Who"
                legend="Who needs a teacher (every block must hold)"
                blocks={draft.blocks}
                catalogue={cat}
                subject={draft.category}
                onChange={(blocks) => set("blocks", blocks)}
              />
            )}
          </fieldset>

          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className="mb-1 text-sm text-mist">The teacher, and what learning takes</legend>
            <Field label="The teacher holds the trait at">
              <Select value={draft.holds} onChange={(e) => set("holds", e.target.value as Draft["holds"])}>
                <option value="same">The rating being bought, or more</option>
                <option value="rating">A set rating, or more</option>
              </Select>
            </Field>
            {draft.holds === "rating" && (
              <Field label="Rating">
                <Select value={draft.rating} onChange={(e) => set("rating", Number(e.target.value))}>
                  {numbers(1, topOf(cat, draft.category)).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Downtime actions to learn">
              <Select value={draft.actions} onChange={(e) => set("actions", Number(e.target.value))}>
                {numbers(0, 5).map((n) => (
                  <option key={n} value={n}>
                    {n === 0 ? "None" : n}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="The teacher's Willpower">
              <Select value={draft.willpower} onChange={(e) => set("willpower", Number(e.target.value))}>
                {numbers(0, 5).map((n) => (
                  <option key={n} value={n}>
                    {n === 0 ? "None" : n}
                  </option>
                ))}
              </Select>
            </Field>
            {draft.willpower > 0 && (
              <Field label="Games until it returns" hint="Games the teacher attends after spending it.">
                <Select value={draft.games} onChange={(e) => set("games", Number(e.target.value))}>
                  {numbers(1, 12).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {draft.willpower > 0 && (
              <Field label="Months until it returns" hint="As well as the games: whichever is longer.">
                <Select value={draft.months} onChange={(e) => set("months", Number(e.target.value))}>
                  {numbers(0, 12).map((n) => (
                    <option key={n} value={n}>
                      {n === 0 ? "None" : n}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </fieldset>

          <section aria-label="Preview" className="flex flex-col gap-2 rounded-md border border-gold/40 bg-gold/5 p-3 text-sm">
            <CardHeading as="h4">In plain words</CardHeading>
            {problem && <p className="text-blood-bright">{problem}</p>}
            {!problem && text && <p className="text-parchment">{text}</p>}
            <ErrorText error={preview.error} />
          </section>

          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!body || !!problem || save.isPending}>
              {editing === "new" ? "Add the rule" : "Save"}
            </Button>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
          </div>
          <ErrorText error={save.error} />
        </form>
      )}
    </section>
  );
}
