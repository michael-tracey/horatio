import { Fragment, type ReactNode } from "react";
import { useParams } from "react-router";

/**
 * A page for one thing its address names (`by`, such as "characterId"), started afresh for
 * another (#1666). The router shows the same page for every address of a route, so what was
 * typed or opened for one would stay on screen, and be saved, for the next. Moving within
 * the page, where the id stays the same, keeps it as it is.
 */
export function Afresh({ by, children }: { by: string; children: ReactNode }) {
  return <Fragment key={useParams()[by]}>{children}</Fragment>;
}
