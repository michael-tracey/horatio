import type { GeoJSONSource, Map as Maplibre } from "maplibre-gl";
import { plate, PLATE_BELOW, PLATE_FONT, PLATE_HEIGHT, SIGN_SIZE, SIGNS, type FeedingMark } from "./feedingMarks";

/*
 * A cycle's feeding on a real-world map (#1626): each territory's plate, as on a picture
 * (CycleFeeding.tsx), an image drawn here the first time one with its count and signs is needed.
 */

/** The plates' layer. A tap on one chooses its territory. */
export const FEEDING = "feeding";

// Sharp on any phone.
const RATIO = 3;

const imageName = ({ count, signs }: FeedingMark) => `feeding-${count}-${signs.join("-")}`;

function drawn(mark: FeedingMark, colour: (token: string) => string): ImageData | null {
  const at = plate(mark);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(at.width + 2) * RATIO;
  canvas.height = (PLATE_HEIGHT + 2) * RATIO;
  const c = canvas.getContext("2d");
  if (!c) return null;
  c.scale(RATIO, RATIO);
  c.translate(1, 1);
  c.beginPath();
  c.roundRect(0, 0, at.width, PLATE_HEIGHT, 5);
  c.fillStyle = colour("night");
  c.fill();
  c.lineWidth = 1.5;
  c.strokeStyle = colour("parchment");
  c.stroke();
  c.fillStyle = colour("parchment");
  c.font = PLATE_FONT;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(mark.count, at.text, PLATE_HEIGHT / 2 + 0.5);
  mark.signs.forEach((sign, i) => {
    c.save();
    c.translate(at.signs[i]!, (PLATE_HEIGHT - SIGN_SIZE) / 2);
    c.scale(SIGN_SIZE / 24, SIGN_SIZE / 24);
    c.lineWidth = 2.4;
    c.lineCap = c.lineJoin = "round";
    c.strokeStyle = colour(SIGNS[sign].colour);
    c.stroke(new Path2D(SIGNS[sign].icon));
    c.restore();
  });
  return c.getImageData(0, 0, canvas.width, canvas.height);
}

/** The plates as MapLibre draws them, each called by its territory's shape. */
export function feedingFeatures(marks: readonly FeedingMark[]) {
  return {
    type: "FeatureCollection" as const,
    features: marks.map((m) => ({
      type: "Feature" as const,
      properties: { id: m.id, what: "area", image: imageName(m) },
      geometry: { type: "Point" as const, coordinates: [m.x, m.y] },
    })),
  };
}

/** Their layer, under the pins: put on as the map loads. */
export function addFeeding(m: Maplibre) {
  m.addSource(FEEDING, { type: "geojson", data: feedingFeatures([]) });
  m.addLayer({
    id: FEEDING,
    type: "symbol",
    source: FEEDING,
    layout: { "icon-image": ["get", "image"], "icon-anchor": "top", "icon-offset": [0, PLATE_BELOW], "icon-allow-overlap": true, "icon-ignore-placement": true },
  });
}

/** The plates as they change. */
export function showFeeding(m: Maplibre, marks: readonly FeedingMark[], colour: (token: string) => string) {
  for (const mark of marks) {
    if (m.hasImage(imageName(mark))) continue;
    const image = drawn(mark, colour);
    if (image) m.addImage(imageName(mark), image, { pixelRatio: RATIO });
  }
  (m.getSource(FEEDING) as GeoJSONSource | undefined)?.setData(feedingFeatures(marks));
}
