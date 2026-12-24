import { describe, expect, it } from "vitest";
import type { MapAreaOut, MapOut, MapPinOut } from "../../api/types";
import {
  areaFeatures,
  centre,
  areaStyle,
  claimantText,
  counted,
  dateWord,
  drawable,
  feedingLines,
  find,
  grouped,
  offered,
  opening,
  pinFeatures,
  placeDates,
  placeWhat,
  recordLink,
  shown,
  strength,
  switched,
  territoryFacts,
  territoryWhat,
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
    when: "now",
    faded: 0,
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
    description: "",
    picture: null,
    pin_type: null,
    details_shown: false,
    quests: [],
    notes: "",
    when: "now",
    faded: 0,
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

  it("draws districts under claims under the territories in them, and Elysiums over the other pins", () => {
    const drawn = shown(map, none);
    expect(drawn.areas.map((a) => a.id)).toEqual(["d1", "d2", "c1", "t1"]);
    expect(drawn.pins.map((p) => p.id)).toEqual(["l1", "h1", "e1"]);
  });

  it("leaves out the layers switched off", () => {
    const drawn = shown(map, new Set<LayerKey>(["districts", "havens"]));
    expect(drawn.areas.map((a) => a.id)).toEqual(["c1", "t1"]);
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

describe("domains and their feeding territories (#1543)", () => {
  const prince = area({ id: "c2", kind: "claim", name: "", claimant: { kind: "sect", character_id: null, name: "Camarilla", title: "" }, current: true });
  const toreador = { kind: "clan" as const, clan: "Toreador", character_id: null, words: "the Toreador", colour: "#e72b99", held_by: "", holder_ids: [] };
  const rose = area({ id: "t2", kind: "territory", name: "Rose Quarter", territory_id: "ft2", domain_id: "c2", holder: toreador });
  const docks = area({ id: "t3", kind: "territory", name: "Docks", territory_id: "ft3", domain_id: "c1", holder: { ...toreador, kind: "character", clan: "", character_id: "k1", words: "Kit", colour: null } });
  const two = { areas: [claim, prince, territory, rose, docks], pins: [] };

  it("switches and lists each domain's territories apart, by the domain's name", () => {
    expect(offered(two).map((l) => [l.key, l.label])).toEqual([
      ["claims", "Domain claims"],
      ["territories", "Feeding territories"],
      ["territories:c1", "Feeding territories: Barony"],
      ["territories:c2", "Feeding territories: Camarilla"],
    ]);
    expect(counted(two, "territories:c2")).toBe(1);
    expect(shown(two, new Set<LayerKey>(["territories:c2"])).areas.map((a) => a.id)).toEqual(["c1", "c2", "t1", "t3"]);
    expect(grouped(two, none).map((g) => [g.layer.label, g.places.length])).toEqual([
      ["Domain claims", 2],
      ["Feeding territories", 1],
      ["Feeding territories: Barony", 1],
      ["Feeding territories: Camarilla", 1],
    ]);
    // A domain not shown, such as one that ended, still has its territories' switch.
    expect(offered({ areas: [rose], pins: [] }).map((l) => l.label)).toEqual(["Feeding territories: a past domain"]);
  });

  it("draws a clan's territory in its colour, and says who holds each", () => {
    expect(areaFeatures([rose]).features[0]!.properties).toMatchObject({ label: "Rose Quarter\nToreador", style: "clan", colour: "#e72b99" });
    expect(areaFeatures([docks]).features[0]!.properties).toMatchObject({ label: "Docks\nKit's domain", style: "personal", colour: "" });
    expect(placeWhat({ what: "area", area: rose })).toBe("Feeding territory of the Toreador");
    expect(placeWhat({ what: "area", area: { ...docks, territory_archived: true } })).toBe("Personal domain of Kit, taken off the list");
    expect(territoryWhat({ ...toreador, kind: "rack", words: "the Rack" })).toBe("The Rack, the domain's best feeding ground");
    expect(territoryWhat({ ...toreador, kind: "unassigned", words: "" })).toBe("Feeding territory, unassigned");
    expect(territoryWhat(null)).toBe("Feeding territory");
  });

  it("says a territory's size, vessels and area, and whether the viewer's own characters may feed there (#1621)", () => {
    const kit = { character_id: "ch1", name: "Kit", may_feed: true };
    const bram = { character_id: "ch2", name: "Bram", may_feed: false };
    const dora = { character_id: "ch3", name: "Dora", may_feed: true };
    const facts = { size: "notable" as const, size_name: "Notable", vessels: 6, area: "north of the river", feeders: [] };
    const fed = (...feeders: (typeof kit)[]) => ({ ...rose, territory: { ...facts, feeders } });
    expect(territoryFacts(fed())).toBe("Notable, 6 vessels · north of the river");
    expect(territoryFacts({ territory: { ...facts, area: "" } })).toBe("Notable, 6 vessels");
    expect(territoryFacts(claim)).toBe("");
    // No character of theirs feeds here: no line, on the Rack either.
    expect(feedingLines(fed())).toEqual([]);
    const rack = { ...toreador, kind: "rack" as const, words: "the Rack" };
    expect(feedingLines({ ...fed(), holder: rack })).toEqual([]);
    expect(feedingLines(fed(kit))).toEqual(["You may feed here"]);
    expect(feedingLines(fed(bram))).toEqual(["Feeding here is poaching"]);
    expect(feedingLines({ ...fed(kit, dora), holder: rack })).toEqual(["The Rack: anyone may feed here"]);
    // With several, each is named.
    expect(feedingLines(fed(kit, bram, dora))).toEqual(["Kit and Dora may feed here", "Feeding here is poaching for Bram"]);
    expect(feedingLines(fed(kit, dora))).toEqual(["Kit and Dora may feed here"]);
  });
});

describe("what a place is", () => {
  it("names a claim's claimant, and says to staff when it is secret or not current", () => {
    expect(placeWhat({ what: "area", area: claim })).toBe("Domain claimed by Kit, Baron");
    expect(placeWhat({ what: "area", area: { ...claim, public: false, current: false } })).toBe("Domain claimed by Kit, Baron, secret, not current");
    expect(placeWhat({ what: "area", area: { ...claim, claimant: { kind: "unclaimed", character_id: null, name: "", title: "" } } })).toBe("Declared unclaimed");
    expect(claimantText({ kind: "sect", character_id: null, name: "Camarilla", title: "" })).toBe("Camarilla");
  });

  it("names the sect a claim is for, and draws it in the sect's colour (#1628)", () => {
    const said = { ...claim, claimant: { ...claim.claimant!, sect: "Camarilla", colour: "#0578ff" } };
    expect(placeWhat({ what: "area", area: said })).toBe("Domain claimed by Kit, Baron (Camarilla)");
    expect(areaStyle(said)).toEqual({ style: "claim", colour: "#0578ff" });
    expect(areaFeatures([said]).features[0]!.properties).toMatchObject({ style: "claim", colour: "#0578ff" });
    // A sect's own claim is named once.
    const sects = { ...claim, claimant: { kind: "sect" as const, character_id: null, name: "Sabbat", title: "", sect: "Sabbat", colour: "#fa1900" } };
    expect(placeWhat({ what: "area", area: sects })).toBe("Domain claimed by Sabbat");
  });

  it("says whose Haven and what the venue is", () => {
    expect(placeWhat({ what: "pin", pin: haven })).toBe("Your character's Haven");
    expect(placeWhat({ what: "pin", pin: { ...haven, mine: false } })).toBe("Haven");
    expect(placeWhat({ what: "pin", pin: { ...elysium, venue: true } })).toBe("Venue of a game to come");
    expect(placeWhat({ what: "pin", pin: pin({ layer: "labels", location_id: null, public: false }) })).toBe("Labelled point, for staff only");
  });

  it("links to a record only for staff but for a territory's, and only where there is one", () => {
    expect(recordLink({ what: "pin", pin: docks }, "tr", true)).toEqual({ to: "/troupes/tr/locations/l1", label: "Open the location" });
    expect(recordLink({ what: "pin", pin: docks }, "tr", false)).toBeNull();
    expect(recordLink({ what: "area", area: claim }, "tr", true)).toEqual({ to: "/characters/ch1", label: "Open Kit" });
    // A territory's row on the list, which every member reads (#1623).
    for (const staff of [true, false]) {
      expect(recordLink({ what: "area", area: territory }, "tr", staff)?.to).toBe(`/troupes/tr/feeding-territories#territory-${territory.territory_id}`);
    }
    expect(recordLink({ what: "area", area: district }, "tr", true)).toBeNull();
    expect(recordLink({ what: "pin", pin: pin({ layer: "labels", location_id: null }) }, "tr", true)).toBeNull();
  });
});

describe("dates and fading (#1637)", () => {
  const day = (iso: string) => iso;
  const what = (a: MapAreaOut) => placeWhat({ what: "area", area: a });
  const dates = (a: MapAreaOut) => placeDates({ what: "area", area: a }, day);
  const ends = { ends_on: "2027-01-31" };

  it("says in words that something is fading, has ended or is to come, and when", () => {
    const fading = { ...district, ...ends, faded: 0.5 };
    expect(what(fading)).toBe("District, fading");
    expect(dates(fading)).toBe("Ends on 2027-01-31");
    const ended = { ...district, ...ends, starts_on: "2020-03-01", when: "ended" as const, faded: 1 };
    expect(what(ended)).toBe("District, ended");
    expect(dates(ended)).toBe("From 2020-03-01, ended on 2027-01-31");
    const next = { ...territory, starts_on: "2028-01-01", when: "to_come" as const };
    expect(what(next)).toMatch(/, not yet begun$/);
    expect(dates(next)).toBe("Begins on 2028-01-01");
    const bar = pin({ pin_type: "bar", ...ends, faded: 0.2 });
    expect(placeWhat({ what: "pin", pin: bar })).toBe("Location · Bar or club, fading");
    expect(placeDates({ what: "pin", pin: bar }, day)).toBe("Ends on 2027-01-31");
    // One with no dates says nothing of them.
    expect(dateWord(district)).toBe("");
    expect(dates(district)).toBe("");
  });

  it("keeps a claim's own words, and says when it fades", () => {
    const from = { ...claim, starts_on: "2024-03-02", ends_on: null };
    expect(dates(from)).toBe("From 2024-03-02");
    expect(dates({ ...from, ...ends })).toBe("From 2024-03-02 to 2027-01-31");
    expect(dates({ ...claim, starts_on: null, ...ends })).toBe("Until 2027-01-31");
    expect(what({ ...claim, ...ends, faded: 0.5 })).toBe("Domain claimed by Kit, Baron, fading");
    expect(what({ ...claim, ...ends, current: false, when: "ended", faded: 1 })).toBe("Domain claimed by Kit, Baron, not current");
  });

  it("draws a fading place fainter, but never too faint to make out, and any other as it was", () => {
    expect(strength(0)).toBe(1);
    expect(strength(0.5)).toBeLessThan(1);
    expect(strength(1)).toBeGreaterThan(0.4);
    expect(areaFeatures([{ ...claim, faded: 0.5 }]).features[0]!.properties.strength).toBe(strength(0.5));
    expect(pinFeatures([{ ...haven, faded: 1 }]).features[0]!.properties.strength).toBe(strength(1));
    expect(pinFeatures([haven]).features[0]!.properties).not.toHaveProperty("strength");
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
    expect(out.features[0]!.properties).toEqual({ id: "c1", what: "area", layer: "claims", name: "Barony", secret: false, label: "Barony", style: "claim", colour: "" });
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
