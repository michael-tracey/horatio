import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api/client";
import type { CharacterOut, CycleOut, Me } from "./api/types";
import { LowerBackgroundForm } from "./components/LowerBackground";
import { ToastProvider } from "./components/Toast";
import { DEFAULT_PREFERENCES } from "./hooks";
import { TroupeBadgesPage } from "./pages/BadgePage";
import { ProjectsCard } from "./pages/character/Projects";
import { XpTab } from "./pages/character/XpTab";
import { CharacterConversations } from "./pages/conversations/TalkPrivately";
import { BlogTagsTab } from "./pages/custodian/BlogTagsTab";
import { TroupeItemCardsPage } from "./pages/ItemCardsPage";
import { JyhadCardPage } from "./pages/jyhad/JyhadCardPage";
import { AllowancesSection } from "./pages/troupe/AllowancesSection";
import { ClanRarity } from "./pages/troupe/ClanRarity";
import { CostsSection } from "./pages/troupe/CostsSection";
import { FeedingTab } from "./pages/troupe/FeedingTab";
import { GameNightPage } from "./pages/troupe/GameNight";
import { ClaimLink } from "./pages/troupe/GiveNpc";
import { KeywordsSection } from "./pages/troupe/KeywordsSection";
import { LanguagesSection } from "./pages/troupe/LanguagesSection";
import { QuestSettings } from "./pages/troupe/QuestSettings";
import { RenameTroupeById } from "./pages/troupe/RenameTroupe";
import { TitlesTab } from "./pages/troupe/TitlesTab";
import { XpAwardsTab } from "./pages/troupe/XpAwardsTab";

/**
 * The forms of the rest of the pages, each read again behind what someone is typing (#1700).
 * As `loaded.test.tsx` has it for the pages with the longest writing, a form at a time here,
 * each drawn by itself.
 */

const TROUPE = "/api/troupes/{troupe_id}";
const TALKS = "/api/characters/{character_id}/conversations";

const mara = { id: "mara", name: "Mara", kind: "pc", splat: "vampire", status: "active", home_troupe_id: "leeds" } as unknown as CharacterOut;
const cycle = { id: "dec", troupe_id: "leeds", status: "open", feeding: true } as unknown as CycleOut;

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
  "/api/troupes/{troupe_id}/allowances": { rules: [], action_kinds: [{ key: "general", name: "General action" }] },
  "/api/troupes/{troupe_id}/clan-rarity": { clans: [{ clan: "Toreador", house: "rare", note: "", book: { Camarilla: "common" } }], setting: null, sects: ["Camarilla"] },
  "/api/troupes/{troupe_id}/keywords": { keywords: [], fields: [], action_kinds: {}, steps: [], ages: [] },
  "/api/troupes/{troupe_id}/languages": { mode: "custom", custom: [1, 2, 3, 4, 5], natural_doubles: true, accelerated: [], table: [], max_rating: 5, over: [], text: "" },
  "/api/troupes/{troupe_id}/titles": { titles: [], sects: [], court_order: [], status_choices: [] },
  "/api/characters/{character_id}/give-to-player": { character_name: "Nils", troupe_name: "Leeds", to_player: null, refusal: null, xp: 0, free: [], numbers: [], retainers: [] },
  "/api/characters/{character_id}/claim-link": null,
  "/api/troupes/{troupe_id}/equipment": { troupe_name: "Leeds", items: [] },
  "/api/troupes/{troupe_id}/badges": { troupe_name: "Leeds", print_status: false, badges: [] },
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
  vi.spyOn(api, "GET").mockImplementation((async (path: string) => {
    const fault = failing[path];
    if (fault === "no answer") throw new TypeError("Failed to fetch");
    if (fault) return refused(fault);
    return path in answers ? { data: structuredClone(answers[path]), response: new Response(null, { status: 200 }) } : refused(404);
  }) as never);
  // Nothing here is saved: what is typed is only on the page.
  for (const method of ["PUT", "POST", "DELETE"] as const) vi.spyOn(api, method).mockImplementation((async () => refused(500)) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Form = { name: string; page: ReactElement; path: string; label: string; start?: string; typed?: string };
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
];

describe.each(FORMS)("$name", ({ page, path, label, start, typed = "Typed, and not saved." }) => {
  const box = () => screen.queryAllByLabelText(label, { exact: false, selector: "input, textarea, select" })[0] as HTMLInputElement | undefined;

  async function writing() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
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
