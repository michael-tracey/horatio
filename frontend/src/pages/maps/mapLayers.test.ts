import { describe, expect, it } from "vitest";
import type { MapAreaOut, MapOut, MapPinOut } from "../../api/types";
import {
  areaFeatures,
  centre,
  claimantText,
  counted,
  drawable,
  find,
  grouped,
  offered,
  opening,
  pinFeatures,
  placeWhat,
  recordLink,
  shown,
  switched,
  type LayerKey,
} from "./mapLayers";

function area(over: Partial<MapAreaOut>): MapAreaOut {
  return {
    id: "a1",
    kind: "district",
    name: "Old Town",
    points: [
      [0.1, 0.1],
      [0.5, 0.1],
      [0.5, 0.5],
    ],
    claimant: null,
    public: true,
    starts_on: null,
    ends_on: null,
    current: false,
    territory_id: null,
    territory_archived: false,
    editors: [],
    notes: "",
    ...over,
  };
}

function pin(over: Partial<MapPinOut>): MapPinOut {
  return {
    id: "p1",
    layer: "locations",
    location_id: "l1",
    name: "The Docks",
    x: 0.3,
    y: 0.4,
    venue: false,
    mine: false,
    public: false,
    auto: false,
    placed_from: "",
    locked: false,
    movable: false,
    notes: "",
    ...over,
  };
}

const district = area({ id: "d1", name: "Old Town" });
const harbour = area({ id: "d2", name: "Harbour" });
const claim = area({ id: "c1", kind: "claim", name: "Barony", claimant: { kind: "character", character_id: "ch1", name: "Kit", title: "Baron" }, current: true });
const territory = area({ id: "t1", kind: "territory", name: "The Rack", territory_id: "ft1" });
const elysium = pin({ id: "e1", layer: "elysiums", name: "Opera House" });
const haven = pin({ id: "h1", layer: "havens", name: "Agnes's flat", mine: true });
const docks = pin({ id: "l1", layer: "locations", name: "The Docks" });
const map = { areas: [claim, district, territory, harbour], pins: [docks, haven, elysium] };
const none = new Set<LayerKey>();

describe("a map's layers (#1521)", () => {
  it("offers only the layers with something on them, in the switches' order", () => {
    expect(offered(map).map((l) => l.key)).toEqual(["districts", "claims", "territories", "elysiums", "locations", "havens"]);
    // A player who may see only the districts and their own Haven is offered those two.
    expect(offered({ areas: [district], pins: [haven] }).map((l) => l.key)).toEqual(["districts", "havens"]);
    expect(offered({ areas: [], pins: [] })).toEqual([]);
  });

  it("counts what each layer holds", () => {
    expect(counted(map, "districts")).toBe(2);
    expect(counted(map, "havens")).toBe(1);
    expect(counted(map, "labels")).toBe(0);
  });

  it("switches a layer off and on again without changing the set it was given", () => {
    const off = switched(none, "districts", false);
    expect([...off]).toEqual(["districts"]);
    expect(none.size).toBe(0);
    expect([...switched(off, "districts", true)]).toEqual([]);
  });

  it("draws districts under territories under claims, and Elysiums over the other pins", () => {
    const drawn = shown(map, none);
    expect(drawn.areas.map((a) => a.id)).toEqual(["d1", "d2", "t1", "c1"]);
    expect(drawn.pins.map((p) => p.id)).toEqual(["l1", "h1", "e1"]);
  });

  it("leaves out the layers switched off", () => {
    const drawn = shown(map, new Set<LayerKey>(["districts", "havens"]));
    expect(drawn.areas.map((a) => a.id)).toEqual(["t1", "c1"]);
    expect(drawn.pins.map((p) => p.id)).toEqual(["l1", "e1"]);
  });

  it("lists each layer switched on, its places by name", () => {
    const list = grouped(map, new Set<LayerKey>(["claims"]));
    expect(list.map((g) => g.layer.label)).toEqual(["Districts", "Feeding territories", "Elysiums and the venue", "Locations", "Havens"]);
    expect(list[0]!.places.map((p) => (p.what === "area" ? p.area.name : ""))).toEqual(["Harbour", "Old Town"]);
  });

  it("finds the chosen place only while its layer is shown", () => {
    expect(find(map, none, { what: "pin", id: "h1" })).toEqual({ what: "pin", pin: haven });
    expect(find(map, new Set<LayerKey>(["havens"]), { what: "pin", id: "h1" })).toBeNull();
    expect(find(map, none, { what: "area", id: "gone" })).toBeNull();
    expect(find(map, none, null)).toBeNull();
  });
});

describe("what a place is", () => {
  it("names a claim's claimant, and says to staff when it is secret or not current", () => {
    expect(placeWhat({ what: "area", area: claim })).toBe("Domain claimed by Kit, Baron");
    expect(placeWhat({ what: "area", area: { ...claim, public: false, current: false } })).toBe("Domain claimed by Kit, Baron, secret, not current");
    expect(placeWhat({ what: "area", area: { ...claim, claimant: { kind: "unclaimed", character_id: null, name: "", title: "" } } })).toBe("Declared unclaimed");
    expect(claimantText({ kind: "sect", character_id: null, name: "Camarilla", title: "" })).toBe("Camarilla");
  });

  it("says whose Haven and what the venue is", () => {
    expect(placeWhat({ what: "pin", pin: haven })).toBe("Your character's Haven");
    expect(placeWhat({ what: "pin", pin: { ...haven, mine: false } })).toBe("Haven");
    expect(placeWhat({ what: "pin", pin: { ...elysium, venue: true } })).toBe("Venue of a game to come");
    expect(placeWhat({ what: "pin", pin: pin({ layer: "labels", location_id: null, public: false }) })).toBe("Labelled point, for staff only");
  });

  it("links to a record only for staff, and only where there is one", () => {
    expect(recordLink({ what: "pin", pin: docks }, "tr", true)).toEqual({ to: "/troupes/tr/locations/l1", label: "Open the location" });
    expect(recordLink({ what: "pin", pin: docks }, "tr", false)).toBeNull();
    expect(recordLink({ what: "area", area: claim }, "tr", true)).toEqual({ to: "/characters/ch1", label: "Open Kit" });
    expect(recordLink({ what: "area", area: territory }, "tr", true)?.to).toBe("/troupes/tr/feeding-territories");
    expect(recordLink({ what: "area", area: district }, "tr", true)).toBeNull();
    expect(recordLink({ what: "pin", pin: pin({ layer: "labels", location_id: null }) }, "tr", true)).toBeNull();
  });
});

describe("drawing", () => {
  it("puts a shape's name at its middle", () => {
    expect(
      centre([
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2],
      ]),
    ).toEqual([1, 1]);
    // A shape with no area falls back to the middle of its points.
    expect(
      centre([
        [0, 0],
        [1, 1],
        [2, 2],
      ]),
    ).toEqual([1, 1]);
  });

  it("closes each shape's ring for a real-world map, and leaves out one too short to draw", () => {
    const short = area({ id: "x", points: [[1, 1]] });
    const out = areaFeatures([claim, short]);
    expect(out.features).toHaveLength(1);
    const ring = (out.features[0]!.geometry as { coordinates: [number, number][][] }).coordinates[0]!;
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect(out.features[0]!.properties).toEqual({ id: "c1", what: "area", layer: "claims", name: "Barony", secret: false });
    expect(areaFeatures([{ ...claim, public: false }]).features[0]!.properties.secret).toBe(true);
    expect(pinFeatures([haven]).features[0]).toMatchObject({ properties: { id: "h1", layer: "havens" }, geometry: { type: "Point", coordinates: [0.3, 0.4] } });
  });

  it("opens on the map asked for, else the main map, else the first", () => {
    const maps = [
      { id: "m1", main: false },
      { id: "m2", main: true },
    ];
    expect(opening(maps, "m1")?.id).toBe("m1");
    expect(opening(maps, null)?.id).toBe("m2");
    expect(opening(maps, "gone")?.id).toBe("m2");
    expect(opening([{ id: "m3", main: false }], null)?.id).toBe("m3");
    expect(opening([], null)).toBeNull();
  });
});

describe("whether a map can be drawn", () => {
  const image = { width: 2000, height: 1000, url: "/api/maps/m/images/i" };
  const tiles = { state: "ready", style: "/api/world-maps/areas/a/style.json" } as MapOut["tile_area"];
  const on = { available: true, address_lookup: true, credits: [] };

  it("needs a picture on a picture map", () => {
    expect(drawable({ kind: "image", image, tile_area: null }, undefined)).toBe("ready");
    expect(drawable({ kind: "image", image: null, tile_area: null }, undefined)).toBe("This map has no picture yet.");
  });

  it("needs world maps switched on, and its tiles ready, on a real-world map", () => {
    expect(drawable({ kind: "world", image: null, tile_area: tiles }, on)).toBe("ready");
    expect(drawable({ kind: "world", image: null, tile_area: tiles }, { ...on, available: false })).toMatch(/aren't switched on/);
    expect(drawable({ kind: "world", image: null, tile_area: null }, on)).toMatch(/no part of the world/);
    expect(drawable({ kind: "world", image: null, tile_area: { ...tiles!, state: "extracting", style: null } }, on)).toMatch(/still being fetched/);
    expect(drawable({ kind: "world", image: null, tile_area: { ...tiles!, state: "failed", style: null } }, on)).toMatch(/couldn't be fetched/);
  });
});
