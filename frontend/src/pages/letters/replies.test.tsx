import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { CharacterLettersOut, CharacterOut, LetterOut, LetterTroupeOut, Me } from "../../api/types";
import { routes } from "../../App";
import { DEFAULT_PREFERENCES } from "../../hooks";

/**
 * Going straight from one reply to another, or to a new letter, for the same character
 * (#1670): each starts with its own recipient, subject and words, and what was typed is
 * never thrown away without asking. And what refreshes behind the form (#1678), failing or
 * saying it can't be sent now, never takes the form away.
 */

// jsdom can't type in the formatted editor. Like it, this takes its words only as it opens,
// and hands them back at once, tidied, when they end in a quote.
vi.mock("../character/RichEditor", () => ({
  default: ({ initial, onChange, label }: { initial: string; onChange: (text: string) => void; label: string }) => {
    useEffect(() => {
      if (initial) onChange(initial.trimEnd());
    }, []);
    return <textarea aria-label={label} defaultValue={initial} onChange={(e) => onChange(e.target.value)} />;
  },
}));

// While `lost`, its file doesn't load (#1687). Once loaded it stays so, so each `visit` starts without it.
const editor = vi.hoisted(() => ({ lost: false, visit: 0 }));
vi.mock("../../staleBuild", async (original) => {
  const actual = await original<typeof import("../../staleBuild")>();
  const lost = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: http://localhost/assets/RichEditor.js"));
  const lazyPart: typeof actual.lazyPart = (load, loading) => {
    const fresh = () => ({ visit: editor.visit, Part: actual.lazyPart(() => (editor.lost ? lost() : load()), loading) });
    let now = fresh();
    return (props) => {
      if (now.visit !== editor.visit) now = fresh();
      return <now.Part {...props} />;
    };
  };
  return { ...actual, lazyPart };
});

type Init = { params?: { path?: Record<string, string> }; body?: unknown } | undefined;
type Body = { to: string[]; subject: string; body: string; reply_to_id: string | null; send: boolean };

const me: Me = { id: "u1", handle: "wren", display_name: "Wren", email: "", is_custodian: false, next_handle_change: null, two_step_needed: false, preferences: DEFAULT_PREFERENCES };
const mara = { id: "mara", name: "Mara", kind: "pc", splat: "vampire", status: "active", creation_complete: true, player_id: "u1", play_view: true, assamite_name: "Banu Haqim" } as CharacterOut;
const troupe = {
  troupe_id: "york",
  troupe_name: "York",
  mode: "open",
  delivery: "by_hand",
  as_player: true,
  on_behalf: false,
  most_recipients: 3,
  left: null,
  allowance: null,
  unavailable: null,
  why_not: null,
  aliases: null,
  couriers: null,
  languages: null,
  seals: false,
  awards: [],
  enclosable: null,
} as LetterTroupeOut;
const letter = (id: string, sender: string | null, name: string, subject: string, body: string) =>
  ({
    id,
    sender_id: sender,
    sender_name: name,
    troupe_id: "york",
    troupe_name: "York",
    subject,
    body,
    state: "delivered",
    delivered_at: "2026-12-26T00:00:00Z",
    sent_at: "2026-12-26T00:00:00Z",
    seal: { initial: "M", wax: "red" },
    recipients: [{ character_id: "mara", name: "Mara" }],
    reply_as: [{ id: "mara", name: "Mara", kind: "pc", title: "" }],
    burn_as: [],
    examined: [],
    takers: [],
    secret_readers: [],
  }) as unknown as LetterOut;
const letters: Record<string, LetterOut> = {
  ball: letter("ball", "nils", "Nils", "The ball", "Will you come?"),
  debt: letter("debt", "odile", "Odile", "The debt", "Pay me by Friday."),
  // Under an alias: the reply goes to the alias, whom the server knows.
  mask: letter("mask", null, "The Grey Lady", "A warning", "Trust nobody."),
};

let sent: Body[];
/** Holds the answer to a letter saved until let go, when set. */
let held: Promise<void> | null;
let lessMotion: boolean;
/** How a path's next requests fail, by path. */
let failing: Record<string, (() => unknown) | undefined>;
/** The troupes the character's letters say it can write in, or not. */
let writesIn: LetterTroupeOut[];
/** The paths asked, in turn. */
let asked: string[];

const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
const refusal = (status: number, detail: string) => () => ({ error: { detail }, response: new Response(null, { status }) });
const none = refusal(404, "No such thing.");

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

beforeEach(() => {
  sent = [];
  editor.lost = false;
  editor.visit += 1;
  held = null;
  lessMotion = true;
  failing = {};
  writesIn = [troupe];
  asked = [];
  localStorage.clear();
  window.matchMedia = ((query: string) => ({ matches: lessMotion && query.includes("reduced-motion"), media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;
  vi.spyOn(api, "GET").mockImplementation((async (path: string, init: Init) => {
    asked.push(path);
    if (failing[path]) return failing[path]();
    switch (path) {
      case "/api/auth/me":
        return ok(me);
      case "/api/characters/{character_id}":
        return ok(mara);
      case "/api/characters/{character_id}/letters":
        return ok({ troupes: writesIn, received: [], sent: [], waiting: [], drafts: [], unread: 0, computer: 0, can_change_signet: false } as unknown as CharacterLettersOut);
      case "/api/characters/{character_id}/letters/choices":
        return ok([]);
      case "/api/letters/{letter_id}": {
        const found = letters[init!.params!.path!.letter_id!];
        return found ? ok(found) : none();
      }
      default:
        return none();
    }
  }) as never);
  vi.spyOn(api, "POST").mockImplementation((async (path: string, init: Init) => {
    if (path !== "/api/characters/{character_id}/letters") return none();
    const body = init!.body as Body;
    sent.push(body);
    if (held) await held;
    const out = { ...letter("new", "mara", "Mara", body.subject, body.body), state: "queued", reply_as: [] } as LetterOut;
    letters.new = out;
    return ok(out);
  }) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete letters.new;
  delete letters.draft;
});

const WRITE = "/characters/mara/letters/write";
const replying = (id: string) => `${WRITE}?reply=${id}`;

/** Horatio at the last of `addresses`, each opened in turn, so that all are loaded. */
async function open(...addresses: string[]) {
  const router = createMemoryRouter(routes, { initialEntries: [addresses[0]!] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { networkMode: "always" } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByLabelText("The letter", {}, { timeout: 10_000 });
  const go = (to: string | number) => act(() => router.navigate(to as never));
  for (const address of addresses.slice(1)) {
    await go(address);
    await screen.findByLabelText("The letter");
  }
  return { router, go };
}

const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(box(label), { target: { value } });
const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));
const shown = () => ({
  to: within(screen.queryByRole("list", { name: "To" }) ?? document.createElement("ul"))
    .queryAllByRole("listitem")
    .map((li) => li.textContent!.replace("×", "")),
  subject: box("Subject").value,
  words: box("The letter").value,
});
const asking = () => screen.queryByText("Your changes here aren't saved. Leave anyway? They'll be lost.");

const BALL = { to: ["Nils"], subject: "Re: The ball", words: expect.stringContaining("Will you come?") };
const DEBT = { to: ["Odile"], subject: "Re: The debt", words: expect.stringContaining("Pay me by Friday.") };
const MASK = { to: ["The Grey Lady"], subject: "Re: A warning", words: expect.stringContaining("Trust nobody.") };
const NEW = { to: [], subject: "", words: "" };

describe("from one letter being written to another", () => {
  it("starts each reply with its own recipient, subject and words, by a link, Back and Forward", { timeout: 20_000 }, async () => {
    const { go } = await open(replying("debt"), replying("ball"));
    await waitFor(() => expect(shown()).toEqual(BALL));
    await go(replying("debt"));
    expect(shown()).toEqual(DEBT);
    await go(-1);
    expect(shown()).toEqual(BALL);
    await go(1);
    expect(shown()).toEqual(DEBT);
  });

  it("starts a new letter empty after a reply, and the reply as itself after a new letter", { timeout: 20_000 }, async () => {
    const { go } = await open(replying("ball"), WRITE);
    expect(shown()).toEqual(NEW);
    await go(-1);
    expect(shown()).toEqual(BALL);
    await go(1);
    expect(shown()).toEqual(NEW);
  });

  it("keeps an answer to an alias and one to a character apart", { timeout: 20_000 }, async () => {
    const { go } = await open(replying("mask"), replying("ball"));
    expect(shown()).toEqual(BALL);
    await go(-1);
    expect(shown()).toEqual(MASK);
    await go(1);
    expect(shown()).toEqual(BALL);
  });

  it("sends a reply to whoever wrote the letter it answers", { timeout: 20_000 }, async () => {
    const { go } = await open(replying("debt"), replying("ball"));
    await go(-1);
    await click("Send to Odile");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ reply_to_id: "debt", to: ["odile"], subject: "Re: The debt", body: expect.stringContaining("Pay me by Friday."), send: true });
  });
});

describe("with words typed", () => {
  it.each([
    ["another reply", replying("debt"), DEBT],
    ["a new letter", WRITE, NEW],
  ])("asks before going to %s: Cancel keeps them, Leave starts it afresh", { timeout: 20_000 }, async (_, next, fresh) => {
    const { router, go } = await open(next, replying("ball"));
    type("Subject", "Yes, gladly");
    type("The letter", "I'll wear green.");
    for (const move of [next, -1]) {
      await go(move);
      expect(asking()).not.toBeNull();
      await click("Cancel");
      expect(router.state.location.search).toBe("?reply=ball");
      expect(shown()).toEqual({ to: ["Nils"], subject: "Yes, gladly", words: "I'll wear green." });
    }
    await go(-1);
    await click("Leave");
    expect(shown()).toEqual(fresh);
    // Nothing typed there: no question.
    await go(1);
    expect(asking()).toBeNull();
    expect(shown()).toEqual(BALL);
  });

  it("neither asks nor loses them while the letter answered stays the same", { timeout: 20_000 }, async () => {
    const { go } = await open(replying("ball"));
    type("The letter", "I'll wear green.");
    await go(`${replying("ball")}#top`);
    await go(`${replying("ball")}&from=bell`);
    expect(asking()).toBeNull();
    expect(shown()).toEqual({ ...BALL, words: "I'll wear green." });
  });

  it("goes to the letter once it's sent or kept as a draft, without asking", { timeout: 20_000 }, async () => {
    for (const button of ["Send to Nils", "Save as a draft"]) {
      const { router } = await open(replying("ball"));
      type("The letter", "I'll wear green.");
      await click(button);
      await waitFor(() => expect(router.state.location.pathname).toBe("/letters/new"));
      expect(asking()).toBeNull();
      cleanup();
    }
    expect(sent.map((s) => [s.reply_to_id, s.to, s.body, s.send])).toEqual([
      ["ball", ["nils"], "I'll wear green.", true],
      ["ball", ["nils"], "I'll wear green.", false],
    ]);
  });
});

describe("while a letter is being sent", () => {
  it("sends it as it was, and leaves the next one alone", { timeout: 20_000 }, async () => {
    let letGo = () => {};
    held = new Promise((done) => (letGo = done));
    const { router, go } = await open(replying("debt"), replying("ball"));
    await click("Send to Nils");
    await waitFor(() => expect(sent).toHaveLength(1));
    await go(-1);
    type("The letter", "By Thursday, even.");
    await act(async () => letGo());
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ reply_to_id: "ball", to: ["nils"], subject: "Re: The ball" });
    expect(router.state.location.search).toBe("?reply=debt");
    expect(shown()).toEqual({ ...DEBT, words: "By Thursday, even." });
  });

  it("doesn't call it unsaved once it has gone, as it's seen going out", { timeout: 20_000 }, async () => {
    lessMotion = false;
    const { go } = await open(replying("debt"), replying("ball"));
    type("The letter", "I'll wear green.");
    await click("Send to Nils");
    await screen.findByRole("dialog", { name: "Sending the letter" });
    await go(-1);
    expect(asking()).toBeNull();
    expect(shown()).toEqual(DEBT);
  });
});

describe("a draft sent from its own page (#1757)", () => {
  it("is seen going out, then shows as the letter sent", { timeout: 20_000 }, async () => {
    lessMotion = false;
    const kept = { ...letter("draft", "mara", "Mara", "The ball", "Dear Nils"), state: "draft", can_edit: true, reply_as: [], recipients: [{ character_id: "nils", name: "Nils" }] } as unknown as LetterOut;
    letters.draft = kept;
    vi.spyOn(api, "PUT").mockImplementation((async () => ok(kept)) as never);
    vi.spyOn(api, "POST").mockImplementation((async () => {
      letters.draft = { ...kept, state: "queued", can_edit: false } as LetterOut;
      return ok(letters.draft);
    }) as never);
    await open("/letters/draft");
    asked = [];
    fireEvent.submit(screen.getByRole("form", { name: "Write a letter" }));
    const going = await screen.findByRole("dialog", { name: "Sending the letter" });
    // The page is read again behind it, but for the letter.
    await waitFor(() => expect(asked).toContain("/api/characters/{character_id}/letters"));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(asked).not.toContain("/api/letters/{letter_id}");
    expect(going.isConnected).toBe(true);
    fireEvent.click(going);
    await waitFor(() => expect(screen.queryByRole("form", { name: "Write a letter" })).toBeNull());
    expect(document.body.textContent).toContain("Sent: it goes out as the troupe delivers letters.");
  });
});

describe("while a letter is being saved as a draft", () => {
  const WORDS = "I'll wear green.";
  async function saving() {
    let letGo = () => {};
    held = new Promise((done) => (letGo = done));
    const { router } = await open(replying("ball"));
    type("The letter", WORDS);
    await click("Save as a draft");
    await waitFor(() => expect(sent).toHaveLength(1));
    const again: { id: string; body: Body }[] = [];
    vi.spyOn(api, "PUT").mockImplementation((async (_path: string, init: Init) => {
      again.push({ id: init!.params!.path!.letter_id!, body: init!.body as Body });
      return ok(letters.new);
    }) as never);
    return { router, again, answer: () => act(async () => (letGo(), await new Promise((done) => setTimeout(done, 50)))) };
  }

  it("leaves as soon as the server has it, not once the page is read again (#1739)", { timeout: 20_000 }, async () => {
    const { router, answer } = await saving();
    failing[LETTERS] = () => new Promise(() => {});
    await answer();
    await waitFor(() => expect(router.state.location.pathname).toBe("/letters/new"));
  });

  it("keeps what is written meanwhile, and saves it to the same draft (#1739)", { timeout: 20_000 }, async () => {
    const { router, again, answer } = await saving();
    type("The letter", `${WORDS} And a mask.`);
    await answer();
    expect(router.state.location.search).toBe("?reply=ball");
    expect(shown().words).toBe(`${WORDS} And a mask.`);
    await click("Save as a draft");
    await waitFor(() => expect(router.state.location.pathname).toBe("/letters/new"));
    expect(asking()).toBeNull();
    expect(sent).toHaveLength(1);
    expect(again.map((a) => [a.id, a.body.body])).toEqual([["new", `${WORDS} And a mask.`]]);
  });
});

const LETTERS = "/api/characters/{character_id}/letters";
const LETTER = "/api/letters/{letter_id}";
const broken = refusal(500, "Something went wrong (500).");
const noAnswer = () => {
  throw new TypeError("Failed to fetch");
};

/** Coming back to the window: everything on screen is asked again, and answered. */
async function comeBack() {
  asked = [];
  await act(async () => {
    window.dispatchEvent(new Event("visibilitychange"));
    await new Promise((done) => setTimeout(done, 50));
  });
  expect(asked).toContain(LETTERS);
}

describe("when what is behind the form is asked again", () => {
  const TYPED = { subject: "Yes, gladly", words: "I'll wear green." };
  const DRAFT = { ...letter("draft", "mara", "Mara", "The ball", "Dear Nils"), state: "draft", can_edit: true, recipients: [{ character_id: "nils", name: "Nils" }], reply_as: [] } as unknown as LetterOut;
  const write = () => {
    type("Subject", TYPED.subject);
    type("The letter", TYPED.words);
  };

  it.each([
    ["a new letter", "the character's letters", WRITE, LETTERS, [], "a server error", broken],
    ["a new letter", "the character's letters", WRITE, LETTERS, [], "no answer", noAnswer],
    ["a reply", "the character's letters", replying("ball"), LETTERS, ["Nils"], "a server error", broken],
    ["a reply", "the character's letters", replying("ball"), LETTERS, ["Nils"], "no answer", noAnswer],
    ["a reply", "the letter it answers", replying("ball"), LETTER, ["Nils"], "a server error", broken],
    ["a reply", "the letter it answers", replying("ball"), LETTER, ["Nils"], "no answer", noAnswer],
  ])("keeps %s as it is when %s can't be refreshed (%s, %s, %s, %s)", { timeout: 20_000 }, async (_what, _which, address, path, to, _how, fails) => {
    await open(address);
    write();
    const form = box("The letter");
    failing[path] = fails;
    await comeBack();
    expect(asked).toContain(path);
    expect(shown()).toEqual({ to, ...TYPED });
    // The same form, not one opened again.
    expect(box("The letter")).toBe(form);
    expect(screen.queryByRole("alert")).toBeNull();
    failing = {};
    await comeBack();
    expect(box("The letter")).toBe(form);
    expect(shown()).toEqual({ to, ...TYPED });
  });

  it.each([
    ["a new letter", WRITE, LETTERS, [], "No such character."],
    ["a reply", replying("ball"), LETTERS, ["Nils"], "No such character."],
    ["a reply", replying("ball"), LETTER, ["Nils"], "No such letter."],
  ])("says so above %s once what it needs is gone, and keeps the words (%s, %s)", { timeout: 20_000 }, async (_what, address, path, to, why) => {
    await open(address);
    write();
    failing[path] = refusal(404, why);
    await comeBack();
    expect(screen.getByRole("alert").textContent).toBe(why);
    expect(shown()).toEqual({ to, ...TYPED });
  });

  it.each([
    ["a new letter", WRITE, []],
    ["a reply", replying("ball"), ["Nils"]],
  ])("says why %s can't be sent now, and keeps the words", { timeout: 20_000 }, async (_what, address, to) => {
    await open(address);
    write();
    writesIn = [{ ...troupe, why_not: "Mara is retired." }];
    await comeBack();
    expect(screen.getByRole("alert").textContent).toBe("Mara is retired.");
    expect(shown()).toEqual({ to, ...TYPED });
    writesIn = [troupe];
    await comeBack();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(shown()).toEqual({ to, ...TYPED });
  });

  it("keeps a new letter in the troupe it was for, when that one stops and another doesn't", { timeout: 20_000 }, async () => {
    const hull = { ...troupe, troupe_id: "hull", troupe_name: "Hull" };
    writesIn = [troupe, hull];
    await open(WRITE);
    write();
    writesIn = [{ ...troupe, why_not: "York is archived." }, hull];
    await comeBack();
    expect(screen.getByRole("alert").textContent).toBe("York is archived.");
    expect(box("Troupe").value).toBe("york");
    type("Troupe", "hull");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(shown()).toEqual({ to: [], ...TYPED });
  });

  it.each([
    ["the draft", LETTER],
    ["the character's letters", LETTERS],
  ])("keeps a draft being written when %s can't be refreshed, and says when it's gone", { timeout: 20_000 }, async (_what, path) => {
    letters.draft = DRAFT;
    await open("/letters/draft");
    write();
    failing[path] = broken;
    await comeBack();
    expect(asked).toContain(path);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(shown()).toEqual({ to: ["Nils"], ...TYPED });
    failing[path] = none;
    await comeBack();
    expect(screen.getByRole("alert").textContent).toBe("No such thing.");
    expect(shown()).toEqual({ to: ["Nils"], ...TYPED });
  });

  it.each([
    ["a reply", "the letter it answers", replying("ball"), LETTER, BALL],
    ["a draft", "the character's letters", "/letters/draft", LETTERS, { to: ["Nils"], subject: "The ball", words: "Dear Nils" }],
  ])("offers to try again for %s when %s never loaded", { timeout: 20_000 }, async (_what, _which, address, path, opened) => {
    letters.draft = DRAFT;
    failing[path] = broken;
    const router = createMemoryRouter(routes, { initialEntries: [address] });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByText("Something went wrong (500).", {}, { timeout: 10_000 });
    expect(screen.queryByLabelText("The letter")).toBeNull();
    failing = {};
    await click("Try again");
    await screen.findByLabelText("The letter");
    expect(shown()).toEqual(opened);
  });
});

describe("when the character's page behind the form is asked again", () => {
  const CHARACTER = "/api/characters/{character_id}";
  const TYPED = { subject: "Yes, gladly", words: "I'll wear green." };
  const write = () => {
    type("Subject", TYPED.subject);
    type("The letter", TYPED.words);
  };
  const button = (name: string | RegExp) => screen.queryByRole("button", { name });
  const page = () => document.body.textContent!;
  /** Coming back to the window: the character is asked again, and answered. */
  const comeBack = async () => {
    asked = [];
    await act(async () => {
      window.dispatchEvent(new Event("visibilitychange"));
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(asked).toContain(CHARACTER);
  };
  const OFF = { ...troupe, unavailable: "York doesn't use letters.", why_not: "York doesn't use letters." };
  const COPY = "Copy the letter";
  const copied = () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    return writeText;
  };
  afterEach(() => {
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it.each([
    ["a new letter", WRITE, [], "a server error", broken],
    ["a new letter", WRITE, [], "no answer", noAnswer],
    ["a reply", replying("ball"), ["Nils"], "a server error", broken],
    ["a reply", replying("ball"), ["Nils"], "no answer", noAnswer],
  ])("keeps %s as it is when the character can't be refreshed (%s, %s, %s)", { timeout: 20_000 }, async (_what, address, to, _how, fails) => {
    await open(address);
    write();
    const form = box("The letter");
    failing[CHARACTER] = fails;
    await comeBack();
    expect(shown()).toEqual({ to, ...TYPED });
    expect(box("The letter")).toBe(form);
    expect(screen.queryByRole("alert")).toBeNull();
    failing = {};
    await comeBack();
    expect(box("The letter")).toBe(form);
  });

  it.each([
    ["a new letter", WRITE, []],
    ["a reply", replying("ball"), ["Nils"]],
  ])("keeps %s when the troupe turns letters off, to copy or save and not to send", { timeout: 20_000 }, async (_what, address, to) => {
    const writeText = copied();
    await open(address);
    write();
    const form = box("The letter");
    writesIn = [OFF];
    await comeBack();
    expect(shown()).toEqual({ to, ...TYPED });
    expect(box("The letter")).toBe(form);
    expect(screen.getByRole("alert").textContent).toBe("York doesn't use letters.");
    expect(button(/^Send/)).toBeNull();
    fireEvent.submit(screen.getByRole("form", { name: "Write a letter" }));
    await click(COPY);
    expect(writeText).toHaveBeenCalledWith("Yes, gladly\n\nI'll wear green.");
    expect(sent).toEqual([]);
    writesIn = [troupe];
    await comeBack();
    expect(button(/^Send/)).not.toBeNull();
    writesIn = [OFF];
    await comeBack();
    await click("Save as a draft");
    expect(sent).toMatchObject([{ send: false, body: TYPED.words }]);
  });

  it("drops the page as before when letters are turned off with nothing typed, or once they left", { timeout: 20_000 }, async () => {
    const { go } = await open(WRITE);
    writesIn = [OFF];
    await comeBack();
    expect(page()).toContain("This part of Mara isn't open to you");
    writesIn = [troupe];
    await comeBack();
    await screen.findByLabelText("The letter");
    write();
    writesIn = [OFF];
    await comeBack();
    await go("/characters/mara/log");
    await click("Leave");
    await go(WRITE);
    expect(page()).toContain("This part of Mara isn't open to you");
    expect(page()).not.toContain(TYPED.words);
  });

  it.each([
    ["a new letter", WRITE, 404, "No such character."],
    ["a new letter", WRITE, 403, "Not yours."],
    ["a new letter", WRITE, 401, "Not signed in"],
    ["a reply", replying("ball"), 404, "No such character."],
  ])("leaves only what was typed in %s once the character is no longer theirs (%s, %s)", { timeout: 20_000 }, async (_what, address, status, why) => {
    const writeText = copied();
    const { go } = await open(address);
    write();
    failing[CHARACTER] = refusal(status, why);
    await comeBack();
    expect(screen.getByRole("alert").textContent).toBe(why);
    expect([box("Subject").value, box("The letter").value]).toEqual([TYPED.subject, TYPED.words]);
    expect(box("The letter").readOnly).toBe(true);
    for (const theirs of ["Mara", "Nils", "York"]) expect(page()).not.toContain(theirs);
    expect(document.title).not.toContain("Mara");
    expect(button(/^Send/)).toBeNull();
    expect(button("Save as a draft")).toBeNull();
    await click(COPY);
    expect(writeText).toHaveBeenCalledWith("Yes, gladly\n\nI'll wear green.");
    // A passing fault then doesn't bring the character back.
    failing[CHARACTER] = broken;
    await comeBack();
    expect(page()).not.toContain("Mara");
    expect(screen.getByRole("alert").textContent).toBe(why);
    // Leaving asks first.
    await go("/characters/mara");
    expect(asking()).not.toBeNull();
    await click("Cancel");
    // Theirs again: the letter opens with all it had.
    failing = {};
    await click("Try again");
    await screen.findByRole("button", { name: "Save as a draft" });
    expect(shown()).toEqual({ to: address === WRITE ? [] : ["Nils"], ...TYPED });
  });

  it("never shows the letter a reply quotes, nor anything when nothing was typed", { timeout: 20_000 }, async () => {
    await open(replying("ball"));
    const quote = box("The letter").value;
    type("The letter", `${quote}I'll wear green.`);
    failing[CHARACTER] = none;
    await comeBack();
    expect(box("The letter").value).toBe("I'll wear green.");
    expect(screen.queryByLabelText("Subject")).toBeNull();
    cleanup();
    failing = {};
    await open(replying("ball"));
    failing[CHARACTER] = none;
    await comeBack();
    expect(screen.queryByLabelText("The letter")).toBeNull();
    expect(button("Try again")).not.toBeNull();
  });

  it("says when it couldn't copy", { timeout: 20_000 }, async () => {
    await open(WRITE);
    write();
    failing[CHARACTER] = none;
    await comeBack();
    await click(COPY);
    expect(screen.getByText("Couldn't copy it here: select the words and copy them.")).not.toBeNull();
  });

  it("keeps what was typed to copy when the page becomes the sheet alone", { timeout: 20_000 }, async () => {
    await open(WRITE);
    write();
    failing[CHARACTER] = () => ok({ ...mara, sheet_only: true, building_troupe_id: "york" });
    await comeBack();
    expect(page()).toContain("This part of Mara isn't open to you");
    expect(box("The letter").value).toBe(TYPED.words);
  });

  it("offers to try again when the character never loaded", { timeout: 20_000 }, async () => {
    failing[CHARACTER] = broken;
    const router = createMemoryRouter(routes, { initialEntries: [WRITE] });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByText("Something went wrong (500).", {}, { timeout: 10_000 });
    failing = {};
    await click("Try again");
    await screen.findByLabelText("The letter");
    expect(shown()).toEqual(NEW);
  });

  it("leaves another tab as it is when the character can't be refreshed, and puts it away once it is gone", { timeout: 20_000 }, async () => {
    const { go } = await open(WRITE);
    await go("/characters/mara/letters");
    await screen.findByRole("heading", { name: "Letters" });
    failing[CHARACTER] = broken;
    await comeBack();
    expect(screen.getByRole("heading", { name: "Letters" })).not.toBeNull();
    expect(screen.queryByText("Something went wrong (500).")).toBeNull();
    failing[CHARACTER] = none;
    await comeBack();
    expect(page()).not.toContain("Mara");
    expect(screen.getByRole("alert").textContent).toBe("No such thing.");
  });
});

describe("when the text editor's file is lost (#1687)", () => {
  const CHARACTER = "/api/characters/{character_id}";
  const LOST = "This part of the page couldn't load. Check your connection, then try again.";
  beforeEach(() => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    // React says what it caught.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Horatio at `address`, its editor's file lost. */
  async function openWithout(address: string) {
    editor.lost = true;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: [address] })} />
      </QueryClientProvider>,
    );
    await screen.findByText(LOST, {}, { timeout: 10_000 });
  }

  it.each([
    ["a new letter", WRITE, [], ""],
    ["a reply", replying("ball"), ["Nils"], "Will you come?"],
  ])("says so in the editor's place in %s, and keeps the rest", { timeout: 20_000 }, async (_what, address, to, quote) => {
    await openWithout(address);
    type("Subject", "Yes, gladly");
    await click("Try again");
    await screen.findByText(/still couldn't load/);
    expect(box("Subject").value).toBe("Yes, gladly");
    editor.lost = false;
    await click("Try again");
    await screen.findByLabelText("The letter");
    expect(shown()).toEqual({ to, subject: "Yes, gladly", words: expect.stringContaining(quote) });
    expect(sent).toEqual([]);
  });

  it("keeps what was typed when the character goes and comes back meanwhile (#1678)", { timeout: 20_000 }, async () => {
    await openWithout(WRITE);
    type("Subject", "Yes, gladly");
    failing[CHARACTER] = none;
    await comeBack();
    expect(box("Subject").value).toBe("Yes, gladly");
    expect(box("Subject").readOnly).toBe(true);
    expect(screen.queryByText(LOST)).toBeNull();
    failing = {};
    await click("Try again");
    await screen.findByText(LOST);
    expect(box("Subject").value).toBe("Yes, gladly");
    editor.lost = false;
    await click("Try again");
    await screen.findByLabelText("The letter");
    expect(shown()).toEqual({ to: [], subject: "Yes, gladly", words: "" });
  });
});
