import type { MouseEvent } from "react";
import { Link, useNavigate, type LinkProps } from "react-router";

/** Where a link goes: `to` as the page was drawn, and `now` as its choices are when it is followed. */
export type LinkTo = { to: string; now?: () => string };

/**
 * For a link's `onClick`: a plain click made before the page redraws goes where the link
 * would then go, so a choice made just before isn't dropped (#1726). Every other click, such
 * as one for a new tab, is left to the browser, with the address drawn.
 */
export function useFollowNow(): (link: LinkTo) => (e: MouseEvent<HTMLAnchorElement>) => void {
  const navigate = useNavigate();
  return ({ to, now }) =>
    (e) => {
      if (!now || e.button !== 0 || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
      const at = now();
      if (at === to) return;
      e.preventDefault();
      // A link to the page's own address adds nothing for Back to return to, as with any Link.
      navigate(at, { replace: new URL(at, window.location.href).href === window.location.href });
    };
}

/** A `Link` to an address that carries the page's choices. */
export function LinkNow({ to, now, ...rest }: LinkTo & Omit<LinkProps, "to" | "onClick">) {
  const follow = useFollowNow();
  return <Link {...rest} to={to} onClick={follow({ to, now })} />;
}
