import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { ToastProvider } from "../../components/Toast";
import { LocationHolders, TerritoryHolders } from "./PastHolders";
import { bodyOf, draftOf, NEW_HOLDER, periodText, ready, type HolderPeriodOut } from "./periods";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const period = (over: Partial<HolderPeriodOut>): HolderPeriodOut => ({
  id: "p1",
  current: false,
  starts_on: "1987-01-01",
  ends_on: "2004-06-01",
  kind: "people",
  people: [{ id: null, name: "the Tremere" }],
  clan: "",
  words: "the Tremere",
  ...over,
});
const hester = period({ id: "p2", current: true, starts_on: null, ends_on: null, people: [{ id: "c1", name: "Hester" }], words: "Hester" });

describe("when a place was held (#1638)", () => {
  it("is said in words, a day not known among them", () => {
    const day = (iso: string) => iso;
    expect(periodText({ starts_on: null, ends_on: null }, day)).toBe("Now, start not known");
    expect(periodText({ starts_on: "2004-06-01", ends_on: null }, day)).toBe("Now, since 2004-06-01");
    expect(periodText({ starts_on: null, ends_on: "2004-06-01" }, day)).toBe("Until 2004-06-01, start not known");
    expect(periodText({ starts_on: "1987-01-01", ends_on: "2004-06-01" }, day)).toBe("1987-01-01 to 2004-06-01");
    // The last holder of a location that has ended held it to its end (#1637).
    const ended = { when: "ended", ends_on: "2010-03-04" } as const;
    expect(periodText({ starts_on: "2004-06-01", ends_on: null }, day, ended)).toBe("2004-06-01 to its end on 2010-03-04");
    expect(periodText({ starts_on: null, ends_on: null }, day, ended)).toBe("Until its end on 2010-03-04, start not known");
    expect(periodText({ starts_on: null, ends_on: "2004-06-01" }, day, ended)).toBe("Until 2004-06-01, start not known");
    expect(periodText({ starts_on: null, ends_on: null }, day, { when: "to_come" })).toBe("From when it begins");
  });

  it("goes back to the API as it came, whoever held it", () => {
    const joint = period({ people: [{ id: "c9", name: "Gone Kit" }, { id: null, name: "Ann" }] });
    expect(bodyOf(draftOf(joint))).toEqual({ starts_on: "1987-01-01", ends_on: "2004-06-01", kind: "people", people: joint.people, clan: "" });
    const clan = period({ kind: "clan", people: [], clan: "Toreador" });
    expect(bodyOf(draftOf(clan))).toMatchObject({ kind: "clan", people: [], clan: "Toreador" });
  });

  it("needs a holder and a day it ended, but only a start of the one now", () => {
    expect(ready(NEW_HOLDER)).toBe(false);
    expect(ready({ ...NEW_HOLDER, ends_on: "2004-06-01" })).toBe(false);
    expect(ready({ ...NEW_HOLDER, ends_on: "2004-06-01", kind: "rack" })).toBe(true);
    expect(ready(draftOf(hester))).toBe(true);
  });
});

type Call = { method: string; ids: Record<string, string>; body: unknown };

function answering(first: HolderPeriodOut[], after: HolderPeriodOut[]) {
  const calls: Call[] = [];
  let now = first;
  const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
  vi.spyOn(api, "GET").mockImplementation((async (path: string) => ok(path.endsWith("/holders") ? now : path.endsWith("/clan-colours") ? { clans: [{ clan: "Toreador", colour: "#e72b99" }] } : [])) as never);
  for (const method of ["POST", "PUT", "DELETE"] as const)
    vi.spyOn(api, method).mockImplementation((async (_: string, init: { params: { path: Record<string, string> }; body?: unknown }) => {
      calls.push({ method, ids: init.params.path, body: init.body });
      now = after;
      return ok(now);
    }) as never);
  return calls;
}

function show(what: React.ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ToastProvider>{what}</ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("who has held a place, for its staff", () => {
  const location = <LocationHolders location={{ id: "l1", name: "The Chantry", when: "now" }} characters={[]} />;

  it("lists them, and adds an older one by name, with Undo", async () => {
    const calls = answering([hester], [hester, period({})]);
    show(location);
    const list = await screen.findByRole("list", { name: "Who has held The Chantry" });
    // Whoever holds it now is changed on the location: only when it began is said here.
    expect(within(list).queryByRole("button", { name: "Take out Hester" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add an older holder" }));
    const form = screen.getByRole("form", { name: "Add an older holder" });
    expect(within(form).queryByLabelText("Held by")).toBeNull();
    const who = within(form).getAllByRole("combobox")[0]!;
    fireEvent.focus(who);
    fireEvent.change(who, { target: { value: "the Tremere" } });
    fireEvent.keyDown(who, { key: "ArrowDown" });
    fireEvent.keyDown(who, { key: "Enter" });
    fireEvent.change(within(form).getByLabelText(/^From/), { target: { value: "1987-01-01" } });
    fireEvent.change(within(form).getByLabelText(/^Until/), { target: { value: "2004-06-01" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add" }));
    await screen.findByText("Added the Tremere to who has held The Chantry.");
    expect(calls[0]).toEqual({
      method: "POST",
      ids: { location_id: "l1" },
      body: { starts_on: "1987-01-01", ends_on: "2004-06-01", kind: "people", people: [{ id: null, name: "the Tremere" }], clan: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText("Undone.");
    expect(calls[1]).toMatchObject({ method: "DELETE", ids: { location_id: "l1", period_id: "p1" } });
  });

  it("takes a wrong one out, and Undo puts it back as it was", async () => {
    const calls = answering([hester, period({})], [hester]);
    show(location);
    fireEvent.click(await screen.findByRole("button", { name: "Take out the Tremere" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ method: "POST", body: { starts_on: "1987-01-01", ends_on: "2004-06-01", people: [{ id: null, name: "the Tremere" }] } });
  });

  it("says when the one who holds it now began to", async () => {
    const calls = answering([hester], [{ ...hester, starts_on: "2004-06-01" }]);
    show(location);
    fireEvent.click(await screen.findByRole("button", { name: "Say when Hester began to hold it" }));
    const form = screen.getByRole("form", { name: "Correct a holder" });
    expect(within(form).queryByRole("combobox")).toBeNull();
    expect(within(form).queryByLabelText(/^Until/)).toBeNull();
    fireEvent.change(within(form).getByLabelText(/^From/), { target: { value: "2004-06-01" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await screen.findByText("Changed when Hester held The Chantry.");
    expect(calls[0]).toMatchObject({ method: "PUT", ids: { period_id: "p2" }, body: { starts_on: "2004-06-01", ends_on: null } });
  });

  it("offers a territory a clan and the Rack too", async () => {
    const calls = answering([], [period({ kind: "clan", clan: "Toreador", people: [], words: "the Toreador" })]);
    show(<TerritoryHolders troupeId="t1" territory={{ id: "ft1", name: "Docks" }} />);
    await screen.findByText("No one is recorded yet.");
    fireEvent.click(screen.getByRole("button", { name: "Add an older holder" }));
    fireEvent.change(screen.getByLabelText("Held by"), { target: { value: "clan" } });
    fireEvent.change(screen.getByLabelText(/^Until/), { target: { value: "2004-06-01" } });
    await screen.findByRole("option", { name: "Toreador" });
    fireEvent.change(screen.getByLabelText(/^Clan/), { target: { value: "Toreador" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await screen.findByText("Added the Toreador to who has held Docks.");
    expect(calls[0]).toMatchObject({ ids: { troupe_id: "t1", territory_id: "ft1" }, body: { kind: "clan", clan: "Toreador", people: [] } });
  });
});
