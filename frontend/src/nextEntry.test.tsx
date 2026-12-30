import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "./api/client";
import type { BackstoryOut, CharacterOut, ConversationOut, CycleOut, SheetTraitOut } from "./api/types";
import { CharacterPicker } from "./components/CharacterPicker";
import { SettingForm, useSettingForm } from "./components/SettingCard";
import { ToastProvider } from "./components/Toast";
import { BackstoryReview } from "./pages/character/BackstoryTab";
import { FreeChoicesRow } from "./pages/character/FreeChoices";
import { XpTab } from "./pages/character/XpTab";
import { ConversationMessages } from "./pages/conversations/ConversationMessages";
import { ConversationPage } from "./pages/conversations/ConversationPage";
import { BlogTab } from "./pages/custodian/BlogTab";
import { SuspendPerson } from "./pages/custodian/Suspension";
import { LetterPage } from "./pages/letters/LetterPage";
import { TroupeLetters } from "./pages/letters/TroupeLetters";
import { ClaimantFields, type ClaimantDraft } from "./pages/maps/ClaimantFields";
import { NominationsForm } from "./pages/nominations/NominationsForm";
import { RemembrancesForm } from "./pages/nominations/RemembrancesForm";
import { BoonsTab } from "./pages/play/Boons";
import { BetweenCharacters } from "./pages/troupe/BetweenCharacters";
import { QuestPage } from "./pages/troupe/QuestPage";
import { ResponsesTab } from "./pages/troupe/ResponsesTab";
import { TablesTab } from "./pages/troupe/TablesTab";
import { XpAwardsTab } from "./pages/troupe/XpAwardsTab";
import { XpRangeCard } from "./pages/troupe/XpRange";

/*
 * The next entry, begun while the last is on its way or the page is read again after it,
 * stays (#1718, #1739): a box is emptied of what was sent, once, as soon as the server has it.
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
function serve(held: Json, { refuse = false } = {}) {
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
    return ok(held[url] ?? {});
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

  it("closes once the server has it, and offers what was typed since for the next", async () => {
    const server = serve(TROUPE_LETTERS);
    draw(<TroupeLetters troupeId="t1" />);
    await screen.findByRole("list", { name: "Waiting to be delivered" });
    await more("Hold…");
    fireEvent.change(box(), { target: { value: SENT } });
    fireEvent.click(screen.getByRole("button", { name: "Hold it" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    fireEvent.change(box(), { target: { value: NEXT } });
    await server.answer();
    expect(screen.queryByLabelText("A note to its sender")).toBeNull();
    await server.reread();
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

  it("closes once the server has it, and offers what was typed since for the next", async () => {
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
    expect(screen.queryByLabelText("Why")).toBeNull();
    await server.reread();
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
