import { pointer, select } from "d3-selection";
import "d3-transition";
import { zoom, zoomIdentity, zoomTransform, type ZoomTransform } from "d3-zoom";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import type { MapAreaOut, MapImageOut, MapPinOut, MapStoryOut } from "../../api/types";
import { useReducedMotion } from "../../charts/hooks";
import { FeedingPlates } from "./CycleFeeding";
import { controlText } from "./controllers";
import { PinFlags } from "./LocationControl";
import type { FeedingMark } from "./feedingMarks";
import { toSight, type CardBox } from "./inSight";
import { areaLabel, areaLayer, areaStyle, around, centre, placeWhat, strength, type Chosen, type Target } from "./mapLayers";
import { colourVar, markSize, PinMark, UNLOCKED_ROOM, ZoomButtons } from "./mapParts";
import { NewsMarks } from "./newsOnMap";
import { DRAGGABLE, usePinDrag, useSettle } from "./pinDrag";

// How far in a picture map zooms: sixteen times is street by street on a city's picture.
const MOST = 16;
// And how far out (#1548): the whole picture at half the size of its box, with room
// around it, so a border near its edge is easy to grab.
const LEAST = 0.5;

/** How far a picture `w` by `h` zooms, and how far it pans: past each edge by half its
 * width or height, so at its smallest the picture sits in the middle of its room. */
export function zoomLimits(w: number, h: number): { scale: [number, number]; pan: [[number, number], [number, number]] } {
  const room = (1 / LEAST - 1) / 2;
  return {
    scale: [LEAST, MOST],
    pan: [
      [-w * room, -h * room],
      [w * (1 + room), h * (1 + room)],
    ],
  };
}

// A place gone to (#1605): a pin at least this close, with what is around it, and an area
// across this much of the picture, but no closer than CLOSE.
const NEAR = 4;
const FILLS = 0.75;
const CLOSE = 8;
const GLIDE_MS = 700;
// And a pin brought out from under its card (#1608).
const NUDGE_MS = 300;

/** The zoom that puts a place in the middle of a picture `w` by `h`, now at `k`: a pin no further out than it is, an area whole. */
export function zoomTo(points: Target["points"], w: number, h: number, k: number): ZoomTransform {
  const [left, top, right, bottom] = around(points);
  const fits = FILLS / Math.max(right - left, bottom - top, FILLS / CLOSE);
  const to = points.length === 1 ? Math.max(k, NEAR) : fits;
  return zoomIdentity.translate(w / 2, h / 2).scale(to).translate((-w * (left + right)) / 2, (-h * (top + bottom)) / 2);
}

// A pin's tap target, in screen pixels at any zoom: 44 px across. Its mark is `markSize`.
const TARGET = 22;
// Wider on the screen than this, the 1024 px copy blurs, and the whole picture loads.
const SHARP = 1100;

/** For the staff's tools (#1522), drawn over the map in the picture's own pixels: its size,
 * one screen pixel at this zoom, and where on the picture a point of the screen is (0 to 1). */
export type ImageOverlay = { w: number; h: number; px: number; at: (clientX: number, clientY: number) => [number, number] | null };

/** Marks what the tools drag (`data-map-drag`): pressing it drags it, not the map. */
const DRAGGED = "[data-map-drag]";

/** Words to go on from others: "Controlled by Kit" as "controlled by Kit". */
const sentence = (words: string) => words && words[0]!.toLowerCase() + words.slice(1);

const press = (choose: () => void) => (e: KeyboardEvent) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  choose();
};

/**
 * A picture map (#1521): the uploaded picture with its areas and pins drawn over it
 * in SVG, in the picture's own pixels (points are fractions of it). Drag to pan,
 * pinch or the wheel to zoom, double-tap or double-click to zoom in, or the
 * buttons. Pins stay the same size on the screen as it zooms. Tapping a place
 * chooses it; tapping the picture elsewhere lets it go, or, while a pin is being
 * placed (`onPoint`, #1523), says where it goes. Pins stay where they are but for the
 * one unlocked to move (`unlocked`, #1627), which is dragged (`onDrag`, pinDrag.ts).
 */
export function ImageMap({
  name,
  image,
  areas,
  pins,
  stories = [],
  feeding = [],
  chosen,
  going = null,
  card = null,
  onChoose,
  onPoint,
  unlocked = null,
  onDrag,
  editing = false,
  overlay,
}: {
  name: string;
  image: MapImageOut;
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
  /** While a pin is being placed: a tap on the picture, as fractions of it. */
  onPoint?: (x: number, y: number) => void;
  /** The pin unlocked to move, by id. */
  unlocked?: string | null;
  /** The unlocked pin dragged to a new spot, as fractions of the picture. */
  onDrag?: (pin: MapPinOut, x: number, y: number) => void;
  /** Staff are editing it (#1522): a double tap doesn't zoom, as taps add points. */
  editing?: boolean;
  /** The staff's tools, drawn over the places. */
  overlay?: (o: ImageOverlay) => ReactNode;
}) {
  const { width: w, height: h } = image;
  const svg = useRef<SVGSVGElement>(null);
  const editingNow = useRef(editing);
  editingNow.current = editing;
  const [at, setAt] = useState<ZoomTransform>(zoomIdentity);
  // Screen pixels to one of the picture's, before zooming: the picture fits the box.
  const [fit, setFit] = useState(1);
  const [sharp, setSharp] = useState(false);

  const behaviour = useMemo(
    () =>
      zoom<SVGSVGElement, unknown>()
        .extent([
          [0, 0],
          [w, h],
        ])
        .scaleExtent(zoomLimits(w, h).scale)
        .translateExtent(zoomLimits(w, h).pan)
        // A finger moves a little in a tap: it is still a tap, not a pan.
        .clickDistance(6)
        .tapDistance(12)
        // A pin being dragged, or a point of the staff's tools (#1522), moves, not the map;
        // the wheel zooms over one all the same. While editing, a double tap is two taps.
        .filter((event: Event & { ctrlKey?: boolean; button?: number }) => {
          if (event.type === "wheel") return true;
          if (event.ctrlKey || event.button) return false;
          if (editingNow.current && (event.type === "dblclick" || event.type === "touchend")) return false;
          return !(event.target instanceof Element && event.target.closest(`[${DRAGGABLE}], ${DRAGGED}`));
        })
        .on("zoom", (event: { transform: ZoomTransform }) => setAt(event.transform)),
    [w, h],
  );

  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const s = select(el);
    s.call(behaviour);
    return () => {
      s.on(".zoom", null);
    };
  }, [behaviour]);

  useEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) setFit(Math.min(box.width / w, box.height / h));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [w, h]);

  // To the place asked for: gliding, or at once for anyone who asks for less motion. And a
  // chosen pin out from under its card, gone to or tapped, as the card opens and as it
  // grows with its picture (#1608).
  const still = useReducedMotion();
  const went = useRef<Target | null>(null);
  // Where the map is gliding to, while it is.
  const heading = useRef<ZoomTransform | null>(null);
  const placed = useRef<{ id: string; x: number; y: number }[]>([]);
  placed.current = [...pins, ...stories];
  const chosenPin = chosen && chosen.what !== "area" ? chosen.id : null;
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const fresh = going?.points.length && went.current !== going ? going : null;
    const pin = placed.current.find((p) => p.id === chosenPin);
    let to = heading.current ?? zoomTransform(el);
    let point: Target["points"][number] | null = card && pin ? [pin.x, pin.y] : null;
    if (fresh) {
      went.current = fresh;
      to = zoomTo(fresh.points, w, h, to.k);
      point = fresh.points.length === 1 ? fresh.points[0]! : null;
    }
    if (point) {
      const { width, height } = el.getBoundingClientRect();
      const k = Math.min(width / w, height / h);
      // Where it will be on the screen: the picture sits in the middle of its box.
      const x = to.applyX(point[0] * w) * k + (width - w * k) / 2;
      const y = to.applyY(point[1] * h) * k + (height - h * k) / 2;
      const [right, down] = k > 0 ? toSight([x, y], card, { width, height }) : [0, 0];
      if (right || down) {
        to = zoomIdentity.translate(to.x + right / k, to.y + down / k).scale(to.k);
        // The map pans this far from now on too, so the next drag doesn't jump back.
        const [[left, top], end] = behaviour.translateExtent();
        behaviour.translateExtent([[Math.min(left, to.invertX(0)), Math.min(top, to.invertY(0))], end]);
      } else if (!fresh) return;
    } else if (!fresh) return;
    const s = select(el);
    if (still) return behaviour.transform(s, to);
    const glide = s.transition().duration(fresh ? GLIDE_MS : NUDGE_MS);
    behaviour.transform(glide, to);
    heading.current = to;
    glide.on("end.heading interrupt.heading cancel.heading", () => {
      if (heading.current === to) heading.current = null;
    });
  }, [going, card, chosenPin, behaviour, still, w, h]);

  // Once the picture is shown wider than its small copy, the whole one loads, and stays.
  const shownWide = w * fit * at.k;
  useEffect(() => {
    if (!sharp && shownWide > SHARP && w > 1024) setSharp(true);
  }, [sharp, shownWide, w]);

  const by = (k: number) => {
    if (svg.current) behaviour.scaleBy(select(svg.current), k);
  };
  const whole = () => {
    if (svg.current) behaviour.transform(select(svg.current), zoomIdentity);
  };

  // A point on the screen, as fractions of the picture, from the top left.
  const toPoint = (clientX: number, clientY: number): [number, number] | null => {
    const el = svg.current;
    if (!el) return null;
    const [x, y] = at.invert(pointer({ clientX, clientY }, el));
    return [Math.min(1, Math.max(0, x / w)), Math.min(1, Math.max(0, y / h))];
  };
  // While a pin is being placed or moved, a tap says where, on an area as beside it.
  const puts = (e: MouseEvent) => {
    const point = onPoint && toPoint(e.clientX, e.clientY);
    if (point) onPoint(point[0], point[1]);
    return !!point;
  };
  const drag = usePinDrag({ toPoint, unlocked, onDrag });
  useSettle(pins, drag.settle);
  // The unlocked pin has the keyboard, for the arrow keys.
  useEffect(() => {
    if (unlocked) svg.current?.querySelector<SVGGElement>(`[${DRAGGABLE}]`)?.focus?.({ preventScroll: true });
  }, [unlocked]);

  // One screen pixel, in the picture's pixels, at this zoom.
  const px = 1 / (fit * at.k);
  const isChosen = (what: Chosen["what"], id: string) => chosen?.what === what && chosen.id === id;
  const labels = at.k >= 2;

  return (
    <div className="relative h-full w-full">
      <svg
        ref={svg}
        role="group"
        aria-label={`Map: ${name}`}
        viewBox={`0 0 ${w} ${h}`}
        className={`block h-full w-full touch-none bg-night select-none ${onPoint ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"}`}
        onClick={(e) => {
          if (e.target !== e.currentTarget && (e.target as Element).tagName !== "image") return;
          if (!puts(e)) onChoose(null);
        }}
      >
        <g transform={at.toString()}>
          <image href={`${image.url}/1024.webp`} width={w} height={h} preserveAspectRatio="none" />
          {sharp && <image href={`${image.url}/full.webp`} width={w} height={h} preserveAspectRatio="none" />}
          {areas.map((a) => {
            const layer = areaLayer(a);
            const on = isChosen("area", a.id);
            const choose = () => onChoose({ what: "area", id: a.id });
            // A clan territory in its clan's colour, a personal domain dotted, the Rack heavy (#1543);
            // a claim mostly its border, in its sect's colour, and thicker when chosen (#1628).
            const { style, colour } = areaStyle(a);
            const tint = colour ?? colourVar(layer);
            return (
              <polygon
                key={a.id}
                role="button"
                tabIndex={0}
                aria-label={[a.name || "Unnamed", placeWhat({ what: "area", area: a }), feeding.find((m) => m.id === a.id)?.words].filter(Boolean).join(", ")}
                aria-pressed={on}
                points={a.points.map(([x, y]) => `${x * w},${y * h}`).join(" ")}
                fill={tint}
                fillOpacity={layer === "districts" ? 0.08 : style === "claim" ? (on ? 0.12 : 0.05) : on ? 0.35 : 0.2}
                stroke={on && style !== "claim" ? "var(--color-parchment)" : tint}
                strokeWidth={style === "claim" && on ? 7 : style === "rack" || style === "claim" ? 4 : on ? 3 : 2}
                strokeDasharray={style === "claim" && !a.public ? "12 8" : layer === "districts" ? "6 4" : style === "personal" ? "2 3" : undefined}
                data-style={style}
                data-colour={colour ?? undefined}
                vectorEffect="non-scaling-stroke"
                // Fainter as it fades (#1637), but whole while it is chosen or has the keyboard.
                opacity={a.faded && !on ? strength(a.faded) : undefined}
                className="cursor-pointer focus:outline-none focus-visible:stroke-parchment focus-visible:opacity-100"
                onClick={(e) => {
                  e.stopPropagation();
                  if (!puts(e)) choose();
                }}
                onKeyDown={press(choose)}
              />
            );
          })}
          {areas.map((a) => {
            const lines = areaLabel(a);
            if (!lines.length || a.points.length < 3) return null;
            const [x, y] = centre(a.points);
            return (
              <text
                key={`name-${a.id}`}
                aria-hidden
                x={x * w}
                y={y * h}
                fontSize={12 * px}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="var(--color-parchment)"
                stroke="var(--color-night)"
                strokeWidth={3 * px}
                paintOrder="stroke"
                className="pointer-events-none"
              >
                {/* A territory's holder under its name (#1543). */}
                {lines.map((line, i) => (
                  <tspan key={i} x={x * w} dy={i === 0 ? `${-(lines.length - 1) * 0.6}em` : "1.2em"}>
                    {line}
                  </tspan>
                ))}
              </text>
            );
          })}
          <FeedingPlates marks={feeding} image={image} px={px} onChoose={onChoose} puts={puts} />
          {pins.map((p) => {
            const on = isChosen("pin", p.id);
            const choose = () => onChoose({ what: "pin", id: p.id });
            const [fx, fy] = drag.where(p);
            const x = fx * w;
            const y = fy * h;
            const handlers = drag.handlers(p);
            const free = DRAGGABLE in handlers;
            return (
              <g
                key={p.id}
                role="button"
                tabIndex={0}
                aria-label={[p.name || "Unnamed", placeWhat({ what: "pin", pin: p }), sentence(controlText(p)), free && "unlocked to move"].filter(Boolean).join(", ")}
                aria-pressed={on}
                className={`focus:outline-none [&:focus-visible>circle:first-child]:stroke-parchment ${free ? "cursor-move" : "cursor-pointer"}`}
                {...handlers}
                onClick={(e) => {
                  e.stopPropagation();
                  // A tap on the unlocked pin leaves it be; on another, that is chosen.
                  if (drag.wasDrag(e) || free || (!unlocked && puts(e))) return;
                  choose();
                }}
                onKeyDown={drag.keys(p, [px / w, px / h]) ?? press(choose)}
              >
                {/* The tap target, 44 px across, unseen but for the keyboard's focus ring. */}
                <circle cx={x} cy={y} r={TARGET * px} fill="transparent" stroke="transparent" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                <PinFlags pin={p} x={x} top={y - markSize(p.pin_type) * px} px={px} faded={on ? 0 : p.faded} />
                <PinMark layer={p.layer} type={p.pin_type} x={x} y={y} r={markSize(p.pin_type) * px} chosen={on} faded={on ? 0 : p.faded} />
                {free && (
                  <circle cx={x} cy={y} r={(markSize(p.pin_type) + UNLOCKED_ROOM) * px} fill="none" stroke="var(--color-gold)" strokeWidth={2.5} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" className="pointer-events-none" />
                )}
                {(labels || on) && p.name && (
                  <text
                    x={x + (markSize(p.pin_type) + 4) * px}
                    y={y}
                    fontSize={12 * px}
                    dominantBaseline="middle"
                    fill="var(--color-parchment)"
                    stroke="var(--color-night)"
                    strokeWidth={3 * px}
                    paintOrder="stroke"
                    className="pointer-events-none"
                    aria-hidden
                  >
                    {p.name}
                  </text>
                )}
              </g>
            );
          })}
          <NewsMarks stories={stories} image={image} px={px} chosen={chosen} onChoose={onChoose} puts={puts} />
          {overlay?.({ w, h, px, at: toPoint })}
        </g>
      </svg>
      <div className="absolute top-2 right-2">
        <ZoomButtons onIn={() => by(1.5)} onOut={() => by(1 / 1.5)} onFit={whole} />
      </div>
    </div>
  );
}
