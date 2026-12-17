import type { LetterOut, LetterTroupeOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { Field, Input, Select } from "../../components/ui";

/** A letter's in-world touches as the form keeps them (#1474). */
export type Touches = {
  /** "" for the troupe's everyday tongue. */
  language: string;
  signature: "character" | "alias" | "unsigned";
  alias: string;
  sealed: boolean;
  sealDescription: string;
  /** One of the Retainers, by name; "" for none. */
  courier: string;
};

export const NO_TOUCHES: Touches = { language: "", signature: "character", alias: "", sealed: false, sealDescription: "", courier: "" };

/** A draft's touches, to finish it. */
export function touchesOf(draft: LetterOut | undefined): Touches {
  if (!draft) return NO_TOUCHES;
  return {
    language: draft.language ?? "",
    signature: draft.unsigned ? "unsigned" : draft.signed_as ? "alias" : "character",
    alias: draft.signed_as ?? "",
    sealed: draft.sealed,
    sealDescription: draft.seal_description ?? "",
    courier: draft.courier_name ?? "",
  };
}

/** The touches as the API takes them. */
export function touchesBody(t: Touches) {
  return {
    language: t.language || null,
    signature: t.signature,
    alias: t.signature === "alias" ? t.alias : null,
    sealed: t.sealed,
    seal_description: t.sealed ? t.sealDescription : "",
    courier: t.courier || null,
  };
}

/** Whether the troupe offers the writer any touch. */
export function offersTouches(troupe: LetterTroupeOut): boolean {
  return !!troupe.languages?.length || !!troupe.aliases || troupe.seals || !!troupe.couriers?.length;
}

/**
 * The in-world touches the troupe turned on, for the letter being written (#1474): the language
 * it is written in, how it is signed (as the character, one of its Alternate Identities, or not
 * at all), a seal and its description, and which Retainer carries it.
 */
export function LetterTouches({
  troupe,
  characterName,
  value,
  onChange,
}: {
  troupe: LetterTroupeOut;
  characterName: string;
  value: Touches;
  onChange: (change: Partial<Touches>) => void;
}) {
  if (!offersTouches(troupe)) return null;
  const signed = value.signature === "alias" ? `alias:${value.alias}` : value.signature;
  return (
    <fieldset aria-label="In-world touches" className="flex flex-col gap-3 rounded-md border border-ash/60 p-3">
      <legend className="px-1 text-xs text-mist">In-world touches</legend>
      {!!troupe.languages?.length && (
        <Field label="Written in" hint="A recipient whose character doesn't know the language sees who sent it, and not its words.">
          <Select value={value.language} onChange={(e) => onChange({ language: e.target.value })}>
            <option value="">The everyday tongue</option>
            {troupe.languages.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {troupe.aliases && (
        <Field label="Signed" hint="Its recipients see the alias, or Unsigned, and never learn who wrote it. An unsigned letter can't be answered.">
          <Select
            value={signed}
            onChange={(e) => {
              const v = e.target.value;
              onChange(v.startsWith("alias:") ? { signature: "alias", alias: v.slice(6) } : { signature: v as Touches["signature"], alias: "" });
            }}
          >
            <option value="character">As {characterName}</option>
            {troupe.aliases.map((a) => (
              <option key={a} value={`alias:${a}`}>
                As {a}
              </option>
            ))}
            <option value="unsigned">Unsigned</option>
          </Select>
        </Field>
      )}
      {troupe.seals && (
        <div className="flex flex-col gap-2">
          <Checkbox label="Sealed" checked={value.sealed} onChange={(sealed) => onChange({ sealed })} />
          {value.sealed && (
            <Field label="The seal" hint="Optional: what its recipients see, such as “the Ventrue crest in black wax”.">
              <Input value={value.sealDescription} maxLength={200} onChange={(e) => onChange({ sealDescription: e.target.value })} />
            </Field>
          )}
        </div>
      )}
      {!!troupe.couriers?.length && (
        <Field label="Carried by" hint="One of the Retainers. Its recipients see who brought it.">
          <Select value={value.courier} onChange={(e) => onChange({ courier: e.target.value })}>
            <option value="">The ordinary way</option>
            {troupe.couriers.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </fieldset>
  );
}
