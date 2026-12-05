import { useEffect, useRef, useState, type FocusEvent, type PointerEvent } from "react";
import { Link } from "react-router";

/** How long a tap keeps the flames lit, as it goes home: long enough to see them catch. */
export const TAP_LIT_MS = 900;

/** What the header's mark shows: the bare skull, or the skull with its flames lit. */
export type MarkState = "rest" | "lit";

/**
 * Horatio's name in the header, with its mark, a link home (#1232). At rest the
 * mark is the logo's skull alone, sized and placed as a letter of the name. When a
 * mouse points at it, or keyboard focus reaches it, the logo's flames catch round
 * the skull, then flicker while it stays, and die down when it goes; a tap lights
 * them for a moment as it goes home. index.css draws each by the mark's data-mark,
 * and keeps them still for reduce motion.
 */
export function HomeLink({ className }: { className: string }) {
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tapped, setTapped] = useState(false);
  const touch = useRef(false);
  const out = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(out.current), []);

  const state: MarkState = pointed || focused || tapped ? "lit" : "rest";
  // A touch has no hover: only a mouse or pen lights the flames by pointing.
  const down = (e: PointerEvent) => (touch.current = e.pointerType === "touch");
  const point = (e: PointerEvent) => e.pointerType !== "touch" && setPointed(true);
  const focus = (e: FocusEvent<HTMLAnchorElement>) => setFocused(e.currentTarget.matches(":focus-visible"));
  // A tap lights them for a moment. The click always goes home, never stopped
  // here, so a tap counter (the five-tap easter egg, #927) can listen here too.
  const click = () => {
    if (!touch.current) return;
    setTapped(true);
    clearTimeout(out.current);
    out.current = setTimeout(() => setTapped(false), TAP_LIT_MS);
  };

  return (
    <Link
      to="/"
      className={className}
      onPointerDown={down}
      onPointerEnter={point}
      onPointerLeave={() => setPointed(false)}
      onFocus={focus}
      onBlur={() => setFocused(false)}
      onClick={click}
    >
      <span className="header-mark" data-mark={state}>
        <span className="mark-fire">
          <img className="mark-flames" src="/mark-flames.png" alt="" width={96} height={124} />
        </span>
        <img className="mark-skull" src="/mark-skull.png" alt="" width={96} height={124} />
      </span>
      Horatio
    </Link>
  );
}

/**
 * The logo on the sign-in page and the pages on its shell: the still skull, its
 * flames flickering gently round it (#1232); still for reduce motion. The logo has
 * no lettering, and the name is right under it, so the picture says nothing more.
 */
export function FlickeringLogo({ className }: { className: string }) {
  return (
    <div className={`flickering-logo ${className}`}>
      <img className="logo-flames" src="/logo-flames.webp" alt="" width={384} height={384} />
      <img src="/logo-skull.webp" alt="" width={384} height={384} />
    </div>
  );
}
