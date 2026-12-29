// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError } from "../../api/client";
import type { PastedNpcIn, SameName } from "./drafts";
import { PasteNpcsPage } from "./PasteNpcsPage";
import { BOOK, stockSource } from "./testBook";

/** Pasting stat blocks (#1693): what staff see of each, and what is sent. Every NPC is made up. */

let here: SameName[];
let refuses: Error | null;
let sent: { path: string; npcs: PastedNpcIn[] }[];

beforeEach(() => {
  [here, refuses, sent] = [[], null, []];
  const traits = [["skills", BOOK.skills], ["disciplines", BOOK.disciplines], ["clan", BOOK.clans]] as const;
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(api, "GET").mockImplementation((async (path: string) => {
    const data = path === "/api/npc-kinds" ? BOOK.kinds : { categories: [], traits: traits.flatMap(([category, names]) => names.map((name) => ({ category, name }))) };
    return { data, response: new Response() };
  }) as unknown as typeof api.GET);
  vi.spyOn(api, "POST").mockImplementation((async (path: string, { body }: { body: { npcs: PastedNpcIn[] } }) => {
    if (refuses) throw refuses;
    sent.push({ path, npcs: body.npcs });
    const npcs = path.endsWith("/review")
      ? body.npcs.map((n) => ({ error: n.rating > 5 ? "Vampire Stock NPCs are rated 1 to 5." : null, source: n.rating > 5 ? null : stockSource(n), same_name: here.filter((s) => s.name === n.name) }))
      : body.npcs.map((n) => ({ character_id: n.name, name: n.name, result: n.update ? "updated" : "made" }));
    return { data: { npcs }, response: new Response() };
  }) as unknown as typeof api.POST);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function paste(...lines: string[]) {
  const router = createMemoryRouter([{ path: "/", element: <PasteNpcsPage troupeId="leeds" /> }, { path: "*", element: <p>Elsewhere</p> }]);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText("Stat blocks"), { target: { value: lines.join("\n") } });
  return waitFor(() => {
    const read = screen.getByRole<HTMLButtonElement>("button", { name: "Read it" });
    expect(read.disabled).toBe(false);
    fireEvent.click(read);
  });
}
const card = (name: string) => within(screen.getByRole("listitem", { name }));
const make = (name: RegExp) => screen.findByRole<HTMLButtonElement>("button", { name });
const ready = async (name: RegExp) => {
  const button = await make(name);
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
};
const made = () => sent.find((s) => !s.path.endsWith("/review"))?.npcs;

it("shows what it understood of each, and makes them as staff left them", async () => {
  await paste("Pier Rats × 2 (Stock 4 Vampire)", "Health 6, Blood 10", "Skills: Stelth", "Smells of low tide.", "Claws 13, 2 aggravated damage", "", "Bouncer (Stock 9 Mortal)", "Health 2");
  expect(card("Pier Rats").getByLabelText<HTMLInputElement>("Health, each").value).toBe("6");
  expect(card("Pier Rats").getByText(/“Stelth” read as Stealth/)).toBeTruthy();
  // One that can't be made says why, and holds the rest back.
  expect(await card("Bouncer").findByText("Vampire Stock NPCs are rated 1 to 5.")).toBeTruthy();
  expect((await make(/^Make 2 NPCs$/)).disabled).toBe(true);
  fireEvent.change(card("Bouncer").getByLabelText("Rating"), { target: { value: "2" } });
  fireEvent.change(card("Pier Rats").getByLabelText(/^Where to keep “Smells/), { target: { value: "out" } });
  fireEvent.click(await ready(/^Make 2 NPCs$/));
  expect(await screen.findByText("Made 2 NPCs.")).toBeTruthy();
  expect(made()).toMatchObject([
    { name: "Pier Rats", rating: 4, count: 2, notes: "", specializations: [{ type: "skill", name: "Stealth" }], numbers: { health: { "Health levels": 6 } }, lines: [{ line: "own", text: "Claws 13, 2 aggravated damage" }] },
    { name: "Bouncer", npc_kind: "mortal", rating: 2 },
  ]);
});

it("asks what to do with a name the troupe has, before making any", async () => {
  const there = stockSource({ name: "Rusty", npc_kind: "ghoul", rating: 2 });
  here = [{ character_id: "rusty", name: "Rusty", npc_kind_name: "Ghoul", quick: false, archived: false, retired: false, stock: { ...there.stock!, numbers: there.numbers } }] as unknown as SameName[];
  await paste("Rusty", "Health 5");
  expect(await card("Rusty").findByText(/The troupe has Rusty already/)).toBeTruthy();
  expect((await make(/^Make 1 NPC$/)).disabled).toBe(true);
  fireEvent.click(card("Rusty").getByRole("radio", { name: "Skip it" }));
  expect((await make(/^Make 0 NPCs$/)).disabled).toBe(true);
  fireEvent.click(card("Rusty").getByRole("radio", { name: "Update the one there" }));
  fireEvent.click(await ready(/^Make or update 1 NPC$/));
  expect(await screen.findByText("Updated 1.")).toBeTruthy();
  expect(made()).toMatchObject([{ update: "rusty", npc_kind: "ghoul", rating: 2, numbers: { health: { "Health levels": 5 } } }]);
});

it("says a sheeted NPC can't be made yet, and lists what is no NPC's", async () => {
  await paste("The Drowned Vault", "", "Tactics", "Hold the door.", "", "Odile Marchetti (Toreador, 11th generation)", "Attributes: Physical 7, Social 5, Mental 3");
  expect(card("Odile Marchetti").getByText(/Horatio can’t make a sheeted NPC from a stat block yet/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Make/ })).toBeNull();
  const out = within(screen.getByRole("list", { name: "Left out" }));
  expect(out.getByText("The Drowned Vault")).toBeTruthy();
  expect(out.getByText(/Hold the door/)).toBeTruthy();
  expect(sent).toEqual([]);
});

it("makes nothing of text that isn't a stat block", async () => {
  await paste("Bring rope, chalk and a lantern.");
  expect(screen.getByRole("status").textContent).toContain("found no stat block");
  expect(within(screen.getByRole("list", { name: "Left out" })).getByText("Bring rope, chalk and a lantern.")).toBeTruthy();
});

it("keeps what staff put right when making them fails", async () => {
  await paste("Rusty (Stock 4 Vampire)", "Health 4");
  fireEvent.change(card("Rusty").getByLabelText("Name"), { target: { value: "Rusty Nail" } });
  const button = await ready(/^Make 1 NPC$/);
  refuses = new ApiError(500, "The server is down.");
  fireEvent.click(button);
  expect((await screen.findAllByText("The server is down.")).length).toBeGreaterThan(0);
  expect(card("Rusty Nail").getByLabelText<HTMLInputElement>("Name").value).toBe("Rusty Nail");
});
