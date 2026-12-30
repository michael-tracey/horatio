import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { CharacterOut, HavenOut } from "../../api/types";
import { HavenPanel } from "./Haven";

const character = { id: "c1", name: "Isaura Quill" } as unknown as CharacterOut;
const answered = (data: unknown) => ({ data: structuredClone(data), response: new Response(null, { status: 200 }) });

let held: HavenOut;
beforeEach(() => {
  // jsdom has no showModal or close.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const haven = { id: "l1", name: "The Glasshouse", description: "", address: "", map_link: "", haven_advantages: [], haven_free: [], haven_over: null, negatives: [], picture: null, read_only: null };
  held = { character_name: "Isaura Quill", dots: 1, advantages: [], cannot_create: null, drafting: false, draft: null, haven } as unknown as HavenOut;
  vi.spyOn(api, "GET").mockImplementation((async (url: string) => (url.endsWith("/haven") ? answered(held) : new Promise(() => {}))) as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The Haven on a page that also shows something slow to read again, as the sheet does what the rules refuse. */
function Page({ slow }: { slow: () => Promise<string> }) {
  useQuery({ queryKey: ["slow"], queryFn: slow });
  return <HavenPanel character={character} />;
}

async function editTheName(slow: () => Promise<string>) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Page slow={slow} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Edit your Haven" }));
  const dialog = screen.getByRole("dialog", { name: "Your Haven" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "The Orangery" } });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  });
  return dialog as HTMLDialogElement;
}

describe("saving your own Haven", () => {
  it("closes once the save is answered, not once the rest of the page has been read again (#1730)", async () => {
    vi.spyOn(api, "PUT").mockImplementation((async (_url: string, { body }: { body: object }) => {
      Object.assign(held.haven!, body);
      return answered(held);
    }) as never);
    const slow = vi.fn<() => Promise<string>>().mockResolvedValueOnce("read").mockReturnValue(new Promise(() => {}));
    const dialog = await editTheName(slow);
    // The rest is being read again, and hasn't been answered.
    await waitFor(() => expect(slow).toHaveBeenCalledTimes(2));
    expect(dialog.open).toBe(false);
    expect(screen.getByRole("region", { name: "Your Haven" }).textContent).toContain("The Orangery");
  });

  it("stays open with what was typed when the save is refused", async () => {
    vi.spyOn(api, "PUT").mockResolvedValue({ error: { detail: "That name is taken." }, response: new Response(null, { status: 409 }) } as never);
    const dialog = await editTheName(async () => "read");
    expect(await within(dialog).findByText("That name is taken.")).toBeTruthy();
    expect(dialog.open).toBe(true);
    expect(within(dialog).getByLabelText<HTMLInputElement>("Name").value).toBe("The Orangery");
  });
});
