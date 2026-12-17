import { useEffect, useId } from "react";
import { loadSignetFonts, styleOf, waxOf, type SealLook } from "./signet";

/**
 * A wax seal (#1475): a blob of wax with an uneven edge, a ring pressed into it and the
 * signet's initial in its style; a plain seal has no initial. Drawn as SVG and text, so it is
 * sharp at any size and needs no pictures.
 */
export function Seal({ look, size = 64, className = "", title }: { look: SealLook; size?: number; className?: string; title?: string }) {
  const id = useId().replace(/:/g, "");
  const wax = waxOf(look.wax);
  const font = styleOf(look.style).font;
  useEffect(loadSignetFonts, []);
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      data-initial={look.initial ?? ""}
      data-wax={look.wax}
      data-style={look.style}
    >
      <defs>
        <radialGradient id={`${id}-wax`} cx="38%" cy="34%" r="70%">
          <stop offset="0%" stopColor={wax.shine} />
          <stop offset="60%" stopColor={wax.wax} />
          <stop offset="100%" stopColor={wax.shadow} />
        </radialGradient>
      </defs>
      {/* The spilled wax, uneven at its edge. */}
      <path
        d="M50 3 C61 2 66 9 74 10 C84 12 86 21 92 28 C98 36 94 44 97 52 C99 62 92 67 90 75 C87 85 78 86 71 92 C63 98 55 94 47 97 C37 99 32 92 24 89 C14 85 13 76 8 69 C2 60 6 53 3 45 C1 35 9 30 12 22 C16 13 25 12 32 7 C39 3 44 4 50 3 Z"
        fill={`url(#${id}-wax)`}
      />
      {/* The press: a ring, and the initial inside it. */}
      <circle cx="50" cy="50" r="33" fill="none" stroke={wax.shadow} strokeWidth="3" opacity="0.7" />
      <circle cx="50" cy="50" r="30" fill="none" stroke={wax.shine} strokeWidth="1" opacity="0.5" />
      {look.initial && (
        <text x="50" y="51" textAnchor="middle" dominantBaseline="central" fontFamily={font} fontWeight={700} fontSize="40" fill={wax.shadow} stroke={wax.shine} strokeWidth="0.8" paintOrder="stroke">
          {look.initial}
        </text>
      )}
    </svg>
  );
}
