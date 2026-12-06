import { Link, useLocation } from "react-router";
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
 * ("← At game"), so the whole trail doesn't crowd the line (#1325). `print` for a print
 * page's bar, as `BackLink`'s `print`.
 */
export function Breadcrumb({ crumbs, print = false, className = "" }: { crumbs: Crumb[]; print?: boolean; className?: string }) {
  const parent = crumbs.at(-1);
  return (
    <nav aria-label="Breadcrumb" className={`min-w-0 ${className}`}>
      {parent && <BackLink print={print} label={parent.label} to={parent.to} className="sm:hidden" />}
      {/* On a print page, black on grey whatever the theme, its links underlined, as `BackLink`'s there. */}
      <ol className={`flex flex-wrap items-center gap-x-1.5 text-sm max-sm:hidden ${print ? "" : "text-mist"}`}>
        {crumbs.map((c) => (
          <li key={c.to} className="flex min-w-0 items-center gap-x-1.5">
            <Link to={c.to} className={`inline-flex min-h-10 min-w-0 items-center ${print ? "underline" : "hover:text-parchment"}`}>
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

/** The way back to one of a troupe's tabs from a page under it (#1344): the troupe, then the
 * tab, named `label`, at `path` under the troupe's address ("bonds"). Each area's own helper
 * (`bondsCrumbs`, `approvalsCrumbs`...) is built on this. */
export function tabCrumbs(troupeId: string, troupeName: string | undefined, label: string, path: string): Crumb[] {
  return [...troupeCrumbs(troupeId, troupeName), { label, to: `/troupes/${troupeId}/${path}` }];
}

/**
 * The trail on a tab's sub-pages (#1344), from the tab's crumbs: shown under the tab's own
 * address, the last crumb's, and not at it. The tab's landing page, where it opens, needs
 * none, as the Roster's own doesn't (#1342): the troupe's heading and its open tab say where it is.
 */
export function SubPageTrail({ crumbs, className = "mb-1" }: { crumbs: Crumb[]; className?: string }) {
  const { pathname } = useLocation();
  const tab = crumbs.at(-1)?.to;
  if (tab === undefined || pathname.replace(/\/$/, "") === tab) return null;
  return <Breadcrumb crumbs={crumbs} className={className} />;
}

/** The way back from a troupe's scenes and game nights: the troupe, then its At game tab. */
export function atGameCrumbs(troupeId: string, troupeName: string | undefined): Crumb[] {
  return [...troupeCrumbs(troupeId, troupeName), { label: "At game", to: `/troupes/${troupeId}/at-game` }];
}
