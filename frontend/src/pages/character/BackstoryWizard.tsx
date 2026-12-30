import { useState } from "react";
import { api, ApiError, unwrap } from "../../api/client";
import type { AnsweredQuestionOut, AnsweredSetOut } from "../../api/types";
import { CouldntSave } from "../../components/CouldntSave";
import { LeaveQuestion, useSavedFirst } from "../../components/LeaveGuard";
import { Badge, Button, Card, ErrorText, Input, Textarea } from "../../components/ui";
import { RadioList } from "../../components/RadioList";
import { useAction } from "../../hooks";
import { useAnswers } from "./useAnswers";

/** A point on a scale between two poles, in words, as the server writes it into the backstory. */
export function scaleLabel(value: number, [a, b]: string[]): string {
  return [a, `More ${a} than ${b}`, `Evenly ${a} and ${b}`, `More ${b} than ${a}`, b][value - 1] ?? "";
}

/**
 * Answering the troupe's backstory questions, one set at a time. Answers save as the
 * player types and as they leave (useAnswers), so a draft can be left and come back to.
 * Building a set writes its answers into the backstory, one section each.
 */
export function BackstoryWizard({
  characterId,
  sets,
  troupeName,
  edited,
  onBuilt,
  onClose,
}: {
  characterId: string;
  sets: AnsweredSetOut[];
  troupeName: string;
  edited: string[];
  onBuilt: () => void;
  onClose?: () => void;
}) {
  const [setId, setSetId] = useState(sets.find((s) => !s.built)?.id ?? sets[0]!.id);
  const current = sets.find((s) => s.id === setId) ?? sets[0]!;
  const answers = useAnswers(characterId);
  const [confirming, setConfirming] = useState(false);
  const leaving = useSavedFirst();

  const build = useAction(
    async (replace: boolean) => {
      if (!(await answers.saveAll())) throw new Error("Not every answer could be saved, so nothing was built.");
      await unwrap(
        api.POST("/api/characters/{character_id}/backstory/sets/{set_id}/build", {
          params: { path: { character_id: characterId, set_id: current.id } },
          body: { replace_edits: replace },
        }),
      );
    },
    [["backstory", characterId]],
    {
      done: () => {
        setConfirming(false);
        onBuilt();
      },
    },
  );
  const editedHere = edited.includes(current.id);

  return (
    <Card
      title={`${troupeName}'s questions`}
      actions={
        onClose && (
          <Button variant="ghost" onClick={() => void leaving.leave(answers.beforeLeaving, onClose)}>
            Back to the backstory
          </Button>
        )
      }
    >
      {sets.length > 1 && (
        <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Question sets">
          {sets.map((s) => (
            <Button key={s.id} variant={s.id === current.id ? "secondary" : "ghost"} aria-pressed={s.id === current.id} onClick={() => setSetId(s.id)}>
              {s.name}
              {s.built && <Badge>Built</Badge>}
            </Button>
          ))}
        </div>
      )}
      <p className="mb-4 text-sm text-mist">
        Your answers save as you go: you can leave and come back. Building writes each answer into your backstory as its own section, which you can then edit
        freely.
      </p>
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (editedHere) setConfirming(true);
          else
            build.mutate(false, {
              // Edited since, on another device: ask first.
              onError: (error) => setConfirming(error instanceof ApiError && error.status === 409),
            });
        }}
      >
        {current.questions.map((q) => (
          <Question key={q.id} question={q} value={answers.text(q)} onChange={(v) => answers.type(q.id, v)} onLeave={() => answers.saveNow(q.id)} />
        ))}
        <p className="text-xs text-mist" aria-live="polite">
          {answers.saving ? (
            "Saving…"
          ) : answers.error ? (
            <CouldntSave onRetry={() => void answers.saveAll()} />
          ) : answers.dirty ? (
            "Not saved yet"
          ) : (
            "All answers saved."
          )}
        </p>
        <ErrorText error={answers.error} />
        {confirming ? (
          <div className="flex flex-col gap-2 rounded-md border border-gold/40 bg-gold/10 p-3 text-sm">
            <p>You have edited the sections built from {current.name} since. Building again replaces them; your writing outside them stays.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => build.mutate(true)} disabled={build.isPending}>
                Replace my edits
              </Button>
              <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
                Keep them
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button type="submit" disabled={build.isPending}>
              Build the backstory from {current.name}
            </Button>
          </div>
        )}
        <ErrorText error={confirming ? null : build.error} />
      </form>
      <LeaveQuestion
        open={leaving.asking}
        onStay={leaving.stop}
        onLeave={() => {
          leaving.stop();
          onClose?.();
        }}
      />
    </Card>
  );
}

function Question({ question: q, value, onChange, onLeave }: { question: AnsweredQuestionOut; value: string; onChange: (value: string) => void; onLeave: () => void }) {
  if (q.kind === "heading") return <h3 className="mt-2 border-b border-ash pb-1 text-lg text-gold">{q.text}</h3>;
  const label = (
    <span className="text-parchment">
      {q.text}
      {q.optional && <span className="ml-2 text-xs text-mist">(optional)</span>}
    </span>
  );
  const hint = q.hint && <span className="text-xs text-mist">{q.hint}</span>;
  if (q.kind === "choice" || q.kind === "scale") {
    const options = q.kind === "choice" ? q.options.map((o) => [o, o]) : [1, 2, 3, 4, 5].map((n) => [String(n), scaleLabel(n, q.options)]);
    const pick = (v: string) => {
      onChange(v);
      onLeave();
    };
    return (
      <div className="flex flex-col gap-2 text-sm">
        <RadioList
          label={label}
          labelClassName="mb-1"
          hint={q.hint}
          value={value}
          options={options.map(([v, words]) => ({ value: v!, label: words }))}
          onChange={pick}
        />
        {value && q.optional && (
          <button type="button" className="self-start text-xs text-mist underline" onClick={() => pick("")}>
            Clear
          </button>
        )}
      </div>
    );
  }
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      {hint}
      {q.kind === "long" ? (
        <Textarea rows={4} value={value} onChange={(e) => onChange(e.target.value)} onBlur={onLeave} />
      ) : (
        <Input
          value={value}
          inputMode={q.kind === "year" ? "numeric" : undefined}
          maxLength={q.kind === "year" ? 4 : 2000}
          placeholder={q.kind === "year" ? "YYYY" : undefined}
          className={q.kind === "year" ? "w-28" : undefined}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onLeave}
        />
      )}
    </label>
  );
}
