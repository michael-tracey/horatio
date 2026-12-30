import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api/client";
import type { CharacterOut, CharacterSireOut, CycleOut, Me, TroupeOut, WorkItemOut } from "./api/types";
import { DiscoveryBlock } from "./components/InfluenceLookupTools";
import { LowerBackgroundForm } from "./components/LowerBackground";
import { ToastProvider } from "./components/Toast";
import { DEFAULT_PREFERENCES } from "./hooks";
import { TroupeBadgesPage } from "./pages/BadgePage";
import { ProjectsCard } from "./pages/character/Projects";
import { CharacterSire } from "./pages/character/Sire";
import { XpTab } from "./pages/character/XpTab";
import { CharacterConversations } from "./pages/conversations/TalkPrivately";
import { AuditLogCard } from "./pages/custodian/AuditLogCard";
import { BlogTagsTab } from "./pages/custodian/BlogTagsTab";
import { VtesSymbols } from "./pages/custodian/tools/VtesSymbols";
import { DiscordSignUpPage } from "./pages/DiscordSignIn";
import { TroupeItemCardsPage } from "./pages/ItemCardsPage";
import { JyhadCardPage } from "./pages/jyhad/JyhadCardPage";
import { PostsSection } from "./pages/news/PostsSection";
import { ScenesPage } from "./pages/play/ScenesPage";
import { ForgotPasswordPage, ResetPasswordPage } from "./pages/SignIn";
import { BlogAuthorPage } from "./pages/settings/BlogAuthorPage";
import { AllowancesSection } from "./pages/troupe/AllowancesSection";
import { ApprovalBackstory } from "./pages/troupe/ApprovalBackstory";
import { AuditsCard } from "./pages/troupe/BoonAudits";
import { Boonbreakers } from "./pages/troupe/Boonbreakers";
import { ClanRarity } from "./pages/troupe/ClanRarity";
import { CostsSection } from "./pages/troupe/CostsSection";
import { FeedingTab } from "./pages/troupe/FeedingTab";
import { GameNightPage } from "./pages/troupe/GameNight";
import { ClaimLink } from "./pages/troupe/GiveNpc";
import { InfluenceLogTab } from "./pages/troupe/InfluenceLogTab";
import { KeywordsSection } from "./pages/troupe/KeywordsSection";
import { LanguagesSection } from "./pages/troupe/LanguagesSection";
import { LocationQuestBuilder } from "./pages/troupe/LocationQuestBuilder";
import { MapsSetting } from "./pages/troupe/MapsSetting";
import { NpcNumbersCard } from "./pages/troupe/NpcNumbers";
import { QuestSettings } from "./pages/troupe/QuestSettings";
import { QuestsTab } from "./pages/troupe/QuestsTab";
import { RenameTroupeById } from "./pages/troupe/RenameTroupe";
import { StoryBibleTab } from "./pages/troupe/StoryBible";
import { ThrowImagesSetting } from "./pages/troupe/ThrowImagesSetting";
import { TitlesTab } from "./pages/troupe/TitlesTab";
import { XpAwardsTab } from "./pages/troupe/XpAwardsTab";
import { XpRangeCard } from "./pages/troupe/XpRange";

/**
 * The forms of the rest of the pages, each read again behind what someone is typing (#1700).
 * As `loaded.test.tsx` has it for the pages with the longest writing, a form at a time here,
 * each drawn by itself. With those that chose between an error and what they show inside the
 * page (#1717), and those that kept it whatever the error.
 */

const TROUPE = "/api/troupes/{troupe_id}";
const TALKS = "/api/characters/{character_id}/conversations";

const mara = { id: "mara", name: "Mara", kind: "pc", splat: "vampire", status: "active", home_troupe_id: "leeds" } as unknown as CharacterOut;
const cycle = { id: "dec", troupe_id: "leeds", status: "open", feeding: true } as unknown as CycleOut;

const AT = "2026-12-28T12:00:00Z";
const leeds = { id: "leeds", name: "Leeds", portrait: null, my_role: "lead_storyteller" } as unknown as TroupeOut;
const nilsSire: CharacterSireOut = { archived: false, can_change: true, character_id: "nils", clan: "Toreador", name: "Nils", secret: false };
const number = (book: number) => ({ book, set: null });

const answers: Record<string, unknown> = {
  "/api/auth/me": { id: "u1", handle: "wren", display_name: "Wren", is_custodian: false, preferences: DEFAULT_PREFERENCES } as Me,
  [TROUPE]: {
    id: "leeds",
    name: "Leeds",
    abbreviation: "L",
    abbreviation_set: null,
    abbreviation_default: "L",
    allowed_splats: ["vampire"],
    quests_enabled: true,
    quest_requests_per_cycle: 1,
  },
  "/api/characters/{character_id}/xp": [],
  "/api/characters/{character_id}/xp/debt": { debt: 0, can_change: true },
  "/api/troupes/{troupe_id}/xp-awards": { characters: [{ character_id: "mara", character_name: "Mara", player_name: "Wren", balance: 0 }], session_xp: 4, ceiling: null },
  "/api/troupes/{troupe_id}/games/{game_id}/night": {
    id: "g1",
    troupe_id: "leeds",
    starts_at: "2026-12-05T19:00:00Z",
    ends_at: "2026-12-05T23:00:00Z",
    can_award: true,
    checkin: { open: false, code: null, can_open: false, opens_at: "2026-12-05T18:00:00Z" },
    game_xp: { absentee: false, adjustments: [], bands: [], cap: "warn" },
    game_xp_low: 3,
    game_xp_high: 5,
    monthly_xp: 10,
    session_xp: 4,
    venue: null,
    venue_name: "",
    venue_location_id: null,
    xp: { amount: null },
    xp_lines: [{ character_id: "mara", character_name: "Mara", kind: "attended", month_xp: 0, given: 0 }],
    ...Object.fromEntries(["absentees", "attendees", "content_warnings", "given", "others", "venue_choices", "venue_offers", "warning_suggestions", "warnings_touch"].map((k) => [k, []])),
  },
  "/api/cycles/{cycle_id}/feeding": { clans: [{ clan: "Toreador", amount: 1, reason: "", characters: 1 }], characters: [], rack: null, territories: [], humors: [] },
  "/api/troupes/{troupe_id}/costs": { categories: [{ key: "skills", name: "Skills", unit: "dot", max_rating: 5, per_trait: false }], costs: [], facts: [] },
  [TALKS]: {
    conversations: [],
    troupes: [
      {
        troupe_id: "leeds",
        troupe_name: "Leeds",
        place: "horatio",
        mode: "open",
        as_player: true,
        on_behalf: false,
        unavailable: null,
        why_not: null,
        most_characters: 5,
        limits: { can_change: true, most_open: 5, most_held: 2, own_most_open: null, own_most_held: null },
      },
    ],
  },
  "/api/characters/{character_id}/conversations/choices": [{ id: "nils", name: "Nils" }],
  "/api/characters/{character_id}/jyhad-card": {
    character_id: "mara",
    name: "Mara",
    clan: "Toreador",
    disciplines: [],
    text: "",
    flavour: "",
    missing: null,
    can_write: true,
    ...Object.fromEntries(["capacity", "capacity_symbol", "clan_symbol", "picture", "sect", "sect_line", "template"].map((k) => [k, null])),
  },
  "/api/characters/{character_id}/background-lowering": [{ trait: "Contacts", detail: "", now: 2 }],
  "/api/characters/{character_id}/projects": { projects: [], paths: [], staff: true, quests: false, troupe_id: "leeds" },
  "/api/blog/tags/kept": [],
  "/api/blog/author": { bio: "", display_name: "Wren", handle: "wren", links: [], picture: null, picture_crop: null, pictures_available: false, public: false, saved: false },
  "/api/audit/settings": { record: "info", keep_debug: 30, keep_info: 365, show_ips: false, last_purge: null },
  "/api/troupes/{troupe_id}/allowances": { rules: [], action_kinds: [{ key: "general", name: "General action" }] },
  "/api/troupes/{troupe_id}/clan-rarity": { clans: [{ clan: "Toreador", house: "rare", note: "", book: { Camarilla: "common" } }], setting: null, sects: ["Camarilla"] },
  "/api/troupes/{troupe_id}/keywords": { keywords: [], fields: [], action_kinds: {}, steps: [], ages: [] },
  "/api/troupes/{troupe_id}/languages": { mode: "custom", custom: [1, 2, 3, 4, 5], natural_doubles: true, accelerated: [], table: [], max_rating: 5, over: [], text: "" },
  "/api/troupes/{troupe_id}/titles": { titles: [], sects: [], court_order: [], status_choices: [] },
  "/api/characters/{character_id}/give-to-player": { character_name: "Nils", troupe_name: "Leeds", to_player: null, refusal: null, xp: 0, free: [], numbers: [], retainers: [] },
  "/api/characters/{character_id}/claim-link": null,
  "/api/troupes/{troupe_id}/equipment": { troupe_name: "Leeds", items: [] },
  "/api/troupes/{troupe_id}/badges": { troupe_name: "Leeds", print_status: false, badges: [] },
  "/api/characters/{character_id}/sire/choices": [
    { character_id: "nils", name: "Nils", clan: "Toreador" },
    { character_id: "odo", name: "Odo", clan: "" },
  ],
  "/api/troupes/{troupe_id}/scenes": [
    { id: "s1", name: "The gallery", can_change: true, mine: true, count: 2, created_at: AT, created_by_id: "u1", created_by_name: "Wren", last_used_at: AT },
  ],
  "/api/troupes/{troupe_id}/story-bible": { troupe: "Leeds", chronicle: "", chronology: [], locales: [], notes: [], npcs: [] },
  "/api/troupes/{troupe_id}/maps": [{ id: "m1", troupe_id: "leeds", name: "The city", kind: "image", image: null, main: true, position: 0 }],
  "/api/world-maps": { available: false },
  "/api/troupes/{troupe_id}/throw-images": { complete: false, name: "", rock: null, paper: null, scissors: null },
  "/api/auth/forgot": { can_email: true },
  "/api/auth/reset/{token}": { display_name: "Wren", email: "wren@example.com" },
  "/api/auth/discord/sign-up": { discord_username: "wren", display_name: "Wren", email: "wren@example.com", handle: "wren" },
  "/api/troupes/{troupe_id}/boon-audits": { can_audit: true, subjects: [{ id: "mara", name: "Mara" }], recipients: [], audits: [] },
  "/api/troupes/{troupe_id}/boonbreakers": {
    marks: [
      {
        id: "b1",
        character: { character_id: "nils", name: "Nils" },
        appeals: [],
        declared_as: null,
        declared_at: AT,
        disgraced: false,
        lifted_at: null,
        lifted_note: "",
        note: "Refused a boon.",
        refused: null,
        restored: [],
        voided: [],
      },
    ],
  },
  "/api/locations/{location_id}": { id: "l1", name: "The Old Mill", rating: 2, kind: "standard", qualities: [], when: "now" },
  "/api/troupes/{troupe_id}/locations/catalogue": { qualities: [], negatives: [], characters: [] },
  "/api/troupes/{troupe_id}/quest-characters": [],
  "/api/locations/{location_id}/quest-plan": { category: "simple", category_note: "", change: "it changes hands", difficulty: 1, fewer: [], modifiers: [], refusal: null, suggestions: [] },
  "/api/tools/vtes-symbols": { configured: true, writable: true, default_address: "https://static.krcg.org/", agreement: "https://example.com/", fetched: null, job: null, error: null, error_at: null },
  "/api/characters/{character_id}/backstory/standing": { read: true, write: false, state: "none", written: true, approved: false, required: false, changed_since_approval: false },
  "/api/characters/{character_id}/backstory": { text: "Mara's story.", version: 1, written: true, approved: false, changed_since_approval: false, review: true, thread: [], edited_sets: [], mode: "free" },
  "/api/characters/{character_id}/backstory/questions": { sets: [] },
  "/api/troupes/{troupe_id}/influence-log/choices": {
    characters: [],
    cycles: [],
    games: [],
    names: [],
    types: ["elite", "underworld"].map((type) => ({ type, actions: [], specializations: [] })),
  },
  "/api/troupes/{troupe_id}/influence-log": {
    total: 1,
    entries: [
      {
        id: "e1",
        short_id: "E1",
        type: "elite",
        action: "Look into it",
        action_key: null,
        character_id: null,
        name: "Odo",
        specialization: "",
        happened_at: AT,
        logged_at: AT,
        source: "hand",
        times: 1,
        blocks: 0,
        purpose: "",
        blocked_by: [],
        response_ids: [],
        cycle_id: null,
        needs_details: false,
      },
    ],
  },
  "/api/troupes/{troupe_id}/influence-effects": [],
  "/api/troupes/{troupe_id}/quest-requests": [
    { id: "r1", troupe_id: "leeds", character_id: "mara", character_name: "Mara", player_name: "Wren", kind: "custom", objective: "Find the journal", status: "new", can_work: true, can_assign: false, can_match: false, created_at: AT, details: {}, read_by: [], whose: [], location: null, note: "", reason: "", companions: "" },
  ],
  "/api/troupes/{troupe_id}/staff": [],
  "/api/characters/{character_id}/npc/numbers": { health: [], heals: "", members: {}, resists: "", resource_name: "", resource_per_turn: number(1), resource_size: number(10), tracks: [], willpower: number(6) },
  "/api/troupes/{troupe_id}/xp-range": { floor: 10, ceiling: 20, set_floor: 0, set_ceiling: 0, starting_xp: 0, games: 0, game_xp: 0, downtimes: 0, downtime_xp: 0, entries: [] },
  "/api/troupes/{troupe_id}/agencies": [],
  "/api/posts/{post_id}": { id: "p1", troupe_id: "leeds", kind: "announcement", title: "Doors", body: "", dateline: "", byline: "", agency_id: null, status: "draft", mine: true, important: false, pinned: false, pinned_until: null, publish_at: null, published_at: null, picture: null, place: null, note: "", unread: false },
  "/api/responses/{response_id}/discovery-block": {
    block: null,
    picked: null,
    whose: null,
    window: { days: 30, since: AT },
    choices: [{ id: "e1", short_id: "E1", type: "elite", action: "Look into it", name: "Odo", specialization: "", happened_at: AT, purpose: "", blocks: 0, times: 1, source: "hand" }],
  },
};

/** What the server says instead of its answer, by path: a status, or no answer at all. */
let failing: Record<string, number | "no answer">;

beforeAll(() => {
  // jsdom has no modal dialogs, and no media queries.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;
});

beforeEach(() => {
  failing = {};
  const refused = (status: number) => ({ error: { detail: `The server said ${status}.` }, response: new Response(null, { status }) });
  const answer = (async (path: string) => {
    const fault = failing[path];
    if (fault === "no answer") throw new TypeError("Failed to fetch");
    if (fault) return refused(fault);
    return path in answers ? { data: structuredClone(answers[path]), response: new Response(null, { status: 200 }) } : refused(404);
  }) as never;
  vi.spyOn(api, "GET").mockImplementation(answer);
  // Nothing here is saved: what is typed is only on the page. A quest's plan is asked for by POST.
  for (const method of ["PUT", "POST", "DELETE"] as const) vi.spyOn(api, method).mockImplementation((async (path: string) => (path.endsWith("/quest-plan") ? (answer as (path: string) => unknown)(path) : refused(500))) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Form = { name: string; page: ReactElement; path: string; label: string | RegExp; start?: string; typed?: string; at?: string; form?: string; signedOut?: boolean };
const FORMS: Form[] = [
  { name: "a character's XP debt", page: <XpTab character={mara} />, path: "/api/characters/{character_id}/xp", label: "Why" },
  { name: "awarding XP", page: <XpAwardsTab troupeId="leeds" />, path: "/api/troupes/{troupe_id}/xp-awards", label: "Note everyone gets" },
  { name: "a game night's XP", page: <GameNightPage troupeId="leeds" />, path: "/api/troupes/{troupe_id}/games/{game_id}/night", label: "Note everyone gets" },
  { name: "a cycle's feeding", page: <FeedingTab cycle={cycle} />, path: "/api/cycles/{cycle_id}/feeding", label: "Reason for Toreador" },
  { name: "a price", page: <CostsSection troupeId="leeds" canEdit />, path: "/api/troupes/{troupe_id}/costs", label: "Note for players", start: "Add a price" },
  { name: "asking to talk privately", page: <CharacterConversations characterId="mara" characterName="Mara" />, path: TALKS, label: "Talk with", start: "Talk privately with" },
  { name: "a character's own conversation limits", page: <CharacterConversations characterId="mara" characterName="Mara" />, path: TALKS, label: "Most open conversations", typed: "7" },
  { name: "a card's text", page: <JyhadCardPage />, path: "/api/characters/{character_id}/jyhad-card", label: "Card text" },
  {
    name: "lowering a background",
    page: <LowerBackgroundForm characterId="mara" characterName="Mara" pending={false} onLower={() => {}} />,
    path: "/api/characters/{character_id}/background-lowering",
    label: "Why",
  },
  { name: "starting a project", page: <ProjectsCard characterId="mara" />, path: "/api/characters/{character_id}/projects", label: "Kind", start: "Start a project", typed: "other" },
  { name: "a blog tag", page: <BlogTagsTab />, path: "/api/blog/tags/kept", label: "Name", start: "Add a tag" },
  { name: "a trait's downtime actions", page: <AllowancesSection troupeId="leeds" canEdit />, path: "/api/troupes/{troupe_id}/allowances", label: "Trait", start: "Add a trait" },
  { name: "how rare a clan is", page: <ClanRarity troupeId="leeds" canEdit />, path: "/api/troupes/{troupe_id}/clan-rarity", label: "Why the Toreador are rare", start: "Edit clan rarity" },
  { name: "a downtime keyword", page: <KeywordsSection troupeId="leeds" canEdit />, path: "/api/troupes/{troupe_id}/keywords", label: "What it is for", start: "Add a keyword" },
  { name: "a troupe's languages", page: <LanguagesSection troupeId="leeds" canEdit />, path: "/api/troupes/{troupe_id}/languages", label: "Languages at Linguistics 1", typed: "3" },
  { name: "a troupe's quest requests", page: <QuestSettings troupeId="leeds" canEdit />, path: TROUPE, label: "Requests per character per cycle", typed: "7" },
  { name: "a troupe's new name", page: <RenameTroupeById troupeId="leeds" onDone={() => {}} />, path: TROUPE, label: "New name" },
  { name: "a new title", page: <TitlesTab troupeId="leeds" />, path: "/api/troupes/{troupe_id}/titles", label: "Name" },
  { name: "the XP an NPC's claim link carries over", page: <ClaimLink npcId="nils" />, path: "/api/characters/{character_id}/give-to-player", label: "Unspent XP to carry over", typed: "12" },
  { name: "the item cards to print", page: <TroupeItemCardsPage />, path: "/api/troupes/{troupe_id}/equipment", label: "Size", typed: "small" },
  { name: "the badges to print", page: <TroupeBadgesPage />, path: "/api/troupes/{troupe_id}/badges", label: "Size", typed: "4x6" },
  // Chosen between inside the page (#1717).
  { name: "who a character's sire is", page: <CharacterSire character={mara} sire={nilsSire} onDone={() => {}} />, path: "/api/characters/{character_id}/sire/choices", label: /^Sire/, typed: "odo" },
  { name: "a scene's new name", page: <ScenesPage />, path: "/api/troupes/{troupe_id}/scenes", label: "Name of the scene", start: "Rename The gallery" },
  { name: "a story bible note", page: <StoryBibleTab troupeId="leeds" />, path: "/api/troupes/{troupe_id}/story-bible", label: "Title", start: "Add a note" },
  { name: "a map's new name", page: <MapsSetting troupe={leeds} canEdit />, path: "/api/troupes/{troupe_id}/maps", label: "Name", start: "Rename", form: "Rename The city" },
  { name: "a set of throw pictures' title", page: <ThrowImagesSetting troupe={leeds} canEdit />, path: "/api/troupes/{troupe_id}/throw-images", label: "Title for the set" },
  { name: "asking for a new password", page: <ForgotPasswordPage />, path: "/api/auth/forgot", label: "Email", typed: "wren@example.com" },
  { name: "a new password", page: <ResetPasswordPage />, path: "/api/auth/reset/{token}", label: "New password" },
  { name: "signing up with Discord", page: <DiscordSignUpPage />, path: "/api/auth/discord/sign-up", label: "Your name", signedOut: true },
  { name: "whose boons to audit", page: <AuditsCard troupeId="leeds" />, path: "/api/troupes/{troupe_id}/boon-audits", label: "Audit", typed: "mara" },
  { name: "a Boonbreaker's appeal", page: <Boonbreakers troupeId="leeds" characters={[]} />, path: "/api/troupes/{troupe_id}/boonbreakers", label: "Note (optional)", start: "Record an appeal" },
  { name: "how hard a location's quest is", page: <LocationQuestBuilder troupeId="leeds" locationId="l1" />, path: "/api/locations/{location_id}/quest-plan", label: "Difficulty", typed: "4" },
  { name: "where the VTES symbols come from", page: <VtesSymbols />, path: "/api/tools/vtes-symbols", label: "Address", typed: "https://static.krcg.org/new" },
  { name: "feedback on a backstory, in Approvals", page: <ApprovalBackstory characterId="mara" />, path: "/api/characters/{character_id}/backstory", label: "Feedback for the player", start: "Read the backstory" },
  { name: "an influence log entry", page: <InfluenceLogTab troupeId="leeds" troupeName="Leeds" />, path: "/api/troupes/{troupe_id}/influence-log", label: "Purpose", start: "Edit" },
  { name: "why a quest request is refused", page: <QuestsTab troupeId="leeds" troupeName="Leeds" running />, path: "/api/troupes/{troupe_id}/quest-requests", label: "Why it is refused", start: "Refuse" },
  // Shown with `Loaded` (#1736).
  { name: "a blog author's bio", page: <BlogAuthorPage />, path: "/api/blog/author", label: "Bio" },
  { name: "how long the audit log is kept", page: <AuditLogCard />, path: "/api/audit/settings", label: /debug events for/, typed: "90" },
  // Kept, but whatever the error (#1717).
  { name: "an NPC's own numbers", page: <NpcNumbersCard characterId="nils" source="sheet" />, path: "/api/characters/{character_id}/npc/numbers", label: "Willpower", typed: "9" },
  { name: "a troupe's XP range", page: <XpRangeCard troupeId="leeds" canEdit />, path: "/api/troupes/{troupe_id}/xp-range", label: "Floor", typed: "12" },
  { name: "an announcement being changed", page: <Routes><Route path="/announcements/*" element={<PostsSection troupeId="leeds" kind="announcement" writes proposes />} /></Routes>, at: "/announcements/p1/edit", path: "/api/posts/{post_id}", label: "Title" },
  { name: "the entry to block", page: <DiscoveryBlock item={{ id: "w1" } as WorkItemOut} onWrite={() => {}} />, path: "/api/responses/{response_id}/discovery-block", label: "Entry to block", typed: "e1" },
];

describe.each(FORMS)("$name", ({ page, path, label, start, typed = "Typed, and not saved.", at = "/", form, signedOut }) => {
  const box = () => {
    // In the form named, where another on the page has a field of the same name.
    const inside = form ? screen.queryByRole("form", { name: form }) : document.body;
    return inside ? (within(inside).queryAllByLabelText(label, { exact: false, selector: "input, textarea, select" })[0] as HTMLInputElement | undefined) : undefined;
  };

  async function writing() {
    if (signedOut) failing["/api/auth/me"] = 401;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[at]}>
          <ToastProvider>{page}</ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    if (start) fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${start}`) }));
    const found = await waitFor(() => box() ?? Promise.reject(new Error(`No ${label} yet.`)));
    fireEvent.change(found, { target: { value: typed } });
    expect(found.value).toBe(typed);
    // Everything on the page asked for again, as on coming back to the tab, and what came of it shown.
    const refresh = () =>
      act(async () => {
        await client.invalidateQueries();
        // TanStack Query tells the page in a timer of its own.
        await new Promise((shown) => setTimeout(shown, 0));
      });
    return { found, refresh };
  }

  it.each([500, "no answer"] as const)("keeps what is typed through a refresh that fails: %s", async (fault) => {
    const { found, refresh } = await writing();
    failing[path] = fault;
    await refresh();
    expect(box()).toBe(found);
    expect(found.value).toBe(typed);
    delete failing[path];
    await refresh();
    expect(box()).toBe(found);
    expect(found.value).toBe(typed);
  });

  it("goes from the screen once it is no longer theirs", async () => {
    const { refresh } = await writing();
    failing[path] = 403;
    await refresh();
    await waitFor(() => expect(box()).toBeUndefined());
    expect(screen.getAllByText("The server said 403.").length).toBeGreaterThan(0);
  });
});
