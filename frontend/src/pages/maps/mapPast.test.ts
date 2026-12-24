import { describe, expect, it } from "vitest";
import type { MapOut } from "../../api/types";
import { covers, fadedOn, mapOn, pace, stopAt, stops, type MapPast } from "./mapPast";

describe("a map through time (#1640)", () => {
  it("stops on the earliest day, the first of each month after it, and today", () => {
    expect(stops("2025-11-14", "2026-02-10")).toEqual(["2025-11-14", "2025-12-01", "2026-01-01", "2026-02-01", "2026-02-10"]);
    // No month begins between them, and today is there once.
    expect(stops("2026-02-03", "2026-02-10")).toEqual(["2026-02-03", "2026-02-10"]);
    expect(stops("2026-01-31", "2026-02-01")).toEqual(["2026-01-31", "2026-02-01"]);
    expect(stops("0999-12-31", "1000-02-02")).toEqual(["0999-12-31", "1000-01-01", "1000-02-01", "1000-02-02"]);
  });

  it("finds the last stop by a day between two", () => {
    const all = stops("2025-11-14", "2026-02-10");
    expect(["2025-11-14", "2025-11-30", "2025-12-01", "2026-02-09", "2026-02-10"].map((d) => stopAt(all, d))).toEqual([0, 0, 1, 3, 4]);
  });

  it("has a thing there from its first day until the day it was gone, and for ever with neither", () => {
    const on = (since: string | null, until: string | null) => ["1986-12-31", "1987-01-01", "2003-12-31", "2004-01-01"].map((d) => covers({ since, until }, d));
    expect(on("1987-01-01", "2004-01-01")).toEqual([false, true, true, false]);
    expect(on(null, "2004-01-01")).toEqual([true, true, true, false]);
    expect(on(null, null)).toEqual([true, true, true, true]);
  });

  it("fades a thing evenly from the day it began to, up to its end", () => {
    const fade = (day: string) => fadedOn({ fades_from: "1994-03-01" }, "1994-03-11", day);
    expect([fade("1994-02-01"), fade("1994-03-01"), fade("1994-03-06"), fade("1994-03-11")]).toEqual([0, 0, 0.5, 1]);
    expect(fadedOn({ fades_from: null }, "1994-03-11", "1994-03-06")).toBe(0);
  });

  it("picks out what was there on a day, as it was, with nothing to change", () => {
    const claim = (name: string, points: number) => ({ id: "c1", name, points: Array.from({ length: points }, () => [0, 0]), ends_on: null, faded: 0 });
    const past = {
      earliest: "1987-01-01",
      today: "2026-02-10",
      areas: [
        { since: "1987-01-01", until: "2004-01-01", fades_from: null, area: claim("Tremere", 3) },
        { since: "2004-01-01", until: null, fades_from: null, area: claim("Toreador", 4) },
      ],
      pins: [],
      stories: [{ since: "1994-03-01", until: "1994-03-11", fades_from: "1994-03-01", story: { id: "s1", title: "Fire", ends_on: "1994-03-11", faded: 0 } }],
    } as unknown as MapPast;
    const map = { id: "m1", areas: [claim("Today's", 5)], pins: [{ id: "p1" }], stories: [], placeable: [{}], editing: [{}] } as unknown as MapOut;
    const on = (day: string) => mapOn(map, past, day);
    expect(on("1986-12-31").areas).toEqual([]);
    expect(on("2003-12-31").areas.map((a) => [a.name, a.points.length])).toEqual([["Tremere", 3]]);
    expect(on("2004-01-01").areas.map((a) => a.name)).toEqual(["Toreador"]);
    expect(on("1994-03-06").stories.map((s) => s.faded)).toEqual([0.5]);
    expect(on("1994-03-11")).toMatchObject({ id: "m1", stories: [], pins: [], placeable: [], editing: [] });
  });

  it("plays a short past slowly enough to follow, a long one faster, and slowly for less motion", () => {
    expect([pace(5, false), pace(120, false), pace(4000, false), pace(4000, true)]).toEqual([700, 500, 150, 2000]);
  });
});
