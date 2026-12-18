import type { ConversationChoiceOut, LetterOut, LetterTroupeOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { DateInput } from "../../components/DateInput";
import { RadioList } from "../../components/RadioList";
import { Field, Select, Textarea } from "../../components/ui";
import type { Dates } from "../../dates";
import { NO_SECRET, secretBody, secretMissing, secretOf, SecretWritingField, type Secret } from "./SecretWriting";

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
  /** Secret writing (#1496). */
  secret: Secret;
  /** #1495: forged as another character of the troupe (`forgedAs`, its id), and how. */
  forged: boolean;
  forgedAs: string;
  forgedHow: string;
};

export const NO_AWARDS: Awards = { hidden: false, trigger: "staff", until: "", how: "", secret: NO_SECRET, forged: false, forgedAs: "", forgedHow: "" };

/** A draft's awards, to finish it. */
export function awardsOf(draft: LetterOut | undefined, dates: Pick<Dates, "toInput">): Awards {
  const secret = secretOf(draft);
  if (!draft) return { ...NO_AWARDS, secret };
  const hiding = draft.hidden ? { hidden: true, trigger: draft.hidden, until: draft.hidden_until ? dates.toInput(draft.hidden_until) : "", how: draft.hidden_how ?? "" } : {};
  const forging = draft.forged_as_id ? { forged: true, forgedAs: draft.forged_as_id, forgedHow: draft.forged_how ?? "" } : {};
  return { ...NO_AWARDS, ...hiding, ...forging, secret };
}

/** The awards as the API takes them; `to` is whom the letter is to, by id. */
export function awardsBody(a: Awards, dates: Pick<Dates, "fromInput">, to: string[] = []) {
  return {
    hidden: a.hidden ? a.trigger : null,
    hidden_until: a.hidden && a.trigger === "date" && a.until ? dates.fromInput(a.until).toISOString() : null,
    hidden_how: a.hidden ? a.how : "",
    ...secretBody(a.secret, to),
    forged_as: a.forged && a.forgedAs ? a.forgedAs : null,
    forged_how: a.forged ? a.forgedHow : "",
  };
}

/** Why the letter can't be sent yet for its awards, or null. A forgery is signed as the character it's from (`signature`). */
export function awardsMissing(a: Awards, signature = "character"): string | null {
  if (a.hidden && a.trigger === "date" && !a.until) return "Choose the date it goes out.";
  if (a.hidden && !a.how.trim()) return "Say how it's hidden.";
  if (a.forged && !a.forgedAs) return "Choose who it's from.";
  if (a.forged && !a.forgedHow.trim()) return "Say how it's forged.";
  if (a.forged && signature !== "character") return "A forged letter is signed as the character it's from: not under an alias, nor unsigned.";
  return secretMissing(a.secret);
}

/** Whether the writer has any award to use on this letter, or one in use already on a draft. */
export function offersAwards(troupe: LetterTroupeOut, value: Awards): boolean {
  return troupe.awards.length > 0 || value.hidden || value.secret.on || value.forged;
}

/**
 * The letter awards the character holds, for the letter being written (#1494): "Hide this
 * letter", to be delivered on a date or when the storytellers say, saying how it's hidden. Nobody
 * but the writer and the troupe's staff learns of it. And secret writing (#1496), with the
 * recipients (`to`) the writer can give the key to.
 *
 * #1495: "Write as someone else", one of the troupe's `characters`, saying how it's forged. Its
 * recipients see that character's name and seal; that character never sees it.
 */
export function LetterAwards({
  troupe,
  characterName,
  to = [],
  characters,
  value,
  onChange,
}: {
  troupe: LetterTroupeOut;
  characterName: string;
  to?: { id: string; name: string }[];
  /** Whom it can be forged as: the troupe's characters, but those it goes to. */
  characters: ConversationChoiceOut[];
  value: Awards;
  onChange: (change: Partial<Awards>) => void;
}) {
  if (!offersAwards(troupe, value)) return null;
  const canHide = troupe.awards.includes("hide") || value.hidden;
  const canWriteSecretly = troupe.awards.includes("secret") || value.secret.on;
  const canForge = troupe.awards.includes("forge") || value.forged;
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
      {canWriteSecretly && <SecretWritingField value={value.secret} to={to} onChange={(change) => onChange({ secret: { ...value.secret, ...change } })} />}
      {canForge && (
        <Checkbox
          label="Write as someone else"
          hint="A forgery: its recipients see that character's name and seal, and that character never sees it. The storytellers approve it first. Good for one letter, until the next cycle opens."
          checked={value.forged}
          onChange={(forged) => onChange({ forged })}
        >
          {value.forged && (
            <div className="flex flex-col gap-3 pt-1">
              <Field label="Who it's from">
                <Select value={value.forgedAs} onChange={(e) => onChange({ forgedAs: e.target.value })}>
                  <option value="">Choose…</option>
                  {characters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="How it's forged" hint="A sample of handwriting, a copied seal, a scribe. Only you and the storytellers read this.">
                <Textarea value={value.forgedHow} rows={3} maxLength={2000} onChange={(e) => onChange({ forgedHow: e.target.value })} />
              </Field>
            </div>
          )}
        </Checkbox>
      )}
    </fieldset>
  );
}
