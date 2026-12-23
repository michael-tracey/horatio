import { describe, expect, it } from "vitest";
import type { MapAreaOut, MapPinOut } from "../../api/types";
import { added, areaDetails, covers, domainHolding, areaIn, dropPoint, endsOn, isPast, movePoint, onPicture, pastCount, pinChoices, pinIn, today, viewBox, withPast, type Point } from "./mapEdit";

const claim = (over: Partial<MapAreaOut> = {}): MapAreaOut => ({
  id: "c1",
  kind: "claim",
  name: "The Docks",
  points: [
    [0.1, 0.1],
    [0.5, 0.1],
    [0.5, 0.5],
  ],
  claimant: { kind: "character", character_id: "k1", name: "Kit", title: "Baron" },
  public: false,
  starts_on: "2026-01-01",
  ends_on: null,
  current: true,
  territory_id: null,
  territory_archived: false,
  editors: [],
  notes: "Watch him.",
  ...over,
});

describe("the staff's map tools' parts (#1522)", () => {
  it("writes today as the API does", () => {
    expect(today(new Date(2026, 11, 1))).toBe("2026-12-01");
  });

  it("finds past claims: ended, not current, and not later than today", () => {
    expect(isPast(claim(), "2026-12-21")).toBe(false);
    expect(isPast(claim({ ends_on: "2026-12-21", current: false }), "2026-12-21")).toBe(true);
    // One to come isn't past, though it isn't current yet.
    expect(isPast(claim({ starts_on: "2027-01-01", ends_on: "2027-02-01", current: false }), "2026-12-21")).toBe(false);
    expect(isPast({ kind: "district", current: false, ends_on: "2020-01-01" }, "2026-12-21")).toBe(false);
    const map = { areas: [claim(), claim({ id: "c2", ends_on: "2026-06-01", current: false })] };
    expect(pastCount(map, "2026-12-21")).toBe(1);
    expect(withPast(map, false, "2026-12-21").areas.map((a) => a.id)).toEqual(["c1"]);
    expect(withPast(map, true, "2026-12-21")).toBe(map);
  });

  it("ends a claim today, or on its first day if that is later", () => {
    expect(endsOn(claim(), "2026-12-21")).toBe("2026-12-21");
    expect(endsOn(claim({ starts_on: "2027-01-01" }), "2026-12-21")).toBe("2027-01-01");
  });

  it("moves and takes out points, keeping at least three", () => {
    const square: Point[] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    expect(movePoint(square, 2, [0.5, 0.5])[2]).toEqual([0.5, 0.5]);
    expect(dropPoint(square, 1)).toEqual([
      [0, 0],
      [1, 1],
      [0, 1],
    ]);
    expect(dropPoint(square.slice(0, 3), 0)).toBeNull();
    expect(onPicture([-0.2, 1.4])).toEqual([0, 1]);
  });

  it("lists the locations to pin with those not on the map first, by name, and searches their names", () => {
    const pinned = { id: "p3", layer: "locations", location_id: "l3", name: "Archive House" } as MapPinOut;
    const label = { id: "p4", layer: "labels", location_id: null, name: "Lighthouse" } as MapPinOut;
    const map = {
      placeable: [
        { location_id: "l1", name: "Opera House", layer: "elysiums" as const },
        { location_id: "l2", name: "Blue Haven", layer: "havens" as const },
      ],
      pins: [pinned, label],
    };
    expect(pinChoices(map, "").map((c) => [c.name, !!c.pin])).toEqual([
      ["Blue Haven", false],
      ["Opera House", false],
      ["Archive House", true],
    ]);
    expect(pinChoices(map, "house").map((c) => c.id)).toEqual(["l1", "l3"]);
  });

  it("gives an area and a pin back as the API takes them, for Undo", () => {
    expect(areaIn(claim())).toEqual({
      kind: "claim",
      points: claim().points,
      name: "The Docks",
      claimant: "character",
      claimant_id: "k1",
      claimant_name: "",
      claimant_title: "Baron",
      claimant_sect: "",
      public: false,
      starts_on: "2026-01-01",
      ends_on: null,
      territory_id: null,
      notes: "Watch him.",
    });
    const territory = claim({ kind: "territory", name: "The Rack", claimant: null, territory_id: "t1" });
    expect(areaIn(territory).name).toBe("");
    expect(areaDetails(territory)).toEqual({ territory_id: "t1", domain_id: null, notes: "Watch him." });
    // A territory's domain and holder go back with it (#1543).
    const held = { ...territory, domain_id: "c9", holder: { kind: "clan" as const, clan: "Toreador", character_id: null, words: "the Toreador", colour: "#e72b99", held_by: "", holder_ids: [] } };
    expect(areaDetails(held)).toEqual({
      territory_id: "t1",
      domain_id: "c9",
      notes: "Watch him.",
      holder: { kind: "clan", clan: "Toreador", character_id: null, held_by: "", holder_ids: [] },
    });
    const pin: MapPinOut = {
      id: "p1",
      layer: "labels",
      location_id: null,
      name: "Lighthouse",
      x: 0.3,
      y: 0.4,
      venue: false,
      mine: false,
      public: true,
      auto: false,
      placed_from: "",
      locked: false,
      movable: true,
      description: "On the shore.",
      picture: null,
      pin_type: null,
      details_shown: false,
      notes: "",
    };
    expect(pinIn(pin)).toEqual({ x: 0.3, y: 0.4, location_id: null, label: "Lighthouse", public: true, locked: false, notes: "", description: "On the shore.", pin_type: null });
    // A location's pin says its location's, which stays the location's.
    expect(pinIn({ ...pin, location_id: "l1", name: "Opera House", pin_type: "theatre" })).toMatchObject({ description: "", pin_type: null });
    expect(pinIn({ ...pin, pin_type: "docks" }).pin_type).toBe("docks");
    expect(pinIn({ ...pin, location_id: "l1", name: "Opera House" }).label).toBe("");
  });

  it("offers first the smallest domain whose border holds a new shape (#1543)", () => {
    const prince = { id: "p", points: [[0, 0], [1, 0], [1, 1], [0, 1]] as [number, number][] };
    const barony = { id: "b", points: [[0.5, 0], [1, 0], [1, 0.5], [0.5, 0.5]] as [number, number][] };
    const inBarony: [number, number][] = [[0.6, 0.1], [0.9, 0.1], [0.8, 0.4]];
    expect(domainHolding([prince, barony], inBarony)?.id).toBe("b");
    expect(domainHolding([prince, barony], [[0.1, 0.1], [0.4, 0.1], [0.2, 0.4]])?.id).toBe("p");
    // Along the border is inside; reaching out is in none.
    expect(domainHolding([barony], [[0.5, 0], [1, 0], [1, 0.5]])?.id).toBe("b");
    expect(domainHolding([prince], [[0.5, 0.5], [1.5, 0.5], [1, 0.9]])).toBeNull();
    expect(covers(prince.points, [0.5, 0.5])).toBe(true);
    expect(covers(prince.points, [2, 0.5])).toBe(false);
  });

  it("finds what a change added", () => {
    expect(added([{ id: "a" }], [{ id: "a" }, { id: "b" }])).toEqual({ id: "b" });
    expect(added([{ id: "a" }], [{ id: "a" }])).toBeUndefined();
  });

  it("keeps a real-world map's view within its tiles", () => {
    expect(viewBox({ west: -80, south: 43.5, east: -79, north: 44 }, { west: -79.6, south: 43.6, east: -79.2, north: 43.8 })).toEqual([-79.6, 43.6, -79.2, 43.8]);
  });
});
