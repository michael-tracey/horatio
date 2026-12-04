import { useEffect, useRef, useState, type FocusEvent, type PointerEvent } from "react";
import { Link } from "react-router";
import { TurnedSkull } from "../art/TurnedSkull";

/** How long the turn takes, there and back with its hold: index.css's mark-front and mark-turned. */
export const TURN_MS = 2100;

/** What the mark shows: the bare skull, the skull in its flames, or the turned skull. */
export type MarkState = "rest" | "flames" | "turned";

/**
 * Horatio's name in the header, with its mark, a link home (#1232). At rest the
 * logo's skull alone; pointed at or focused with the keyboard, its flames rise
 * round it; clicked or tapped, it turns sideways into the turned flaming skull
 * (#1231), holds a moment and turns back. A tap shows the flames and the turn
 * together. The click still goes home, as ever, and a click during the turn is
 * let through without starting it again. index.css moves the layers by the
 * mark's data-mark, and keeps them still for reduce motion.
 */
export function HomeLink({ className }: { className: string }) {
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const [turned, setTurned] = useState(false);
  const back = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(back.current), []);

  const state: MarkState = turned ? "turned" : pointed || focused ? "flames" : "rest";
  // A touch has no hover: only a mouse or pen lights the flames by pointing.
  const point = (e: PointerEvent) => e.pointerType !== "touch" && setPointed(true);
  const focus = (e: FocusEvent<HTMLAnchorElement>) => setFocused(e.currentTarget.matches(":focus-visible"));
  // Only starts the turn; it never stops the click going home, so a tap counter
  // (the five-tap easter egg, #927) can listen here too.
  const turn = () => {
    if (turned) return;
    setTurned(true);
    back.current = setTimeout(() => setTurned(false), TURN_MS);
  };

  return (
    <Link
      to="/"
      className={className}
      onPointerEnter={point}
      onPointerLeave={() => setPointed(false)}
      onFocus={focus}
      onBlur={() => setFocused(false)}
      onClick={turn}
    >
      <span className="header-mark" data-mark={state}>
        <span className="mark-front">
          <img className="mark-flames" src="/mark-flames.png" alt="" width={32} height={42} />
          <img className="mark-skull" src="/mark-skull.png" alt="" width={32} height={42} />
        </span>
        <TurnedSkull className="mark-turned" />
      </span>
      Horatio
    </Link>
  );
}
