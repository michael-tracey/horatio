import type { components } from "../../api/schema";

export type NpcNumbers = components["schemas"]["NpcNumbersOut"];
export type NpcNumbersIn = components["schemas"]["NpcNumbersIn"];
type NumberOut = components["schemas"]["NumberOut"];

/** The form on an NPC's page (#1691): each box as typed, "" for Horatio's own number. */
export type NumbersForm = {
  health: Record<string, string>;
  willpower: string;
  size: string;
  perTurn: string;
  tracks: { id: string; name: string; boxes: string }[];
  heals: string;
  resists: string;
  members: Record<number, string>;
};

const typed = (n: number | null) => (n === null ? "" : String(n));

export function formOf(numbers: NpcNumbers): NumbersForm {
  return {
    health: Object.fromEntries(numbers.health.map((h) => [h.name, typed(h.own)])),
    willpower: typed(numbers.willpower.own),
    size: typed(numbers.resource_size.own),
    perTurn: typed(numbers.resource_per_turn.own),
    tracks: numbers.tracks.map((t) => ({ id: t.id, name: t.name, boxes: String(t.boxes) })),
    heals: numbers.heals,
    resists: numbers.resists,
    members: { ...numbers.members },
  };
}

/** The id of a track not saved yet, by which it is known until the server gives it one. */
export const newTrack = () => `new-${++made}`;
let made = 0;
const isNew = (id: string) => id.startsWith("new-");

/**
 * The form once the NPC's numbers are read again: `now` is what they are, and `was` what the
 * form last held of them, as read or as saved. What was changed since stays as it is typed;
 * the rest is what the server has (#1704).
 */
export function takeIn(form: NumbersForm, was: NumbersForm, now: NumbersForm): NumbersForm {
  const kept = <T>(mine: T, before: T, theirs: T): T => (JSON.stringify(mine) === JSON.stringify(before) ? theirs : mine);
  const each = <K extends string | number>(mine: Record<K, string>, before: Record<K, string>, theirs: Record<K, string>, names: K[]) =>
    Object.fromEntries(names.map((n) => [n, kept(mine[n] ?? "", before[n] ?? "", theirs[n] ?? "")]).filter(([n, text]) => text !== "" || n! in theirs)) as Record<K, string>;
  // A track just saved has the id it was given, so that saving it again doesn't make another of it.
  const given = new Map(was.tracks.flatMap((t, i) => (isNew(t.id) && now.tracks[i]?.name === t.name.trim() ? [[t.id, now.tracks[i].id]] : [])));
  return {
    health: each(form.health, was.health, now.health, Object.keys(now.health)),
    willpower: kept(form.willpower, was.willpower, now.willpower),
    size: kept(form.size, was.size, now.size),
    perTurn: kept(form.perTurn, was.perTurn, now.perTurn),
    tracks: kept(form.tracks, was.tracks, now.tracks).map((t) => ({ ...t, id: given.get(t.id) ?? t.id })),
    heals: kept(form.heals, was.heals, now.heals),
    resists: kept(form.resists, was.resists, now.resists),
    members: each(form.members, was.members, now.members, [...new Set([...Object.keys(form.members), ...Object.keys(now.members)])].map(Number)),
  };
}

const read = (text: string) => (text.trim() === "" ? null : Number(text));

/** What the form saves: a box left empty goes back to Horatio's number. */
export function bodyOf(form: NumbersForm): NpcNumbersIn {
  return {
    health: Object.fromEntries(Object.entries(form.health).flatMap(([name, text]) => (read(text) === null ? [] : [[name, read(text)!]]))),
    willpower: read(form.willpower),
    resource_size: read(form.size),
    resource_per_turn: read(form.perTurn),
    tracks: form.tracks.map((t) => ({ id: isNew(t.id) ? "" : t.id, name: t.name.trim(), boxes: Number(t.boxes) })),
    heals: form.heals.trim(),
    resists: form.resists.trim(),
    members: Object.fromEntries(Object.entries(form.members).filter(([, name]) => name.trim())),
  };
}

/** Whether staff set anything on it. */
export function hasOwn(numbers: NpcNumbers): boolean {
  const all = [...numbers.health, numbers.willpower, numbers.resource_size, numbers.resource_per_turn];
  return all.some((n) => n.own !== null) || numbers.tracks.length > 0 || !!numbers.heals || !!numbers.resists;
}

/** Where Horatio's number comes from: a Stock NPC's rating, or a full sheet. */
export type Source = "book" | "sheet";
const SOURCES: Record<Source, string> = { book: "by the book", sheet: "by its sheet" };

/** " (8 by the book)" after a number staff set in Horatio's place; "" for Horatio's own. */
export function besideBook(n: NumberOut | undefined, source: Source = "book"): string {
  return n && n.own !== null && n.own !== n.book ? ` (${n.book} ${SOURCES[source]})` : "";
}

/** "8 by the book", under a number's box. */
export function bookHint(n: NumberOut, source: Source): string {
  return `${n.book} ${SOURCES[source]}`;
}

/** The numbers staff set in Horatio's place, each with Horatio's beside it: "Health 12 (8 by the book)". */
export function changedNumbers(numbers: NpcNumbers | null | undefined, source: Source): string[] {
  if (!numbers) return [];
  const named: [string, NumberOut][] = [
    ...numbers.health.map((h): [string, NumberOut] => [h.name === "Health levels" ? "Health" : h.name, h]),
    ["Willpower", numbers.willpower],
    [numbers.resource_name, numbers.resource_size],
    [`${numbers.resource_name} a turn`, numbers.resource_per_turn],
  ];
  return named.flatMap(([name, n]) => (besideBook(n, source) ? [`${name} ${n.now}${besideBook(n, source)}`] : []));
}
