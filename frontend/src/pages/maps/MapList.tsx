import { useId } from "react";
import { Link } from "react-router";
import type { MapOut } from "../../api/types";
import { Toggle } from "../../components/Toggle";
import { Button, Empty } from "../../components/ui";
import { useDates } from "../../dates";
import { claimDates, counted, grouped, offered, placeId, placeName, placeWhat, recordLink, type Chosen, type LayerKey } from "./mapLayers";
import { Swatch } from "./mapParts";

/** A switch for each layer the viewer has, with its mark and how many it holds. */
export function LayerSwitches({ map, hidden, onSwitch }: { map: MapOut; hidden: ReadonlySet<LayerKey>; onSwitch: (key: LayerKey, on: boolean) => void }) {
  const layers = offered(map);
  if (layers.length === 0) return <Empty>Nothing is marked on this map yet.</Empty>;
  return (
    <div role="group" aria-label="Layers" className="flex flex-col">
      {layers.map((l) => (
        <Toggle
          key={l.key}
          end
          aria-label={l.label}
          className="min-h-11"
          label={
            <span className="flex items-center gap-2">
              <Swatch layer={l.key} />
              <span>{l.label}</span>
              <span className="text-mist">{counted(map, l.key)}</span>
            </span>
          }
          checked={!hidden.has(l.key)}
          onChange={(on) => onSwitch(l.key, on)}
        />
      ))}
    </div>
  );
}

/**
 * The List (#1521): the same places as the map, in words, by layer, for a screen
 * reader and as the quick view on a small phone. It follows the layer switches.
 * Where the map can be drawn, Show on the map goes back to it with the place chosen.
 */
export function MapList({
  map,
  hidden,
  troupeId,
  onShow,
}: {
  map: MapOut;
  hidden: ReadonlySet<LayerKey>;
  troupeId: string;
  onShow?: (chosen: Chosen) => void;
}) {
  const id = useId();
  const { day } = useDates();
  const groups = grouped(map, hidden);
  if (groups.length === 0)
    return <Empty>{offered(map).length === 0 ? "Nothing is marked on this map yet." : "Every layer is switched off. Switch one on under Layers."}</Empty>;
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
              const dates = place.what === "area" ? claimDates(place.area, day) : "";
              return (
                <li key={`${place.what}-${placeId(place).id}`} aria-label={name} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <div className="flex min-w-48 flex-1 flex-col">
                    <span className="text-parchment wrap-anywhere">{name}</span>
                    <span className="text-mist">{placeWhat(place)}</span>
                    {dates && <span className="text-mist">{dates}</span>}
                  </div>
                  {link && (
                    <Link to={link.to} className="inline-flex min-h-11 items-center text-gold underline hover:text-parchment">
                      {link.label}
                    </Link>
                  )}
                  {onShow && (
                    <Button variant="ghost" className="min-h-11 px-2" aria-label={`Show ${name} on the map`} onClick={() => onShow(placeId(place))}>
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
