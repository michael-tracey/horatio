import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { BackstoryQuestionIn, BackstoryQuestionOut, BackstoryQuestionSetOut, BackstorySettingsOut } from "../../api/types";
import { RadioList } from "../../components/RadioList";
import { SettingCard, STORYTELLERS_CHANGE, useSaveOnChange } from "../../components/SettingCard";
import { Toggle } from "../../components/Toggle";
import { Checkbox } from "../../components/Checkbox";
import { Badge, Button, ErrorText, Field, Input, Notice, Select, Textarea } from "../../components/ui";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { SETTINGS, settingLink } from "./setupRegistry";

type Mode = BackstorySettingsOut["mode"];
type Kind = BackstoryQuestionIn["kind"];
type Condition = NonNullable<BackstoryQuestionIn["condition"]>;

const MODES: { value: Mode; label: string; meaning: string }[] = [
  { value: "free", label: "Free text only", meaning: "Players write their backstories freely. The questions aren't offered." },
  { value: "either", label: "Free text or the questions", meaning: "Each player chooses to write freely or to answer the troupe's questions." },
  { value: "wizard", label: "The questions only", meaning: "Players answer the troupe's questions, then can edit the backstory they build." },
];

export const KINDS: Record<Kind, string> = {
  long: "Long answer",
  short: "Short answer",
  year: "Year (YYYY)",
  choice: "Choice",
  scale: "Scale between two poles",
  heading: "Heading only",
};

const AGES = ["Neonate", "Ancilla", "Elder"] as const;
const TRAIT_CATEGORIES = { backgrounds: "background", merits: "merit", flaws: "flaw" } as const;

/** When a question is shown, in words. */
export function conditionText(condition: BackstoryQuestionOut["condition"]): string {
  if (!condition) return "Always";
  if (condition.kind === "social_age") return `${condition.ages.join(", ")} only`;
  if (condition.kind === "sect") return `${condition.sects.join(", ")} only`;
  return `With ${condition.name} (${TRAIT_CATEGORIES[condition.category]})`;
}

/** The troupe's backstory settings and its question sets, for its running staff. */
function useBackstorySettings(troupeId: string) {
  return useQuery({
    queryKey: ["backstory-settings", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/backstory-settings", { params: { path: { troupe_id: troupeId } } })),
  });
}

/** "Short Form · 24 questions": a set, and how many questions it asks. */
const setText = (set: BackstoryQuestionSetOut) => {
  const n = set.questions.filter((q) => !q.archived).length;
  return `${set.name} · ${n} question${n === 1 ? "" : "s"}`;
};

/**
 * House rule: how the troupe's backstories are written, and whether one must be approved
 * before a character is accepted. Its questions have a page of their own (#1551).
 */
export function BackstorySettings({ troupeId }: { troupeId: string }) {
  const settings = useBackstorySettings(troupeId);
  const save = useSaveOnChange((value: { mode: Mode; required: boolean }) =>
    unwrap(api.PUT("/api/troupes/{troupe_id}/backstory-settings", { params: { path: { troupe_id: troupeId } }, body: value })),
  );
  const loaded = useLoaded(settings);
  if (loaded.instead) return loaded.instead;
  const s = loaded.data;
  const now = { mode: s.mode, required: s.required };
  const mode = MODES.find((m) => m.value === now.mode)!;

  return (
    <SettingCard setting={SETTINGS.backstoryRules} readOnly={!s.can_edit}>
      {!s.can_edit ? (
        <div className="flex flex-col gap-1 text-sm">
          <p>
            {mode.label}: <span className="text-mist">{mode.meaning}</span>
          </p>
          <p>{now.required ? "An approved backstory is needed before a character is accepted here." : "Accepting a character doesn't need its backstory approved."}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <RadioList
            label="How backstories are written"
            value={now.mode}
            options={MODES.map((m) => ({ value: m.value, label: m.label, hint: m.meaning }))}
            disabled={save.isPending}
            onChange={(mode) => save.mutate({ ...now, mode })}
          />
          <Toggle
            label="Need an approved backstory before accepting a character"
            checked={now.required}
            disabled={save.isPending}
            onChange={(required) => save.mutate({ ...now, required })}
          />
          <ErrorText error={save.error} />
        </div>
      )}
    </SettingCard>
  );
}

/** On the questions' card in Joining & creation: each set, and how many questions it asks. */
export function BackstoryQuestionsSummary({ troupeId }: { troupeId: string }) {
  const settings = useBackstorySettings(troupeId);
  if (!settings.data) return null;
  const sets = settings.data.sets.filter((set) => !set.archived);
  return <p className="text-sm text-gold">{sets.length ? sets.map(setText).join(", ") : "None yet"}</p>;
}

/**
 * The troupe's own backstory questions, in sets, on a page of their own under Joining &
 * creation (#1551), where each question has the width to run on a line or two.
 */
export function BackstoryQuestions({ troupeId }: { troupeId: string }) {
  const path = { params: { path: { troupe_id: troupeId } } };
  const settings = useBackstorySettings(troupeId);
  const template = useAction(() => unwrap(api.POST("/api/troupes/{troupe_id}/backstory-template", path)));
  const [newSet, setNewSet] = useState("");
  const addSet = useAction(async () => {
    await unwrap(api.POST("/api/troupes/{troupe_id}/backstory-sets", { ...path, body: { name: newSet } }));
    setNewSet((now) => kept(now, newSet, ""));
  });
  const loaded = useLoaded(settings);
  if (loaded.instead) return loaded.instead;
  const s = loaded.data;

  return (
    <div className="flex flex-col gap-4">
      {s.mode === "free" && (
        <Notice>
          Players write their backstories freely here, so these questions aren't offered.{" "}
          <Link to={settingLink(troupeId, "backstoryRules")} className="underline hover:text-parchment">
            Backstories
          </Link>{" "}
          chooses how they're written.
        </Notice>
      )}
      {s.sets.length === 0 && (
        <div className="flex flex-col gap-2">
          <Notice>Start from the template: a Short Form of 24 questions and a Long Form of 112, which you can then reword, reorder, make optional or archive.</Notice>
          {s.can_edit && (
            <div>
              <Button onClick={() => template.mutate(undefined)} disabled={template.isPending}>
                Load the template
              </Button>
            </div>
          )}
          <ErrorText error={template.error} />
        </div>
      )}
      {s.sets.map((set, i) => (
        <QuestionSet key={set.id} set={set} canEdit={s.can_edit} sects={s.sects} first={i === 0} last={i === s.sets.length - 1} />
      ))}
      {s.can_edit ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            addSet.mutate(undefined);
          }}
        >
          <Field label="New question set">
            <Input value={newSet} maxLength={200} onChange={(e) => setNewSet(e.target.value)} placeholder="Such as Short Form" className="w-64" />
          </Field>
          <Button type="submit" variant="secondary" disabled={addSet.isPending || !newSet.trim()}>
            Add the set
          </Button>
          <ErrorText error={addSet.error} />
        </form>
      ) : (
        <p className="text-xs text-mist">{STORYTELLERS_CHANGE}</p>
      )}
    </div>
  );
}

function QuestionSet({ set, canEdit, sects, first, last }: { set: BackstoryQuestionSetOut; canEdit: boolean; sects: string[]; first: boolean; last: boolean }) {
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const change = useAction((body: { name?: string; archived?: boolean; move?: "up" | "down" }) =>
    unwrap(api.PATCH("/api/backstory-sets/{set_id}", { params: { path: { set_id: set.id } }, body })),
  );
  const add = useAction(async (body: BackstoryQuestionIn) => {
    await unwrap(api.POST("/api/backstory-sets/{set_id}/questions", { params: { path: { set_id: set.id } }, body }));
  }, [["backstory-settings"]], { done: () => setAdding(false) });
  const live = set.questions.filter((q) => !q.archived);
  const gone = set.questions.length - live.length;
  const listed = archived ? set.questions : live;

  return (
    <details className="rounded-md border border-ash p-3" open={set.questions.length <= 30}>
      <summary className="cursor-pointer">
        <span className="text-gold">{set.name}</span>
        <span className="ml-2 text-xs text-mist">
          {live.length} question{live.length === 1 ? "" : "s"}
        </span>
        {set.archived && (
          <span className="ml-2">
            <Badge>Archived</Badge>
          </span>
        )}
      </summary>
      {canEdit && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          {renaming === null ? (
            <Button variant="ghost" className="min-h-8 px-2" onClick={() => setRenaming(set.name)}>
              Rename
            </Button>
          ) : (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                change.mutate({ name: renaming });
                setRenaming(null);
              }}
            >
              <Input aria-label={`New name for ${set.name}`} value={renaming} maxLength={200} onChange={(e) => setRenaming(e.target.value)} className="w-56" />
              <Button type="submit" variant="secondary" className="min-h-8 px-2" disabled={!renaming.trim()}>
                Save
              </Button>
            </form>
          )}
          <Button variant="ghost" className="min-h-8 px-2" disabled={first} onClick={() => change.mutate({ move: "up" })} aria-label={`Move ${set.name} up`}>
            ↑
          </Button>
          <Button variant="ghost" className="min-h-8 px-2" disabled={last} onClick={() => change.mutate({ move: "down" })} aria-label={`Move ${set.name} down`}>
            ↓
          </Button>
          <Button variant="ghost" className="min-h-8 px-2" onClick={() => change.mutate({ archived: !set.archived })}>
            {set.archived ? "Bring back" : "Archive the set"}
          </Button>
        </div>
      )}
      <ErrorText error={change.error} />
      <ol className="mt-3 flex flex-col divide-y divide-ash" aria-label={`${set.name} questions`}>
        {listed.map((q) => (
          <QuestionRow key={q.id} question={q} canEdit={canEdit} sects={sects} first={q.id === listed[0]?.id} last={q.id === listed[listed.length - 1]?.id} />
        ))}
      </ol>
      {gone > 0 && (
        <button type="button" className="mt-2 text-xs text-mist underline" onClick={() => setArchived(!archived)}>
          {archived ? "Hide archived questions" : `Show ${gone} archived`}
        </button>
      )}
      {canEdit &&
        (adding ? (
          <div className="mt-3">
            <QuestionForm sects={sects} onSave={(body) => add.mutate(body)} onCancel={() => setAdding(false)} saving={add.isPending} error={add.error} />
          </div>
        ) : (
          <Button variant="secondary" className="mt-3" onClick={() => setAdding(true)}>
            Add a question
          </Button>
        ))}
    </details>
  );
}

function QuestionRow({ question: q, canEdit, sects, first, last }: { question: BackstoryQuestionOut; canEdit: boolean; sects: string[]; first: boolean; last: boolean }) {
  const [editing, setEditing] = useState(false);
  const change = useAction(async (body: { question?: BackstoryQuestionIn; archived?: boolean; move?: "up" | "down" }) => {
    await unwrap(api.PATCH("/api/backstory-questions/{question_id}", { params: { path: { question_id: q.id } }, body }));
  }, [["backstory-settings"]], { done: () => setEditing(false) });
  const name = q.title || q.text;

  if (editing)
    return (
      <li className="py-3">
        <QuestionForm sects={sects} start={q} onSave={(body) => change.mutate({ question: body })} onCancel={() => setEditing(false)} saving={change.isPending} error={change.error} />
      </li>
    );
  return (
    <li className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-start sm:gap-4">
      <div className="min-w-0 flex-1 text-sm">
        <p className={q.kind === "heading" ? "text-gold" : q.archived ? "text-mist line-through" : "text-parchment"}>{q.text}</p>
        <p className="mt-1 flex flex-wrap gap-1.5 text-xs text-mist">
          <Badge>{KINDS[q.kind]}</Badge>
          {q.title && <Badge>Heading: {q.title}</Badge>}
          {q.optional && <Badge>Optional</Badge>}
          {q.condition && <Badge tone="gold">{conditionText(q.condition)}</Badge>}
          {q.options.length > 0 && <span>{q.options.join(" / ")}</span>}
          {q.archived && <Badge tone="blood">Archived</Badge>}
        </p>
      </div>
      {canEdit && (
        <div className="flex shrink-0 flex-wrap gap-1">
          <Button variant="ghost" className="min-h-8 px-2" onClick={() => setEditing(true)} aria-label={`Edit “${name}”`}>
            Edit
          </Button>
          <Button variant="ghost" className="min-h-8 px-2" disabled={first} onClick={() => change.mutate({ move: "up" })} aria-label={`Move “${name}” up`}>
            ↑
          </Button>
          <Button variant="ghost" className="min-h-8 px-2" disabled={last} onClick={() => change.mutate({ move: "down" })} aria-label={`Move “${name}” down`}>
            ↓
          </Button>
          <Button variant="ghost" className="min-h-8 px-2" onClick={() => change.mutate({ archived: !q.archived })} aria-label={`${q.archived ? "Bring back" : "Archive"} “${name}”`}>
            {q.archived ? "Bring back" : "Archive"}
          </Button>
        </div>
      )}
      <ErrorText error={change.error} />
    </li>
  );
}

function QuestionForm({
  start,
  sects,
  onSave,
  onCancel,
  saving,
  error,
}: {
  start?: BackstoryQuestionOut;
  sects: string[];
  onSave: (body: BackstoryQuestionIn) => void;
  onCancel: () => void;
  saving: boolean;
  error: unknown;
}) {
  const [kind, setKind] = useState<Kind>(start?.kind ?? "long");
  const [text, setText] = useState(start?.text ?? "");
  const [title, setTitle] = useState(start?.title ?? "");
  const [hint, setHint] = useState(start?.hint ?? "");
  const [optional, setOptional] = useState(start?.optional ?? false);
  const [options, setOptions] = useState(start?.kind === "choice" ? start.options.join("\n") : "");
  const [poles, setPoles] = useState<[string, string]>(start?.kind === "scale" ? [start.options[0] ?? "", start.options[1] ?? ""] : ["", ""]);
  const [condition, setCondition] = useState<Condition | null>(start?.condition ?? null);
  const shownKind = condition?.kind ?? "always";

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          kind,
          text,
          title,
          hint,
          optional: kind !== "heading" && optional,
          options: kind === "choice" ? options.split("\n").map((o) => o.trim()).filter(Boolean) : kind === "scale" ? poles : [],
          condition,
        });
      }}
    >
      <Field label="Question">
        <Textarea rows={2} required value={text} maxLength={5000} onChange={(e) => setText(e.target.value)} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Kind">
          <Select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {(Object.keys(KINDS) as Kind[]).map((k) => (
              <option key={k} value={k}>
                {KINDS[k]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Short title" hint="Optional: the section's heading in the backstory, in place of the question.">
          <Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </Field>
      </div>
      {kind === "choice" && (
        <Field label="Options" hint="One a line.">
          <Textarea rows={4} required value={options} onChange={(e) => setOptions(e.target.value)} />
        </Field>
      )}
      {kind === "scale" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="One pole">
            <Input required value={poles[0]} maxLength={200} onChange={(e) => setPoles([e.target.value, poles[1]])} placeholder="Action" />
          </Field>
          <Field label="The other pole">
            <Input required value={poles[1]} maxLength={200} onChange={(e) => setPoles([poles[0], e.target.value])} placeholder="Intrigue" />
          </Field>
        </div>
      )}
      {kind !== "heading" && (
        <>
          <Field label="Hint" hint="Optional.">
            <Input value={hint} maxLength={5000} onChange={(e) => setHint(e.target.value)} />
          </Field>
          <Checkbox label="Optional" checked={optional} onChange={setOptional} />
        </>
      )}
      <Field label="Shown">
        <Select
          value={shownKind}
          onChange={(e) => {
            const v = e.target.value;
            setCondition(
              v === "social_age"
                ? { kind: "social_age", ages: ["Neonate"] }
                : v === "sect"
                  ? { kind: "sect", sects: sects.slice(0, 1) }
                  : v === "trait"
                    ? { kind: "trait", category: "backgrounds", name: "" }
                    : null,
            );
          }}
        >
          <option value="always">Always</option>
          <option value="social_age">By social age</option>
          <option value="sect">By sect</option>
          <option value="trait">With a trait on the sheet</option>
        </Select>
      </Field>
      {condition?.kind === "social_age" && (
        <fieldset className="flex flex-wrap gap-4 text-sm">
          <legend className="mb-1 text-mist">For</legend>
          {AGES.map((age) => (
            <Checkbox
              key={age}
              label={age}
              checked={condition.ages.includes(age)}
              onChange={(on) => setCondition({ ...condition, ages: on ? [...condition.ages, age] : condition.ages.filter((a) => a !== age) })}
            />
          ))}
        </fieldset>
      )}
      {condition?.kind === "sect" && (
        <fieldset className="flex flex-wrap gap-4 text-sm">
          <legend className="mb-1 text-mist">For</legend>
          {sects.map((sect) => (
            <Checkbox
              key={sect}
              label={sect}
              checked={condition.sects.includes(sect)}
              onChange={(on) => setCondition({ ...condition, sects: on ? [...condition.sects, sect] : condition.sects.filter((x) => x !== sect) })}
            />
          ))}
        </fieldset>
      )}
      {condition?.kind === "trait" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Trait kind">
            <Select value={condition.category} onChange={(e) => setCondition({ ...condition, category: e.target.value as "backgrounds" })}>
              <option value="backgrounds">Background</option>
              <option value="merits">Merit</option>
              <option value="flaws">Flaw</option>
            </Select>
          </Field>
          <Field label="Trait" hint="As the sheet names it, such as Alternate Identity or Dark Secret.">
            <Input required value={condition.name} maxLength={200} onChange={(e) => setCondition({ ...condition, name: e.target.value })} />
          </Field>
        </div>
      )}
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving}>
          {start ? "Save" : "Add the question"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
