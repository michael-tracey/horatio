import type { components } from "../../api/schema";
import type { MapOut } from "../../api/types";

/*
 * A map through time (#1640), the parts with no screen. The server answers once for a map,
 * with what this viewer may see of every day before today as spans (horatio.map_past), and
 * the screen picks out a day from them: the slider and Play ask it for nothing more.
 */

export type MapPast = components["schemas"]["MapPastOut"];
type Span = Pick<MapPast["areas"][number], "since" | "until" | "fades_from">;

/**
 * Where the slider stops: the earliest day, then the first of each month after it, and
 * last today, when the map is as it always is. Days as the API writes them, which sort.
 */
export function stops(earliest: string, today: string): string[] {
  const found = [earliest];
  let [year, month] = earliest.split("-").map(Number) as [number, number];
  for (;;) {
    month += 1;
    if (month > 12) [year, month] = [year + 1, 1];
    const first = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
    if (first >= today) return [...found, today];
    found.push(first);
  }
}

/** The last stop on or before the day. */
export function stopAt(all: readonly string[], day: string): number {
  let at = all.length - 1;
  while (at > 0 && all[at]! > day) at -= 1;
  return at;
}

/** Whether it was so on the day: from its first day until the day it no longer was. */
export function covers({ since, until }: Pick<Span, "since" | "until">, day: string): boolean {
  return (since === null || since <= day) && (until === null || day < until);
}

/** How faded it was on the day, from 0 to 1 at its end, evenly, as the server has it for today (horatio.map_dates.fade). */
export function fadedOn({ fades_from }: Pick<Span, "fades_from">, ends_on: string | null | undefined, day: string): number {
  if (!fades_from || !ends_on || day <= fades_from) return 0;
  const [from, to, at] = [fades_from, ends_on, day].map((d) => Date.parse(`${d}T00:00:00Z`)) as [number, number, number];
  return Math.min(1, (at - from) / (to - from));
}

/** The map as it was on a day gone by: to look at, with nothing on it to change. */
export function mapOn(map: MapOut, past: MapPast, day: string): MapOut {
  const on = <S extends Span, T extends { ends_on?: string | null }>(spans: S[], thing: (s: S) => T) =>
    spans.filter((s) => covers(s, day)).map((s) => ({ ...thing(s), faded: fadedOn(s, thing(s).ends_on, day) }));
  return {
    ...map,
    areas: on(past.areas, (s) => s.area),
    pins: on(past.pins, (s) => s.pin),
    stories: on(past.stories, (s) => s.story),
    placeable: [],
    editing: [],
  };
}

/** How long Play stays on each month, in milliseconds: a short past is slow enough to follow, a long one takes a minute or so. For anyone who asks for less motion, slow always. */
export function pace(months: number, still: boolean): number {
  if (still) return 2000;
  return Math.min(700, Math.max(150, 60_000 / months));
}
