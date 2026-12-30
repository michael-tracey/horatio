import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { NotepadOut } from "../../api/types";
import { Notepad } from "./Notepad";
import { keepNotepad, waitingNotepad, waitingNotepads } from "./notepad";

const AGNES = "0193f1c2-7a6b-7c3d-8e9f-0a1b2c3d4e5f";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

function show(notepad: NotepadOut, online = true, who: string | null = null) {
  vi.spyOn(api, "GET").mockImplementation((async () => ({ error: { detail: "Not found" }, response: new Response(null, { status: 404 }) })) as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (who) client.setQueryData(["me"], { id: who });
  render(
    <QueryClientProvider client={client}>
      <Notepad characterId={AGNES} notepad={notepad} name="Agnes" online={online} />
    </QueryClientProvider>,
  );
  return client;
}

const saved = (text: string) => ({ data: { text, writes: true, saved_at: "2026-12-10T20:00:00Z" }, response: new Response(null, { status: 200 }) });

describe("the notepad on the Pools tab (#1410)", () => {
  it("saves what its player types once typing pauses", async () => {
    const put = vi.spyOn(api, "PUT").mockImplementation((async (_path: string, init: { body: { text: string } }) => saved(init.body.text)) as never);
    show({ text: "", writes: true, saved_at: null });
    fireEvent.change(screen.getByRole("textbox", { name: "Notepad" }), { target: { value: "Owes the Sheriff a favour" } });
    expect(waitingNotepad(AGNES, null)).toBe("Owes the Sheriff a favour");
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy(), { timeout: 3000 });
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]?.[1]).toMatchObject({ body: { text: "Owes the Sheriff a favour" } });
    expect(waitingNotepad(AGNES, null)).toBeNull();
  });

  it("keeps it on the device when there's no signal", async () => {
    vi.spyOn(api, "PUT").mockRejectedValue(new TypeError("Failed to fetch"));
    show({ text: "", writes: true, saved_at: null }, false);
    fireEvent.change(screen.getByRole("textbox", { name: "Notepad" }), { target: { value: "Feared by ghouls" } });
    expect(screen.getByText("Kept on this device; it saves when there's a signal")).toBeTruthy();
    expect(waitingNotepad(AGNES, null)).toBe("Feared by ghouls");
  });

  it("opens on what waits on the device, and sends it", async () => {
    localStorage.setItem(`horatio.play.notepad.${AGNES}`, "Written offline");
    const put = vi.spyOn(api, "PUT").mockImplementation((async (_path: string, init: { body: { text: string } }) => saved(init.body.text)) as never);
    show({ text: "Older", writes: true, saved_at: "2026-12-09T20:00:00Z" });
    expect((screen.getByRole("textbox", { name: "Notepad" }) as HTMLTextAreaElement).value).toBe("Written offline");
    await waitFor(() => expect(put).toHaveBeenCalled(), { timeout: 3000 });
    await waitFor(() => expect(waitingNotepad(AGNES, null)).toBeNull());
  });

  it("never shows or sends what someone else left waiting on the device, nor loses it (#1762)", async () => {
    const [WREN, IVO] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
    keepNotepad(AGNES, WREN, { text: "Wren's secret", name: "Agnes" });
    const put = vi.spyOn(api, "PUT").mockImplementation((async (_path: string, init: { body: { text: string } }) => saved(init.body.text)) as never);
    show({ text: "Ivo's own", writes: true, saved_at: null }, true, IVO);
    const box = screen.getByRole("textbox", { name: "Notepad" }) as HTMLTextAreaElement;
    expect(box.value).toBe("Ivo's own");
    fireEvent.change(box, { target: { value: "Ivo's own, and more" } });
    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy(), { timeout: 3000 });
    expect(put.mock.calls.map(([, init]) => (init as { body: { text: string } }).body.text)).toEqual(["Ivo's own, and more"]);
    expect(waitingNotepads()).toEqual([{ characterId: AGNES, who: WREN, name: "Agnes", text: "Wren's secret" }]);
  });

  it("is only ever sent as its writer's, and waits for them once someone else has signed in (#1785)", async () => {
    const [WREN, IVO] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
    // The server's word when the page says whose words they are and that isn't who is signed in.
    const put = vi.spyOn(api, "PUT").mockImplementation((async () => ({ error: { detail: "Not theirs" }, response: new Response(null, { status: 401 }) })) as never);
    const client = show({ text: "", writes: true, saved_at: null }, true, WREN);
    const box = () => screen.getByRole("textbox", { name: "Notepad" }) as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: "Wren's secret" } });
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await waitFor(() => expect(screen.getByText("Not saved yet")).toBeTruthy());
    // Then the page hears who is signed in: they start with a notepad of their own.
    act(() => client.setQueryData(["me"], { id: IVO }));
    await waitFor(() => expect(box().value).toBe(""));
    expect(put.mock.calls.map(([, init]) => (init as { headers?: object }).headers)).toEqual(put.mock.calls.map(() => ({ "X-Horatio-For": WREN })));
    expect(waitingNotepads()).toEqual([{ characterId: AGNES, who: WREN, name: "Agnes", text: "Wren's secret" }]);
  });

  it("is read, not written, by the troupe's storytellers", () => {
    show({ text: "Feared by ghouls", writes: false, saved_at: null });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("Feared by ghouls")).toBeTruthy();
    expect(screen.getByText(/Agnes's player writes it/)).toBeTruthy();
  });
});
