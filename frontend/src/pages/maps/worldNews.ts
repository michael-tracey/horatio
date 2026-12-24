import type { GeoJSONSource, Map as Maplibre } from "maplibre-gl";
import type { MapStoryOut } from "../../api/types";
import { strength, type Chosen } from "./mapLayers";
import { BOLD, countText, MIDDLE, PAGE, PRINT, REACH, spotMark, storySpots, type Spot } from "./storySpots";

/*
 * The news on a real-world map (#1639): a mark for each spot where stories happened, as on
 * a picture (newsOnMap.tsx), each an image drawn here the first time it is needed, for its
 * agency's colour, how many stories it stands for and whether it is chosen.
 */

/** The layer a tap on the news hits. */
export const NEWS_HIT = "news-hit";

// Sharp on any phone.
const RATIO = 3;
const WIDTH = 30;
const HEIGHT = 50;

type Mark = ReturnType<typeof spotMark> & { on: boolean };

const imageName = ({ colour, count, on }: Mark) => `news-${colour}-${countText(count)}${on ? "-chosen" : ""}`;

function drawn({ colour, ink, count, on }: Mark, gold: string): ImageData | null {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH * RATIO;
  canvas.height = HEIGHT * RATIO;
  const c = canvas.getContext("2d");
  if (!c) return null;
  c.scale(RATIO, RATIO);
  // The point is at the middle of the image's foot, which is put on it.
  c.translate(WIDTH / 2, HEIGHT - 1);
  const page = new Path2D(PAGE);
  c.lineJoin = "round";
  c.fillStyle = colour;
  c.fill(page);
  c.lineWidth = on ? 3 : 1.5;
  c.strokeStyle = on ? gold : ink;
  c.stroke(page);
  if (count > 1) {
    c.fillStyle = ink;
    c.font = BOLD;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(countText(count), 0, -MIDDLE);
  } else {
    c.lineWidth = 2;
    c.strokeStyle = ink;
    c.stroke(new Path2D(PRINT));
  }
  return c.getImageData(0, 0, canvas.width, canvas.height);
}

const marked = (spot: Spot, chosen: Chosen | null): Mark => ({ ...spotMark(spot), on: chosen?.what === "story" && spot.stories.some((s) => s.id === chosen.id) });

/** The marks as MapLibre draws them, each called by its spot's newest story. */
export function newsFeatures(stories: readonly MapStoryOut[], chosen: Chosen | null) {
  return {
    type: "FeatureCollection" as const,
    // The newest last, so it is on top.
    features: storySpots(stories)
      .reverse()
      .map((spot) => {
        const mark = marked(spot, chosen);
        return {
          type: "Feature" as const,
          properties: { id: spot.id, what: "story", image: imageName(mark), strength: mark.on ? 1 : strength(mark.faded) },
          geometry: { type: "Point" as const, coordinates: [mark.x, mark.y] },
        };
      }),
  };
}

/** The news's layers, over everything else: put on as the map loads. */
export function addNews(m: Maplibre) {
  m.addSource("news", { type: "geojson", data: newsFeatures([], null) });
  m.addLayer({ id: NEWS_HIT, type: "circle", source: "news", paint: { "circle-radius": REACH, "circle-opacity": 0, "circle-translate": [0, -MIDDLE] } });
  m.addLayer({
    id: "news",
    type: "symbol",
    source: "news",
    layout: { "icon-image": ["get", "image"], "icon-anchor": "bottom", "icon-allow-overlap": true, "icon-ignore-placement": true, "symbol-z-order": "source" },
    paint: { "icon-opacity": ["get", "strength"] },
  });
}

/** The stories switched on, as they and the chosen one change. */
export function showNews(m: Maplibre, stories: readonly MapStoryOut[], chosen: Chosen | null, gold: string) {
  for (const spot of storySpots(stories)) {
    const mark = marked(spot, chosen);
    if (m.hasImage(imageName(mark))) continue;
    const image = drawn(mark, gold);
    if (image) m.addImage(imageName(mark), image, { pixelRatio: RATIO });
  }
  (m.getSource("news") as GeoJSONSource | undefined)?.setData(newsFeatures(stories, chosen));
}
