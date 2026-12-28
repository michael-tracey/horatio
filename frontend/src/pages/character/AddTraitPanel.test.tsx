import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CatalogueOut, CharacterOut, SheetTraitOut, TraitOut } from "../../api/types";
import { AddTraitPanel } from "./AddTraitPanel";

type Refused = Record<string, { message: string; general: string }>;

/** What the server says can't be taken: now, with the cart; and whatever is chosen, for merits and flaws. */
const server: { now: Refused; empty: Record<string, string>; answers: boolean } = { now: {}, empty: {}, answers: true };

vi.mock(import("../../api/client"), async (original) => ({
  ...(await original()),
  api: {
    GET: (url: string) => {
      const data = url.endsWith("/unavailable") ? server.empty : url.endsWith("/free-choices") ? [] : null;
      return Promise.resolve({ data, response: new Response(null, { status: 200 }) });
    },
    POST: (url: string, { body }: { body: { categories: string[] } }) =>
      server.answers
        ? Promise.resolve({
            data: Object.fromEntries(body.categories.map((c) => [c, url.endsWith("/unavailable") ? server.now : {}])),
            response: new Response(null, { status: 200 }),
          })
        : new Promise(() => {}),
  } as never,
}));

afterEach(() => {
  cleanup();
  Object.assign(server, { now: {}, empty: {}, answers: true });
});

const LUMINARY = "A luminary power needs at least one elder power of the same discipline.";
const needsElder = (discipline: string) => ({ message: `A luminary power needs at least one elder power of ${discipline} first.`, general: LUMINARY });
const only = (name: string, clan: string) => ({ message: `${name} is only for ${clan}.`, general: `This is only for ${clan}.` });

async function panel(category: string, names: string[], { held = [], kind }: { held?: SheetTraitOut[]; kind?: string } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], null);
  client.setQueryData(["power-notes", "vampire"], { disciplines: [], powers: [] });
  const catalogue = {
    categories: [{ key: category, name: "Powers", rated: true, max_rating: 1 }],
    traits: names.map((name) => ({ category, name, description: "", page_reference: null, kind }) as unknown as TraitOut),
  } as unknown as CatalogueOut;
  const character = { id: "c1", name: "Wren", splat: "vampire", home_troupe_id: "t1" } as unknown as CharacterOut;
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <AddTraitPanel character={character} catalogue={catalogue} categories={[category]} held={held} lines={[]} onAdd={vi.fn()} onClose={vi.fn()} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  const box = screen.getByRole("combobox", { name: "Search Powers" });
  fireEvent.focus(box);
  return box;
}

const reasons = async () => within(await screen.findByRole("list", { name: "Why not" })).getAllByRole("listitem").map((li) => li.textContent);
const options = () => within(screen.getByRole("listbox")).queryAllByRole("option").map((o) => o.getAttribute("aria-label"));

describe("the Add panel says why a character can't take something (#1681)", () => {
  it("counts those refused alike together with nothing to take, whatever their discipline", async () => {
    server.now = { "Fortitude: Indestructible": needsElder("Fortitude"), "Protean: Mythic Form": needsElder("Protean") };
    const box = await panel("luminary_disciplines", Object.keys(server.now));

    expect(await reasons()).toEqual([LUMINARY]);
    expect(screen.getByText(/^None you can take\. 2 you can't:/)).toBeTruthy();
    expect(options()).toEqual([]);
    // Said of the search box too, for a screen reader.
    expect(document.getElementById(box.getAttribute("aria-describedby")!)!.textContent).toContain(LUMINARY);
  });

  it("says why under what can be taken, for those left out only", async () => {
    server.now = { Talisman: only("Talisman", "Tremere"), "Iron Heart": { message: "Another is held.", general: "Another is held." } };
    // Iron Heart is refused only for what is held, so it stays in the list with its reason.
    // Old Debts would be refused with nothing held, but isn't now: it is there to take.
    server.empty = { Talisman: "Talisman is only for Tremere.", "Old Debts": "Old Debts needs Resources 1." };
    await panel("merits", ["Bold", "Iron Heart", "Old Debts", "Talisman"], { kind: "General" });

    expect(await reasons()).toEqual(["Talisman is only for Tremere."]);
    expect(screen.getByText(/^1 more you can't take:/)).toBeTruthy();
    expect(options()).toEqual(["Bold", "Iron Heart", "Old Debts"]);
  });

  it("gives the commonest three of many reasons, and the rest under show", async () => {
    const clans = ["Brujah", "Gangrel", "Gangrel", "Tremere", "Tremere", "Tremere", "Ventrue", "Toreador", "Toreador"];
    server.now = Object.fromEntries(clans.map((clan, i) => [`Merit ${i}`, only(`Merit ${i}`, clan)]));
    await panel("techniques", Object.keys(server.now));

    expect(await reasons()).toEqual(["3: This is only for Tremere.", "2: This is only for Gangrel.", "2: This is only for Toreador.", "2: for other reasons."]);
    fireEvent.click(screen.getByRole("button", { name: "show" }));
    expect(options()).toHaveLength(9);
    expect(screen.queryByRole("list", { name: "Why not" })).toBeNull();
  });

  it("shows one searched for by name greyed with its reason, after those to take, and offers to ask staff", async () => {
    server.now = { "Fortitude: Indestructible": needsElder("Fortitude"), "Protean: Mythic Form": needsElder("Protean") };
    const box = await panel("luminary_disciplines", [...Object.keys(server.now), "Fortitude: Within Reach"]);
    await reasons();
    fireEvent.change(box, { target: { value: "fortitude" } });

    expect(options()).toEqual(["Fortitude: Within Reach", "Fortitude: Indestructible"]);
    const row = screen.getByRole("option", { name: "Fortitude: Indestructible" });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("A luminary power needs at least one elder power of Fortitude first.")).toBeTruthy();
    fireEvent.click(row);
    expect(screen.queryByRole("button", { name: "Add to cart" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ask staff" }));
    expect(screen.getByRole("form", { name: "Ask staff for Fortitude: Indestructible" })).toBeTruthy();
  });

  it("lists nothing and gives no reasons until the answer comes (#1032)", async () => {
    server.answers = false;
    const box = await panel("luminary_disciplines", ["Fortitude: Indestructible"]);
    fireEvent.change(box, { target: { value: "fortitude" } });

    expect(await screen.findByRole("status", { name: "Checking what Wren can take…" })).toBeTruthy();
    expect(options()).toEqual([]);
    expect(screen.queryByRole("list", { name: "Why not" })).toBeNull();
  });
});
