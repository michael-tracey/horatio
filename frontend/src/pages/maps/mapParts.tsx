import type { ReactNode } from "react";
import { Link } from "react-router";
import type { MapAreaOut } from "../../api/types";
import { Icon, type IconName } from "../../components/Icon";
import { Button } from "../../components/ui";
import { useDates } from "../../dates";
import { ControlAbout } from "./LocationControl";
import { NewsSwatch } from "./newsOnMap";
import { PinAbout } from "./PinDetails";
import { PIN_TYPES, type PinType } from "./pinTypes";
import { baseLayer, feedingLines, placeDates, placeName, placeWhat, recordLink, strength, territoryFacts, type BaseLayer, type LayerKey, type Place } from "./mapLayers";

/*
 * What both kinds of map share (#1521): each layer's colour and mark, the zoom buttons,
 * and the card a tapped place opens. Colours are the theme's own tokens, so a map
 * changes with the theme as the rest of the app does.
 */

type Token = "mist" | "gold" | "blood-bright" | "parchment" | "line";

/** Each layer's colour: districts faint, feeding red; the pins likewise. A claim is in its own (#1628): this is the layer's as a whole. */
export const LAYER_COLOUR: Record<BaseLayer, Token> = {
  districts: "mist",
  claims: "parchment",
  territories: "blood-bright",
  elysiums: "gold",
  locations: "parchment",
  havens: "blood-bright",
  labels: "mist",
  news: "mist",
};

export const colourVar = (layer: LayerKey) => `var(--color-${LAYER_COLOUR[baseLayer(layer)]})`;

// A mark's half width in screen pixels, and one's with its type's icon in it (#1608), which needs the room.
const PLAIN = 8;
const TYPED = 12;
export const markSize = (type: PinType | null) => (type ? TYPED : PLAIN);
/** How far outside its mark the ring round a pin unlocked to move is (#1627), in screen pixels. */
export const UNLOCKED_ROOM = 7;
/** The icon's width for its mark's half width, and its lines' on its 24 by 24 grid. */
export const ICON_WIDTH = 1.3;
export const ICON_LINE = 2.6;

/** A pin's mark, so the layers differ by shape as well as colour: a diamond for an
 * Elysium, a square for a Haven, a dot for a location, a ring for a labelled point.
 * One with a type has the type's icon in it, and one that is fading (#1637) is fainter. */
export function PinMark({ faded = 0, ...mark }: { layer: LayerKey; x: number; y: number; r: number; chosen?: boolean; type?: PinType | null; faded?: number }) {
  return faded ? (
    <g opacity={strength(faded)}>
      <Mark {...mark} />
    </g>
  ) : (
    <Mark {...mark} />
  );
}

function Mark({ type = null, ...mark }: { layer: LayerKey; x: number; y: number; r: number; chosen?: boolean; type?: PinType | null }) {
  if (!type) return <Shape {...mark} />;
  const { layer, x, y, r } = mark;
  const scale = (r * ICON_WIDTH) / 24;
  return (
    <>
      <Shape {...mark} />
      <path
        data-type={type}
        d={PIN_TYPES[type].icon}
        transform={`translate(${x - 12 * scale},${y - 12 * scale}) scale(${scale})`}
        fill="none"
        stroke={layer === "labels" ? colourVar(layer) : "var(--color-night)"}
        strokeWidth={ICON_LINE}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="pointer-events-none"
      />
    </>
  );
}

function Shape({ layer, x, y, r, chosen = false }: { layer: LayerKey; x: number; y: number; r: number; chosen?: boolean }) {
  const colour = colourVar(layer);
  const stroke = chosen ? "var(--color-parchment)" : "var(--color-night)";
  const common = { stroke, strokeWidth: chosen ? 3 : 1.5, vectorEffect: "non-scaling-stroke" as const };
  if (layer === "elysiums") return <polygon points={`${x},${y - r * 1.3} ${x + r * 1.3},${y} ${x},${y + r * 1.3} ${x - r * 1.3},${y}`} fill={colour} {...common} />;
  if (layer === "havens") return <rect x={x - r} y={y - r} width={r * 2} height={r * 2} rx={r * 0.25} fill={colour} {...common} />;
  if (layer === "labels") return <circle cx={x} cy={y} r={r * 0.8} fill="var(--color-night)" {...common} stroke={chosen ? "var(--color-parchment)" : colour} strokeWidth={chosen ? 3 : 2.5} />;
  return <circle cx={x} cy={y} r={r} fill={colour} {...common} />;
}

/** A layer's mark at the size of a line of text, for the switches and the List. */
export function Swatch({ layer, colour }: { layer: LayerKey; colour?: string | null }) {
  const base = baseLayer(layer);
  if (base === "news") return <NewsSwatch colour={colour} />;
  const area = base === "districts" || base === "claims" || base === "territories";
  const fill = colour ?? colourVar(layer);
  return (
    <svg aria-hidden width="16" height="16" viewBox="0 0 16 16" className="shrink-0">
      {area ? (
        <rect
          x="2"
          y="2"
          width="12"
          height="12"
          rx="2"
          fill={fill}
          fillOpacity={base === "districts" ? 0.15 : base === "claims" ? 0.05 : 0.3}
          stroke={fill}
          strokeWidth={base === "claims" ? 3 : 1.5}
          strokeDasharray={base === "districts" ? "3 2" : undefined}
        />
      ) : (
        <PinMark layer={layer} x={8} y={8} r={5} />
      )}
    </svg>
  );
}

/** A type's icon beside a place's name, in the Layers and the List (#1608); the words are beside it, or on the card. */
export function TypeIcon({ type, named = false }: { type: PinType; named?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-type={type}
      className="size-4 shrink-0 text-mist"
      {...(named ? { role: "img", "aria-label": PIN_TYPES[type].label } : { "aria-hidden": true })}
    >
      {named && <title>{PIN_TYPES[type].label}</title>}
      <path d={PIN_TYPES[type].icon} />
    </svg>
  );
}

/** An edit tool's icon, before its words (#1548): the words stay, as a phone has no hover. */
export function ToolIcon({ name }: { name: IconName }) {
  return <Icon name={name} className="size-4" />;
}

/**
 * Zoom in, out and back to the whole map: for anyone without a pinch or a wheel. Icons
 * alone, each with its name for screen readers and as hover text (#1548).
 */
export function ZoomButtons({ onIn, onOut, onFit }: { onIn: () => void; onOut: () => void; onFit: () => void }) {
  const button = "min-h-11 min-w-11 px-0! shadow";
  const zoom = (name: string, icon: IconName, onClick: () => void) => (
    <Button variant="secondary" className={button} aria-label={name} title={name} onClick={onClick}>
      <Icon name={icon} className="size-[18px]" />
    </Button>
  );
  return (
    <div role="group" aria-label="Zoom" className="flex flex-col gap-1">
      {zoom("Zoom in", "plus", onIn)}
      {zoom("Zoom out", "minus", onOut)}
      {zoom("Show the whole map", "fit", onFit)}
    </div>
  );
}

/** A feeding territory's size, vessels and area, and whether the viewer's own characters may feed there (#1621): on its card and in the List. */
export function TerritoryAbout({ area }: { area: MapAreaOut }) {
  const facts = territoryFacts(area);
  return (
    <>
      {facts && <p className="text-mist wrap-anywhere">{facts}</p>}
      {feedingLines(area).map((line) => (
        <p key={line} className="text-parchment wrap-anywhere">
          {line}
        </p>
      ))}
    </>
  );
}

/** The card a tapped place opens: its name, what it is, and its record where the viewer may open it. A news story has its own (StoriesCard). */
export function PlaceCard({ place, troupeId, staff, onClose, children }: { place: Exclude<Place, { what: "story" }>; troupeId: string; staff: boolean; onClose: () => void; children?: ReactNode }) {
  const name = placeName(place) || "Unnamed";
  const link = recordLink(place, troupeId, staff);
  const { day } = useDates();
  const dates = placeDates(place, day);
  const notes = place.what === "area" ? place.area.notes : place.pin.notes;
  return (
    <section aria-label={name} className="flex items-start gap-2 rounded-lg border border-ash bg-dusk p-3 text-sm text-parchment shadow-xl">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h3 className="font-display text-base text-gold wrap-anywhere">{name}</h3>
        <p className="text-mist">{placeWhat(place)}</p>
        {dates && <p className="text-mist">{dates}</p>}
        {place.what === "area" && <TerritoryAbout area={place.area} />}
        {place.what === "pin" && <ControlAbout pin={place.pin} troupeId={troupeId} />}
        {place.what === "pin" && <PinAbout pin={place.pin} staff={staff} />}
        {notes && <p className="whitespace-pre-line">{notes}</p>}
        {link && (
          <Link to={link.to} className="inline-flex min-h-11 items-center text-gold underline hover:text-parchment">
            {link.label}
          </Link>
        )}
        {children}
      </div>
      <Button variant="ghost" className="-mt-1 -mr-1 min-h-11 min-w-11 px-0 text-xl" aria-label="Close" title="Close" onClick={onClose}>
        ×
      </Button>
    </section>
  );
}
