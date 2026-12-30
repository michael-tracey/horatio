import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "./api/client";
import type { BackstoryOut, CharacterOut, ConversationOut, CycleOut, SheetTraitOut, TroupeOut } from "./api/types";
import { CharacterPicker } from "./components/CharacterPicker";
import { SettingForm, useSettingForm } from "./components/SettingCard";
import { ToastProvider } from "./components/Toast";
import { LinesVeilsForm } from "./pages/LinesVeilsForm";
import { AuthorPage } from "./pages/blog/AuthorPage";
import { BackstoryReview } from "./pages/character/BackstoryTab";
import { FreeChoicesRow } from "./pages/character/FreeChoices";
import { QuestsTab } from "./pages/character/QuestsTab";
import { XpTab } from "./pages/character/XpTab";
import { ConversationMessages } from "./pages/conversations/ConversationMessages";
import { ConversationPage } from "./pages/conversations/ConversationPage";
import { BlogTab } from "./pages/custodian/BlogTab";
import { SuspendPerson } from "./pages/custodian/Suspension";
import { JyhadCardPage } from "./pages/jyhad/JyhadCardPage";
import { LetterPage } from "./pages/letters/LetterPage";
import { TroupeLetters } from "./pages/letters/TroupeLetters";
import { ClaimantFields, type ClaimantDraft } from "./pages/maps/ClaimantFields";
import { NominationsForm } from "./pages/nominations/NominationsForm";
import { RemembrancesForm } from "./pages/nominations/RemembrancesForm";
import { BoonsTab } from "./pages/play/Boons";
import { BlogAuthorPage } from "./pages/settings/BlogAuthorPage";
import { BackstoryQuestions } from "./pages/troupe/BackstorySettings";
import { BetweenCharacters } from "./pages/troupe/BetweenCharacters";
import { AuditsCard } from "./pages/troupe/BoonAudits";
import { ClanRarity } from "./pages/troupe/ClanRarity";
import { FeedingTerritories } from "./pages/troupe/FeedingTerritories";
import { InfluenceLookback } from "./pages/troupe/InfluenceLookback";
import { MapsSetting } from "./pages/troupe/MapsSetting";
import { QuestPage } from "./pages/troupe/QuestPage";
import { RequestsTab } from "./pages/troupe/RequestsTab";
import { ResponsesTab } from "./pages/troupe/ResponsesTab";
import { TablesTab } from "./pages/troupe/TablesTab";
import { XpAwardsTab } from "./pages/troupe/XpAwardsTab";
import { XpRangeCard } from "./pages/troupe/XpRange";

/*
 * The next entry, begun while the last is on its way or the page is read again after it,
 * stays (#1718, #1739, #1749): a box is emptied of what was sent, once, as soon as the server has it.
 */

beforeAll(() => {
  // What jsdom lacks that the formatted editor asks for.
  document.elementFromPoint ??= () => null;
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Json = Record<string, unknown>;

/** Something held back until let go. */
function gate() {
  let open = () => {};
  const shut = new Promise<void>((go) => (open = go));
  return { shut, open };
}

/** The server: what it holds by address, with its answer to a save, and the page read again after one, each held back until let go. */
function serve(held: Json, { refuse = false, saved: made }: { refuse?: boolean; saved?: (body: Json) => unknown } = {}) {
  const answer = gate();
  const reread = gate();
  let saved = false;
  const asked = vi.fn();
  const sent: { url: string; body: unknown }[] = [];
  const kept: string[] = [];
  const ok = (data: unknown) => ({ data: structuredClone(data), response: new Response(null, { status: 200 }) });
  vi.spyOn(api, "GET").mockImplementation((async (url: string) => {
    if (saved) {
      asked(url);
      await reread.shut;
    }
    return url in held ? ok(held[url]) : { error: { detail: "No such thing." }, response: new Response(null, { status: 404 }) };
  }) as never);
  const save = async (url: string, init?: { body?: Json }) => {
    if (url.endsWith("/draft")) {
      if (init?.body) kept.push(init.body.text as string);
      return ok(null);
    }
    sent.push({ url, body: init?.body });
    await answer.shut;
    if (refuse) return { error: { detail: "Not now." }, response: new Response(null, { status: 409 }) };
    saved = true;
    return ok(made ? made(init?.body ?? {}) : (held[url] ?? {}));
  };
  vi.spyOn(api, "POST").mockImplementation(save as never);
  vi.spyOn(api, "PUT").mockImplementation(save as never);
  vi.spyOn(api, "DELETE").mockImplementation(save as never);
  return { sent, kept, asked, answer: () => act(async () => (answer.open(), settle())), reread: () => act(async () => (reread.open(), settle())) };
}

const settle = () => new Promise<void>((r) => setTimeout(r, 30));

function draw(what: ReactNode) {
  render(
    <MemoryRouter initialEntries={["/x1"]}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>{what}</ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const letter = {
  id: "x1",
  sender_id: "c2",
  sender_name: "Isaura Quill",
  troupe_id: "t1",
  troupe_name: "Court of Lanterns",
  subject: "The ball",
  body: "Will you come?",
  state: "queued",
  seal: { initial: "I", wax: "red" },
  recipients: [{ character_id: "c1", name: "Tobias Wren" }],
  reply_as: [],
  burn_as: [],
  examined: [],
  takers: [],
  secret_readers: [],
  courier_name: "Old Hodge",
  can_stop: true,
  can_waylay: true,
  goes_out: "by_hand",
};
const LETTER = { "/api/letters/{letter_id}": letter };
const letterRules = { mode: "open", allowance: "cycle", allowance_count: 2, delivery: "by_hand", most_recipients: 3, delay_hours: 1, days_before: 1 };
const conversation = {
  id: "x1",
  troupe_id: "t1",
  troupe_name: "Court of Lanterns",
  title: "The pier",
  place: "horatio",
  state: "queued",
  asked_by: "Isaura Quill",
  asked_at: "2026-12-01T00:00:00Z",
  members: [],
  waiting_for: [],
  prompts: [],
  problems: [],
  can_rename: true,
  can_add: true,
  needs_name_to_add: true,
};
const CONVERSATION = {
  "/api/conversations/{conversation_id}": conversation,
  "/api/conversations/{conversation_id}/choices": [
    { id: "c1", name: "Tobias Wren", kind: "pc", title: "" },
    { id: "c2", name: "Mirela Voss", kind: "pc", title: "" },
  ],
};
const TROUPE_LETTERS = {
  "/api/troupes/{troupe_id}/letters": {
    settings: letterRules,
    characters: [{ id: "c1", name: "Tobias Wren", allowance: "1 left" }],
    waiting: [],
    queued: [letter],
    delivered: [],
    ended: [],
    grants: [],
    can_decide: true,
    unavailable: null,
    next_delivery: { words: "By hand.", at: null },
  },
};
const at = (element: ReactNode, path = ":letterId") => (
  <Routes>
    <Route path={path} element={element} />
  </Routes>
);

const quest = {
  id: "x1",
  troupe_id: "t1",
  name: "The drowned bell",
  objective: "",
  category: "simple",
  difficulty: 1,
  status: "active",
  offer: "character",
  guidance: { epic_requirements: [], scenarios: [], text: "" },
  answers: [],
  consequences: [],
  deliveries: [],
  finished_by: [],
  log: [],
  members: [],
  read_by: [],
  requirements: [],
  run_party: [],
  scenarios: [],
  tags: [],
  warnings: [],
  tale: "",
};
const author = { handle: "wren", display_name: "Wren", bio: "Runs a court.", links: [], picture: null, picture_crop: null, public: true, yours: false, saved: true, pictures_available: false };
const jyhad = {
  character_id: "x1",
  name: "Tobias Wren",
  clan: "Toreador",
  disciplines: [],
  text: "",
  flavour: "",
  missing: null,
  can_write: true,
  ...Object.fromEntries(["capacity", "capacity_symbol", "clan_symbol", "picture", "sect", "sect_line", "template"].map((k) => [k, null])),
};
const NO_QUESTS = { quests: [], requests: [], limit: 0, used: 0, refusal: null };
const told = { ...quest, status: "completed", tale: "They rang it." };
const xpOf = { id: "c1", name: "Tobias Wren" } as CharacterOut;

type Place = {
  place: string;
  held: Json;
  draw: () => ReactNode;
  /** What is chosen before its words can be typed or sent. */
  first?: () => void;
  field: string;
  button: string;
  /** A name is taken whole; of an entry, only what was sent goes. */
  whole?: boolean;
};

const choose = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
const pick = async (label: string, name: string) => {
  fireEvent.focus(screen.getByRole("combobox", { name: label }));
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(name) }));
};

const PLACES: Place[] = [
  {
    place: "a nomination",
    held: { "/api/characters/{character_id}/downtime/nominations": { nominations: [], choices: [], most: 500, submitted: false } },
    draw: () => <NominationsForm characterId="c1" />,
    field: "New nomination",
    button: "Add nomination",
  },
  { place: "a note to a letter's sender", held: LETTER, draw: () => at(<LetterPage />), field: "A note to its sender", button: "Stop it" },
  { place: "what a waylaid letter's sender is told", held: LETTER, draw: () => at(<LetterPage />), field: "What its sender is told", button: "Waylay the courier" },
  {
    place: "why a character has extra letters",
    held: TROUPE_LETTERS,
    draw: () => <TroupeLetters troupeId="t1" />,
    first: () => choose("Character", "c1"),
    field: "Why",
    button: "Give them",
  },
  {
    place: "a conversation's new name",
    held: CONVERSATION,
    draw: () => (
      <Routes>
        <Route path=":conversationId" element={<ConversationPage />} />
      </Routes>
    ),
    field: "New name",
    button: "Rename",
    whole: true,
  },
  {
    place: "why a player is stopped",
    held: {
      "/api/troupes/{troupe_id}/between-characters": {
        can_decide: true,
        conversations: { mode: "open", place: "horatio", most_characters: 4, most_open: 3, idle_days: 14, cooldown_hours: 0, most_held: 1, lapse_hours: 48 },
        letters: letterRules,
        players: [{ id: "u1", name: "Wren", handle: "wren" }],
        stopped: [],
      },
    },
    draw: () => <BetweenCharacters troupeId="t1" canEdit />,
    first: () => choose("Player", "u1"),
    field: "Why",
    button: "Stop them",
  },
  {
    place: "why a boon was made",
    held: {
      "/api/characters/{character_id}/play-boons": {
        see: "intake",
        troupe_id: "t1",
        troupe_name: "Court of Lanterns",
        characters: [{ id: "c2", name: "Mirela Voss" }],
        reports: [],
        harpy: [],
        owes: null,
        owed: null,
        can_report: true,
        boonbreaker: false,
        approver: "staff",
      },
    },
    draw: () => <BoonsTab characterId="c1" name="Tobias Wren" online />,
    first: () => choose("Who", "c2"),
    field: "Reason",
    button: "Report the boon",
  },
  {
    place: "feedback on a backstory",
    held: {},
    draw: () => <BackstoryReview characterId="c1" backstory={{ text: "", thread: [], written: true, approved: false } as unknown as BackstoryOut} />,
    field: "Feedback for the player",
    button: "Send back with feedback",
  },
  { place: "a note in a quest's log", held: { "/api/quests/{quest_id}": quest }, draw: () => at(<QuestPage troupeId="t1" />, ":questId"), field: "Add a note to the log", button: "Add" },
  {
    place: "why XP debt is added",
    held: { "/api/characters/{character_id}/xp": [], "/api/characters/{character_id}/xp/debt": { debt: 3, can_change: true } },
    draw: () => <XpTab character={xpOf} />,
    field: "Why",
    button: "Add debt",
  },
  { place: "why a player adds XP", held: { "/api/characters/{character_id}/xp": [] }, draw: () => <XpTab character={xpOf} selfEntering />, field: "Why", button: "Add" },
  { place: "a new fill table's name", held: { "/api/troupes/{troupe_id}/random-tables": [] }, draw: () => <TablesTab troupeId="t1" canEdit />, field: "Name", button: "Save", whole: true },
  {
    place: "a new fill table's entries",
    held: { "/api/troupes/{troupe_id}/random-tables": [] },
    draw: () => <TablesTab troupeId="t1" canEdit />,
    first: () => choose("Name", "Weather"),
    field: "Entries, one per line",
    button: "Save",
    whole: true,
  },
  {
    place: "why someone who couldn't be emailed is suspended",
    held: { "/api/players/{user_id}/suspension": { email_error: "No address." } },
    draw: () => <SuspendPerson person={{ id: "u1", display_name: "Wren" }} />,
    field: "Reason",
    button: "Suspend Wren",
  },
  {
    place: "why an author's bio is cleared",
    held: { "/api/blog/authors/{handle}": { ...author, can_clear: true } },
    draw: () => at(<AuthorPage />, ":handle"),
    first: () => fireEvent.click(screen.getByLabelText("Bio")),
    field: "Reason",
    button: "Clear",
  },
  {
    place: "a new map's name",
    held: { "/api/troupes/{troupe_id}/maps": [], "/api/world-maps": { available: false } },
    draw: () => <MapsSetting troupe={{ id: "t1", name: "Court of Lanterns" } as TroupeOut} canEdit />,
    field: "Name",
    button: "Add the map",
    whole: true,
  },
  {
    place: "a new question set's name",
    held: { "/api/troupes/{troupe_id}/backstory-settings": { can_edit: true, sects: [], sets: [], mode: "questions" } },
    draw: () => <BackstoryQuestions troupeId="t1" />,
    field: "New question set",
    button: "Add the set",
    whole: true,
  },
];

const SENT = "The lantern room";
const NEXT = "Something else entirely";

describe.each(PLACES)("$place", ({ held, draw: what, first, field, button, whole }) => {
  const box = () => screen.getByLabelText(field, { selector: "input, textarea" }) as HTMLInputElement;
  const type = (value: string) => fireEvent.change(box(), { target: { value } });
  const press = () => fireEvent.click(screen.getByRole("button", { name: button }));

  async function send(refuse = false) {
    const server = serve(held, { refuse });
    draw(what());
    await waitFor(() => box());
    first?.();
    type(SENT);
    press();
    await waitFor(() => expect(server.sent).toHaveLength(1));
    return server;
  }

  it("is emptied as soon as the server has it", async () => {
    const server = await send();
    expect(box().value).toBe(SENT);
    await server.answer();
    expect(box().value).toBe("");
    await server.reread();
    expect(box().value).toBe("");
  });

  it("keeps what is typed while it is on its way", async () => {
    const server = await send();
    type(NEXT);
    await server.answer();
    await server.reread();
    expect(box().value).toBe(NEXT);
  });

  it("keeps what is typed while the page is read again", async () => {
    const server = await send();
    await server.answer();
    type(NEXT);
    await server.reread();
    expect(box().value).toBe(NEXT);
  });

  it(whole ? "keeps the whole of a name typed on" : "keeps only what was typed on after it", async () => {
    const server = await send();
    type(`${SENT} and more`);
    await server.answer();
    await server.reread();
    expect(box().value).toBe(whole ? `${SENT} and more` : "and more");
  });

  it("keeps what was sent when that fails", async () => {
    const server = await send(true);
    await server.answer();
    await server.reread();
    expect(box().value).toBe(SENT);
  });

  it("goes once, however often its button is pressed meanwhile", async () => {
    const server = await send();
    press();
    type(`${SENT} and more`);
    press();
    await server.answer();
    press();
    await server.reread();
    // What was typed on after it may go by itself, once the server has the first.
    expect(server.sent.filter((s) => JSON.stringify(s.body).includes(SENT))).toHaveLength(1);
  });
});

describe("a note typed for a letter in the troupe's list", () => {
  const more = async (item: string) => {
    fireEvent.click(screen.getByRole("button", { name: /^More for/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: item }));
  };
  const box = () => screen.getByLabelText("A note to its sender") as HTMLTextAreaElement;

  it("closes once the list is read again, and offers what was typed since for the next", async () => {
    const server = serve(TROUPE_LETTERS);
    draw(<TroupeLetters troupeId="t1" />);
    await screen.findByRole("list", { name: "Waiting to be delivered" });
    await more("Hold…");
    fireEvent.change(box(), { target: { value: SENT } });
    fireEvent.click(screen.getByRole("button", { name: "Hold it" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    fireEvent.change(box(), { target: { value: NEXT } });
    await server.answer();
    // What was sent is gone; the form waits for the list to show what was done.
    expect(box().value).toBe(NEXT);
    await server.reread();
    expect(screen.queryByLabelText("A note to its sender")).toBeNull();
    await more("Stop…");
    expect(box().value).toBe(NEXT);
  });
});

describe("the letter's page", () => {
  it("keeps a note typed when something is done that sends none", async () => {
    const server = serve({ "/api/letters/{letter_id}": { ...letter, can_deliver: true } });
    draw(at(<LetterPage />));
    fireEvent.change(await screen.findByLabelText("A note to its sender"), { target: { value: NEXT } });
    fireEvent.click(screen.getByRole("button", { name: "Deliver" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    await server.answer();
    await server.reread();
    expect((screen.getByLabelText("A note to its sender") as HTMLTextAreaElement).value).toBe(NEXT);
  });
});

describe("adding a character to a conversation", () => {
  const search = () => screen.getByRole("combobox", { name: "Add a character" }) as HTMLInputElement;
  async function added() {
    const server = serve(CONVERSATION);
    draw(
      <Routes>
        <Route path=":conversationId" element={<ConversationPage />} />
      </Routes>,
    );
    await screen.findByRole("combobox", { name: "Add a character" });
    await waitFor(() => expect(search().placeholder).toBe("Find a character"));
    await pick("Add a character", "Tobias Wren");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: SENT } });
    fireEvent.click(screen.getByRole("button", { name: "Add Tobias Wren" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    return server;
  }

  it("empties the search as soon as the server has it, and keeps the next one", async () => {
    const server = await added();
    await server.answer();
    expect(search().value).toBe("");
    fireEvent.change(search(), { target: { value: "Mire" } });
    await server.reread();
    expect(search().value).toBe("Mire");
  });

  it("keeps a search begun while it is on its way", async () => {
    const server = await added();
    fireEvent.change(search(), { target: { value: "Mire" } });
    await server.answer();
    await server.reread();
    expect(search().value).toBe("Mire");
  });

  it("keeps the next character picked while the page is read again", async () => {
    const server = await added();
    await server.answer();
    await pick("Add a character", "Mirela Voss");
    await server.reread();
    expect(search().value).toBe("Mirela Voss");
    screen.getByRole("button", { name: "Add Mirela Voss" });
  });
});

describe("the character picker", () => {
  function Claim({ claimant }: { claimant: string | null }) {
    const [draft, setDraft] = useState<ClaimantDraft>({ claimant: "character", claimant_id: claimant, claimant_name: "", claimant_title: "", claimant_sect: "", public: true });
    return <ClaimantFields troupeId="t1" draft={draft} set={(change) => setDraft((d) => ({ ...d, ...change }))} />;
  }
  /** A map claim's form, its roster on the way until let go. */
  async function claim(claimant: string | null) {
    const roster = gate();
    vi.spyOn(api, "GET").mockImplementation((async (url: string) => {
      if (url !== "/api/troupes/{troupe_id}/characters") return new Promise(() => {});
      await roster.shut;
      const data = [{ character_id: "c1", character_name: "Tobias Wren", kind: "pc", titles: [], active_title: null }];
      return { data, response: new Response(null, { status: 200 }) };
    }) as never);
    draw(<Claim claimant={claimant} />);
    return () => act(async () => (roster.open(), settle()));
  }
  const search = () => screen.getByRole("combobox", { name: "Character" }) as HTMLInputElement;

  it("on a map claim keeps a search typed before the roster loads, and the cursor in it", async () => {
    const load = await claim(null);
    search().focus();
    fireEvent.change(search(), { target: { value: "Tob" } });
    await load();
    expect(search().value).toBe("Tob");
    expect(document.activeElement).toBe(search());
  });

  it("on a map claim names who claims it once the roster loads", async () => {
    const load = await claim("c1");
    expect(search().value).toBe("");
    await load();
    expect(search().value).toBe("Tobias Wren");
  });

  it("is emptied when nobody is picked any more, but keeps a search typed over the last", () => {
    const choices = [{ id: "c1", name: "Tobias Wren", kind: "pc", title: "" }];
    function Picks() {
      const [picked, setPicked] = useState<string | null>("c1");
      return (
        <>
          <CharacterPicker label="Character" listLabel="Characters" choices={choices} picked={picked} onPick={(c) => setPicked(c?.id ?? null)} />
          <button onClick={() => setPicked(null)}>Nobody</button>
        </>
      );
    }
    render(<Picks />);
    fireEvent.click(screen.getByRole("button", { name: "Nobody" }));
    expect(search().value).toBe("");
    fireEvent.focus(search());
    fireEvent.click(screen.getByRole("option", { name: /Tobias Wren/ }));
    expect(search().value).toBe("Tobias Wren");
    fireEvent.change(search(), { target: { value: "Tobias W" } });
    expect(search().value).toBe("Tobias W");
  });
});

describe("a settings card", () => {
  it("keeps what is typed after Save, while the page is read again", async () => {
    const reread = gate();
    function Card() {
      const form = useSettingForm({ name: "Elysium" }, () => reread.shut);
      return (
        <SettingForm form={form}>
          <input aria-label="Name" value={form.value.name} onChange={(e) => form.set({ name: e.target.value })} />
        </SettingForm>
      );
    }
    draw(<Card />);
    const box = screen.getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(box, { target: { value: SENT } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.change(box, { target: { value: NEXT } });
    await act(async () => (reread.open(), settle()));
    expect(box.value).toBe(NEXT);
    screen.getByText("Not saved yet");
  });
});

describe("a message in a conversation", () => {
  type Editor = { commands: { insertContent: (words: string) => void; setContent: (words: string, options: { emitUpdate: boolean }) => void; focus: () => void }; getText: () => string; can: () => { undo: () => boolean } };
  const box = () => screen.getByRole("textbox", { name: "Message, as Tobias Wren" }) as HTMLElement & { editor: Editor };
  const write = (words: string) => act(async () => box().editor.commands.insertContent(words));
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  async function written(options?: { refuse: boolean }) {
    const server = serve(
      {
        "/api/conversations/{conversation_id}/messages": {
          messages: [],
          write_as: [{ id: "c1", name: "Tobias Wren" }],
          draft: null,
          text_limit: 4000,
          pictures: false,
          most_pictures: 0,
          earlier: false,
          can_hide: false,
          why_not: null,
        },
      },
      options,
    );
    draw(<ConversationMessages conversation={conversation as unknown as ConversationOut} />);
    await waitFor(() => expect(box().editor).toBeTruthy(), { timeout: 10_000 });
    box().focus();
    await write("Meet me at the pier.");
    press("Send");
    await waitFor(() => expect(server.sent).toHaveLength(1));
    return server;
  }

  it("is emptied as soon as the server has it, with the cursor still in the box", { timeout: 20_000 }, async () => {
    const server = await written();
    await server.answer();
    expect(box().editor.getText()).toBe("");
    expect(document.activeElement).toBe(box());
    // Undo doesn't bring back what was sent.
    expect(box().editor.can().undo()).toBe(false);
    await server.reread();
    expect(box().editor.getText()).toBe("");
  });

  it("keeps the next one, begun while the page is read again, and keeps it as a draft", { timeout: 20_000 }, async () => {
    const server = await written();
    await server.answer();
    await write("Bring a lantern.");
    press("Send");
    await waitFor(() => expect(server.kept).toEqual(["Bring a lantern."]), { timeout: 4000 });
    await server.reread();
    expect(box().editor.getText()).toBe("Bring a lantern.");
    expect(server.sent).toHaveLength(1);
  });

  it("keeps what was typed on after it while it was on its way, and keeps that as a draft", { timeout: 20_000 }, async () => {
    const server = await written();
    await write(" Bring a lantern.");
    await server.answer();
    expect(box().editor.getText()).toBe("Bring a lantern.");
    expect(document.activeElement).toBe(box());
    await write(" And rope.");
    await waitFor(() => expect(server.kept).toEqual(["Bring a lantern. And rope."]), { timeout: 4000 });
    await server.reread();
    expect(box().editor.getText()).toBe("Bring a lantern. And rope.");
  });

  it("stays when it can't be sent, and is kept as a draft", { timeout: 20_000 }, async () => {
    const server = await written({ refuse: true });
    await write(" Bring a lantern.");
    // Longer than a draft waits to be kept.
    await act(() => new Promise((r) => setTimeout(r, 1700)));
    expect(server.kept).toEqual([]);
    await server.answer();
    expect(box().editor.getText()).toBe("Meet me at the pier. Bring a lantern.");
    await waitFor(() => expect(server.kept).toEqual(["Meet me at the pier. Bring a lantern."]), { timeout: 4000 });
  });
});

describe("an award to the whole troupe", () => {
  async function awarded() {
    const server = serve({
      "/api/troupes/{troupe_id}/xp-awards": {
        ceiling: null,
        catch_up: null,
        session_xp: 8,
        characters: [
          { character_id: "c1", character_name: "Tobias Wren", player_name: "Wren", given: 0 },
          { character_id: "c2", character_name: "Mirela Voss", player_name: "Quill", given: 0 },
        ],
        total: 16,
        held_back: 0,
        held: [],
        catch_up_total: 0,
        caught_up: [],
      },
    });
    draw(<XpAwardsTab troupeId="t1" />);
    fireEvent.change(await screen.findByLabelText("Note everyone gets"), { target: { value: SENT } });
    fireEvent.click(screen.getByRole("button", { name: "Award…" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, award 16 XP" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    return server;
  }
  const note = () => screen.getByLabelText("Note everyone gets") as HTMLInputElement;
  const less = () => fireEvent.click(screen.getByRole("button", { name: "Less XP for Mirela Voss" }));

  it("empties its note as soon as the server has it", async () => {
    const server = await awarded();
    await server.answer();
    expect(note().value).toBe("");
    await server.reread();
  });

  it("keeps the next note and amounts, begun while it is on its way", async () => {
    const server = await awarded();
    fireEvent.change(note(), { target: { value: NEXT } });
    less();
    await server.answer();
    await server.reread();
    expect(note().value).toBe(NEXT);
    screen.getByText(/^15 XP to 2 of 2 characters/);
  });
});

describe("why the XP floor changes", () => {
  it("is emptied of what was sent, and keeps what was typed since", async () => {
    const server = serve({ "/api/troupes/{troupe_id}/xp-range": { floor: 0, ceiling: 100, entries: [], games: 0, downtimes: 0 } });
    draw(<XpRangeCard troupeId="t1" canEdit />);
    const floor = (value: string) => fireEvent.change(screen.getByLabelText("Floor"), { target: { value } });
    const why = () => screen.getByLabelText("Why") as HTMLInputElement;
    await screen.findByLabelText("Floor");
    floor("10");
    fireEvent.change(why(), { target: { value: SENT } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    floor("20");
    fireEvent.change(why(), { target: { value: NEXT } });
    await server.answer();
    await server.reread();
    expect(why().value).toBe(NEXT);
  });
});

describe("the correction of an award", () => {
  const why = () => screen.getByLabelText("Why") as HTMLInputElement;
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Correct this award" }));

  it("closes once the history is read again, and offers what was typed since for the next", async () => {
    const entry = { id: "e1", kind: "award", amount: 8, reason: "Game", at: "2026-12-01T00:00:00Z", entered_on: "2026-12-01", correctable: true, corrected_to: null };
    const server = serve({ "/api/characters/{character_id}/xp": [entry] });
    draw(<XpTab character={xpOf} />);
    await screen.findByRole("button", { name: "Correct this award" });
    open();
    fireEvent.change(screen.getByLabelText(/Should give/), { target: { value: "6" } });
    fireEvent.change(why(), { target: { value: SENT } });
    fireEvent.click(screen.getByRole("button", { name: "Correct" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    fireEvent.change(why(), { target: { value: NEXT } });
    await server.answer();
    expect(why().value).toBe(NEXT);
    await server.reread();
    expect(screen.queryByLabelText("Why")).toBeNull();
    open();
    expect(why().value).toBe(NEXT);
  });
});

describe("a remembrance taken out", () => {
  const box = () => screen.getByLabelText("Your memory of Isaura Quill") as HTMLTextAreaElement;
  async function takenOut() {
    const kept = { remembrance_id: "r1", name: "Isaura Quill", text: SENT, published: false, reason: "", picture: null, clan: null };
    const server = serve({
      "/api/characters/{character_id}/downtime/remembrances": { remembered: [kept], most: 500, submitted: false },
      "/api/characters/{character_id}/downtime/remembrances/{remembrance_id}": { remembered: [{ ...kept, text: null }], most: 500, submitted: false },
    });
    draw(<RemembrancesForm characterId="c1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Take out" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    return server;
  }

  it("empties its box", async () => {
    const server = await takenOut();
    await server.answer();
    expect(box().value).toBe("");
  });

  it("keeps the next one, typed while it is on its way", async () => {
    const server = await takenOut();
    fireEvent.change(box(), { target: { value: NEXT } });
    await server.answer();
    expect(box().value).toBe(NEXT);
  });
});

describe("a blog article's address", () => {
  const article = { id: "a1", status: "submitted", slug: "first-night", slug_fixed: false, title: "The first night", summary: "", body: "", author_id: "u1", author_name: "Wren", note: "", tags: [], picture: null, picture_sizes: [], body_pictures: [], troupe: null, revision: null, waiting: "article" };
  const box = () => screen.queryByRole("textbox", { name: "Address" }) as HTMLInputElement | null;
  async function saved() {
    const server = serve({
      "/api/blog/queue": { waiting: [article], published: [], unpublished: [] },
      "/api/blog/tags": [],
      "/api/blog/articles/{article_id}/slug": { ...article, slug: "second-night" },
    });
    draw(<BlogTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    fireEvent.change(box()!, { target: { value: "second-night" } });
    fireEvent.click(screen.getByRole("button", { name: "Save address" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    return server;
  }

  it("closes as soon as the server has it, showing the new one", async () => {
    const server = await saved();
    await server.answer();
    expect(box()).toBeNull();
    screen.getByText(/\/blog\/second-night/);
  });

  it("stays open with what was typed since", async () => {
    const server = await saved();
    fireEvent.change(box()!, { target: { value: "third-night" } });
    await server.answer();
    await server.reread();
    expect(box()?.value).toBe("third-night");
    fireEvent.click(screen.getByRole("button", { name: "Save address" }));
    await waitFor(() => expect(server.sent.map((s) => s.body)).toEqual([{ slug: "second-night" }, { slug: "third-night" }]));
  });
});

describe("a merit's free choices", () => {
  const trait = {
    category: "merits",
    name: "Well Taught",
    detail: "",
    free_choices: [
      {
        grant: "skills",
        category: "skills",
        category_name: "skill",
        count: 2,
        points: null,
        places: null,
        dots: null,
        most: null,
        complete: false,
        locked: null,
        picks: [],
        options: ["Brawl", "Drive", "Stealth"].map((name) => ({ name, needs_detail: false, rating: null })),
      },
    ],
  } as unknown as SheetTraitOut;
  const open = () => screen.queryByRole("button", { name: "Save" });
  async function saved() {
    const server = serve({});
    draw(<FreeChoicesRow character={xpOf} trait={trait} editable />);
    fireEvent.click(screen.getByRole("button", { name: "Choose the free traits for Well Taught" }));
    choose("skill, choice 1", "Brawl");
    fireEvent.click(open()!);
    await waitFor(() => expect(server.sent).toHaveLength(1));
    return server;
  }

  it("close as soon as the server has them", async () => {
    const server = await saved();
    await server.answer();
    expect(open()).toBeNull();
  });

  it("stay open with what was ticked since", async () => {
    const server = await saved();
    choose("skill, choice 2", "Drive");
    await server.answer();
    await server.reread();
    expect((screen.getByLabelText("skill, choice 2") as HTMLSelectElement).value).toBe("Drive");
  });
});

describe("assigning ticked responses", () => {
  const item = (id: string, name: string) => ({
    id,
    character_id: `c-${id}`,
    character_name: name,
    question: "What do you do?",
    answer: "",
    body: "",
    status: "unassigned",
    step: 1,
    step_name: "Actions",
    keyword: "",
    keyword_details: [],
    action_kind: null,
    progress_kind: "",
    assigned_to_any_narrator: false,
    assigned_to_user_id: null,
    countered_by: [],
    influence: null,
    influence_blocks: [],
    items: [],
    structured: {},
  });
  const box = (name: string) => screen.getByRole("checkbox", { name: `Select ${name}: What do you do?` }) as HTMLInputElement;
  async function assigned() {
    const server = serve({
      "/api/cycles/{cycle_id}/responses": [item("r1", "Tobias Wren"), item("r2", "Mirela Voss")],
      "/api/troupes/{troupe_id}/staff": [],
      "/api/cycles/{cycle_id}/responses/assignment": { assigned: 1 },
    });
    draw(<ResponsesTab cycle={{ id: "y1", troupe_id: "t1", action_kinds: {} } as unknown as CycleOut} />);
    await screen.findByRole("checkbox", { name: /Select Tobias Wren: / });
    fireEvent.click(box("Tobias Wren"));
    choose("Assign selected to", "any");
    fireEvent.click(screen.getByRole("button", { name: "Assign 1" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    return server;
  }

  it("unticks them as soon as the server has it, and says so", async () => {
    const server = await assigned();
    await server.answer();
    expect(box("Tobias Wren").checked).toBe(false);
    screen.getByText("1 response now with any narrator.");
  });

  it("keeps those ticked while it is on its way", async () => {
    const server = await assigned();
    fireEvent.click(box("Mirela Voss"));
    await server.answer();
    await server.reread();
    expect([box("Tobias Wren").checked, box("Mirela Voss").checked]).toEqual([false, true]);
  });

  it("keeps those ticked while the page is read again", async () => {
    const server = await assigned();
    await server.answer();
    fireEvent.click(box("Mirela Voss"));
    await server.reread();
    expect(box("Mirela Voss").checked).toBe(true);
  });
});

/** Something chosen, and sent with a button beside it. */
const CHOICES: { place: string; held: Json; draw: () => ReactNode; field: string; button: string; sent: string; next: string }[] = [
  {
    place: "a character for a quest's party",
    held: {
      "/api/quests/{quest_id}": { ...quest, can_send: true },
      "/api/troupes/{troupe_id}/quest-characters": [
        { id: "c1", name: "Tobias Wren" },
        { id: "c2", name: "Mirela Voss" },
      ],
    },
    draw: () => at(<QuestPage troupeId="t1" />, ":questId"),
    field: "Character",
    button: "Add to the party",
    sent: "c1",
    next: "c2",
  },
  {
    place: "whom a quest is shared with",
    held: {
      "/api/characters/{character_id}/quests": NO_QUESTS,
      "/api/characters/{character_id}/quests/{quest_id}": { ...quest, party: [], results: [], can_share: true },
      "/api/characters/{character_id}/quests/{quest_id}/share-choices": [
        { id: "c1", name: "Tobias Wren" },
        { id: "c2", name: "Mirela Voss" },
      ],
    },
    draw: () => <QuestsTab characterId="c3" />,
    field: "Share with",
    button: "Share",
    sent: "c1",
    next: "c2",
  },
  {
    place: "whom a request at a game is handed to",
    held: {
      "/api/troupes/{troupe_id}/requests": {
        can_hand_on: true,
        running: true,
        me: "u1",
        staff: [{ person: { id: "u2", display_name: "Wren" } }, { person: { id: "u3", display_name: "Voss" } }],
        games: [
          {
            game: { id: "g1", starts_at: "2026-12-01T18:00:00Z", ends_at: "2026-12-01T23:00:00Z" },
            over: false,
            requests: [{ id: "r1", kind: "question", status: "waiting", character_name: "Tobias Wren", asked_by: { id: "u9", display_name: "Quill" }, asked_at: "2026-12-01T19:00:00Z", text: "May I?" }],
          },
        ],
      },
    },
    draw: () => <RequestsTab troupeId="t1" />,
    field: "Hand it to",
    button: "Hand on",
    sent: "u2",
    next: "u3",
  },
  {
    place: "whose boons to audit",
    held: { "/api/troupes/{troupe_id}/boon-audits": { can_audit: true, subjects: [{ id: "c1", name: "Tobias Wren" }, { id: "c2", name: "Mirela Voss" }], recipients: [], audits: [] } },
    draw: () => <AuditsCard troupeId="t1" />,
    field: "Audit",
    button: "Make the audit",
    sent: "c1",
    next: "c2",
  },
];

describe.each(CHOICES)("choosing $place", ({ held, draw: what, field, button, sent, next }) => {
  const box = () => screen.getByLabelText(field, { selector: "select" }) as HTMLSelectElement;
  const press = () => fireEvent.click(screen.getByRole("button", { name: button }));
  async function send() {
    const server = serve(held);
    draw(what());
    await waitFor(() => expect([...box().options].map((o) => o.value)).toContain(next));
    choose(field, sent);
    press();
    await waitFor(() => expect(server.sent).toHaveLength(1));
    return server;
  }

  it("is emptied as soon as the server has it", async () => {
    const server = await send();
    await server.answer();
    expect(box().value).toBe("");
  });

  it("keeps the next one chosen while it is on its way, and sends neither twice", async () => {
    const server = await send();
    choose(field, next);
    press();
    await server.answer();
    await server.reread();
    expect(box().value).toBe(next);
    expect(server.sent).toHaveLength(1);
  });
});

/** Something being changed, whose form closes once it is saved and what is behind it is read
 * again (#1776), or at once where the save's own answer is what is behind it (`answered`). */
const EDITS: { place: string; held: Json; draw: () => ReactNode; start: RegExp; field: string; button: string; sent?: string; next?: string; answered?: true }[] = [
  {
    place: "a quest's details",
    held: { "/api/quests/{quest_id}": { ...quest, can_edit: true, staff_notes: "" } },
    draw: () => at(<QuestPage troupeId="t1" />, ":questId"),
    start: /^Edit$/,
    field: "Quest name",
    button: "Save",
  },
  {
    place: "a quest's scenarios",
    held: { "/api/quests/{quest_id}": { ...quest, can_edit: true, scenarios: [{ number: 1, success_text: "", fail_text: "", result: null, throws: [], resources: [] }] } },
    draw: () => at(<QuestPage troupeId="t1" />, ":questId"),
    start: /^Edit scenarios$/,
    field: "Success text",
    button: "Save scenarios",
  },
  {
    place: "a nomination already written",
    held: { "/api/characters/{character_id}/downtime/nominations": { nominations: [{ id: "n1", text: "A fine speech.", about: null, published: false }], choices: [], most: 500, submitted: false } },
    draw: () => <NominationsForm characterId="c1" />,
    start: /^Edit the nomination/,
    field: "Nomination",
    button: "Save",
    answered: true,
  },
  {
    place: "why a clan is rare",
    held: { "/api/troupes/{troupe_id}/clan-rarity": { clans: [{ clan: "Toreador", house: "rare", note: "", book: { Camarilla: "common" } }], setting: null, sects: ["Camarilla"] } },
    draw: () => <ClanRarity troupeId="t1" canEdit />,
    start: /^Edit clan rarity$/,
    field: "Why the Toreador are rare",
    button: "Save",
  },
  {
    place: "how far back lookups go",
    held: { "/api/troupes/{troupe_id}": { id: "t1", influence_lookback_days: 30 } },
    draw: () => <InfluenceLookback troupeId="t1" canEdit />,
    start: /^Edit how far/,
    field: "Days to look back",
    button: "Save",
    sent: "40",
    next: "50",
  },
];

describe.each(EDITS)("changing $place", ({ held, draw: what, start, field, button, sent = SENT, next = NEXT, answered }) => {
  const box = () => screen.queryByLabelText(field, { selector: "input, textarea" }) as HTMLInputElement | null;
  const type = (value: string) => fireEvent.change(box()!, { target: { value } });
  const press = () => fireEvent.click(screen.getByRole("button", { name: button }));
  async function send(refuse = false) {
    const server = serve(held, { refuse, saved: () => held[Object.keys(held)[0]!] });
    draw(what());
    fireEvent.click(await screen.findByRole("button", { name: start }));
    type(sent);
    press();
    await waitFor(() => expect(server.sent).toHaveLength(1));
    return server;
  }

  it(answered ? "closes once the server has it" : "closes once it is read again, never onto the old", async () => {
    const server = await send();
    await server.answer();
    expect(box()?.value).toBe(answered ? undefined : sent);
    await server.reread();
    expect(box()).toBeNull();
  });

  it.skipIf(answered)("stays open with what is typed while it is read again", async () => {
    const server = await send();
    await server.answer();
    type(next);
    await server.reread();
    expect(box()?.value).toBe(next);
  });

  it("stays open with what was typed when it is refused", async () => {
    const server = await send(true);
    await server.answer();
    await server.reread();
    expect(box()?.value).toBe(sent);
  });

  it("stays open with what was typed while it was on its way", async () => {
    const server = await send();
    type(next);
    await server.answer();
    await server.reread();
    expect(box()?.value).toBe(next);
    press();
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(JSON.stringify(server.sent[1])).toContain(next);
  });
});

/** Something with a form always there, which shows it as it is saved. */
const SHOWN: { place: string; held: Json; draw: () => ReactNode; field: string | RegExp; button: string; saved: (body: Json) => unknown }[] = [
  {
    place: "a quest's tale, by staff",
    held: { "/api/quests/{quest_id}": { ...told, can_check: true } },
    draw: () => at(<QuestPage troupeId="t1" />, ":questId"),
    field: "The tale",
    button: "Save without approving",
    saved: () => ({}),
  },
  {
    place: "a quest's tale, by its player",
    held: {
      "/api/characters/{character_id}/quests": NO_QUESTS,
      "/api/characters/{character_id}/quests/{quest_id}": { ...told, party: [], results: [], can_write_tale: true },
    },
    draw: () => <QuestsTab characterId="c3" />,
    field: "The tale",
    button: "Save",
    saved: () => ({}),
  },
  {
    place: "a card's text",
    held: { "/api/characters/{character_id}/jyhad-card": jyhad },
    draw: () => at(<JyhadCardPage />, ":characterId"),
    field: /^Card text/,
    button: "Save",
    saved: (body) => ({ ...jyhad, ...body }),
  },
  {
    place: "a line",
    held: {},
    draw: () => <LinesVeilsForm value={{ lines: ["Spiders"], veils: [], shared: false }} />,
    field: "Line 1",
    button: "Save",
    saved: (body) => body,
  },
  {
    place: "a blog author's bio",
    held: { "/api/blog/author": author },
    draw: () => <BlogAuthorPage />,
    field: "Bio",
    button: "Save",
    saved: (body) => ({ ...author, ...body }),
  },
];

describe.each(SHOWN)("$place", ({ held, draw: what, field, button, saved }) => {
  const box = () => screen.getByLabelText(field, { selector: "input, textarea" }) as HTMLInputElement;
  const type = (value: string) => fireEvent.change(box(), { target: { value } });
  async function send() {
    const server = serve(held, { saved });
    draw(what());
    await waitFor(() => box());
    type(SENT);
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    return server;
  }

  it("never shows the old words once saved", async () => {
    const server = await send();
    await server.answer();
    expect(box().value).toBe(SENT);
  });

  it("keeps what is typed while it is on its way", async () => {
    const server = await send();
    type(NEXT);
    await server.answer();
    await server.reread();
    expect(box().value).toBe(NEXT);
  });
});

describe("a new feeding territory", () => {
  it("changed while it is added stays open, on the one just added", async () => {
    const server = serve({ "/api/troupes/{troupe_id}/feeding-territories": [] }, { saved: (body) => ({ ...body, id: "f1" }) });
    draw(<FeedingTerritories troupeId="t1" canManage />);
    fireEvent.click(await screen.findByRole("button", { name: "Add a territory" }));
    const name = () => screen.getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(name(), { target: { value: SENT } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    fireEvent.change(name(), { target: { value: NEXT } });
    await server.answer();
    await server.reread();
    expect(name().value).toBe(NEXT);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(server.sent[1]!.url).toBe("/api/troupes/{troupe_id}/feeding-territories/{territory_id}");
  });
});

describe("a new real-world map", () => {
  // Its form has no picture to clear.
  it("is added, and its form emptied", async () => {
    const server = serve(
      {
        "/api/troupes/{troupe_id}/maps": [],
        "/api/world-maps": { available: true },
      },
      { saved: () => ({ id: "m1", result: "found", latitude: 53.8, longitude: -1.5 }) },
    );
    draw(<MapsSetting troupe={{ id: "t1", name: "Court of Lanterns" } as TroupeOut} canEdit />);
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: SENT } });
    fireEvent.click(screen.getByRole("radio", { name: "A real-world map" }));
    fireEvent.change(screen.getByLabelText("Where"), { target: { value: "Leeds" } });
    const add = screen.getByRole("button", { name: "Add the map" }) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(false));
    fireEvent.click(add);
    await waitFor(() => expect(server.sent).toHaveLength(1));
    await server.answer();
    await server.reread();
    // The place looked up, its streets asked for, then the map.
    expect(server.sent).toHaveLength(3);
    expect(await screen.findByText(`Added the map ${SENT}.`)).toBeTruthy();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Where") as HTMLInputElement).value).toBe("");
  });
});
