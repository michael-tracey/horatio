import { lazy } from "react";
import { createRoutesFromElements, Navigate, Outlet, Route, useParams, useRouteError } from "react-router";
import { Afresh } from "./components/Afresh";
import { CharacterRouteClanNames as ForCharacter, TroupeRouteClanNames as ForTroupe } from "./components/ClanNames";
import { CurtainsHost } from "./components/Curtains";
import { Layout } from "./components/Layout";
import { LeaveGuard } from "./components/LeaveGuard";
import { SunriseHost } from "./components/Sunrise";
import { ToastProvider } from "./components/Toast";
import { ViewingBanner } from "./components/ViewingBanner";
import { CustodianAccess } from "./components/CustodianAccess";
import { AboutPage } from "./pages/AboutPage";
import { CharactersPage } from "./pages/CharactersPage";
import { ImportCharacterPage } from "./pages/character/Backup";
import { ClaimPage } from "./pages/ClaimPage";
import { ConfirmEmailPage } from "./pages/ConfirmEmailPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { DiscordSignUpPage } from "./pages/DiscordSignIn";
import { Home } from "./Home";
import { ForgotPasswordPage, ResetPasswordPage, SecondStepPage, SignInPage, SignUpPage } from "./pages/SignIn";
import { TroupesPage } from "./pages/TroupesPage";
import { ConversationPage } from "./pages/conversations/ConversationPage";
import { LetterPage } from "./pages/letters/LetterPage";
import { UnsubscribePage } from "./pages/UnsubscribePage";
import { KeepQuestion, useKeptOnDevice } from "./offline/Offline";
import { OldKeptBoundary as Kept } from "./offline/OldKeptBoundary";
import { UpdatePrompt } from "./offline/UpdatePrompt";
import { RequireSignIn } from "./RequireSignIn";
import { LazyPages, PageFailed } from "./staleBuild";
import { useTextSize } from "./textSize";
import { useTheme } from "./useTheme";

// The bigger pages load when first opened, so the first visit (signing in, the
// character list) downloads less.
const TwoStepSetupPage = lazy(() => import("./pages/TwoStepSetupPage").then((m) => ({ default: m.TwoStepSetupPage })));
const AccountPage = lazy(() => import("./pages/AccountPage").then((m) => ({ default: m.AccountPage })));
const CheckInPage = lazy(() => import("./pages/CheckInPage").then((m) => ({ default: m.CheckInPage })));
const CharacterPage = lazy(() => import("./pages/character/CharacterPage").then((m) => ({ default: m.CharacterPage })));
const BlogPage = lazy(() => import("./pages/blog/BlogPage").then((m) => ({ default: m.BlogPage })));
const ArticlePage = lazy(() => import("./pages/blog/ArticlePage").then((m) => ({ default: m.ArticlePage })));
const WritePage = lazy(() => import("./pages/blog/WritePage").then((m) => ({ default: m.WritePage })));
const CustodianPage = lazy(() => import("./pages/custodian/CustodianPage").then((m) => ({ default: m.CustodianPage })));
const OldCycleLink = lazy(() => import("./pages/troupe/CyclePage").then((m) => ({ default: m.OldCycleLink })));
const PlayPage = lazy(() => import("./pages/play/PlayPage").then((m) => ({ default: m.PlayPage })));
const HarpyLedgerPage = lazy(() => import("./pages/play/HarpyLedgerPage").then((m) => ({ default: m.HarpyLedgerPage })));
const ScenePage = lazy(() => import("./pages/play/ScenePage").then((m) => ({ default: m.ScenePage })));
const PasteQuickNpcsPage = lazy(() => import("./pages/pasteNpcs/PasteNpcsPage").then((m) => ({ default: m.PasteQuickNpcsPage })));
const EncounterSheetPage = lazy(() => import("./pages/statBlocks/EncounterSheetPage").then((m) => ({ default: m.EncounterSheetPage })));
const EncounterSheetPrintPage = lazy(() => import("./pages/statBlocks/StatBlocksPrintPage").then((m) => ({ default: m.EncounterSheetPrintPage })));
const StatBlocksPrintPage = lazy(() => import("./pages/statBlocks/StatBlocksPrintPage").then((m) => ({ default: m.StatBlocksPrintPage })));
const ScenesPage = lazy(() => import("./pages/play/ScenesPage").then((m) => ({ default: m.ScenesPage })));
const PlayerPage = lazy(() => import("./pages/PlayerPage").then((m) => ({ default: m.PlayerPage })));
const RulesPage = lazy(() => import("./pages/rules/RulesPage").then((m) => ({ default: m.RulesPage })));
const HelpPage = lazy(() => import("./pages/help/HelpPage").then((m) => ({ default: m.HelpPage })));
const BlogAuthorPage = lazy(() => import("./pages/blog/AuthorPage").then((m) => ({ default: m.AuthorPage })));
const DirectoryPage = lazy(() => import("./pages/DirectoryPage").then((m) => ({ default: m.DirectoryPage })));
const PublicTroupePage = lazy(() => import("./pages/PublicTroupePage").then((m) => ({ default: m.PublicTroupePage })));
const PrintPage = lazy(() => import("./pages/PrintPage").then((m) => ({ default: m.PrintPage })));
const TroupePage = lazy(() => import("./pages/troupe/TroupePage").then((m) => ({ default: m.TroupePage })));
const TroupeBadgesPage = lazy(() => import("./pages/BadgePage").then((m) => ({ default: m.TroupeBadgesPage })));
const StaffBadgesPage = lazy(() => import("./pages/BadgePage").then((m) => ({ default: m.StaffBadgesPage })));
const CharacterBadgePage = lazy(() => import("./pages/BadgePage").then((m) => ({ default: m.CharacterBadgePage })));
const TroupeItemCardsPage = lazy(() => import("./pages/ItemCardsPage").then((m) => ({ default: m.TroupeItemCardsPage })));
const CharacterItemCardsPage = lazy(() => import("./pages/ItemCardsPage").then((m) => ({ default: m.CharacterItemCardsPage })));
const JyhadCardPage = lazy(() => import("./pages/jyhad/JyhadCardPage").then((m) => ({ default: m.JyhadCardPage })));
const TroupePrintPage = lazy(() => import("./pages/PrintPage").then((m) => ({ default: m.TroupePrintPage })));
const BuildPrintPage = lazy(() => import("./pages/PrintPage").then((m) => ({ default: m.BuildPrintPage })));
// The chart kit's demonstration (#706): d3 loads with it, never with the app's first chunk.
const ChartKitPage = lazy(() => import("./pages/charts/ChartKitPage").then((m) => ({ default: m.ChartKitPage })));
const WhosWhoPrintPage = lazy(() => import("./pages/WhosWhoPrintPage").then((m) => ({ default: m.WhosWhoPrintPage })));
const BoonAuditPrintPage = lazy(() => import("./pages/BoonAuditPrintPage").then((m) => ({ default: m.BoonAuditPrintPage })));
const SettingPrintPage = lazy(() => import("./pages/SettingPrintPage").then((m) => ({ default: m.SettingPrintPage })));
const StoryBiblePrintPage = lazy(() => import("./pages/StoryBiblePrintPage").then((m) => ({ default: m.StoryBiblePrintPage })));
const CycleArchivePrintPage = lazy(() => import("./pages/CycleArchivePrintPage").then((m) => ({ default: m.CycleArchivePrintPage })));
const ConversationPrintPage = lazy(() => import("./pages/conversations/ConversationPrintPage").then((m) => ({ default: m.ConversationPrintPage })));

function ToScenes() {
  const { troupeId = "" } = useParams();
  return <Navigate to={`/play/troupes/${troupeId}/scenes`} replace />;
}

/** Round every page. */
function App() {
  useTextSize();
  useTheme();
  useKeptOnDevice();
  return (
    <ToastProvider>
      <ViewingBanner />
      <CustodianAccess />
      <KeepQuestion />
      <UpdatePrompt />
      <Outlet />
      <SunriseHost />
      <CurtainsHost />
      <LeaveGuard />
    </ToastProvider>
  );
}

/** A page that broke outside LazyPages (the header, say): a message, not a blank screen. */
function RouteError() {
  return <PageFailed error={useRouteError()} />;
}

/** Every page, for main.tsx's router: a data router, so LeaveGuard can ask before a
 * page with changes not saved is left. The pages' own tabs are routes within them. */
export const routes = createRoutesFromElements(
  <Route element={<App />} errorElement={<RouteError />}>
    {/* The printed sheet stands alone: no header, black on white. So does the
        Play View, which needs every bit of a phone's screen at a game. A page about
        a troupe or a character names the clan stored as Assamite as that troupe
        does (ForTroupe, ForCharacter); any other page by the default. */}
    {/* A page where something is typed or done to the one thing its address names is in
        Afresh, so it starts again for another (#1666). */}
    {/* The screens that work offline are in Kept (#1462): one that breaks on answers kept
        by an older version of the app says so, rather than failing. */}
    <Route element={<RequireSignIn />}>
      <Route path="/print/characters/:characterId" element={<ForCharacter><PrintPage /></ForCharacter>} />
      <Route path="/print/troupes/:troupeId" element={<ForTroupe><TroupePrintPage /></ForTroupe>} />
      <Route path="/print/troupes/:troupeId/builds/:characterId" element={<ForTroupe><BuildPrintPage /></ForTroupe>} />
      <Route path="/print/troupes/:troupeId/badges" element={<ForTroupe><TroupeBadgesPage /></ForTroupe>} />
      <Route path="/print/troupes/:troupeId/staff-badges" element={<StaffBadgesPage />} />
      <Route path="/print/troupes/:troupeId/encounter-sheets/:sceneId" element={<ForTroupe><EncounterSheetPrintPage /></ForTroupe>} />
      <Route path="/print/troupes/:troupeId/stat-blocks" element={<ForTroupe><StatBlocksPrintPage /></ForTroupe>} />
      <Route path="/print/troupes/:troupeId/item-cards" element={<ForTroupe><TroupeItemCardsPage /></ForTroupe>} />
      <Route path="/print/troupes/:troupeId/whos-who" element={<ForTroupe><WhosWhoPrintPage /></ForTroupe>} />
      <Route path="/print/boon-audits/:auditId" element={<BoonAuditPrintPage />} />
      <Route path="/print/setting/:troupeId" element={<ForTroupe><SettingPrintPage /></ForTroupe>} />
      <Route path="/print/story-bible/:troupeId" element={<ForTroupe><StoryBiblePrintPage /></ForTroupe>} />
      {/* A downtime cycle's archive, to print or save as a PDF (#1430). */}
      <Route path="/print/cycles/:cycleId" element={<CycleArchivePrintPage />} />
      {/* A closed conversation's history, to print or save as a PDF (#1466). */}
      <Route path="/print/conversations/:conversationId" element={<ConversationPrintPage />} />
      <Route path="/print/characters/:characterId/badge" element={<ForCharacter><CharacterBadgePage /></ForCharacter>} />
      <Route path="/print/characters/:characterId/item-cards" element={<ForCharacter><CharacterItemCardsPage /></ForCharacter>} />
      {/* Found by tapping the clan symbol seven times (#537): no link leads here for a player. */}
      <Route path="/print/characters/:characterId/jyhad" element={<ForCharacter><Afresh by="characterId"><JyhadCardPage /></Afresh></ForCharacter>} />
      <Route path="/play/characters/:characterId" element={<Kept><ForCharacter><Afresh by="characterId"><PlayPage /></Afresh></ForCharacter></Kept>} />
      <Route path="/play/characters/:characterId/ledger/*" element={<ForCharacter><Afresh by="characterId"><HarpyLedgerPage /></Afresh></ForCharacter>} />
      <Route path="/play/troupes/:troupeId/scenes" element={<ForTroupe><Afresh by="troupeId"><ScenesPage /></Afresh></ForTroupe>} />
      <Route path="/play/troupes/:troupeId/scenes/:sceneId" element={<ForTroupe><Afresh by="sceneId"><ScenePage /></Afresh></ForTroupe>} />
      <Route path="/play/troupes/:troupeId/scenes/:sceneId/encounter-sheet" element={<ForTroupe><Afresh by="sceneId"><EncounterSheetPage /></Afresh></ForTroupe>} />
      <Route path="/play/troupes/:troupeId/scenes/:sceneId/paste" element={<ForTroupe><Afresh by="sceneId"><PasteQuickNpcsPage /></Afresh></ForTroupe>} />
      {/* The one scene per troupe from before scenes were named (issue #231). */}
      <Route path="/play/troupes/:troupeId/scene" element={<ToScenes />} />
    </Route>
    <Route element={<Layout />}>
      {/* Signed out, the landing page (#1164); signed in, on to Characters. */}
      <Route index element={<Home />} />
      <Route path="/sign-in" element={<SignInPage />} />
      <Route path="/sign-in/second-step" element={<SecondStepPage />} />
      <Route path="/about" element={<AboutPage />} />
      <Route path="/sign-up" element={<SignUpPage />} />
      <Route path="/sign-up/discord" element={<DiscordSignUpPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password/:token" element={<ResetPasswordPage />} />
      <Route path="/unsubscribe/:token" element={<UnsubscribePage />} />
      <Route path="/confirm-email/:token" element={<ConfirmEmailPage />} />
      {/* A claim link for a character a troupe is giving its player (#481): signed in or not. */}
      <Route path="/claim/:token" element={<ClaimPage />} />
      {/* The troupe directory (#1192), for anyone: /troupes is the signed-in Troupes page. */}
      <Route
        path="/find-a-troupe"
        element={
          <LazyPages>
            <DirectoryPage />
          </LazyPages>
        }
      />
      {/* A troupe's profile, for anyone if the troupe has made it public. */}
      <Route
        path="/t/:troupeId"
        element={
          <LazyPages>
            <PublicTroupePage />
          </LazyPages>
        }
      />
      {/* An author's page on the blog (#1159), for anyone while they write for it. */}
      <Route
        path="/blog/authors/:handle"
        element={
          <LazyPages>
            <BlogAuthorPage />
          </LazyPages>
        }
      />
      {/* The game developer blog (#1158): for anyone, signed in or not. Writing for
          it, /blog/write, is for people signed in, below; it outranks /blog/:slug, and
          no article's slug is "write" (blog.RESERVED_SLUGS). */}
      <Route
        path="/blog"
        element={
          <LazyPages>
            <BlogPage />
          </LazyPages>
        }
      />
      <Route
        path="/blog/tags/:tag"
        element={
          <LazyPages>
            <BlogPage />
          </LazyPages>
        }
      />
      <Route
        path="/blog/:slug"
        element={
          <LazyPages>
            <ArticlePage />
          </LazyPages>
        }
      />
      {/* The user manual, from docs/manual: for anyone, signed in or not. */}
      <Route
        path="/help/:page?"
        element={
          <LazyPages>
            <HelpPage />
          </LazyPages>
        }
      />
      <Route element={<RequireSignIn />}>
        <Route path="/characters" element={<Kept><CharactersPage /></Kept>} />
        <Route path="/characters/import" element={<ImportCharacterPage />} />
        <Route path="/characters/:characterId/*" element={<Kept><ForCharacter><Afresh by="characterId"><CharacterPage /></Afresh></ForCharacter></Kept>} />
        <Route path="/check-in" element={<CheckInPage />} />
        <Route path="/check-in/:code" element={<Afresh by="code"><CheckInPage /></Afresh>} />
        <Route path="/troupes" element={<TroupesPage />} />
        <Route path="/troupes/:troupeId/*" element={<ForTroupe><Afresh by="troupeId"><TroupePage /></Afresh></ForTroupe>} />
        <Route path="/rules" element={<RulesPage />} />
        {/* A cycle now lives under its troupe (#776): old links go on there. */}
        <Route path="/cycles/:cycleId/*" element={<OldCycleLink />} />
        <Route path="/players/:userId" element={<Afresh by="userId"><PlayerPage /></Afresh>} />
        <Route path="/conversations/:conversationId" element={<Afresh by="conversationId"><ConversationPage /></Afresh>} />
        <Route path="/letters/:letterId" element={<Afresh by="letterId"><LetterPage /></Afresh>} />
        <Route path="/account/*" element={<AccountPage />} />
        <Route path="/two-step" element={<TwoStepSetupPage />} />
        <Route path="/custodian/*" element={<CustodianPage />} />
        <Route path="/blog/write" element={<WritePage />} />
        <Route path="/blog/write/:articleId" element={<WritePage />} />
        <Route path="/charts" element={<ChartKitPage />} />
        <Route path="/people" element={<Navigate to="/custodian/people" replace />} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Route>
  </Route>,
);
