import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { CharacterListOut, Me } from "../api/types";
import { clearDevice, keepTaps, rememberTaps, tapsWaiting, waitingTaps } from "./keep";
import { keepNotepad, waitingNotepads } from "../pages/play/notepad";
import { usePlay } from "../pages/play/usePlay";
import { useSendWaiting } from "./Offline";

/**
 * Taps left waiting for a character that has left the person's list (#1747): the app says once
 * that they couldn't be saved, and only then lets them go. Never for a fault of the server's, no
 * answer or an ended session, and never about another person's taps.
 */

const ME = "11111111-1111-4111-8111-111111111111";
const ROSA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BRAM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LIST = "/api/characters";
const PLAY = "/api/characters/{character_id}/play";
const TAPS = "/api/characters/{character_id}/play/taps";
const NOTEPAD = "/api/characters/{character_id}/play/notepad";

type Fault = number | "no answer";
/** What the server says instead of its answer, by path. */
let failing: Record<string, Fault>;
let person: Me | null;
let list: CharacterListOut[];
const sent = vi.fn();
const rosa = { id: ROSA, name: "Rosa", player_id: ME, kind: "pc" } as CharacterListOut;

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

beforeEach(() => {
  failing = {};
  person = { id: ME, display_name: "Wren", two_step_needed: false } as Me;
  list = [];
  sent.mockClear();
  localStorage.clear();
  const answer = async (path: string) => {
    const fault = failing[path];
    if (fault === "no answer") throw new TypeError("Failed to fetch");
    if (fault) return { error: { detail: `The server said ${fault}.` }, response: new Response(null, { status: fault }) };
    return { data: path === "/api/auth/me" ? person : path === LIST ? list : { of: path }, response: new Response(null, { status: 200 }) };
  };
  vi.spyOn(api, "GET").mockImplementation(answer as never);
  vi.spyOn(api, "PUT").mockImplementation((async (path: string, init: { params: { path: { character_id: string } } }) => {
    sent(init.params.path.character_id);
    return answer(path);
  }) as never);
  vi.spyOn(api, "POST").mockImplementation((async (path: string, init: { params: { path: { character_id: string } } }) => {
    sent(init.params.path.character_id);
    return answer(path);
  }) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // Here, so that a test that fails doesn't leave its clipboard to the next.
  delete (navigator as { clipboard?: unknown }).clipboard;
});

function Shell(): ReactNode {
  return useSendWaiting();
}

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], person);
  render(
    <QueryClientProvider client={client}>
      <Shell />
    </QueryClientProvider>,
  );
  return client;
}

const waits = (id: string, taps: string[], name: string, who = ME) => {
  keepTaps(id, who, taps.map((t) => ({ id: t })));
  rememberTaps(id, who, name);
};
/** It has moved: the server knows nothing of it for this person any more. */
const gone = (status: number) => Object.assign(failing, { [PLAY]: status, [TAPS]: status, [NOTEPAD]: status });
const settled = () => act(() => new Promise((done) => setTimeout(done, 100)));
const said = () => screen.queryByText(/couldn't be saved\.$/)?.textContent ?? null;

describe("taps waiting for a character no longer theirs (#1747)", () => {
  it.each([403, 404, 410])("are said to be lost, by the name it had, and go once that is read: %s", async (status) => {
    gone(status);
    waits(ROSA, ["a", "b"], "Rosa");
    open();
    await waitFor(() => expect(said()).toBe("You can no longer open Rosa's Play View, so 2 taps waiting on this device couldn't be saved."));
    // Not before.
    expect(tapsWaiting(ME)).toBe(2);
    fireEvent.click(await screen.findByRole("button", { name: "OK" }));
    expect(said()).toBeNull();
    expect(tapsWaiting(ME)).toBe(0);
    // Nor is its name left behind, or anything said again.
    expect(JSON.stringify({ ...localStorage })).not.toContain("Rosa");
    cleanup();
    open();
    await settled();
    expect(said()).toBeNull();
  });

  it("are said again if the app closes before it is read", async () => {
    gone(404);
    waits(ROSA, ["a"], "Rosa");
    open();
    await waitFor(() => expect(said()).toContain("1 tap waiting"));
    cleanup();
    expect(tapsWaiting(ME)).toBe(1);
    open();
    await waitFor(() => expect(said()).toContain("Rosa's Play View, so 1 tap waiting on this device"));
  });

  it("are said for each character, all at once", async () => {
    gone(404);
    waits(ROSA, ["a"], "Rosa");
    waits(BRAM, ["b"], "Bram");
    open();
    await waitFor(() => expect(screen.getAllByText(/couldn't be saved\.$/)).toHaveLength(2));
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    expect(tapsWaiting(ME)).toBe(0);
  });

  it("are looked at as the list comes without it, while the app is open", async () => {
    failing[TAPS] = 503;
    list = [rosa];
    waits(ROSA, ["a"], "Rosa");
    const client = open();
    await settled();
    expect(said()).toBeNull();
    gone(404);
    list = [];
    act(() => client.setQueryData(["characters"], []));
    await waitFor(() => expect(said()).toContain("Rosa"));
  });

  it.each<[string, Record<string, Fault>]>([
    ["the server is down", { [TAPS]: 503, [PLAY]: 503, [LIST]: 503 }],
    ["there is no answer", { [TAPS]: "no answer" }],
    ["the session has ended", { [TAPS]: 401, [PLAY]: 401, [LIST]: 401 }],
    ["the signal goes once its taps are refused", { [TAPS]: 404, [PLAY]: "no answer" }],
    ["the server fails once its taps are refused", { [TAPS]: 404, [PLAY]: 500 }],
    ["the list can't be had", { [TAPS]: 404, [PLAY]: 404, [LIST]: 502 }],
    ["who they are can't be had", { [TAPS]: 403, [PLAY]: 403, "/api/auth/me": "no answer" }],
    ["the character still opens", { [TAPS]: 403 }],
  ])("wait, and nothing is said, when %s", async (_, faults) => {
    Object.assign(failing, faults);
    waits(ROSA, ["a"], "Rosa");
    open();
    await settled();
    expect(sent).toHaveBeenCalled();
    expect(said()).toBeNull();
    expect(tapsWaiting(ME)).toBe(1);
  });

  it("wait while it is still on their list, or two-step sign-in is needed", async () => {
    gone(404);
    list = [rosa];
    waits(ROSA, ["a"], "Rosa");
    open();
    await settled();
    expect(said()).toBeNull();
    cleanup();
    gone(403);
    list = [];
    person = { ...person!, two_step_needed: true };
    open();
    await settled();
    expect(said()).toBeNull();
    expect(tapsWaiting(ME)).toBe(1);
  });

  it("are neither sent nor spoken of to someone else who signs in on the device", async () => {
    gone(404);
    waits(ROSA, ["a"], "Rosa", "22222222-2222-4222-8222-222222222222");
    open();
    await settled();
    expect(sent).not.toHaveBeenCalled();
    expect(said()).toBeNull();
    expect(tapsWaiting("22222222-2222-4222-8222-222222222222")).toBe(1);
  });

  it("send if it is theirs again by the time the device asks", async () => {
    waits(ROSA, ["a"], "Rosa");
    open();
    await waitFor(() => expect(tapsWaiting(ME)).toBe(0));
    expect(said()).toBeNull();
    expect(JSON.stringify({ ...localStorage })).not.toContain("Rosa");
  });

  it("go with the name at sign-out", () => {
    waits(ROSA, ["a"], "Rosa");
    clearDevice();
    expect(localStorage.length).toBe(0);
  });
});

describe("a notepad waiting for a character no longer theirs (#1762)", () => {
  const WORDS = "Owes Mara a minor boon\nAsk the Sheriff";
  const writes = (who = ME, text = WORDS) => keepNotepad(ROSA, who, { text, name: "Rosa" });
  const shown = () => screen.queryByRole("textbox", { name: "Rosa's notepad" }) as HTMLTextAreaElement | null;
  const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

  it.each([403, 404, 410])("is shown to copy, and goes once they let it go: %s", async (status) => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    gone(status);
    writes();
    open();
    expect(await screen.findByText(/You can no longer open Rosa's Play View, so what you last wrote in its notepad couldn't be saved/)).toBeTruthy();
    // The words are in the page a moment before their dialog opens, and only then can they be reached.
    await waitFor(() => expect(shown()?.value).toBe(WORDS));
    expect(shown()?.readOnly).toBe(true);
    expect(screen.getByText("Copy anything you want to keep, then delete the words. If you only close this, they're shown again the next time you open Horatio.")).toBeTruthy();
    await press("Copy the words");
    expect(writeText).toHaveBeenCalledWith(WORDS);
    expect(await screen.findByText("Copied.")).toBeTruthy();
    expect(waitingNotepads()).toHaveLength(1);
    await press("Delete the words from this device");
    expect(shown()).toBeNull();
    expect(JSON.stringify({ ...localStorage })).not.toContain("Rosa");
  });

  it("says to copy by hand where the browser won't", async () => {
    gone(404);
    writes();
    open();
    await press("Copy the words");
    expect(await screen.findByText("Couldn't copy it here: select the words and copy them.")).toBeTruthy();
  });

  it("stays, closed any other way, and is shown again the next time the app opens", async () => {
    gone(404);
    writes();
    waits(ROSA, ["a"], "Rosa");
    const client = open();
    await waitFor(() => expect(shown()).toBeTruthy());
    // One dialog says both; the taps have been told of.
    expect(said()).toContain("1 tap waiting");
    await press("Close");
    expect(tapsWaiting(ME)).toBe(0);
    expect(waitingNotepads()).toHaveLength(1);
    // Not over and over meanwhile.
    act(() => client.setQueryData(["characters"], []));
    await settled();
    expect(shown()).toBeNull();
    cleanup();
    open();
    await waitFor(() => expect(shown()?.value).toBe(WORDS));
  });

  it("is looked at as the list comes without it, while the app is open", async () => {
    failing[NOTEPAD] = 503;
    list = [rosa];
    writes();
    const client = open();
    await settled();
    expect(shown()).toBeNull();
    gone(404);
    list = [];
    act(() => client.setQueryData(["characters"], []));
    await waitFor(() => expect(shown()).toBeTruthy());
  });

  it.each<[string, Record<string, Fault>]>([
    ["the server is down", { [NOTEPAD]: 503 }],
    ["there is no answer", { [NOTEPAD]: "no answer" }],
    ["the session has ended", { [NOTEPAD]: 401 }],
    ["the signal goes once it is refused", { [NOTEPAD]: 404, [PLAY]: "no answer" }],
    ["the list can't be had", { [NOTEPAD]: 404, [PLAY]: 404, [LIST]: 502 }],
    ["the character still opens", { [NOTEPAD]: 403 }],
  ])("waits, and nothing is said, when %s", async (_, faults) => {
    Object.assign(failing, faults);
    writes();
    open();
    await settled();
    expect(sent).toHaveBeenCalled();
    expect(shown()).toBeNull();
    expect(waitingNotepads()).toHaveLength(1);
  });

  it("is neither sent nor shown to someone else who signs in on the device", async () => {
    gone(404);
    writes("22222222-2222-4222-8222-222222222222");
    open();
    await settled();
    expect(sent).not.toHaveBeenCalled();
    expect(shown()).toBeNull();
    expect(waitingNotepads()).toHaveLength(1);
  });

  it("goes with nothing said if it was emptied: there are no words to lose", async () => {
    gone(404);
    writes(ME, " ");
    open();
    await waitFor(() => expect(waitingNotepads()).toHaveLength(0));
    expect(shown()).toBeNull();
  });

  it("kept before it was known whose it was, is shown only if the character was on their list", async () => {
    gone(404);
    localStorage.setItem(`horatio.play.notepad.${ROSA}`, WORDS);
    open();
    await settled();
    expect(shown()).toBeNull();
    expect(waitingNotepads()).toHaveLength(1);
  });

  it("is sent if it is theirs again, and goes at sign-out", async () => {
    writes();
    open();
    await waitFor(() => expect(waitingNotepads()).toHaveLength(0));
    expect(shown()).toBeNull();
    writes();
    clearDevice();
    expect(localStorage.length).toBe(0);
  });
});

function PlayView() {
  const { sync } = usePlay(ROSA);
  return <p>{sync.error ?? `${sync.waiting} waiting`}</p>;
}

describe("taps the Play View sends (#1747)", () => {
  function openPlay() {
    localStorage.setItem(`horatio.play.${ROSA}`, JSON.stringify([{ id: "a", kind: "note", tracker: "", amount: 0, note: "", happened_at: "2026-12-29T20:00:00Z" }]));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["me"], person);
    render(
      <QueryClientProvider client={client}>
        <PlayView />
      </QueryClientProvider>,
    );
    return client;
  }

  it("wait when they are refused only for want of two-step sign-in", async () => {
    gone(403);
    person = { ...person!, two_step_needed: true };
    openPlay();
    await settled();
    expect(screen.getByText("1 waiting")).toBeTruthy();
    expect(tapsWaiting(ME)).toBe(1);
  });

  it("are only the person's own: what someone else left waiting there is neither shown, sent nor lost (#1782)", async () => {
    const other = "22222222-2222-4222-8222-222222222222";
    keepTaps(ROSA, other, [{ id: "theirs" }]);
    rememberTaps(ROSA, other, "Rosa");
    Object.assign(failing, { [PLAY]: "no answer", [TAPS]: "no answer" });
    openPlay();
    await waitFor(() => expect(sent).toHaveBeenCalled());
    expect(screen.getByText("1 waiting")).toBeTruthy();
    const posted = vi.mocked(api.POST).mock.calls.map(([, init]) => (init as unknown as { body: { taps: { id: string }[] } }).body.taps.map((t) => t.id));
    expect(posted).toEqual([["a"]]);
    expect(waitingTaps(other)).toEqual([{ characterId: ROSA, name: "Rosa", taps: [{ id: "theirs" }] }]);
  });

  it("wait for whoever made them if someone else signs in meanwhile, in another tab (#1782)", async () => {
    Object.assign(failing, { [PLAY]: "no answer", [TAPS]: "no answer" });
    const client = openPlay();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    delete failing[TAPS];
    act(() => void client.setQueryData(["me"], { ...person!, id: "22222222-2222-4222-8222-222222222222" }));
    act(() => void window.dispatchEvent(new Event("online")));
    await settled();
    expect(sent).toHaveBeenCalledTimes(1);
    expect(tapsWaiting(ME)).toBe(1);
  });

  it("are sent as their maker's, and wait when the server says someone else is signed in, before the page has heard (#1785)", async () => {
    Object.assign(failing, { [PLAY]: "no answer", [TAPS]: 401 });
    const told = () => vi.mocked(api.POST).mock.calls.map(([, init]) => (init as unknown as { headers?: object }).headers);
    openPlay();
    await settled();
    expect(told()).toEqual([{ "X-Horatio-For": ME }]);
    expect(screen.getByText("1 waiting")).toBeTruthy();
    cleanup();
    // So are those sent from any other screen.
    open();
    await settled();
    expect(told()).toEqual([{ "X-Horatio-For": ME }, { "X-Horatio-For": ME }]);
    expect(said()).toBeNull();
    expect(tapsWaiting(ME)).toBe(1);
  });

  it("are said to be lost there when the character is refused them", async () => {
    gone(403);
    openPlay();
    expect(await screen.findByText("Some taps could not be saved: The server said 403.")).toBeTruthy();
    expect(tapsWaiting(ME)).toBe(0);
  });
});
