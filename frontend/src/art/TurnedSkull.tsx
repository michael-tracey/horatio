import { TURNED_SKULL } from "./turnedSkull";

/*
 * The turned flaming skull (#1231): the logo's skull turned away, its flames
 * streaming back. It shows where something has gone or Horatio can't do a thing:
 * the error screen, Needs a connection, signing out, and the Flying skull loading
 * animation. Drawn inline, with nothing to download, so it shows offline and
 * before the app has loaded. In the logo's own colours, whatever the theme.
 */

const RED = "#a3253a";
const BONE = "#ece3d3";
const NIGHT = "#141016";

/** Its shapes, to go in an SVG: the flames behind, the skull with its night outline, its eye and nose. */
export function TurnedSkullShapes({ flamesClassName }: { flamesClassName?: string }) {
  return (
    <>
      <path className={flamesClassName} fill={RED} d={TURNED_SKULL.flames} />
      <path fill={BONE} stroke={NIGHT} strokeWidth={TURNED_SKULL.outline} strokeLinejoin="round" paintOrder="stroke" d={TURNED_SKULL.skull} />
      <path fill={NIGHT} d={TURNED_SKULL.holes} />
    </>
  );
}

/** The skull on its own, sized by `className`. A picture only: the words beside it say what happened. */
export function TurnedSkull({ className = "" }: { className?: string }) {
  return (
    <svg viewBox={`0 0 ${TURNED_SKULL.width} ${TURNED_SKULL.height}`} className={`turned-skull ${className}`} aria-hidden="true" focusable="false">
      <TurnedSkullShapes />
    </svg>
  );
}
