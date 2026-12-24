import { describe, expect, it } from "vitest";
import type { MapStoryOut } from "../../api/types";
import { find, grouped, offered, placeDates, placeWhat, recordLink, shown, storyDates, target, type LayerKey } from "./mapLayers";
import { withPast, pastOn } from "./mapEdit";
import { spotName } from "./newsOnMap";
import { countText, spotMark, storySpots } from "./storySpots";
import { newsFeatures } from "./worldNews";

const story = (over: Partial<MapStoryOut>): MapStoryOut => ({ id: "s1", title: "Fire at the docks", agency: "The Herald", colour: "#8b1e1e", x: 0.5, y: 0.5, starts_on: "2026-12-01", ends_on: null, when: "now", fade_days: null, faded: 0, ...over });
const iso = (day: string) => day;
const none = new Set<LayerKey>();
const ids = (stories: MapStoryOut[], picture?: { width: number; height: number }) => storySpots(stories, picture).map((s) => s.stories.map((one) => one.id));

describe("the spots news stories share (#1639)", () => {
  const picture = { width: 2000, height: 1000 };

  it("puts stories at one spot of a picture under one mark, the newest first", () => {
    const stories = [story({ id: "new" }), story({ id: "away", x: 0.6 }), story({ id: "old", x: 0.503 })];
    expect(ids(stories, picture)).toEqual([["new", "old"], ["away"]]);
    // As near down the picture as across it, in its own pixels.
    expect(ids([story({ id: "a" }), story({ id: "b", y: 0.51 })], picture)).toEqual([["a", "b"]]);
    expect(ids([story({ id: "a" }), story({ id: "b", y: 0.52 })], picture)).toEqual([["a"], ["b"]]);
  });

  it("goes by metres on a real-world map, wherever it is", () => {
    const at = { x: -79.38, y: 43.65 };
    // 0.0003 of a degree is 24 m going west there, and 33 m going north.
    expect(ids([story({ ...at, id: "a" }), story({ ...at, id: "b", x: -79.3803 })])).toEqual([["a", "b"]]);
    expect(ids([story({ ...at, id: "a" }), story({ ...at, id: "b", y: 43.6503 })])).toEqual([["a"], ["b"]]);
  });

  it("marks a spot in its newest story's colour, as strong as its strongest", () => {
    const [spot] = storySpots([story({ id: "a", colour: "#f0e0a0", faded: 0.6 }), story({ id: "b", faded: 0.2 })], picture);
    expect(spotMark(spot!)).toEqual({ x: 0.5, y: 0.5, colour: "#f0e0a0", ink: "#111111", count: 2, faded: 0.2 });
    expect(spotName(spot!)).toBe("2 news stories: Fire at the docks and Fire at the docks");
    expect(countText(120)).toBe("99+");
  });

  it("draws the newest on top on a real-world map, a chosen spot whole", () => {
    const stories = [story({ id: "a", x: 1, faded: 0.5 }), story({ id: "b", x: 2, faded: 0.5 })];
    const made = newsFeatures(stories, { what: "story", id: "b" }).features;
    expect(made.map((f) => [f.properties.id, f.properties.image, f.properties.strength])).toEqual([
      ["b", "news-#8b1e1e-1-chosen", 1],
      ["a", "news-#8b1e1e-1", 0.725],
    ]);
  });
});

describe("the news as a layer (#1639)", () => {
  const map = { areas: [], pins: [], stories: [story({ id: "b", title: "Zebra seen" }), story({ id: "a", title: "A fire", when: "ended" })] };

  it("is offered only with something on it, listed newest first, and switched off", () => {
    expect(offered({ areas: [], pins: [] })).toEqual([]);
    expect(offered(map).map((l) => l.label)).toEqual(["News"]);
    expect(grouped(map, none)[0]!.places.map((p) => p.what === "story" && p.story.id)).toEqual(["b", "a"]);
    const off = new Set<LayerKey>(["news"]);
    expect(shown(map, none).stories).toHaveLength(2);
    expect(shown(map, off).stories).toEqual([]);
    expect(find(map, none, { what: "story", id: "a" })).toEqual({ what: "story", story: map.stories[1] });
    expect(find(map, off, { what: "story", id: "a" })).toBeNull();
  });

  it("leaves out what has faded away until staff ask for it", () => {
    expect(pastOn(map)).toEqual({ count: 1, claims: false });
    expect(withPast(map, false).stories.map((s) => s.id)).toEqual(["b"]);
    expect(withPast(map, true)).toBe(map);
  });

  it("says what a story is, its day and when it goes, and opens it for everyone", () => {
    const place = { what: "story" as const, story: story({ faded: 0.4, ends_on: "2027-03-01" }) };
    expect(placeWhat(place)).toBe("News story, The Herald, fading");
    expect(placeDates(place, iso)).toBe("2026-12-01, leaves the map on 2027-03-01");
    expect(storyDates(story({}), iso)).toBe("2026-12-01");
    expect(storyDates(story({ when: "ended", ends_on: "2027-03-01" }), iso)).toBe("2026-12-01, left the map on 2027-03-01");
    expect(storyDates(story({ when: "to_come" }), iso)).toBe("On the map from 2026-12-01");
    expect(recordLink(place, "t1", false)).toEqual({ to: "/troupes/t1/news/s1", label: "Read the story" });
    expect(target(place)).toEqual({ points: [[0.5, 0.5]] });
  });
});
