import type { QueryKey } from "@tanstack/react-query";
import { useRef, useState, type ReactNode, type Ref } from "react";
import { Button, ErrorText, Field, Input, Select } from "../../components/ui";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import { emptyDraft, MOST, OPTION_KINDS, optionsFrom, requirementStarted, TRAIT_KINDS, type Option, type OptionDraft, type OptionKind } from "./quests";

/**
 * A requirement's alternatives, any one of which meets it ("Medicine 3 or Science
 * (Biology)"): each a trait, an aspect, something to expend, or words. Used for a
 * quest's requirements, and made to be used for anything else with requirements.
 * `shows` names what lists them, read again before the fields are emptied.
 */
export function RequirementBuilder({
  add,
  shows,
  submitLabel = "Add requirement",
}: {
  add: (options: Option[]) => Promise<unknown>;
  shows: QueryKey[];
  submitLabel?: string;
}) {
  const [drafts, setDrafts] = useState<OptionDraft[]>([emptyDraft()]);
  const [problem, setProblem] = useState<string | null>(null);
  const save = useAction(({ options }: { options: Option[]; sent: OptionDraft[] }) => add(options), shows, {
    done: (_, { sent }) => setDrafts((now) => kept(now, sent, [emptyDraft()])),
  });

  return (
    <form
      aria-label="New requirement"
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const options = optionsFrom(drafts);
        if (typeof options === "string") {
          setProblem(options);
          return;
        }
        setProblem(null);
        save.mutate({ options, sent: drafts });
      }}
    >
      <Alternatives drafts={drafts} onChange={setDrafts}>
        <Button type="submit" disabled={save.isPending}>
          {submitLabel}
        </Button>
      </Alternatives>
      {problem && <ErrorText error={problem} />}
      <ErrorText error={save.error} />
    </form>
  );
}

/**
 * The same fields inside another form, for a requirement kept there until that form is
 * sent: no form of its own, and Enter in a field adds the requirement rather than sending
 * the form around it. That form holds the drafts, so it can tell one begun and not added
 * (`unadded`, said here), and focus its button (`addRef`).
 */
export function RequirementFields({
  drafts,
  onChange,
  onAdd,
  unadded,
  addRef,
}: {
  drafts: OptionDraft[];
  onChange: (drafts: OptionDraft[]) => void;
  onAdd: (options: Option[]) => void;
  unadded: string | null;
  addRef: Ref<HTMLButtonElement>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const group = useRef<HTMLDivElement>(null);
  const change = (next: OptionDraft[]) => {
    setProblem(null);
    onChange(next);
  };
  // Back to the first field, which stays: the one typed in, or Clear, may be gone.
  const restart = () => {
    change([emptyDraft()]);
    group.current?.querySelector("select")?.focus();
  };
  const add = () => {
    const options = optionsFrom(drafts);
    if (typeof options === "string") {
      setProblem(options);
      return;
    }
    onAdd(options);
    restart();
  };
  const wrong = problem ?? unadded;
  return (
    <div
      ref={group}
      role="group"
      aria-label="New requirement"
      className="flex flex-col gap-3"
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.nativeEvent.isComposing || !(e.target instanceof HTMLInputElement)) return;
        e.preventDefault();
        add();
      }}
    >
      <Alternatives drafts={drafts} onChange={change}>
        <Button type="button" variant="secondary" ref={addRef} onClick={add}>
          Add requirement
        </Button>
        {requirementStarted(drafts) && (
          <Button type="button" variant="ghost" onClick={restart}>
            Clear
          </Button>
        )}
      </Alternatives>
      {wrong && <ErrorText error={wrong} />}
    </div>
  );
}

/** Each alternative's fields, and the buttons under them: `children` after "Add an alternative". */
function Alternatives({ drafts, onChange, children }: { drafts: OptionDraft[]; onChange: (drafts: OptionDraft[]) => void; children: ReactNode }) {
  const set = (i: number, change: Partial<OptionDraft>) => onChange(drafts.map((d, j) => (j === i ? { ...d, ...change } : d)));
  return (
    <>
      {drafts.map((d, i) => (
        <fieldset key={i} aria-label={`Alternative ${i + 1}`} className="flex flex-col gap-2 rounded-md border border-ash p-3">
          <legend className="px-1 text-xs text-mist">{i === 0 ? "Requirement" : "Or"}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Kind">
              <Select value={d.kind} onChange={(e) => set(i, { ...emptyDraft(e.target.value as OptionKind) })}>
                {OPTION_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </Select>
            </Field>
            <OptionFields draft={d} onChange={(change) => set(i, change)} />
          </div>
          {drafts.length > 1 && (
            <Button type="button" variant="ghost" className="self-start" onClick={() => onChange(drafts.filter((_, j) => j !== i))}>
              Remove this alternative
            </Button>
          )}
        </fieldset>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={() => onChange([...drafts, emptyDraft()])}>
          Add an alternative
        </Button>
        {children}
      </div>
    </>
  );
}

function OptionFields({ draft: d, onChange }: { draft: OptionDraft; onChange: (change: Partial<OptionDraft>) => void }) {
  const text = (label: string, key: keyof OptionDraft, hint?: string) => (
    <Field label={label} hint={hint}>
      <Input maxLength={key === "text" ? MOST.words : key === "action_kind" ? MOST.action : MOST.name} value={d[key]} onChange={(e) => onChange({ [key]: e.target.value })} />
    </Field>
  );
  const number = (label: string, key: keyof OptionDraft, min: number) => (
    <Field label={label}>
      <Input type="number" min={min} max={key === "amount" ? MOST.pool : MOST.rating} value={d[key]} onChange={(e) => onChange({ [key]: e.target.value })} />
    </Field>
  );
  switch (d.kind) {
    case "trait":
      return (
        <>
          <Field label="Trait type">
            <Select value={d.category} onChange={(e) => onChange({ category: e.target.value })}>
              {TRAIT_KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </Select>
          </Field>
          {text("Name", "name", d.category === "power" ? "The power's name, such as Earth Meld." : undefined)}
          {number("Rating", "rating", 0)}
          {text("Specialisation", "specialization", "Optional: Lore: Abyss is Lore with Abyss.")}
        </>
      );
    case "aspect":
      return (
        <>
          <Field label="Aspect">
            <Select value={d.aspect} onChange={(e) => onChange({ aspect: e.target.value })}>
              <option value="clan">Clan</option>
              <option value="bloodline">Bloodline</option>
              <option value="sect">Sect</option>
            </Select>
          </Field>
          {text("Name", "name")}
        </>
      );
    case "influence":
      return (
        <>
          <Field label="Influence">
            <Select value={d.type} onChange={(e) => onChange({ type: e.target.value })}>
              <option value="elite">Elite</option>
              <option value="underworld">Underworld</option>
            </Select>
          </Field>
          {number("Level", "level", 1)}
          {text("Area", "area", "Optional: its specialisation, such as High Society.")}
        </>
      );
    case "background":
      return (
        <>
          {text("Background", "name")}
          {number("Dots", "dots", 1)}
        </>
      );
    case "status":
      return text("Status", "name", "Optional: a fleeting status by name; any one if left empty.");
    case "pool":
      return (
        <>
          <Field label="Pool">
            <Select value={d.pool} onChange={(e) => onChange({ pool: e.target.value })}>
              <option value="willpower">Willpower</option>
              <option value="blood">Blood</option>
            </Select>
          </Field>
          {number("Amount", "amount", 1)}
        </>
      );
    case "action":
      return text("Action kind", "action_kind");
    case "item":
      return text("Item", "item");
    case "text":
      return text("Text", "text", "What Horatio can't check, such as Access to Miles' journal.");
  }
}
