import { addProtocol, AttributionControl, LngLat, Map as Maplibre, setWorkerUrl, type ExpressionSpecification, type GeoJSONSource, type LngLatBoundsLike } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Protocol } from "pmtiles";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MapAreaOut, MapOut, MapPinOut, MapStoryOut } from "../../api/types";
import { Notice } from "../../components/ui";
import type { FeedingMark } from "./feedingMarks";
import type { Editing } from "./mapEdit";
import { givenUp, toSight, type CardBox } from "./inSight";
import { areaFeatures, around, LAYERS, pinFeatures, type BaseLayer, type Chosen, type Target } from "./mapLayers";
import { LAYER_COLOUR, markSize, UNLOCKED_ROOM, ZoomButtons } from "./mapParts";
import { WOBBLE } from "./pinDrag";
import WorldMapTools from "./WorldMapTools";
import { keptTo, reaching, roomAround, type Box } from "./worldLimits";
import { addFeeding, FEEDING, showFeeding } from "./worldFeeding";
import { addFlags, flagImages, FLAGS } from "./worldFlags";
import { addMarks } from "./worldMarks";
import { addNews, NEWS_HIT, showNews } from "./worldNews";
import { dragPins, pinKeys } from "./worldPinDrag";

/*
 * A real-world map (#1521): MapLibre GL drawing the tiles Horatio keeps for the map's
 * part of the world (#1520), in their style from our own server, with the map's areas
 * and pins on top. This module, MapLibre and pmtiles with it, loads only when a world
 * map is opened (MapPage imports it lazily), so they add nothing to the app's first load.
 * The staff's tools (WorldMapTools) come with it, not as a part of their own, and are on
 * the map the moment it has loaded: a tap made while they were still being fetched was
 * lost (#1541).
 */

let setUp = false;
/** Once: MapLibre's worker from our own build, and the pmtiles protocol for the tiles. */
function setUpMapLibre() {
  if (setUp) return;
  setUp = true;
  setWorkerUrl(workerUrl);
  addProtocol("pmtiles", new Protocol().tile);
}

/** A theme colour, as MapLibre needs it written out. */
function colour(token: string): string {
  const value = typeof getComputedStyle === "function" ? getComputedStyle(document.documentElement).getPropertyValue(`--color-${token}`).trim() : "";
  return value || "#999999";
}

/** A paint value by the feature's layer. */
function byLayer(values: (layer: BaseLayer) => string | number, fallback: string | number): ExpressionSpecification {
  return ["match", ["get", "layer"], ...LAYERS.flatMap((l) => [l.key, values(l.key)]), fallback] as unknown as ExpressionSpecification;
}

const DASHED: ExpressionSpecification = ["any", ["==", ["get", "layer"], "districts"], ["get", "secret"]];
// A personal domain's border is dotted, and the Rack's heavy (#1543).
const DOTTED: ExpressionSpecification = ["==", ["get", "style"], "personal"];
const RACK: ExpressionSpecification = ["==", ["get", "style"], "rack"];
// A domain claim's is thick, in its sect's colour, with little inside it (#1628).
const CLAIM: ExpressionSpecification = ["==", ["get", "style"], "claim"];
/** An area's own colour where it has one, a clan's (#1543) or a sect's (#1628), else the layer's. */
const ownOr = (tint: ExpressionSpecification): ExpressionSpecification => ["case", ["!=", ["coalesce", ["get", "colour"], ""], ""], ["get", "colour"], tint];
const FONT = ["Noto Sans Regular"];
/** A value for a pin with a type (#1608), whose mark is larger, and for a plain one. */
const ifTyped = (typed: unknown, plain: unknown) => ["case", ["!=", ["get", "mark"], ""], typed, plain] as unknown as ExpressionSpecification;
// How strongly a place is drawn: fainter as it fades (#1637), and in full with no fade. Its name always is.
const STRENGTH: ExpressionSpecification = ["coalesce", ["get", "strength"], 1];
/** A pin's circle: filled in its layer's colour, but a labelled point a ring. */
const markColours = (l: BaseLayer) => ({
  fill: colour(l === "labels" ? "night" : LAYER_COLOUR[l]),
  edge: colour(l === "labels" ? "mist" : "night"),
  edgeWidth: l === "labels" ? 2.5 : 1.5,
  icon: colour(l === "labels" ? "mist" : "night"),
});

// A place gone to (#1605): a pin with the streets around it, and an area with room around it,
// clear of the zoom buttons, though a small one no closer than a few streets.
const STREETS = 16;
const CLOSE = 17;
const ROOM = 56;
const GLIDE_MS = 1200;
// And a pin brought out from under its card (#1608).
const NUDGE_MS = 300;

type View = Pick<MapOut, "view" | "bounds"> & { box: Box };
const NO_NEWS: MapStoryOut[] = [];
const NO_FEEDING: FeedingMark[] = [];

export default function WorldMap({
  name,
  style,
  where,
  areas,
  pins,
  stories = NO_NEWS,
  feeding = NO_FEEDING,
  chosen,
  going = null,
  card = null,
  onChoose,
  onPoint,
  unlocked = null,
  onDrag,
  onReady,
  editing,
}: {
  name: string;
  /** The tile area's style (`AreaOut.style`). */
  style: string;
  where: View;
  areas: MapAreaOut[];
  pins: MapPinOut[];
  /** The news, where it happened (#1639). */
  stories?: MapStoryOut[];
  /** A cycle's feeding on its territories (#1626), staff's alone. */
  feeding?: FeedingMark[];
  chosen: Chosen | null;
  /** A place to bring the map to, once each. */
  going?: Target | null;
  /** Where the chosen pin's or story's card ends, over the map: it is kept clear of it. */
  card?: CardBox | null;
  onChoose: (chosen: Chosen | null) => void;
  /** While a pin is being placed (#1523): a tap on the map, as longitude and latitude. */
  onPoint?: (lon: number, lat: number) => void;
  /** The pin unlocked to move (#1627), by id. */
  unlocked?: string | null;
  /** The unlocked pin dragged to a new spot (worldPinDrag.ts). */
  onDrag?: (pin: MapPinOut, lon: number, lat: number) => void;
  /** The map once it has loaded, and null once it goes: for "Use this view", and for staff to start editing (#1541). */
  onReady?: (map: Maplibre | null) => void;
  /** The staff's tools (#1522), while they are editing. */
  editing?: Editing;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<Maplibre | null>(null);
  // The map, once it has loaded.
  const [loaded, setLoaded] = useState<Maplibre | null>(null);
  const [failed, setFailed] = useState(false);
  // What the map shows, for its load and its taps, which run outside React's renders.
  const latest = useRef({ areas, pins, stories, onChoose, onPoint, unlocked, onDrag, onReady });
  latest.current = { areas, pins, stories, onChoose, onPoint, unlocked, onDrag, onReady };
  // What it keeps to as it is moved: its tiles, and anything on it past them.
  const reach = useRef(where.box);
  reach.current = useMemo(() => reaching(where.box, [...areas.flatMap((a) => a.points), ...[...pins, ...stories].map((p) => [p.x, p.y])]), [where.box.join(","), areas, pins, stories]);
  const cardNow = useRef(card);
  cardNow.current = card;
  const whole = (m: Maplibre) => {
    if (where.view) m.jumpTo({ center: [where.view.lon, where.view.lat], zoom: where.view.zoom });
    else m.fitBounds((where.bounds ?? where.box) as LngLatBoundsLike, { animate: false });
  };
  const whereRef = useRef(whole);
  whereRef.current = whole;

  useEffect(() => {
    if (!box.current) return;
    setUpMapLibre();
    const el = box.current;
    const room = roomAround(where.box);
    const m = new Maplibre({
      container: el,
      style: `${style}?flavor=dark`,
      ...(where.view ? { center: [where.view.lon, where.view.lat] as [number, number], zoom: where.view.zoom } : { bounds: (where.bounds ?? where.box) as LngLatBoundsLike }),
      // It zooms out to its part of the world and the room around it (#1548), and closer
      // in stays on its tiles (#1604). `maxBounds` is for a pin dragged past the edge.
      maxBounds: room as LngLatBoundsLike,
      transformConstrain: (centre, zoom) => {
        const screen = { width: el.clientWidth, height: el.clientHeight };
        const kept = keptTo(reach.current, room, screen, centre, zoom, givenUp(cardNow.current, screen));
        return { center: new LngLat(kept.lng, kept.lat), zoom: kept.zoom };
      },
      // Its credits always show, in full (#1520): OpenStreetMap's and Protomaps'.
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      // A press that wanders less than this is a tap, as on a picture (#1593).
      clickTolerance: WOBBLE,
    });
    m.touchZoomRotate.disableRotation();
    m.addControl(new AttributionControl({ compact: false }), "bottom-right");
    map.current = m;
    // A tile or a font that fails now and then is nothing; the style failing is the whole map.
    let styled = false;
    m.once("styledata", () => {
      styled = true;
    });
    m.on("error", (e) => {
      if (!styled) setFailed(true);
      console.warn("World map:", e.error);
    });
    m.on("load", () => {
      const { areas: a, pins: p } = latest.current;
      m.addSource("areas", { type: "geojson", data: areaFeatures(a) });
      m.addSource("pins", { type: "geojson", data: pinFeatures(p) });
      const tint = ownOr(byLayer((l) => colour(LAYER_COLOUR[l]), colour("mist")));
      m.addLayer({ id: "areas-fill", type: "fill", source: "areas", paint: { "fill-color": tint, "fill-opacity": ["*", byLayer((l) => (l === "districts" ? 0.08 : l === "claims" ? 0.05 : 0.2), 0.2), STRENGTH] } });
      m.addLayer({
        id: "areas-line",
        type: "line",
        source: "areas",
        filter: ["all", ["!", DASHED], ["!", DOTTED]],
        paint: { "line-color": tint, "line-opacity": STRENGTH, "line-width": ["case", ["any", RACK, CLAIM], 4, 2] },
      });
      m.addLayer({ id: "areas-dashed", type: "line", source: "areas", filter: DASHED, paint: { "line-color": tint, "line-opacity": STRENGTH, "line-width": ["case", CLAIM, 4, 2], "line-dasharray": [3, 2] } });
      m.addLayer({ id: "areas-dotted", type: "line", source: "areas", filter: DOTTED, paint: { "line-color": tint, "line-opacity": STRENGTH, "line-width": 2.5, "line-dasharray": [1, 1.5] } });
      m.addLayer({ id: "areas-chosen", type: "line", source: "areas", filter: ["==", ["get", "id"], ""], paint: { "line-color": colour("parchment"), "line-width": 3 } });
      m.addLayer({
        id: "areas-names",
        type: "symbol",
        source: "areas",
        layout: { "text-field": ["coalesce", ["get", "label"], ["get", "name"]], "text-font": FONT, "text-size": 12, "symbol-placement": "point" },
        paint: { "text-color": colour("parchment"), "text-halo-color": colour("night"), "text-halo-width": 1.5 },
      });
      addFeeding(m);
      // The tap target, 44 px across, unseen.
      m.addLayer({ id: "pins-hit", type: "circle", source: "pins", paint: { "circle-radius": 22, "circle-opacity": 0 } });
      // Who controls each location (#1655), sent to staff alone: a flag standing on its pin.
      flagImages(m, p, colour);
      addFlags(m, ifTyped(["literal", [0, -markSize("bar")]], ["literal", [0, -markSize(null)]]), STRENGTH);
      m.addLayer({
        id: "pins",
        type: "circle",
        source: "pins",
        paint: {
          "circle-radius": ifTyped(markSize("bar"), byLayer((l) => (l === "labels" ? 6 : l === "elysiums" ? 9 : 8), 8)),
          "circle-color": byLayer((l) => markColours(l).fill, colour("mist")),
          "circle-stroke-color": byLayer((l) => markColours(l).edge, colour("night")),
          "circle-stroke-width": byLayer((l) => markColours(l).edgeWidth, 1.5),
          "circle-opacity": STRENGTH,
          "circle-stroke-opacity": STRENGTH,
        },
      });
      // Those with a type, each whole, circle and icon, so where two overlap one is on top.
      addMarks(m, p, markColours);
      m.addLayer({
        id: "pins-types",
        type: "symbol",
        source: "pins",
        filter: ["!=", ["get", "mark"], ""],
        layout: { "icon-image": ["get", "mark"], "icon-allow-overlap": true, "icon-ignore-placement": true, "symbol-z-order": "source" },
        paint: { "icon-opacity": STRENGTH },
      });
      m.addLayer({ id: "pins-chosen", type: "circle", source: "pins", filter: ["==", ["get", "id"], ""], paint: { "circle-radius": ifTyped(markSize("bar") + 3, 11), "circle-opacity": 0, "circle-stroke-color": colour("parchment"), "circle-stroke-width": 3 } });
      // The pin unlocked to move, ringed.
      m.addLayer({ id: "pins-unlocked", type: "circle", source: "pins", filter: ["==", ["get", "id"], ""], paint: { "circle-radius": ifTyped(markSize("bar") + UNLOCKED_ROOM, markSize(null) + UNLOCKED_ROOM), "circle-opacity": 0, "circle-stroke-color": colour("gold"), "circle-stroke-width": 2.5 } });
      m.addLayer({
        id: "pins-names",
        type: "symbol",
        source: "pins",
        layout: { "text-field": ["get", "name"], "text-font": FONT, "text-size": 12, "text-anchor": "left", "text-offset": ifTyped(["literal", [1.7, 0]], ["literal", [1, 0]]), "text-optional": true },
        paint: { "text-color": colour("parchment"), "text-halo-color": colour("night"), "text-halo-width": 1.5 },
      });
      addNews(m);
      dragPins(m, () => latest.current);
      setLoaded(m);
      latest.current.onReady?.(m);
    });
    m.on("click", (e) => {
      const { onPoint: placing, unlocked: free } = latest.current;
      const hit = m.queryRenderedFeatures(e.point, { layers: [NEWS_HIT, "pins-hit", FLAGS, FEEDING, "areas-fill"] });
      const pin = hit.find((f) => f.properties?.what === "pin");
      // While a pin is moved, a tap on it leaves it be, and one on another chooses that.
      if (free && hit.some((f) => f.properties?.id === free)) return;
      if (placing && !(free && pin)) {
        placing(e.lngLat.lng, e.lngLat.lat);
        return;
      }
      const found = hit.find((f) => f.properties?.what === "story") ?? pin ?? hit.find((f) => f.properties?.what === "area");
      latest.current.onChoose(found ? { what: found.properties.what as Chosen["what"], id: String(found.properties.id) } : null);
    });
    return () => {
      latest.current.onReady?.(null);
      m.remove();
      map.current = null;
      setLoaded(null);
    };
    // The map is made once for each style and place; what is on it changes below.
  }, [style, where.box.join(","), where.bounds?.join(","), where.view?.lat, where.view?.lon, where.view?.zoom]);

  // The layers switched on, as they change.
  useEffect(() => {
    const m = map.current;
    if (!m || !loaded) return;
    (m.getSource("areas") as GeoJSONSource | undefined)?.setData(areaFeatures(areas));
    addMarks(m, pins, markColours);
    flagImages(m, pins, colour);
    (m.getSource("pins") as GeoJSONSource | undefined)?.setData(pinFeatures(pins));
  }, [areas, pins, loaded]);

  useEffect(() => {
    const m = map.current;
    if (m && loaded) showNews(m, stories, chosen, colour("gold"));
  }, [stories, chosen, loaded]);

  useEffect(() => {
    const m = map.current;
    if (m && loaded) showFeeding(m, feeding, colour);
  }, [feeding, loaded]);

  // A crosshair while a pin is being placed.
  const placing = !!onPoint;
  useEffect(() => {
    const m = map.current;
    if (m && loaded) m.getCanvas().style.cursor = placing ? "crosshair" : "";
  }, [placing, loaded]);

  // The chosen place, outlined.
  useEffect(() => {
    const m = map.current;
    if (!m || !loaded) return;
    m.setFilter("areas-chosen", ["==", ["get", "id"], chosen?.what === "area" ? chosen.id : ""]);
    m.setFilter("pins-chosen", ["==", ["get", "id"], chosen?.what === "pin" ? chosen.id : ""]);
    m.setFilter("pins-unlocked", ["==", ["get", "id"], unlocked ?? ""]);
  }, [chosen, unlocked, loaded]);
  useEffect(() => (loaded && unlocked ? pinKeys(loaded, () => latest.current) : undefined), [unlocked, loaded]);

  // To the place asked for, after its layer is drawn and in reach. MapLibre jumps there for
  // anyone who asks for less motion. And a chosen pin out from under its card, gone to or
  // tapped, as the card opens and as it grows with its picture (#1608).
  const went = useRef<Target | null>(null);
  // The pin the map is flying to, while it is, and how close.
  const heading = useRef<{ center: [number, number]; zoom: number } | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const landed = () => {
      heading.current = null;
    };
    loaded.on("moveend", landed);
    return () => {
      loaded.off("moveend", landed);
    };
  }, [loaded]);
  const chosenPin = chosen && chosen.what !== "area" ? chosen.id : null;
  useEffect(() => {
    if (!loaded || !box.current) return;
    const fresh = going?.points.length && went.current !== going ? going : null;
    if (fresh) {
      went.current = fresh;
      const [west, south, east, north] = around(fresh.points);
      if (fresh.points.length > 1) {
        loaded.fitBounds([west, south, east, north], { padding: ROOM, maxZoom: CLOSE, duration: GLIDE_MS });
        return;
      }
      heading.current = { center: [west, south], zoom: Math.max(loaded.getZoom(), STREETS) };
    }
    const screen = { width: box.current.clientWidth, height: box.current.clientHeight };
    const to = heading.current;
    if (to && (fresh || card)) {
      const offset = toSight([screen.width / 2, screen.height / 2], card, screen);
      loaded.flyTo({ ...to, duration: GLIDE_MS, ...(offset[0] || offset[1] ? { offset } : {}) });
      // Setting off ends any flight before it, which forgets where that was going.
      heading.current = loaded.isMoving() ? to : null;
      if (heading.current) return;
    }
    const { pins: drawn, stories: news } = latest.current;
    const pin = [...drawn, ...news].find((p) => p.id === chosenPin);
    if (!card || !pin) return;
    const at = loaded.project([pin.x, pin.y]);
    const [right, down] = toSight([at.x, at.y], card, screen);
    if (right || down) loaded.panBy([-right, -down], { duration: NUDGE_MS });
  }, [going, card, chosenPin, loaded]);

  if (failed) return <Notice>This map couldn't be drawn just now. Its places are in the List.</Notice>;
  return (
    <div className="relative h-full w-full">
      <div ref={box} role="region" aria-label={`Map: ${name}`} className="h-full w-full bg-night" />
      <div className="absolute top-2 right-2">
        <ZoomButtons
          onIn={() => map.current?.zoomIn()}
          onOut={() => map.current?.zoomOut()}
          onFit={() => {
            if (map.current) whereRef.current(map.current);
          }}
        />
      </div>
      {loaded && editing && <WorldMapTools map={loaded} editing={editing} />}
    </div>
  );
}
