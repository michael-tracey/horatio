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
 * never thrown away without asking.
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

const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
const none = () => ({ error: { detail: "No such thing." }, response: new Response(null, { status: 404 }) });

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
  held = null;
  lessMotion = true;
  localStorage.clear();
  window.matchMedia = ((query: string) => ({ matches: lessMotion && query.includes("reduced-motion"), media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;
  vi.spyOn(api, "GET").mockImplementation((async (path: string, init: Init) => {
    switch (path) {
      case "/api/auth/me":
        return ok(me);
      case "/api/characters/{character_id}":
        return ok(mara);
      case "/api/characters/{character_id}/letters":
        return ok({ troupes: [troupe], received: [], sent: [], waiting: [], drafts: [], unread: 0, computer: 0, can_change_signet: false } as unknown as CharacterLettersOut);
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
