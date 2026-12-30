import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { LetterSummaryOut } from "../../api/types";
import { DateInput } from "../../components/DateInput";
import { RadioList } from "../../components/RadioList";
import { Button, ErrorText, Field } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";

/** A hidden letter's trigger and how it's hidden, for its sender's side and staff (#1494). */
export function HiddenLines({ letter: l }: { letter: Pick<LetterSummaryOut, "hidden" | "hidden_until" | "hidden_how"> }) {
  const dates = useDates();
  if (!l.hidden) return null;
  return (
    <>
      <p className="text-xs text-mist">
        Hidden: delivered {l.hidden === "date" && l.hidden_until ? `on ${dates.dateTime(l.hidden_until)}` : "when the storytellers say"}.
      </p>
      {l.hidden_how && <p className="text-xs break-words whitespace-pre-line text-mist">How it's hidden: {l.hidden_how}</p>}
    </>
  );
}

/** Staff change when a hidden letter goes out: on a date, or when they say (#1494). Its sender isn't told. */
export function ChangeHidden({ letter: l, onDone }: { letter: Pick<LetterSummaryOut, "id" | "hidden" | "hidden_until" | "sender_name">; onDone?: () => void }) {
  const dates = useDates();
  const [trigger, setTrigger] = useState<"date" | "staff">(l.hidden ?? "staff");
  const [until, setUntil] = useState(l.hidden_until ? dates.toInput(l.hidden_until) : "");
  const change = useAction(
    () =>
      unwrap(
        api.PUT("/api/letters/{letter_id}/hidden", {
          params: { path: { letter_id: l.id } },
          body: { trigger, until: trigger === "date" && until ? dates.fromInput(until).toISOString() : null },
        }),
      ),
    // The letter's own page, or the troupe's letters.
    [["letters", "letter", l.id], ["letters", "troupe"]],
    { done: () => onDone?.() },
  );
  return (
    <form
      aria-label={`When ${l.sender_name}'s hidden letter goes`}
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        change.mutate(undefined);
      }}
    >
      <RadioList
        label="It's delivered"
        value={trigger}
        onChange={setTrigger}
        options={[
          { value: "date", label: "On a date" },
          { value: "staff", label: "When the storytellers say" },
        ]}
      />
      {trigger === "date" && (
        <Field label="On">
          <DateInput type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
        </Field>
      )}
      <ErrorText error={change.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="secondary" disabled={change.isPending || (trigger === "date" && !until)}>
          Change it
        </Button>
        {onDone && (
          <Button type="button" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
