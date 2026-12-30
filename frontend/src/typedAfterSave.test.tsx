import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, unwrap } from "./api/client";
import type { CharacterOut, MapOut, SheetTraitOut, WeaknessDetailOut, WorkItemOut } from "./api/types";
import { ResponseEditor } from "./components/ResponseEditor";
import { ToastProvider } from "./components/Toast";
import { FreeChoicesStep } from "./pages/character/creation/FreeChoicesStep";
import { WeaknessDetailField } from "./pages/character/WeaknessDetail";
import { AuditLogCard } from "./pages/custodian/AuditLogCard";
import { EmailDesignCard } from "./pages/custodian/EmailDesign";
import { MailCard } from "./pages/custodian/SiteServices";
import { SiteTab } from "./pages/custodian/SiteTab";
import { useMapChanges } from "./pages/maps/mapChanges";
import { LocationDates, PinDetailsForm } from "./pages/maps/PinDetails";
import { useSaving } from "./pages/maps/PlacePicture";
import { LanguagesSection } from "./pages/troupe/LanguagesSection";
import { StockNpcBuilder } from "./pages/troupe/StockNpcBuilder";

/*
 * What is typed after a form is saved, before the page has the answer, stays (#1706): each
 * form here was made afresh from the answer, its own save's included.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Json = Record<string, unknown>;

/** The server: what it holds by address, and the answers after the first save, kept back until `answer`. */
function serve(held: Record<string, unknown>, saved: (body: Json) => void) {
  let keptBack: Promise<void> | null = null;
  let answer = () => {};
  const ok = (data: unknown) => ({ data: structuredClone(data), response: new Response(null, { status: 200 }) });
  const asked = vi.fn();
  vi.spyOn(api, "GET").mockImplementation((async (url: string) => {
    // What a test doesn't need is never answered.
    if (!(url in held)) return new Promise(() => {});
    if (keptBack) {
      asked(url);
      await keptBack;
    }
    return ok(held[url]);
  }) as never);
  const save = async (url: string, { body }: { body: Json }) => {
    keptBack = new Promise((go) => (answer = go));
    saved(body);
    // A map's change answers with the map, which is what the page takes in.
    if (url.startsWith("/api/maps/")) {
      asked(url);
      await keptBack;
    }
    return ok(held[url] ?? held["/api/maps/{map_id}"] ?? null);
  };
  vi.spyOn(api, "PUT").mockImplementation(save as never);
  vi.spyOn(api, "PATCH").mockImplementation(save as never);
  return { asked, answer: () => answer() };
}

/** What is at an address, read as a page reads it. */
function Read<T>({ url, children }: { url: string; children: (data: T) => ReactNode }) {
  const read = useQuery({ queryKey: [url], queryFn: () => unwrap((api.GET as (url: string) => ReturnType<typeof api.GET>)(url)) as Promise<T> });
  return read.data === undefined ? null : <>{children(read.data)}</>;
}

const character = { id: "c1", name: "Isaura Quill", mine: true, creation_complete: false } as unknown as CharacterOut;
const AT = "/api/test";

function Dated({ location }: { location: { id: string; troupe_id: string; name: string; starts_on: string | null; ends_on: string | null; fade_days: number | null } }) {
  return <LocationDates location={location} changes={useSaving()} />;
}

function Pinned({ map }: { map: MapOut }) {
  return <PinDetailsForm map={map} pin={map.pins[0]!} changes={useMapChanges(map.id)} />;
}

function OnMap() {
  const map = useQuery({ queryKey: ["map", "m1"], queryFn: () => unwrap(api.GET("/api/maps/{map_id}", { params: { path: { map_id: "m1" } } })) });
  return map.data ? <Pinned map={map.data} /> : null;
}

type Form = {
  form: string;
  /** What the server holds, and how a save changes it. */
  held: () => Record<string, unknown>;
  save: (held: Record<string, Json>, body: Json) => void;
  draw: () => ReactNode;
  field: string;
  /** What it says as it is opened, what is saved, and what is typed next. */
  was: string;
  sent: string;
  next: string;
  /** What saves it; leaving the field, where there is no button. */
  button?: string;
};

const weakness = (answer: string) => ({ weakness: "Malkavian", page: 57, open: true, asked: { label: "Derangement", hint: "Any kind", answer, fixed: false } }) as unknown as WeaknessDetailOut;

const FORMS: Form[] = [
  {
    form: "the derangement",
    held: () => ({ [AT]: weakness("Phobia: mirrors") }),
    save: (held, body) => Object.assign(held[AT]!.asked as Json, { answer: body.detail }),
    draw: () => <Read<WeaknessDetailOut> url={AT}>{(detail) => <WeaknessDetailField character={character} detail={detail} />}</Read>,
    field: "Your derangement",
    was: "Phobia: mirrors",
    sent: "Phobia: bells",
    next: "Phobia: bells at night",
    button: "Save derangement",
  },
  {
    form: "a place's dates",
    held: () => ({ [AT]: { id: "l1", troupe_id: "t1", name: "The Gilt Lantern", starts_on: "2020-01-01", ends_on: null, fade_days: null } }),
    save: (held, body) => Object.assign(held[AT]!, body),
    draw: () => <Read<Parameters<typeof Dated>[0]["location"]> url={AT}>{(location) => <Dated location={location} />}</Read>,
    field: "Begins on",
    was: "2020-01-01",
    sent: "2021-02-02",
    next: "2022-03-03",
    button: "Save the dates",
  },
  {
    form: "a pin's description",
    held: () => ({ "/api/maps/{map_id}": { id: "m1", pins: [{ id: "p1", name: "Old pier", location_id: null, description: "Fog.", picture: null, pin_type: null, details_shown: false }] } }),
    save: (held, body) => Object.assign((held["/api/maps/{map_id}"]!.pins as Json[])[0]!, body),
    draw: () => <OnMap />,
    field: "Description",
    was: "Fog.",
    sent: "Fog and gulls.",
    next: "Fog, gulls and rope.",
    button: "Save the description",
  },
  {
    form: "a downtime response",
    held: () => ({ [AT]: { id: "r1", character_name: "Isaura Quill", question: "Research", answer: "", body: "Nothing yet.", status: "written", keyword_details: [], influence_blocks: [], items: [], effects: [] } }),
    save: (held, body) => Object.assign(held[AT]!, body),
    draw: () => <Read<WorkItemOut> url={AT}>{(item) => <ResponseEditor item={item} troupeId="t1" />}</Read>,
    field: "Response to Isaura Quill",
    was: "Nothing yet.",
    sent: "A name.",
    next: "A name, and a street.",
    button: "Save response",
  },
  {
    form: "a merit's free traits",
    held: () => ({
      [AT]: {
        category: "merits",
        name: "Royalty",
        detail: "",
        rating: 1,
        free_choices: [
          {
            grant: "g1",
            category: "backgrounds",
            category_name: "Backgrounds",
            places: [4],
            count: 1,
            options: ["Allies", "Contacts", "Herd"].map((name) => ({ name, detail: "", rating: null })),
            picks: [{ name: "Allies", detail: "", amount: 4 }],
            complete: true,
            locked: null,
          },
        ],
      },
    }),
    save: (held, body) => Object.assign((held[AT]!.free_choices as Json[])[0]!, { picks: (body.picks as Json[]).map(({ name, detail, amount }) => ({ name, detail, amount })) }),
    draw: () => <Read<SheetTraitOut> url={AT}>{(trait) => <FreeChoicesStep character={character} trait={trait} />}</Read>,
    field: "4 dots in",
    was: "Allies",
    sent: "Contacts",
    next: "Herd",
    button: "Save changes",
  },
  {
    form: "a Stock NPC's notes",
    held: () => ({
      "/api/characters/{character_id}": { id: "c1", name: "Dockhand", status: "active", kind: "npc" },
      "/api/characters/{character_id}/npc/stock": {
        character_id: "c1",
        npc_kind: "mortal",
        custom_kind: null,
        rating: 1,
        count: 1,
        specializations: [],
        notes: "Owes money.",
        kind: { key: "mortal", name: "Mortal", page: 1, rating_max: 5, notes: [], powers: [], pools: [], numina: [], specializations: [], panels: {}, resource: { name: "" } },
        stats: { pool: 2, skill_pools: [], powers: [], built_in: [], pools: [], rules: [], resource: { name: "" }, health: 1, willpower: 0, rating: 1, attacks: 1 },
        numbers: {
          health: [],
          willpower: { now: 0, book: 0, own: null },
          resource_name: "",
          resource_size: { now: 0, book: 0, own: null },
          resource_per_turn: { now: 0, book: 0, own: null },
          tracks: [],
          heals: "",
          resists: "",
          members: {},
        },
        item_members: {},
      },
      "/api/npc-kinds": [],
      "/api/rules/{splat}": { categories: [], traits: [] },
    }),
    save: (held, body) => Object.assign(held["/api/characters/{character_id}/npc/stock"]!, { notes: body.notes }),
    draw: () => (
      <Routes>
        <Route path=":characterId" element={<StockNpcBuilder troupeId="t1" troupeName="Court of Lanterns" />} />
      </Routes>
    ),
    field: "Notes",
    was: "Owes money.",
    sent: "Owes much.",
    next: "Owes much, and hides.",
  },
  {
    form: "how many languages Linguistics gives",
    held: () => ({
      "/api/troupes/{troupe_id}/languages": { mode: "custom", custom: [1, 2, 9], natural_doubles: true, table: [1, 2, 9], accelerated: [1, 2, 4], max_rating: 3, text: "1, 2, 9", book_text: "", over: [] },
    }),
    save: (held, body) => Object.assign(held["/api/troupes/{troupe_id}/languages"]!, { custom: body.custom }),
    draw: () => <LanguagesSection troupeId="t1" canEdit />,
    field: "Languages at Linguistics 2",
    was: "2",
    sent: "3",
    next: "4",
    button: "Save",
  },
  {
    form: "the emails' design",
    held: () => ({
      "/api/site/email-design": {
        site_name: "Horatio",
        header_colour: "#101010",
        header_text_colour: "#f0f0f0",
        accent: "#a01020",
        footer: "Run by Isaura.",
        chosen: ["footer"],
        warnings: [],
        header_image: null,
        site_name_max: 60,
        footer_max: 500,
        defaults: { site_name: "Horatio", header_colour: "#101010", header_text_colour: "#f0f0f0", accent: "#a01020" },
      },
    }),
    save: (held, body) => Object.assign(held["/api/site/email-design"]!, { footer: body.footer }),
    draw: () => <EmailDesignCard />,
    field: "Footer",
    was: "Run by Isaura.",
    sent: "Run by Isaura Quill.",
    next: "Run by Isaura Quill and friends.",
    button: "Save the design",
  },
  {
    form: "who emails come from",
    held: () => ({ "/api/site/mail": { on: false, off_reason: "", host: null, security: "ssl", failures: [], where: ".env", from_name: "Horatio", from_address: "", reply_to: "" } }),
    save: (held, body) => Object.assign(held["/api/site/mail"]!, body),
    draw: () => <MailCard />,
    field: "From name",
    was: "Horatio",
    sent: "Lanterns",
    next: "Court of Lanterns",
    button: "Save who emails come from",
  },
  {
    form: "the days before Invite players leaves",
    held: () => ({ "/api/site/getting-ready": { invite_players_days: 30 } }),
    save: (held, body) => Object.assign(held["/api/site/getting-ready"]!, body),
    draw: () => <SiteTab />,
    field: "Days before Invite players leaves",
    was: "30",
    sent: "40",
    next: "45",
    button: "Save",
  },
  {
    form: "the audit log's settings",
    held: () => ({ "/api/audit/settings": { record: "info", keep_debug: 30, keep_info: 365, show_ips: true, last_purge: null } }),
    save: (held, body) => Object.assign(held["/api/audit/settings"]!, body),
    draw: () => <AuditLogCard />,
    field: "Keep info events for",
    was: "365",
    sent: "180",
    next: "90",
    button: "Save audit log settings",
  },
];

describe.each(FORMS)("$form", ({ held, save, draw, field, was, sent, next, button }) => {
  const box = () => screen.getByLabelText(field, { exact: false, selector: "input, textarea, select" }) as HTMLInputElement;
  const type = (value: string) => fireEvent.change(box(), { target: { value } });

  /** Save `sent`, do `meanwhile` while the answer is held back, then let it come. */
  async function saved(meanwhile: () => void) {
    const data = held();
    const server = serve(data, (body) => save(data as Record<string, Json>, body));
    render(
      <MemoryRouter initialEntries={["/c1"]}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ToastProvider>{draw()}</ToastProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(box().value).toBe(was));
    type(sent);
    if (button) fireEvent.click(screen.getByRole("button", { name: button }));
    else fireEvent.blur(box());
    await waitFor(() => expect(server.asked).toHaveBeenCalled());
    meanwhile();
    await act(async () => {
      server.answer();
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  it("keeps what is typed before the answer", async () => {
    await saved(() => type(next));
    expect(box().value).toBe(next);
  });

  it("keeps what it said before, typed again before the answer", async () => {
    await saved(() => type(was));
    expect(box().value).toBe(was);
  });

  it("says what was saved, with nothing typed since", async () => {
    await saved(() => {});
    expect(box().value).toBe(sent);
  });
});
