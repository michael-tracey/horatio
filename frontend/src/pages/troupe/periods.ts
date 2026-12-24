import type { components } from "../../api/schema";
import type { CharacterChoice } from "../../api/types";

export type HolderPeriodIn = components["schemas"]["HolderPeriodIn"];
export type HolderPeriodOut = components["schemas"]["HolderPeriodOut"];

/** Whether a location or a claim is there today, by its own dates (#1637). */
export type Its = { when: "now" | "ended" | "to_come"; ends_on?: string | null };

/** When a holder held it, or a claim had a border (#1638): "Now, since 1 Jan 1987", "Until …, start not known". The last of something that has ended lasted until it did. */
export function periodText(p: { starts_on: string | null; ends_on: string | null }, day: (iso: string) => string, its?: Its): string {
  if (!p.ends_on && its?.when === "ended" && its.ends_on) return `${p.starts_on ? `${day(p.starts_on)} to` : "Until"} its end on ${day(its.ends_on)}${p.starts_on ? "" : ", start not known"}`;
  if (!p.ends_on && its?.when === "to_come") return "From when it begins";
  if (!p.ends_on) return p.starts_on ? `Now, since ${day(p.starts_on)}` : "Now, start not known";
  return p.starts_on ? `${day(p.starts_on)} to ${day(p.ends_on)}` : `Until ${day(p.ends_on)}, start not known`;
}

/** Someone as WhoPicker has them: "c:" and a character's id, or "name" with the name. */
type Who = { who: string; name: string };
const NOBODY: Who = { who: "", name: "" };

/** A holder as the form has them. */
export type HolderDraft = {
  /** The one being corrected; null for a new one. */
  id: string | null;
  /** Whoever holds it now, of whom only the start is changed here. */
  current: boolean;
  kind: HolderPeriodOut["kind"];
  holder: Who;
  /** Whoever shared a location, or the rest of those a territory was for. */
  joint: Who;
  others: Who[];
  clan: string;
  starts_on: string;
  ends_on: string;
  /** The characters it names already, whether or not they're in the troupe now. */
  gone: CharacterChoice[];
};

export const NEW_HOLDER: HolderDraft = { id: null, current: false, kind: "people", holder: NOBODY, joint: NOBODY, others: [], clan: "", starts_on: "", ends_on: "", gone: [] };

export function draftOf(p: HolderPeriodOut): HolderDraft {
  const [holder = NOBODY, joint = NOBODY, ...others] = p.people.map((who) => (who.id ? { who: `c:${who.id}`, name: "" } : { who: "name", name: who.name }));
  return {
    id: p.id,
    current: p.current,
    kind: p.kind,
    holder,
    joint,
    others,
    clan: p.clan,
    starts_on: p.starts_on ?? "",
    ends_on: p.ends_on ?? "",
    gone: p.people.flatMap((who) => (who.id ? [{ id: who.id, name: who.name, kind: "pc", in_troupe: false }] : [])),
  };
}

export function bodyOf(d: HolderDraft): HolderPeriodIn {
  const people = [d.holder, d.joint, ...d.others].filter((w) => w.who);
  return {
    starts_on: d.starts_on || null,
    ends_on: d.ends_on || null,
    kind: d.kind,
    // The name goes with a character's id, should it be deleted before an Undo.
    people:
      d.kind === "people"
        ? people.map((w) => (w.who === "name" ? { id: null, name: w.name } : { id: w.who.slice(2), name: d.gone.find((g) => `c:${g.id}` === w.who)?.name ?? "" }))
        : [],
    clan: d.kind === "clan" ? d.clan : "",
  };
}

/** Whether the form says enough to save. */
export function ready(d: HolderDraft): boolean {
  if (d.current) return true;
  if (!d.ends_on) return false;
  return d.kind === "rack" || (d.kind === "clan" ? !!d.clan : !!d.holder.who);
}
