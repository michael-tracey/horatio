import { useId, type ReactNode } from "react";
import { Link } from "react-router";
import type { MapAreaOut, MapOut } from "../../api/types";
import { Toggle } from "../../components/Toggle";
import { Chevron } from "../../components/TraitInfo";
import { Button, Empty } from "../../components/ui";
import { useDates } from "../../dates";
import { ControlAbout, FlagSwatch } from "./LocationControl";
import { areaStyle, counted, dateWord, grouped, layerOf, offered, placeDates, placeId, placeName, placeWhat, recordLink, thingOf, type LayerKey, type Place } from "./mapLayers";
import { Swatch, TerritoryAbout, TypeIcon } from "./mapParts";

// A button as a line of a list, its focus ring inside it, clear of the row that sticks above.
const ROW = "min-h-11 justify-start! text-left font-normal! text-parchment! hover:text-gold! focus-visible:-outline-offset-2!";
const NOTHING = "Nothing is marked on this map yet.";
const NOTHING_THEN = "Nothing is known to have been on this map then.";
const EVERY: ReadonlySet<LayerKey> = new Set();
/** A clan's colour, a sect's (#1628) or a news agency's (#1639), as on the map; the words beside it say whose. */
const ownColour = (place: Place) => (place.what === "area" ? areaStyle(place.area).colour : place.what === "story" ? place.story.colour : null);

/**
 * Each layer the viewer has, with how many it holds and its switch. Its chevron or name
 * opens it (#1605): its places by name, each with its mark, in the List's order. Pressing
 * one goes to it on the map, where the map can be drawn (`onGo`).
 */
export function LayerSwitches({
  map,
  hidden,
  onSwitch,
  open,
  onOpen,
  onGo,
  then = false,
}: {
  map: MapOut;
  /** It is the map on a day gone by (#1640). */
  then?: boolean;
  hidden: ReadonlySet<LayerKey>;
  onSwitch: (key: LayerKey, on: boolean) => void;
  /** The layers whose places are listed. */
  open: ReadonlySet<LayerKey>;
  onOpen: (key: LayerKey, open: boolean) => void;
  onGo?: (place: Place) => void;
}) {
  const id = useId();
  const layers = grouped(map, EVERY);
  if (layers.length === 0) return <Empty>{then ? NOTHING_THEN : NOTHING}</Empty>;
  return (
    <div role="group" aria-label="Layers" className="flex flex-col">
      {layers.map(({ layer: l, places }) => {
        const listed = open.has(l.key);
        const listId = `${id}-${l.key}`;
        return (
          <div key={l.key}>
            {/* An open layer's own row stays in sight down a long list, to close it or switch it. */}
            <div className={`flex items-start gap-3 ${listed ? "sticky top-0 z-10 bg-dusk" : ""}`}>
              <Button
                variant="ghost"
                aria-expanded={listed}
                aria-controls={listed ? listId : undefined}
                className={`${ROW} min-w-0 flex-1 px-0!`}
                onClick={() => onOpen(l.key, !listed)}
              >
                <Chevron open={listed} />
                <span className="min-w-0 wrap-anywhere">{l.label}</span>
                <span className="text-mist">{counted(map, l.key)}</span>
              </Button>
              <Toggle hideLabel label={l.label} aria-label={l.label} className="min-h-11" checked={!hidden.has(l.key)} onChange={(on) => onSwitch(l.key, on)} />
            </div>
            {listed && (
              <ul id={listId} aria-label={l.label} className="mb-2 flex flex-col pl-4 text-sm">
                {places.map((place) => (
                  <li key={`${place.what}-${placeId(place).id}`}>
                    <LayerItem place={place} onGo={onGo} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A place in its layer: its mark, a clan's territory in its clan's colour and a claim in its sect's, its name, a pin's type's icon and a controlled location's flag (#1655), and whether it has ended or is fading (#1637). */
function LayerItem({ place, onGo }: { place: Place; onGo?: (place: Place) => void }) {
  const type = place.what === "pin" ? place.pin.pin_type : null;
  const state = dateWord(thingOf(place));
  const words = (
    <>
      <Swatch layer={layerOf(place)} colour={ownColour(place)} />
      <span className="min-w-0 wrap-anywhere">{placeName(place) || "Unnamed"}</span>
      {type && <TypeIcon type={type} named />}
      {place.what === "pin" && <FlagSwatch pin={place.pin} named />}
      {state && <span className="text-xs text-mist">{state}</span>}
    </>
  );
  if (!onGo) return <span className="flex min-h-11 items-center gap-2 px-1">{words}</span>;
  return (
    <Button variant="ghost" className={`${ROW} w-full scroll-mt-12 px-1!`} onClick={() => onGo(place)}>
      {words}
    </Button>
  );
}

/**
 * The List (#1521): the same places as the map, in words, by layer, for a screen
 * reader and as the quick view on a small phone. It follows the layer switches.
 * Where the map can be drawn, Show on the map goes back to it, and to the place, chosen.
 */
export function MapList({
  map,
  hidden,
  troupeId,
  onShow,
  about,
  then = false,
}: {
  map: MapOut;
  /** It is the map on a day gone by (#1640). */
  then?: boolean;
  hidden: ReadonlySet<LayerKey>;
  troupeId: string;
  onShow?: (place: Place) => void;
  /** More to say of an area: a cycle's feeding there (#1626). */
  about?: (area: MapAreaOut) => ReactNode;
}) {
  const id = useId();
  const { day } = useDates();
  const groups = grouped(map, hidden);
  if (groups.length === 0)
    return <Empty>{offered(map).length === 0 ? (then ? NOTHING_THEN : NOTHING) : "Every layer is switched off. Switch one on under Layers."}</Empty>;
  return (
    <div className="flex flex-col gap-5">
      {groups.map(({ layer, places }) => (
        <section key={layer.key} aria-labelledby={`${id}-${layer.key}`}>
          <h3 id={`${id}-${layer.key}`} className="mb-2 flex items-center gap-2 font-display text-base text-gold">
            <Swatch layer={layer.key} />
            {layer.label}
          </h3>
          <ul className="flex flex-col divide-y divide-ash rounded-lg border border-ash bg-dusk">
            {places.map((place) => {
              const name = placeName(place) || "Unnamed";
              const link = recordLink(place, troupeId, map.can_edit);
              const dates = placeDates(place, day);
              const colour = ownColour(place);
              return (
                <li key={`${place.what}-${placeId(place).id}`} aria-label={name} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <div className="flex min-w-48 flex-1 flex-col">
                    <span className="text-parchment wrap-anywhere">{name}</span>
                    <span className="flex items-center gap-1.5 text-mist">
                      {place.what === "pin" && place.pin.pin_type && <TypeIcon type={place.pin.pin_type} />}
                      {colour && <Swatch layer={layer.key} colour={colour} />}
                      {placeWhat(place)}
                    </span>
                    {dates && <span className="text-mist">{dates}</span>}
                    {place.what === "area" && <TerritoryAbout area={place.area} />}
                    {place.what === "area" && about?.(place.area)}
                    {place.what === "pin" && <ControlAbout pin={place.pin} troupeId={troupeId} />}
                  </div>
                  {link && (
                    <Link to={link.to} className="inline-flex min-h-11 items-center text-gold underline hover:text-parchment">
                      {link.label}
                    </Link>
                  )}
                  {onShow && (
                    <Button variant="ghost" className="min-h-11 px-2" aria-label={`Show ${name} on the map`} onClick={() => onShow(place)}>
                      Show on the map
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
