import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { CharacterOut, RetainerOut, RetainersOut } from "../../api/types";
import { RetainerSection } from "./Retainers";

const character = { id: "c1", name: "Isaura Quill", home_troupe_id: null } as unknown as CharacterOut;
const answered = (data: unknown) => ({ data: structuredClone(data), response: new Response(null, { status: 200 }) });
const retainer = (id: string, name: string) =>
  ({ id, name, dots: 1, description: "", from_merit: "Servitors", bought: false, given: false, lost: false, specialties: [], benefits: [], given_disciplines: [], followers: null }) as unknown as RetainerOut;

let held: RetainersOut;
beforeEach(() => {
  // jsdom has no showModal or close.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  held = { can_edit: true, can_link: false, retainers: [retainer("r1", "Odile Marsh"), retainer("r2", "Tobit Crane")] } as unknown as RetainersOut;
  vi.spyOn(api, "GET").mockImplementation((async (url: string) => (url.endsWith("/retainers") ? answered(held) : new Promise(() => {}))) as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The Retainers on a page that also shows something slow to read again. */
function Page({ slow }: { slow: () => Promise<string> }) {
  useQuery({ queryKey: ["slow"], queryFn: slow });
  const shown = useQuery({ queryKey: ["retainers", character.id], queryFn: async () => (await api.GET("/api/characters/{character_id}/retainers", { params: { path: { character_id: character.id } } })).data! });
  return shown.data ? <RetainerSection character={character} retainers={shown.data.retainers} label="Servitors" merit="Servitors" /> : null;
}

async function editTheFirst(slow: () => Promise<string>) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Page slow={slow} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Edit Odile Marsh" }));
}

/** Answered once, and never again: the rest of the page, being read again. */
const readOnce = () => vi.fn<() => Promise<string>>().mockResolvedValueOnce("read").mockReturnValue(new Promise(() => {}));

describe("a Retainer's editor (#1757)", () => {
  it("closes on what is left once one is removed, without opening the next", async () => {
    vi.spyOn(api, "DELETE").mockImplementation((async () => {
      held.retainers = held.retainers.slice(1);
      return answered(held);
    }) as never);
    const slow = readOnce();
    await editTheFirst(slow);
    fireEvent.click(screen.getByRole("button", { name: "Remove Odile Marsh" }));
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    });
    // The rest is being read again, and hasn't been answered.
    await waitFor(() => expect(slow).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "Edit Tobit Crane" })).toBeTruthy();
    expect(screen.queryByText("Odile Marsh")).toBeNull();
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("stays open with what was typed when the save is refused", async () => {
    vi.spyOn(api, "PATCH").mockResolvedValue({ error: { detail: "It needs a name." }, response: new Response(null, { status: 409 }) } as never);
    await editTheFirst(readOnce());
    const form = screen.getByRole("form", { name: "Editing Odile Marsh" });
    const name = form.querySelector("input")!;
    fireEvent.change(name, { target: { value: "Odile Fenn" } });
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(await screen.findByText("It needs a name.")).toBeTruthy();
    expect(name.value).toBe("Odile Fenn");
  });
});
