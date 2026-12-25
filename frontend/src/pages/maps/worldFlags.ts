import type { ExpressionSpecification, Map as Maplibre } from "maplibre-gl";
import type { MapPinOut } from "../../api/types";
import { FLAG_ROOM, flagShapes, flagsOf } from "./controllers";
import { flagName } from "./mapLayers";

/*
 * Who controls a location on a real-world map (#1655): the flags on its pin, as on a picture
 * (LocationControl.tsx), an image drawn here the first time a pin needs one of its colours.
 */

/** The flags' layer. A tap on one is a tap on its pin. */
export const FLAGS = "pins-flags";

// Sharp on any phone.
const RATIO = 3;
// The pole is in the middle, so that it stands on the pin.
const WIDTH = FLAG_ROOM.right * 2;
const HEIGHT = FLAG_ROOM.up;

function drawn(colours: readonly (string | null)[], colour: (token: string) => string): ImageData | null {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH * RATIO;
  canvas.height = HEIGHT * RATIO;
  const c = canvas.getContext("2d");
  if (!c) return null;
  c.scale(RATIO, RATIO);
  c.translate(WIDTH / 2, HEIGHT);
  c.lineJoin = "round";
  const { pole, flags } = flagShapes(colours.length);
  for (const [token, width] of [["night", 4], ["parchment", 2]] as const) {
    c.lineWidth = width;
    c.strokeStyle = colour(token);
    c.stroke(new Path2D(pole));
  }
  c.lineWidth = 1.5;
  flags.forEach((d, i) => {
    const shape = new Path2D(d);
    c.fillStyle = colours[i] ?? colour("night");
    c.fill(shape);
    c.strokeStyle = colour(colours[i] ? "night" : "parchment");
    c.stroke(shape);
  });
  return c.getImageData(0, 0, canvas.width, canvas.height);
}

/** Gives the map the image of every flag these pins need that it hasn't yet. */
export function flagImages(m: Maplibre, pins: readonly MapPinOut[], colour: (token: string) => string) {
  for (const pin of pins) {
    const colours = flagsOf(pin);
    const name = flagName(colours);
    if (!name || m.hasImage(name)) continue;
    const image = drawn(colours, colour);
    if (image) m.addImage(name, image, { pixelRatio: RATIO });
  }
}

/** Their layer, under the pins' own: put on as the map loads. `top` is how far up a pin's mark goes. */
export function addFlags(m: Maplibre, top: ExpressionSpecification, strength: ExpressionSpecification) {
  m.addLayer({
    id: FLAGS,
    type: "symbol",
    source: "pins",
    filter: ["has", "flag"],
    layout: { "icon-image": ["get", "flag"], "icon-anchor": "bottom", "icon-offset": top, "icon-allow-overlap": true, "icon-ignore-placement": true, "symbol-z-order": "source" },
    paint: { "icon-opacity": strength },
  });
}
