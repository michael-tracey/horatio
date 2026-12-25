import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { ListedTerritoryOut } from "../../api/types";
import { ToastProvider } from "../../components/Toast";
import { FeedingTerritories } from "./FeedingTerritories";

beforeAll(() => {
  // jsdom has no modal dialogs of its own.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const territory = (over: Partial<ListedTerritoryOut>): ListedTerritoryOut => ({
  id: "ft1",
  name: "Docks",
  size: "small",
  size_name: "Small",
  vessels: 2,
  area: "",
  held_by: "",
  holder_ids: [],
  holders: [],
  holder_kind: "unassigned",
  holder_clan: "",
  holder_words: "",
  mine: false,
  poaching: false,
  shown_on: [],
  undrawn: false,
  draw_on: [],
  ...over,
});

const CITY = { id: "m1", name: "The city" };
const HARBOUR = { id: "m2", name: "The harbour" };

function show(rows: ListedTerritoryOut[], { canManage = true, at = "/" } = {}) {
  vi.spyOn(api, "GET").mockImplementation((async () => ({ data: rows, response: new Response(null, { status: 200 }) })) as never);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <ToastProvider>
          <FeedingTerritories troupeId="t1" canManage={canManage} />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("the feeding territories' way to the map (#1623)", () => {
  it("links a drawn territory to its place on the map, for a player too", async () => {
    show([territory({ shown_on: [CITY] })], { canManage: false });
    const link = await screen.findByRole("link", { name: "Show Docks on the map" });
    expect(link.getAttribute("href")).toBe("/troupes/t1/map?map=m1&territory=ft1");
  });

  it("says one isn't drawn, and gives staff Draw it", async () => {
    show([territory({ undrawn: true, draw_on: [CITY] })]);
    expect(await screen.findByText("Not drawn on the map.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Draw it on the map: Docks" }).getAttribute("href")).toBe("/troupes/t1/map?map=m1&draw=ft1");
    cleanup();
    show([territory({ undrawn: true })], { canManage: false });
    expect(await screen.findByText("Not drawn on the map.")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("asks which of several maps", async () => {
    show([territory({ undrawn: true, draw_on: [CITY, HARBOUR] })]);
    fireEvent.click(await screen.findByRole("button", { name: "Draw it on the map: Docks" }));
    const asked = screen.getByRole("dialog", { name: "Draw Docks on which map?" });
    expect(within(asked).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["The city", "/troupes/t1/map?map=m1&draw=ft1"],
      ["The harbour", "/troupes/t1/map?map=m2&draw=ft1"],
    ]);
  });

  it("offers nothing with no map to go to", async () => {
    show([territory({})]);
    expect(await screen.findByText("Docks")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/on the map/)).toBeNull();
  });

  it("lands on the row an address asks for", async () => {
    show([territory({}), territory({ id: "ft2", name: "Quay" })], { at: "/#territory-ft2" });
    const row = (await screen.findByText("Quay")).closest("li")!;
    await waitFor(() => expect(row.hasAttribute("data-found")).toBe(true));
    expect(screen.getByText("Docks").closest("li")!.hasAttribute("data-found")).toBe(false);
  });

  it("revokes a territory with Undo, which puts it back, or says why it can't", async () => {
    const done = { data: undefined, response: new Response(null, { status: 204 }) };
    const remove = vi.spyOn(api, "DELETE").mockResolvedValue(done as never);
    const restore = vi.spyOn(api, "POST").mockResolvedValue({ data: territory({}), response: new Response(null, { status: 200 }) } as never);
    show([territory({})]);
    const revoke = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Edit Docks" }));
      fireEvent.click(screen.getByRole("button", { name: "Revoke it" }));
      expect(await screen.findByText("Docks is off the list.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    };
    await revoke();
    expect(await screen.findByText("Docks is back on the list.")).toBeTruthy();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith("/api/troupes/{troupe_id}/feeding-territories/{territory_id}/restore", { params: { path: { troupe_id: "t1", territory_id: "ft1" } } });
    restore.mockResolvedValue({ error: { detail: "There is already a territory called 'Docks'." }, response: new Response(null, { status: 409 }) } as never);
    await revoke();
    expect(await screen.findByText(/There is already a territory called/)).toBeTruthy();
  });
});
