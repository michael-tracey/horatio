import { useLayoutEffect, useRef, useState } from "react";

/**
 * A name in its page's heading, such as a troupe's (#1335): where a word of it is wider
 * than the page has room for, as "Featherstonehaugh-Cholmondeley" is on a 320px phone
 * with Large text, the short name it goes by instead (a troupe's abbreviation). Its full
 * name stays the heading's accessible name and, as `PageTitle` reads `children`, the
 * page's title.
 *
 * It measures rather than going by the screen's width: whether a name fits depends on its
 * longest word, the text size and what sits beside it, and a short name fits a phone as
 * it is. Whatever it shows may break inside a word as a last resort, so a short name that
 * is the full name (a troupe's made abbreviation that clashes), or is long itself, still
 * fits.
 */
export function HeadingName({ children: name, short }: { children: string; short: string }) {
  const here = useRef<HTMLSpanElement>(null);
  const longest = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);

  useLayoutEffect(() => {
    const at = here.current;
    const word = longest.current;
    if (!at || !word) return;
    // The page's column, whose right edge is as far as the heading may reach.
    const column = at.closest("main") ?? document.documentElement;
    const measure = () => {
      const edge = column.getBoundingClientRect().right - parseFloat(getComputedStyle(column).paddingRight || "0");
      setFits(word.getBoundingClientRect().width <= edge - at.getBoundingClientRect().left + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    // The column on a turned phone or a resized window; the longest word as the text size
    // changes or the heading's font arrives.
    const watch = new ResizeObserver(measure);
    watch.observe(column);
    watch.observe(word);
    return () => watch.disconnect();
  }, [name]);

  const shortened = !fits && short !== name;
  return (
    <span ref={here} className="relative wrap-anywhere">
      {/* The full name at its narrowest without breaking a word: as wide as its longest. Kept
          in a box of no size, so it never widens the page itself, and drawn from an attribute,
          so the name is in the page's text once, as the heading. */}
      <span aria-hidden="true" className="absolute top-0 left-0 h-0 w-0 overflow-hidden">
        <span ref={longest} data-name={name} className="invisible block w-min wrap-normal before:content-[attr(data-name)]" />
      </span>
      {shortened ? (
        <>
          <span aria-hidden="true">{short}</span>
          <span className="sr-only">{name}</span>
        </>
      ) : (
        name
      )}
    </span>
  );
}
