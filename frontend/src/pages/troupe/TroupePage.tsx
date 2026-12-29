import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import { Afresh } from "../../components/Afresh";
import { Avatar } from "../../components/Avatar";
import { HeadingName } from "../../components/HeadingName";
import { NotOpenHere } from "../../components/NotOpenHere";
import { Badge, GroupedTabs, Loading, PageTitle } from "../../components/ui";
import { ApprovalsPages } from "./ApprovalsTab";
import { BondsPages } from "./BondsPages";
import { BoonsPages } from "./BoonsPages";
import { DowntimesPage } from "./CyclesTab";
import { EquipmentTab } from "./EquipmentTab";
import { FeedingTerritories } from "./FeedingTerritories";
import { GameNightPage } from "./GameNight";
import { HouseRulesTab } from "./HouseRulesTab";
import { InfluenceLogTab } from "./InfluenceLogTab";
import { LinesVeilsTab } from "./LinesVeilsTab";
import { LocationsTab } from "./LocationsTab";
import { LogTab } from "./LogTab";
import { StockNpcBuilder } from "./StockNpcBuilder";
import { OldWorkLink, WorkTab } from "./WorkTab";
import { PostsSection } from "../news/PostsSection";
import { useGlance } from "../news/queries";
import { NominationsFooter } from "../nominations/NominationsFooter";
import { NominationsTab } from "../nominations/NominationsTab";
import { OverviewTab } from "./OverviewTab";
import { PlayersTab } from "./PlayersTab";
import { QuestsTab } from "./QuestsTab";
import { JoinTroupe, PlayHere } from "./PlayHere";
import { PlayTab } from "./PlayTab";
import { RequestsTab } from "./RequestsTab";
import { TroupeConversations } from "../conversations/TroupeConversations";
import { TroupeLetters } from "../letters/TroupeLetters";
import { abilities, roleLabel } from "./roles";
import { RosterPage } from "./RosterTab";
import { seesRoster } from "./roster";
import { TroupeImportPage } from "./TroupeImport";
import { SettingPages } from "./SettingTab";
import { SettingsLink } from "./SettingsLink";
import { SetupPage, useSetup } from "./SetupPage";
import { setupLinks, type SettingKey } from "./setupRegistry";
import { SharedBackgroundsTab } from "./SharedBackgroundsTab";
import { StaffTab } from "./StaffTab";
import { statusLink } from "../rules/rulesBrowser";
import { TablesTab } from "./TablesTab";
import { TitlesTab } from "./TitlesTab";
import { useRecentTabs } from "./recentTabs";
import { troupeTabGroups } from "./troupeTabs";
import { StaffTroupeFrame } from "./TroupeNav";
import { useWaiting } from "./WaitingList";
import { tabCounts } from "./waiting";
import { WhosWhoPage } from "./WhosWhoTab";
import { XpAwardsTab } from "./XpAwardsTab";
import { useCustodian, useCustodianOn } from "../../custodianAccess";
import { useLoaded } from "../../loaded";

// The court over time (#712) draws with the chart kit, so d3 loads only when it is opened.
const CourtTab = lazy(() => import("./CourtTab").then((m) => ({ default: m.CourtTab })));
// The chronicle (#711) too.
const ChronicleTab = lazy(() => import("./ChronicleTab").then((m) => ({ default: m.ChronicleTab })));
// A downtime cycle's pages (#776), as they loaded apart when they were a page of their own.
const CyclePage = lazy(() => import("./CyclePage").then((m) => ({ default: m.CyclePage })));
// The web of obligation (#709) draws with the chart kit too.
const ObligationWeb = lazy(() => import("./ObligationWeb").then((m) => ({ default: m.ObligationWeb })));
// The domain's maps (#1521), apart: a world map brings MapLibre with it.
const MapPage = lazy(() => import("../maps/MapPage").then((m) => ({ default: m.MapPage })));
// Reading pasted stat blocks (#1693), which few open.
const PasteNpcsPage = lazy(() => import("../pasteNpcs/PasteNpcsPage").then((m) => ({ default: m.PasteNpcsPage })));

export function TroupePage() {
  const { troupeId = "" } = useParams();
  const { pathname } = useLocation();
  const custodianOn = useCustodianOn();
  const custodian = useCustodian();
  const troupe = useQuery({
    queryKey: ["troupe", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupeId } } })),
  });
  // What waits on the staff member, for the tab counts: the same lines as About's
  // Waiting on you, so the two agree.
  const staff = troupe.data ? abilities(troupe.data.my_role, custodianOn).staff : false;
  const waiting = useWaiting(troupeId, staff && !troupe.data?.archived);
  const counts = tabCounts(waiting.data);
  // What its members haven't read of its news (#510) and its announcements (#511), each counted apart.
  const glance = useGlance(troupeId, !!troupe.data?.whos_who && !troupe.data.archived);
  // Characters built to its rules whose players haven't asked to join yet (#774).
  const running = troupe.data ? abilities(troupe.data.my_role, custodianOn).running : false;
  const building = useQuery({
    queryKey: ["builds-count", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/builds/count", { params: { path: { troupe_id: troupeId } } })),
    enabled: running && !troupe.data?.archived,
  });

  // Whether the troupe has a map yet (#1524): those who don't keep its maps get a Map tab once it
  // has one. The map page reads the same list. Not for the custodian reading a troupe they aren't
  // in with custodian access off, to whom its maps aren't open: asking would offer to switch it on.
  const member = !!troupe.data && (!!troupe.data.my_role || troupe.data.my_characters.length > 0);
  const maps = useQuery({
    queryKey: ["maps", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/maps", { params: { path: { troupe_id: troupeId } } })),
    enabled: !!troupe.data && !running && (!troupe.data.archived || custodianOn) && (!custodian || member),
  });

  // Setup's sections, nested under it in the sidebar with how many of their settings differ (#1515).
  const readsSetup = !!troupe.data && (running || (custodian && !troupe.data.archived));
  const setup = useSetup(troupeId, readsSetup);
  const groups = troupe.data
    ? troupeTabGroups(
        troupe.data,
        abilities(troupe.data.my_role, custodianOn),
        {
          ...counts,
          newsUnread: glance.data?.news_unread,
          announcementsUnread: glance.data?.announcements_unread,
          maps: maps.data?.length,
          setup: readsSetup ? setupLinks({ troupe: troupe.data, setup: setup.data }, abilities(troupe.data.my_role, custodianOn)) : undefined,
        },
        custodian,
      )
    : [];
  // The tabs opened last here, for the top of the phone's list (#1048).
  const recent = useRecentTabs(
    troupeId,
    groups.flatMap((g) => g.tabs),
    !!troupe.data && (!troupe.data.archived || custodianOn),
  );

  const loaded = useLoaded(troupe);
  if (loaded.instead) return loaded.instead;
  const t = loaded.data;
  const can = abilities(t.my_role, custodianOn);
  const base = `/troupes/${t.id}`;
  // A working tab's settings are in Setup, its "Settings ›" opening their card there (#1515).
  const settings = can.running;
  const settingsLink = (setting: SettingKey) => settings && <SettingsLink troupeId={t.id} setting={setting} />;
  // The custodian reads the troupe's Setup with custodian access off, as its storytellers
  // see it: saving a change asks to switch it on (#1320).
  const readsSettings = can.running || (custodian && !t.archived);
  const changesSettings = can.storyteller || (custodian && !t.archived);
  const banner = t.banner && (
    <img
      src={`${t.banner}/1500.webp`}
      srcSet={`${t.banner}/750.webp 750w, ${t.banner}/1500.webp 1500w`}
      sizes="(min-width: 64rem) 64rem, 100vw"
      alt=""
      className="mb-4 aspect-[3/1] w-full rounded-lg border border-ash object-cover"
    />
  );
  const heading = (
    <PageTitle actions={t.my_role && <Badge tone="gold">{roleLabel(t.my_role)}</Badge>} subtitle={t.archived ? "Archived" : undefined}>
      <span className="inline-flex items-center gap-3">
        {t.portrait && <Avatar name={t.name} picture={t.portrait} size="sm" />}
        <HeadingName short={t.abbreviation}>{t.name}</HeadingName>
      </span>
    </PageTitle>
  );
  const page = (
    <>
      {!can.staff && !t.archived && <PlayHere troupe={t} />}
      <Routes>
        <Route index element={<OverviewTab troupe={t} can={can} />} />
        {/* Request to join, from the troupe's public profile (#1192), through signing up if need be. */}
        <Route path="join" element={<JoinTroupe troupe={t} />} />
        {/* The profile is on the Overview now (#781). */}
        <Route path="profile" element={<Navigate to={base} replace />} />
        {/* The house rules as players read them (#782); for running staff, a preview of that, changed in Setup (#1515). */}
        <Route path="house-rules" element={<HouseRulesTab troupe={t} staff={readsSettings} />} />
        <Route path="setting/*" element={<SettingPages troupeId={t.id} troupeName={t.name} staff={can.running} bible={can.running && !t.archived} />} />
        {/* The status reference moved into the Rulebook, with this troupe chosen (#787). */}
        <Route path="status" element={<Navigate to={statusLink(t.id)} replace />} />
        {t.whos_who && !t.archived && <Route path="news/*" element={<PostsSection troupeId={t.id} kind="news" writes={can.running} proposes={can.staff && !can.running} />} />}
        {/* Announcements are written by storytellers and assistant storytellers only: narrators read them, as players do. */}
        {t.whos_who && !t.archived && <Route path="announcements/*" element={<PostsSection troupeId={t.id} kind="announcement" writes={can.running} proposes={false} />} />}
        {can.staff && <Route path="staff" element={<StaffTab troupe={t} canManage={can.storyteller} />} />}
        {/* Its characters, and its Characters and Sire lines each a level below it (#1344). */}
        {t.whos_who && (
          <Route
            path="whos-who/*"
            element={<WhosWhoPage troupeId={t.id} troupeName={t.name} settings={settingsLink("whosWho")} />}
          />
        )}
        {t.nominations && (
          <Route path="nominations" element={<NominationsTab troupeId={t.id} canStar={can.running} nominations={!!t.player_nominations} remembrances={!!t.remembrances} />} />
        )}
        {(can.running || (t.whos_who && t.chronicle_players)) && (
          <Route
            path="chronicle"
            element={
              <Suspense fallback={<Loading />}>
                <ChronicleTab troupeId={t.id} />
              </Suspense>
            }
          />
        )}
        {can.running && <Route path="log" element={<LogTab troupeId={t.id} />} />}
        {can.running && (
          <Route
            path="approvals/*"
            element={
              <ApprovalsPages
                troupeId={t.id}
                troupeName={t.name}
                live={!t.archived}
                building={building.data?.count}
                settings={settingsLink("backstoryRules")}
              />
            }
          />
        )}
        {/* The Roster, the troupe's player characters, with its Settings button; and the NPCs, a page of their own (#1516). */}
        {can.running && (
          <Route
            path="roster"
            element={<RosterPage troupeId={t.id} list="characters" settings={settingsLink("stockNpcs")} canEmail={can.storyteller} />}
          />
        )}
        {can.running && <Route path="npcs" element={<RosterPage troupeId={t.id} list="npcs" canEmail={can.storyteller} />} />}
        {/* A narrator or player with NPCs assigned to them sees those alone (#1341). */}
        {!can.running && !t.archived && seesRoster(false, t.my_npcs) && <Route path="npcs" element={<RosterPage troupeId={t.id} list="npcs" assigned />} />}
        {can.running && !t.archived && <Route path="npcs/paste" element={<PasteNpcsPage troupeId={t.id} />} />}
        {can.running && !t.archived && <Route path="roster/import" element={<TroupeImportPage troupeId={t.id} />} />}
        {can.running && <Route path="players" element={<PlayersTab troupeId={t.id} />} />}
        {can.staff && <Route path="lines-and-veils" element={<LinesVeilsTab troupeId={t.id} />} />}
        {can.running && <Route path="equipment" element={<EquipmentTab troupeId={t.id} troupeName={t.name} />} />}
        {can.running && <Route path="shared-backgrounds/*" element={<SharedBackgroundsTab troupeId={t.id} />} />}
        {can.running && <Route path="npcs/:characterId" element={<Afresh by="characterId"><StockNpcBuilder troupeId={t.id} troupeName={t.name} /></Afresh>} />}
        {can.running && (
          <Route
            path="at-game"
            element={
              <>
                {settingsLink("playTabs")}
                <PlayTab troupeId={t.id} />
              </>
            }
          />
        )}
        {can.running && <Route path="award-xp" element={<XpAwardsTab troupeId={t.id} />} />}
        {can.staff && t.at_game_requests && <Route path="requests" element={<RequestsTab troupeId={t.id} />} />}
        {can.running && <Route path="conversations" element={<TroupeConversations troupeId={t.id} />} />}
        {can.running && <Route path="letters" element={<TroupeLetters troupeId={t.id} />} />}
        {can.running && <Route path="games/:gameId" element={<Afresh by="gameId"><GameNightPage troupeId={t.id} /></Afresh>} />}
        {can.running && <Route path="titles" element={<TitlesTab troupeId={t.id} />} />}
        {(can.running || (t.whos_who && t.court_history_players)) && (
          <Route
            path="court-over-time"
            element={
              <Suspense fallback={<Loading />}>
                <CourtTab troupeId={t.id} />
              </Suspense>
            }
          />
        )}
        {can.running && t.boons && (
          <Route
            path="boons/*"
            element={
              <BoonsPages
                troupeId={t.id}
                troupeName={t.name}
                holdsReview={t.boon_review}
                settings={settingsLink("boonLedger")}
              />
            }
          />
        )}
        {can.running && (t.blood_bonds ?? "off") !== "off" && (
          <Route
            path="bonds/*"
            element={<BondsPages troupeId={t.id} troupeName={t.name} settings={settingsLink("bloodBonds")} />}
          />
        )}
        {/* The standings and statistics were tabs of their own until they joined Boons (#780). */}
        <Route path="boon-standings" element={<Navigate to={`${base}/boons/standings`} replace />} />
        <Route path="boon-statistics" element={<Navigate to={`${base}/boons/statistics`} replace />} />
        {can.running && (
          <Route
            path="web-of-obligation"
            element={
              <Suspense fallback={<Loading />}>
                <ObligationWeb troupeId={t.id} boonsOn={!!t.boons} bondsOn={(t.blood_bonds ?? "off") !== "off"} />
              </Suspense>
            }
          />
        )}
        {can.running && <Route path="downtimes" element={<DowntimesPage troupeId={t.id} />} />}
        {can.staff && (
          <Route
            path="downtimes/:cycleId/*"
            element={
              <Suspense fallback={<Loading />}>
                <Afresh by="cycleId">
                  <CyclePage troupeId={t.id} troupeName={t.name} clanName={t.assamite_name} running={can.running} />
                </Afresh>
              </Suspense>
            }
          />
        )}
        {can.staff && <Route path="my-work" element={<WorkTab troupeId={t.id} />} />}
        {can.staff && <Route path="fill-tables" element={<TablesTab troupeId={t.id} canEdit={can.running} />} />}
        {can.running && <Route path="influence-log/*" element={<InfluenceLogTab troupeId={t.id} troupeName={t.name} />} />}
        {can.running && (
          <Route
            path="locations/*"
            element={
              <>
                {settingsLink("locationOptions")}
                <LocationsTab troupeId={t.id} questsOn={t.quests_enabled} />
              </>
            }
          />
        )}
        {/* Who holds which feeding territory changes in play, as the Authority proclaims it (#1515):
            a page of its own under City (#1524), while the troupe plays territories. Its members
            read it (#1623), as the domain knows who holds what. */}
        {(can.running || t.whos_who) && t.feeding !== "off" && t.feeding_territories && (
          <Route
            path="feeding-territories"
            element={
              <>
                {settingsLink("feeding")}
                <FeedingTerritories troupeId={t.id} canManage={!t.archived && (can.storyteller || t.my_role === "assistant_storyteller")} />
              </>
            }
          />
        )}
        <Route path="map" element={<Suspense fallback={<Loading />}><MapPage troupeId={t.id} running={can.running} territories={t.feeding !== "off" && t.feeding_territories} /></Suspense>} />
        {can.staff && t.quests_enabled && (
          <Route
            path="quests/*"
            element={
              <QuestsTab
                troupeId={t.id}
                troupeName={t.name}
                running={can.running}
                settings={settingsLink("quests")}
              />
            }
          />
        )}
        {/* Every option of the troupe, by what the storyteller is doing (#1515). */}
        {readsSettings && (
          <Route
            path="setup/*"
            element={<SetupPage troupe={t} can={can} canEdit={changesSettings && !t.archived} canEditRules={changesSettings} />}
          />
        )}
        {/* The status reference was a part of Rules, then the Troupe group's Status tab, before the Rulebook. */}
        <Route path="rules/status" element={<Navigate to={statusLink(t.id)} replace />} />
        {/* An old work/:cycleId link goes to the cycle's own My work (#789). */}
        {can.staff && <Route path="work/:cycleId" element={<OldWorkLink troupeId={t.id} />} />}
        {/* Every tab's address became its name, and four tabs became parts of others (#1048): the old addresses, kept for good. */}
        {Object.entries(MOVED).map(([from, to]) => (
          <Route key={from} path={`${from}/*`} element={<Moved to={`${base}/${to}`} />} />
        ))}
        {/* A tab not open to them, or no such tab (#907). */}
        <Route path="*" element={<NotOpenHere name={t.name} to={base} />} />
      </Routes>
      {/* Every starred nomination, for the troupe's players and staff (#470). */}
      {t.nominations && t.player_nominations && <NominationsFooter troupeId={t.id} />}
    </>
  );

  // Staff, and the custodian reading the troupe, find its pages in a sidebar, and on a phone
  // in a top bar, a bottom bar and a menu (#1517). The banner is the Overview's alone there,
  // and on a phone the top bar names the troupe in place of the heading.
  if (can.staff || custodian)
    return (
      <StaffTroupeFrame
        troupe={t}
        can={can}
        role={t.my_role ? roleLabel(t.my_role) : "Custodian"}
        groups={groups}
        recent={recent}
        heading={
          <>
            {pathname.replace(/\/$/, "") === base && banner}
            <div className="max-md:sr-only">{heading}</div>
          </>
        }
      >
        {page}
      </StaffTroupeFrame>
    );
  // Players keep the troupe's tabs in groups, the section picker on a phone.
  return (
    <>
      {banner}
      {heading}
      <GroupedTabs label="Troupe sections" groups={groups} recent={recent} />
      {page}
    </>
  );
}

/**
 * The old address of each tab whose address became its name, or that became a part of
 * another tab (#1048), and where it is now, under the troupe. Kept for good: links in old
 * emails, bell messages, Discord posts and bookmarks still land.
 */
export const MOVED: Record<string, string> = {
  "story-bible": "setting/story-bible",
  "being-built": "approvals/being-built",
  "news-agencies": "news/agencies",
  characters: "roster",
  "lines-veils": "lines-and-veils",
  shared: "shared-backgrounds",
  play: "at-game",
  xp: "award-xp",
  court: "court-over-time",
  obligations: "web-of-obligation",
  work: "my-work",
  tables: "fill-tables",
  influence: "influence-log",
};

/** An old address: the same place at its new one, with whatever followed it, its query and its anchor. */
function Moved({ to }: { to: string }) {
  const rest = useParams()["*"] ?? "";
  const { search, hash } = useLocation();
  return <Navigate to={`${to}${rest ? `/${rest}` : ""}${search}${hash}`} replace />;
}
