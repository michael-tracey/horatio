import type { Map as Maplibre } from "maplibre-gl";
import type { MapPinOut } from "../../api/types";
import { markName } from "./mapLayers";
import { ICON_LINE, ICON_WIDTH, markSize } from "./mapParts";
import { PIN_TYPES } from "./pinTypes";

/*
 * On a real-world map, a pin with a type (#1608) is an image: its layer's circle with the
 * type's icon in it, drawn here from the same path as a picture map's, so nothing is
 * fetched for it. Each is made the first time a pin needs it.
 */

/** A mark's colours, written out: its circle's, its edge's and its icon's. */
export type MarkColours = { fill: string; edge: string; edgeWidth: number; icon: string };

// Sharp on any phone, and small enough to keep one for each layer and type.
const RATIO = 3;
const HALF = markSize("bar");

function drawn(icon: string, { fill, edge, edgeWidth, icon: line }: MarkColours): ImageData | null {
  const size = Math.ceil((HALF + edgeWidth) * 2);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size * RATIO;
  const on = canvas.getContext("2d");
  if (!on) return null;
  on.scale(RATIO, RATIO);
  on.translate(size / 2, size / 2);
  on.beginPath();
  on.arc(0, 0, HALF, 0, 2 * Math.PI);
  on.fillStyle = fill;
  on.fill();
  on.lineWidth = edgeWidth;
  on.strokeStyle = edge;
  on.stroke();
  const scale = (HALF * ICON_WIDTH) / 24;
  on.scale(scale, scale);
  on.translate(-12, -12);
  on.lineWidth = ICON_LINE;
  on.lineCap = on.lineJoin = "round";
  on.strokeStyle = line;
  on.stroke(new Path2D(icon));
  return on.getImageData(0, 0, canvas.width, canvas.height);
}

/** Gives the map the image of every mark these pins need that it hasn't yet. */
export function addMarks(m: Maplibre, pins: readonly MapPinOut[], colours: (layer: MapPinOut["layer"]) => MarkColours) {
  for (const { layer, pin_type: type } of pins) {
    if (!type) continue;
    const name = markName(layer, type);
    if (m.hasImage(name)) continue;
    const image = drawn(PIN_TYPES[type].icon, colours(layer));
    if (image) m.addImage(name, image, { pixelRatio: RATIO });
  }
}
