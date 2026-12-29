import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { WhosWhoEntry } from "../../api/types";
import { Avatar } from "../../components/Avatar";
import { Dialog } from "../../components/Dialog";
import { useClanName } from "../../components/ClanNames";
import { LinesVeilsNote } from "../../components/LinesVeils";
import { SubPageTrail } from "../../components/Breadcrumb";
import { Badge, Empty, Input, Loading, PageTabs, Select } from "../../components/ui";
import { LinkButton } from "../../components/LinkButton";
import { useLoaded } from "../../loaded";
import { useSearchParamsUpdate } from "../../useSearchParamsUpdate";
import { RemembrancesPanel } from "../nominations/Remembrances";
import { RepresentedBy } from "./RepresentedBy";
import {
  clanText,
  filterChoices,
  sections,
  WHOS_WHO_NAMES,
  WHOS_WHO_VIEWS,
  whosWhoCrumbs,
  whosWhoHome,
  whosWhoLevel,
  whosWhoLink,
  type Section,
  type WhosWhoFilter,
  type WhosWhoView,
} from "./whosWho";

// The sire lines draw with d3, which only they load (#706, #707).
const SireLines = lazy(() => import("./SireLines").then((m) => ({ default: m.SireLines })));

/**
 * The troupe's Who's Who, or a level of it (#1344): Characters and Sire lines each at an
 * address of its own under the tab's, with the trail back to the Who's Who ("‹Troupe› ›
 * Who's Who ›") above them. The tab's own address shows its characters with no trail, as the
 * Roster's does (#1342). `settings` is the tab's "Settings ›" link into Setup (#1515), under the trail. One the tab
 * doesn't have goes to the tab's own.
 */
export function WhosWhoPage({ troupeId, troupeName, settings }: { troupeId: string; troupeName: string; settings?: ReactNode }) {
  const { "*": rest = "" } = useParams();
  const { search } = useLocation();
  const level = whosWhoLevel(rest);
  if (level === null) return <Navigate to={whosWhoHome(troupeId, search)} replace />;
  return (
    <>
      <SubPageTrail crumbs={whosWhoCrumbs(troupeId, troupeName)} />
      {settings}
      <WhosWhoTab troupeId={troupeId} view={level || "characters"} home={level === ""} />
    </>
  );
}

/**
 * The troupe's Who's Who (issue #264): its active characters for its players and
 * staff, as cards. The court in rank order, one section per clan with a seat, Other
 * for the clans without one, and who is no longer with us, with a jump list, a
 * search by character, player or title, and filters by clan and sect, kept in the
 * address. Or, where the troupe shows them, its sire lines (`view`), a level of its own
 * (#1344): the View links between them keep the filters, and Back returns to the one before.
 */
export function WhosWhoTab({ troupeId, view = "characters", home = true }: { troupeId: string; view?: WhosWhoView; home?: boolean }) {
  const whosWho = useQuery({
    queryKey: ["whos-who", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/whos-who", { params: { path: { troupe_id: troupeId } } })),
  });
  // The clan and sect are in the address, so they go with the View links; the search is typed, so it stays here.
  const [params, setParams, read] = useSearchParamsUpdate();
  const [query, setQuery] = useState("");
  const filter: WhosWhoFilter = { query, clan: params.get("clan") ?? "", sect: params.get("sect") ?? "" };
  const setParam = (key: "clan" | "sect", value: string) =>
    setParams(
      (p) => {
        if (value) p.set(key, value);
        else p.delete(key);
        return p;
      },
      { replace: true },
    );
  const searchOf = (p: URLSearchParams) => (p.toString() ? `?${p.toString()}` : "");
  const kept = searchOf(params);
  const navigate = useNavigate();
  const { hash } = useLocation();
  const named = useClanName();
  const loaded = !!whosWho.data;
  // A link to one character's entry (from the Play View) scrolls to it once it is there.
  useEffect(() => {
    if (loaded && hash && view === "characters") document.getElementById(hash.slice(1))?.scrollIntoView({ block: "center" });
  }, [loaded, hash, view]);

  const whosWhoLoaded = useLoaded(whosWho);
  if (whosWhoLoaded.instead) return whosWhoLoaded.instead;
  const data = whosWhoLoaded.data;
  // The sire lines, where the troupe doesn't show them to this person: its characters instead.
  if (view === "sire-lines" && !data.sire_lines) return <Navigate to={whosWhoHome(troupeId, kept)} replace />;
  const shown = sections(data, filter);
  const choices = filterChoices(data);
  const filtered = filter.query.trim() !== "" || !!filter.clan || !!filter.sect;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-mist">The troupe’s characters, for its players and staff. It is never public.</p>
        <div className="flex flex-wrap items-center gap-2">
          {data.sire_lines && <ViewChoice troupeId={troupeId} home={home} search={kept} now={() => searchOf(read())} />}
          <LinkButton variant="secondary" href={`/print/troupes/${troupeId}/whos-who`} target="_blank" rel="noopener">
            Print
          </LinkButton>
        </div>
      </div>
      {view === "sire-lines" && (
        <Suspense fallback={<Loading />}>
          <SireLines
            troupeId={troupeId}
            open={(node, staff) => {
              if (!node.character_id) return;
              // Staff open the sheet; a player goes back to the entry among the Who's Who's characters.
              if (staff) navigate(`/characters/${node.character_id}`);
              else navigate(`${whosWhoLink(troupeId, "characters", kept)}#c-${node.character_id}`);
            }}
          />
        </Suspense>
      )}
      {view === "characters" && (
        <>
          <div className="flex flex-wrap gap-3">
            <Input
              aria-label="Search the Who's Who"
              placeholder="Character, player or title"
              className="min-w-0 flex-1 basis-56"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Select aria-label="Clan" className="w-auto" value={filter.clan} onChange={(e) => setParam("clan", e.target.value)}>
              <option value="">Every clan</option>
              {choices.clans.map((c) => (
                <option key={c} value={c}>
                  {named(c)}
                </option>
              ))}
            </Select>
            {choices.sects.length > 1 && (
              <Select aria-label="Sect" className="w-auto" value={filter.sect} onChange={(e) => setParam("sect", e.target.value)}>
                <option value="">Every sect</option>
                {choices.sects.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            )}
          </div>
          {shown.length > 1 && (
            <nav aria-label="Jump to" className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
              {shown.map((s) => (
                <a key={s.id} href={`#${s.id}`} className="text-mist underline hover:text-gold">
                  {named(s.title)}
                </a>
              ))}
            </nav>
          )}
          {shown.length === 0 && <Empty>{filtered ? "No one matches." : "No one yet."}</Empty>}
          {shown.map((s) => (
            <WhosWhoSection key={s.id} section={s} seated={data.seated} represent={{ troupeId, canSet: data.can_represent }} />
          ))}
        </>
      )}
    </div>
  );
}

/** Characters or Sire lines, side by side, each a link to its level (#1344), so Back returns to
 * the one before. Each keeps the filters set (`search`, and `now` for one set just before,
 * #1726). On the tab's own address, which shows its characters, Characters is this page. */
function ViewChoice({ troupeId, home, search, now }: { troupeId: string; home: boolean; search: string; now: () => string }) {
  const tabs = WHOS_WHO_VIEWS.map((v) => {
    const own = home && v === "characters";
    const address = (kept: string) => (own ? whosWhoHome(troupeId, kept) : whosWhoLink(troupeId, v, kept));
    return { to: address(search), now: () => address(now()), label: WHOS_WHO_NAMES[v], end: own };
  });
  return <PageTabs label="View" tabs={tabs} className="" />;
}

/** Where an entry in Other says who represents it, and whose the caller may set. */
type Represent = { troupeId: string; canSet: string[] };

function WhosWhoSection({ section, seated, represent }: { section: Section; seated: string[] | null; represent: Represent }) {
  const headingId = `${section.id}-heading`;
  const named = useClanName();
  return (
    <section id={section.id} aria-labelledby={headingId} className="scroll-mt-4">
      <h2 id={headingId} className="mb-1 text-lg text-gold">
        {named(section.title)}
      </h2>
      {section.kind === "court" && <p className="mb-2 text-xs text-mist">Everyone holding a title here, highest first.</p>}
      {section.kind === "other" && (
        <p className="mb-2 text-xs text-mist">
          Clans with no seat at court.{seated && ` Only the ${named(andList(seated))} have one here.`}
        </p>
      )}
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {section.entries.map((e) => (
          // Every character is in one clan section or Other: the place a link to it goes.
          <li key={e.character_id} id={section.kind === "clan" || section.kind === "other" ? `c-${e.character_id}` : undefined} className="scroll-mt-4">
            <EntryCard entry={e} kind={section.kind} seated={seated ?? []} represent={represent} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** For one no longer with us: its remembrances (#471), to read, or for running staff to open. */
function RememberedLink({ entry: e }: { entry: WhosWhoEntry }) {
  const [open, setOpen] = useState(false);
  return (
    <span>
      <button type="button" className="text-gold underline hover:text-parchment" onClick={() => setOpen(true)}>
        {e.remembered ? "Remembrances" : "Open remembrances…"}
      </button>
      <Dialog title={`Remembrances of ${e.name}`} open={open} onClose={() => setOpen(false)}>
        <RemembrancesPanel characterId={e.character_id} name={e.name} />
      </Dialog>
    </span>
  );
}

/** "Brujah, Toreador and Ventrue". */
function andList(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : (items[0] ?? "");
}

/** One character: who it is, who plays it, what it holds here, and what others can see. */
function EntryCard({ entry: e, kind, seated, represent }: { entry: WhosWhoEntry; kind: Section["kind"]; seated: string[]; represent: Represent }) {
  const named = useClanName();
  return (
    <article aria-label={e.name} className="flex h-full gap-3 rounded-lg border border-ash bg-dusk p-3">
      <Avatar name={e.name} picture={e.picture} clan={e.clan} size="md" />
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-display text-base text-parchment">{e.name}</span>
          {e.pronouns && <span className="text-xs text-mist">({e.pronouns})</span>}
        </div>
        <span className="text-mist">
          {named(clanText(e.clan))} · {e.social_age}
        </span>
        <span>
          {e.player_id ? (
            <>
              Played by{" "}
              <Link to={`/players/${e.player_id}`} className="text-parchment underline hover:text-gold">
                {e.player_name}
              </Link>
              {e.player_pronouns && <span className="text-xs text-mist"> ({e.player_pronouns})</span>}
            </>
          ) : (
            <Badge>NPC</Badge>
          )}
        </span>
        {(e.titles.length > 0 || e.visiting || e.carried_source) && (
          <span className="flex flex-wrap gap-1">
            {e.titles.map((t) => (
              <Badge key={t} tone={e.titles.length > 1 && t !== e.active_title ? "mist" : "gold"}>
                {t}
                {e.titles.length > 1 && t === e.active_title && " (active)"}
              </Badge>
            ))}
            {e.visiting && <Badge>{e.visiting_from ? `Visiting from ${e.visiting_from}` : "Visiting"}</Badge>}
            {e.carried_source && <Badge tone="gold">Status from {e.carried_source} tonight</Badge>}
          </span>
        )}
        {e.player_name && <LinesVeilsNote value={e.lines_veils} who={e.player_name} />}
        {kind === "other" && (
          <RepresentedBy troupeId={represent.troupeId} entry={e} seated={seated} canSet={represent.canSet.includes(e.character_id)} />
        )}
        {kind === "departed" && e.left_reason && <span className="text-mist">{e.left_reason}</span>}
        {kind === "departed" && (e.remembered || e.remembrances_openable) && <RememberedLink entry={e} />}
        {(e.visible.length > 0 || e.bans.length > 0 || e.negative.length > 0) && (
          <ul aria-label={`What others see of ${e.name}`} className="mt-1 flex flex-col gap-0.5 border-t border-ash pt-1 text-xs">
            {e.visible.map((v) => (
              <li key={v}>{named(v)}</li>
            ))}
            {e.bans.map((b) => (
              <li key={b} className="text-blood-bright">
                {named(b)}
              </li>
            ))}
            {e.negative.map((n) => (
              <li key={n} className="text-blood-bright">
                Negative status: {n}
              </li>
            ))}
          </ul>
        )}
      </div>
    </article>
  );
}
