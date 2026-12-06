import { Link } from "react-router";
import { BackLink } from "./BackLink";

export type Crumb = { label: string; to: string };

/**
 * Where a page sits, as one quiet line of links back up (#777): "‹Troupe› › At
 * game ›" above a scene or a game night, the page's own heading following it.
 * As many levels as the page sits under (#1342), each area's from its own helper
 * (`atGameCrumbs`, `rosterCrumbs`) built on its parent's, so a page further down
 * adds its level to the trail above it rather than writing that trail out again.
 * Only the way back: the page names itself, so this adds nothing to the tab's
 * title. On a phone, only the way to the page just above, as `BackLink`'s chip
 * ("← At game"), so the whole trail doesn't crowd the line (#1325).
 */
export function Breadcrumb({ crumbs, className = "" }: { crumbs: Crumb[]; className?: string }) {
  const parent = crumbs.at(-1);
  return (
    <nav aria-label="Breadcrumb" className={`min-w-0 ${className}`}>
      {parent && <BackLink label={parent.label} to={parent.to} className="sm:hidden" />}
      <ol className="flex flex-wrap items-center gap-x-1.5 text-sm text-mist max-sm:hidden">
        {crumbs.map((c) => (
          <li key={c.to} className="flex min-w-0 items-center gap-x-1.5">
            <Link to={c.to} className="inline-flex min-h-10 min-w-0 items-center hover:text-parchment">
              <span className="truncate">{c.label}</span>
            </Link>
            <span aria-hidden="true">›</span>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** The way back to a troupe from a page inside it: the troupe, named plainly until its name has loaded. */
export function troupeCrumbs(troupeId: string, troupeName: string | undefined): Crumb[] {
  return [{ label: troupeName ?? "Troupe", to: `/troupes/${troupeId}` }];
}

/** The way back from a troupe's scenes and game nights: the troupe, then its At game tab. */
export function atGameCrumbs(troupeId: string, troupeName: string | undefined): Crumb[] {
  return [...troupeCrumbs(troupeId, troupeName), { label: "At game", to: `/troupes/${troupeId}/at-game` }];
}
