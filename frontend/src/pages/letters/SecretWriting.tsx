import { api, unwrap } from "../../api/client";
import type { LetterOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { Button, Card, ErrorText, Field, Textarea } from "../../components/ui";
import { useAction } from "../../hooks";
import { listed } from "../conversations/conversations";

/** How staff say a recipient reads a letter's secret writing (#1496), in words after "reads it". */
export const SECRET_HOW = { key: "holding the key", found: "having found it", broke: "having broken it" } as const;
export type SecretHow = keyof typeof SECRET_HOW;

/** A letter's secret writing as the form keeps it: its words, how it's hidden, and the recipients (ids) given the key. */
export type Secret = { on: boolean; text: string; method: string; keys: string[] };

export const NO_SECRET: Secret = { on: false, text: "", method: "", keys: [] };

/** A draft's secret writing, to finish it. */
export function secretOf(draft: Pick<LetterOut, "secret" | "secret_method" | "secret_keys"> | undefined): Secret {
  if (draft?.secret == null) return NO_SECRET;
  return { on: true, text: draft.secret, method: draft.secret_method ?? "", keys: draft.secret_keys };
}

/** The secret writing as the API takes it: keys only for those the letter is still to. */
export function secretBody(s: Secret, to: string[]) {
  return {
    secret: s.on ? s.text : null,
    secret_method: s.on ? s.method : "",
    secret_keys: s.on ? s.keys.filter((k) => to.includes(k)) : [],
  };
}

/** Why the letter can't be sent yet for its secret writing, or null. */
export function secretMissing(s: Secret): string | null {
  if (!s.on) return null;
  if (!s.text.trim()) return "Write the secret writing.";
  if (!s.method.trim()) return "Say how the writing is hidden.";
  return null;
}

/**
 * Secret writing on the letter being written (#1496), with the award: a part in cipher or invisible
 * ink beneath what anyone can read, how it's hidden, and those of its recipients given the key.
 * Only those the storytellers say read it.
 */
export function SecretWritingField({ value, to, onChange }: { value: Secret; to: { id: string; name: string }[]; onChange: (change: Partial<Secret>) => void }) {
  return (
    <Checkbox
      label="Secret writing"
      hint="A part in cipher or invisible ink, beneath what anyone can read. Only those the storytellers say can read it see it, or know it's there. Good for one letter, until the next cycle opens."
      checked={value.on}
      onChange={(on) => onChange({ on })}
    >
      {value.on && (
        <div className="flex flex-col gap-3 pt-1">
          <Field label="The secret writing">
            <Textarea value={value.text} rows={4} maxLength={5000} onChange={(e) => onChange({ text: e.target.value })} />
          </Field>
          <Field label="The method" hint="A cipher, invisible ink, a code in the first letters. Only you and the storytellers read this.">
            <Textarea value={value.method} rows={2} maxLength={1000} onChange={(e) => onChange({ method: e.target.value })} />
          </Field>
          <fieldset aria-label="Given the key" className="flex flex-col">
            <legend className="text-sm text-parchment">Given the key</legend>
            <p className="text-xs text-mist">Those you've given the key to read it once the storytellers confirm it.</p>
            {to.length ? (
              to.map((c) => (
                <Checkbox
                  key={c.id}
                  label={c.name}
                  checked={value.keys.includes(c.id)}
                  onChange={(on) => onChange({ keys: on ? [...value.keys, c.id] : value.keys.filter((k) => k !== c.id) })}
                />
              ))
            ) : (
              <p className="text-xs text-mist">Choose who it's to first.</p>
            )}
          </fieldset>
        </div>
      )}
    </Checkbox>
  );
}

/**
 * A letter's secret writing, set apart beneath it (#1496), for those who read it. Its sender's side
 * and staff also see how it's hidden and whom the writer gave the key to.
 */
export function SecretLines({ letter: l }: { letter: Pick<LetterOut, "secret" | "secret_method" | "secret_keys" | "recipients"> }) {
  if (l.secret == null) return null;
  const keys = l.recipients.filter((r) => r.character_id && l.secret_keys.includes(r.character_id)).map((r) => r.name);
  return (
    <section aria-label="Secret writing" className="flex flex-col gap-1 rounded-md border border-dashed border-gold/60 bg-night/40 p-3 text-sm">
      <h2 className="text-xs tracking-wide text-gold uppercase">Secret writing</h2>
      <p className="break-words whitespace-pre-line text-parchment">{l.secret}</p>
      {l.secret_method && <p className="text-xs break-words whitespace-pre-line text-mist">How it's hidden: {l.secret_method}</p>}
      {l.secret_method && <p className="text-xs text-mist">{keys.length ? `Given the key: ${listed(keys)}.` : "Nobody was given the key."}</p>}
    </section>
  );
}

/** What staff say of one recipient and the secret writing: "reads it, holding the key". */
export function readerWords(r: Pick<LetterOut["secret_readers"][number], "named" | "how">): string {
  if (r.how) return `reads it, ${SECRET_HOW[r.how]}`;
  return r.named ? "given the key by the writer: not yet confirmed" : "doesn't read it";
}

/**
 * Staff say who reads a letter's secret writing (#1496): they confirm those its writer gave the key
 * to, and let any other recipient read it who found or broke it. Its sender never learns who else
 * reads it.
 */
export function SecretReaders({ letter: l }: { letter: Pick<LetterOut, "id" | "secret_readers"> }) {
  const path = (characterId: string) => ({ params: { path: { letter_id: l.id, character_id: characterId } } });
  const allow = useAction(({ characterId, how }: { characterId: string; how: SecretHow }) =>
    unwrap(api.PUT("/api/letters/{letter_id}/secret-readers/{character_id}", { ...path(characterId), body: { how } })),
  );
  const takeBack = useAction((characterId: string) => unwrap(api.DELETE("/api/letters/{letter_id}/secret-readers/{character_id}", path(characterId))));
  const pending = allow.isPending || takeBack.isPending;
  const button = (label: string, onClick: () => void, variant: "secondary" | "ghost" = "secondary") => (
    <Button type="button" variant={variant} className="min-h-8 px-3" disabled={pending} onClick={onClick}>
      {label}
    </Button>
  );
  return (
    <Card title="Secret writing">
      <div className="flex flex-col gap-2 text-sm">
        <p className="text-mist">Only the recipients you say read it, or learn it's there. Its sender never learns who else reads it.</p>
        <ul aria-label="Who reads the secret writing" className="flex flex-col divide-y divide-ash/60">
          {l.secret_readers.map((r) => (
            <li key={r.character_id} aria-label={r.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="text-parchment">{r.name}</span>
              <span className="text-xs text-mist">{readerWords(r)}</span>
              <span className="flex flex-wrap gap-2 sm:ml-auto">
                {r.how ? (
                  button("Take back", () => takeBack.mutate(r.character_id), "ghost")
                ) : r.named ? (
                  button("Confirm the key", () => allow.mutate({ characterId: r.character_id, how: "key" }))
                ) : (
                  <>
                    {button("Found it", () => allow.mutate({ characterId: r.character_id, how: "found" }))}
                    {button("Broke it", () => allow.mutate({ characterId: r.character_id, how: "broke" }))}
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
        <ErrorText error={allow.error ?? takeBack.error} />
      </div>
    </Card>
  );
}
