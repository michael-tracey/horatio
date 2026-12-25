import { useId } from "react";
import { Link } from "react-router";
import type { MapOut, MapPinOut } from "../../api/types";
import { Button, Select } from "../../components/ui";
import { useDates } from "../../dates";
import { controlText, flagShapes, flagsOf, type Controller } from "./controllers";
import { strength } from "./mapLayers";

/*
 * Who controls each location on the map (#1655), for the staff who are sent it: the flags on
 * a picture map's pins, the words on the card and in the List, and showing what one of them
 * holds. Nobody else's map has any of it to show (horatio.maps.sees_control).
 */

function Flags({ colours }: { colours: readonly (string | null)[] }) {
  const { pole, flags } = flagShapes(colours.length);
  return (
    <>
      <path d={pole} fill="none" stroke="var(--color-night)" strokeWidth={4} />
      <path d={pole} fill="none" stroke="var(--color-parchment)" strokeWidth={2} />
      {flags.map((d, i) => (
        <path
          key={i}
          data-flag={colours[i] ?? "empty"}
          d={d}
          fill={colours[i] ?? "var(--color-night)"}
          stroke={colours[i] ? "var(--color-night)" : "var(--color-parchment)"}
          strokeWidth={1.5}
          strokeLinejoin="round"
        />
      ))}
    </>
  );
}

/** On a picture map's pin: its flags, over the top of its mark. `px` is a screen pixel in the picture's own. The pin says it in words. */
export function PinFlags({ pin, x, top, px, faded = 0 }: { pin: Pick<MapPinOut, "control">; x: number; top: number; px: number; faded?: number }) {
  const colours = flagsOf(pin);
  if (!colours.length) return null;
  return (
    <g aria-hidden transform={`translate(${x},${top}) scale(${px})`} opacity={faded ? strength(faded) : undefined}>
      <Flags colours={colours} />
    </g>
  );
}

/** The flags at the size of a line of text, beside a name among the layers and in the List. `named`, with the words they stand for. */
export function FlagSwatch({ pin, named = false }: { pin: Pick<MapPinOut, "control" | "when">; named?: boolean }) {
  const colours = flagsOf(pin);
  if (!colours.length) return null;
  const words = controlText(pin);
  return (
    <svg viewBox="-3 -24 21 26" className="h-5 w-4 shrink-0" {...(named ? { role: "img", "aria-label": words } : { "aria-hidden": true })}>
      {named && <title>{words}</title>}
      <Flags colours={colours} />
    </svg>
  );
}

/** On a location's card and in the List: who controls it and since when, where that is known, and the quests under way there. */
export function ControlAbout({ pin, troupeId }: { pin: MapPinOut; troupeId: string }) {
  const { day } = useDates();
  const words = controlText(pin);
  const { quests } = pin;
  return (
    <>
      {words && (
        <p className="flex items-start gap-1.5 text-parchment">
          <FlagSwatch pin={pin} />
          <span className="min-w-0 wrap-anywhere">
            {words}
            {pin.control?.since && <span className="text-mist">, since {day(pin.control.since)}</span>}
          </span>
        </p>
      )}
      {quests.length > 0 && (
        <ul aria-label="Quests under way here" className="flex flex-col">
          {quests.map((q) => (
            <li key={q.id}>
              <Link to={`/troupes/${troupeId}/quests/${q.id}`} className="inline-flex min-h-11 items-center text-gold underline wrap-anywhere hover:text-parchment">
                Quest under way: {q.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Among the layers: whose locations to show, everyone's to begin with, and what the flags mean. */
export function ChooseController({ everyone, chosen, onChoose }: { everyone: readonly Controller[]; chosen: Controller | null; onChoose: (who: Controller | null) => void }) {
  const id = useId();
  // Whoever was chosen stays so on a day they held nothing.
  const all = chosen && !everyone.some((c) => c.key === chosen.key) ? [chosen, ...everyone] : everyone;
  if (!all.length) return null;
  return (
    <div className="mt-2 flex flex-col gap-1 border-t border-ash pt-3 text-sm">
      <label htmlFor={id}>Controlled by</label>
      <Select id={id} aria-describedby={`${id}-hint`} className="min-h-11" value={chosen?.key ?? ""} onChange={(e) => onChoose(all.find((c) => c.key === e.target.value) ?? null)}>
        <option value="">Anyone or no one</option>
        {all.map((c) => (
          <option key={c.key} value={c.key}>
            {c.name}
          </option>
        ))}
      </Select>
      <p id={`${id}-hint`} className="text-xs text-mist">
        A location someone controls has a flag, in their clan's colour, and a second for whoever shares it. An empty flag is for no clan, or one not known for that day. Players see none of this.
      </p>
    </div>
  );
}

/** Over the map while it shows one controller's locations alone: whose, how many, and the way back to all. */
export function ControllerBar({ who, map, onClear }: { who: Controller; map: MapOut; onClear: () => void }) {
  const count = map.pins.filter((p) => p.location_id).length;
  return (
    <section aria-label="Controlled by" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-ash bg-dusk p-3 text-sm">
      <p className="min-w-48 flex-1 text-parchment">
        Only what <strong className="font-display text-base text-gold wrap-anywhere">{who.name}</strong> controls: {count === 0 ? "nothing on this map" : count === 1 ? "1 location" : `${count} locations`}
      </p>
      <Button variant="secondary" className="min-h-11" onClick={onClear}>
        Show every location
      </Button>
    </section>
  );
}
