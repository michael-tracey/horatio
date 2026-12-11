import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { NotepadOut } from "../../api/types";
import { Notepad } from "./Notepad";
import { waitingNotepad } from "./notepad";

const AGNES = "0193f1c2-7a6b-7c3d-8e9f-0a1b2c3d4e5f";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

function show(notepad: NotepadOut, online = true) {
  vi.spyOn(api, "GET").mockImplementation((async () => ({ error: { detail: "Not found" }, response: new Response(null, { status: 404 }) })) as never);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Notepad characterId={AGNES} notepad={notepad} name="Agnes" online={online} />
    </QueryClientProvider>,
  );
}

const saved = (text: string) => ({ data: { text, writes: true, saved_at: "2026-12-10T20:00:00Z" }, response: new Response(null, { status: 200 }) });

describe("the notepad on the Pools tab (#1410)", () => {
  it("saves what its player types once typing pauses", async () => {
    const put = vi.spyOn(api, "PUT").mockImplementation((async (_path: string, init: { body: { text: string } }) => saved(init.body.text)) as never);
    show({ text: "", writes: true, saved_at: null });
    fireEvent.change(screen.getByRole("textbox", { name: "Notepad" }), { target: { value: "Owes the Sheriff a favour" } });
    expect(waitingNotepad(AGNES)).toBe("Owes the Sheriff a favour");
    expect(screen.getByRole("status").textContent).toBe("Not saved yet");
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved"), { timeout: 3000 });
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]?.[1]).toMatchObject({ body: { text: "Owes the Sheriff a favour" } });
    expect(waitingNotepad(AGNES)).toBeNull();
  });

  it("keeps it on the device when there's no signal", async () => {
    vi.spyOn(api, "PUT").mockRejectedValue(new TypeError("Failed to fetch"));
    show({ text: "", writes: true, saved_at: null }, false);
    fireEvent.change(screen.getByRole("textbox", { name: "Notepad" }), { target: { value: "Feared by ghouls" } });
    expect(screen.getByRole("status").textContent).toBe("Kept on this device; it saves when there's a signal");
    expect(waitingNotepad(AGNES)).toBe("Feared by ghouls");
  });

  it("opens on what waits on the device, and sends it", async () => {
    localStorage.setItem(`horatio.play.notepad.${AGNES}`, "Written offline");
    const put = vi.spyOn(api, "PUT").mockImplementation((async (_path: string, init: { body: { text: string } }) => saved(init.body.text)) as never);
    show({ text: "Older", writes: true, saved_at: "2026-12-09T20:00:00Z" });
    expect((screen.getByRole("textbox", { name: "Notepad" }) as HTMLTextAreaElement).value).toBe("Written offline");
    await waitFor(() => expect(put).toHaveBeenCalled(), { timeout: 3000 });
    await waitFor(() => expect(waitingNotepad(AGNES)).toBeNull());
  });

  it("is read, not written, by the troupe's storytellers", () => {
    show({ text: "Feared by ghouls", writes: false, saved_at: null });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("Feared by ghouls")).toBeTruthy();
    expect(screen.getByText(/Agnes's player writes it/)).toBeTruthy();
  });
});
