import type { LetterOut, LetterTroupeOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { DateInput } from "../../components/DateInput";
import { RadioList } from "../../components/RadioList";
import { Field, Textarea } from "../../components/ui";
import type { Dates } from "../../dates";

/**
 * What a letter does with the letter awards its character holds (#1494), as the form keeps them.
 * Storytellers award each from a downtime, good for one letter until the troupe's next cycle opens.
 */
export type Awards = {
  /** Hidden away, to be delivered on a date (`until`, a datetime-local value) or when staff say. */
  hidden: boolean;
  trigger: "date" | "staff";
  until: string;
  /** How it's hidden: where it is, who holds it. */
  how: string;
};

export const NO_AWARDS: Awards = { hidden: false, trigger: "staff", until: "", how: "" };

/** A draft's awards, to finish it. */
export function awardsOf(draft: LetterOut | undefined, dates: Pick<Dates, "toInput">): Awards {
  if (!draft?.hidden) return NO_AWARDS;
  return { hidden: true, trigger: draft.hidden, until: draft.hidden_until ? dates.toInput(draft.hidden_until) : "", how: draft.hidden_how ?? "" };
}

/** The awards as the API takes them. */
export function awardsBody(a: Awards, dates: Pick<Dates, "fromInput">) {
  return {
    hidden: a.hidden ? a.trigger : null,
    hidden_until: a.hidden && a.trigger === "date" && a.until ? dates.fromInput(a.until).toISOString() : null,
    hidden_how: a.hidden ? a.how : "",
  };
}

/** Why the letter can't be sent yet for its awards, or null. */
export function awardsMissing(a: Awards): string | null {
  if (!a.hidden) return null;
  if (a.trigger === "date" && !a.until) return "Choose the date it goes out.";
  if (!a.how.trim()) return "Say how it's hidden.";
  return null;
}

/** Whether the writer has any award to use on this letter, or one in use already on a draft. */
export function offersAwards(troupe: LetterTroupeOut, value: Awards): boolean {
  return troupe.awards.length > 0 || value.hidden;
}

/**
 * The letter awards the character holds, for the letter being written (#1494): "Hide this
 * letter", to be delivered on a date or when the storytellers say, saying how it's hidden. Nobody
 * but the writer and the troupe's staff learns of it.
 */
export function LetterAwards({
  troupe,
  characterName,
  value,
  onChange,
}: {
  troupe: LetterTroupeOut;
  characterName: string;
  value: Awards;
  onChange: (change: Partial<Awards>) => void;
}) {
  if (!offersAwards(troupe, value)) return null;
  const canHide = troupe.awards.includes("hide") || value.hidden;
  return (
    <fieldset aria-label="Awarded from a downtime" className="flex flex-col gap-3 rounded-md border border-ash/60 p-3">
      <legend className="px-1 text-xs text-mist">Awarded from a downtime</legend>
      {canHide && (
        <Checkbox
          label="Hide this letter"
          hint="It waits, hidden, until its date or until the storytellers say. Only you and the storytellers know of it. Good for one letter, until the next cycle opens."
          checked={value.hidden}
          onChange={(hidden) => onChange({ hidden })}
        >
          {value.hidden && (
            <div className="flex flex-col gap-3 pt-1">
              <RadioList
                label="It's delivered"
                value={value.trigger}
                onChange={(trigger) => onChange({ trigger })}
                options={[
                  { value: "date", label: "On a date" },
                  { value: "staff", label: "When the storytellers say", hint: `When something happens to ${characterName}: dead, in torpor, vanished.` },
                ]}
              />
              {value.trigger === "date" && (
                <Field label="On">
                  <DateInput type="datetime-local" value={value.until} onChange={(e) => onChange({ until: e.target.value })} />
                </Field>
              )}
              <Field label="How it's hidden" hint="Where it is, who holds it, the arrangement. Only you and the storytellers read this.">
                <Textarea value={value.how} rows={3} maxLength={2000} onChange={(e) => onChange({ how: e.target.value })} />
              </Field>
            </div>
          )}
        </Checkbox>
      )}
    </fieldset>
  );
}
