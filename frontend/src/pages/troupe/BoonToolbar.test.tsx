import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { use, useState } from "react";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CharacterChoice } from "../../api/types";
import { useSearchParamsUpdate } from "../../useSearchParamsUpdate";
import { changed, readLedger, writeLedger, type LedgerSearch } from "./boonSearch";
import { BoonToolbar } from "./BoonToolbar";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

const characters = [{ id: "c1", name: "Agnes Thorne", kind: "pc" }] as CharacterChoice[];

function Toolbar({ start = "", groupable }: { start?: string; groupable?: boolean }) {
  const [search, setSearch] = useState<LedgerSearch>(readLedger(new URLSearchParams(start)));
  return (
    <QueryClientProvider client={new QueryClient()}>
      <BoonToolbar
        search={search}
        update={(change) => setSearch((now) => changed(now, change))}
        counts={{ open: 1234, departed: 1, settled: 2, void: 0, pending: 0, all: 1237 }}
        characters={characters}
        games={[]}
        groupable={groupable}
      />
      <output>{JSON.stringify(search)}</output>
    </QueryClientProvider>
  );
}

const shown = () => JSON.parse(screen.getByRole("status").textContent!) as LedgerSearch;

describe("BoonToolbar (#976)", () => {
  it("offers the views, Pending only when there are any; To review is a tab of its own (#982)", () => {
    render(<Toolbar />);
    const views = screen.getByRole("radiogroup", { name: "Ledger views" });
    const names = () => [...views.querySelectorAll("[role=radio]")].map((r) => r.textContent);
    // The totals strip above counts the whole ledger (#977): the views count only within a search.
    expect(names()).toEqual(["Open", "Departed", "Settled", "Void", "All"]);
    fireEvent.click(screen.getByRole("button", { name: "Major" }));
    expect(names()).toEqual(["Open (1,234)", "Departed (1)", "Settled (2)", "Void (0)", "All (1,237)"]);
    expect([...screen.getByRole("combobox", { name: "Ledger views" }).querySelectorAll("option")][0]!.textContent).toBe("Open (1,234)");
    fireEvent.click(screen.getByRole("radio", { name: /^Settled/ }));
    expect(shown().view).toBe("settled");
    // The phone's select has the same views.
    expect([...screen.getByRole("combobox", { name: "Ledger views" }).querySelectorAll("option")].map((o) => o.value)).toEqual([
      "open",
      "departed",
      "settled",
      "void",
      "all",
    ]);
  });

  it("picks several kinds at once, and a second press takes one off", () => {
    render(<Toolbar />);
    fireEvent.click(screen.getByRole("button", { name: "Major" }));
    fireEvent.click(screen.getByRole("button", { name: "Trivial" }));
    expect(shown().kinds).toEqual(["major", "trivial"]);
    expect(screen.getByRole("button", { name: "Major" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Major" }));
    expect(shown().kinds).toEqual(["trivial"]);
  });

  it("searches a moment after typing stops", () => {
    vi.useFakeTimers();
    render(<Toolbar />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the ledger" }), { target: { value: "elysium" } });
    expect(shown().q).toBe("");
    act(() => vi.advanceTimersByTime(300));
    expect(shown().q).toBe("elysium");
  });

  it("says how many of the more filters are set, opens on them, and Show every boon clears all but the view", () => {
    render(<Toolbar start="view=all&character=c1&flagged=1&q=thorns&kind=life" />);
    const more = screen.getByRole("button", { name: "More filters, 2 set" });
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("checkbox", { name: "Flagged only" })).toHaveProperty("checked", true);
    expect((screen.getByRole("combobox", { name: "Character or name" }) as HTMLInputElement).value).toBe("Agnes Thorne");
    fireEvent.click(screen.getByRole("button", { name: "Show every boon" }));
    expect(shown()).toMatchObject({ view: "all", q: "", kinds: [], character: "", flagged: false });
    expect(screen.queryByRole("button", { name: "Show every boon" })).toBeNull();
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: "More filters" })).toBeTruthy();
  });

  it("follows a search set elsewhere, such as the totals strip (#977): the boxes show it", () => {
    const toolbar = (start: string) => (
      <QueryClientProvider client={new QueryClient()}>
        <BoonToolbar search={readLedger(new URLSearchParams(start))} update={() => {}} counts={{}} characters={characters} games={[]} />
      </QueryClientProvider>
    );
    const { rerender } = render(toolbar("q=elysium&character=c1"));
    expect((screen.getByRole("combobox", { name: "Character or name" }) as HTMLInputElement).value).toBe("Agnes Thorne");
    rerender(toolbar("kind=major"));
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("combobox", { name: "Character or name" }) as HTMLInputElement).value).toBe("");
  });

  it("groups the table by a side or the night, kept with the search (#981)", () => {
    render(<Toolbar />);
    const group = screen.getByRole("combobox", { name: "Group by" }) as HTMLSelectElement;
    expect([...group.options].map((o) => o.textContent)).toEqual(["None", "Debtor", "Creditor", "Night"]);
    fireEvent.change(group, { target: { value: "creditor" } });
    expect(shown().group).toBe("creditor");
    fireEvent.click(screen.getByRole("button", { name: "Major" }));
    expect(shown().group).toBe("creditor");
  });

  it("over 500 boons, can't group them until the search is narrower (#981)", () => {
    render(<Toolbar start="group=debtor" groupable={false} />);
    const group = screen.getByRole("combobox", { name: "Group by" }) as HTMLSelectElement;
    expect(group.disabled).toBe(true);
    expect(group.value).toBe("");
    expect(group.getAttribute("aria-describedby")).toBe(screen.getByText("Over 500 boons: narrow the search to group them.").id);
  });

  it("on a party's own page, groups by the other side (#980, #981)", () => {
    render(<Toolbar start="character=c1&group=creditor" />);
    const group = screen.getByRole("combobox", { name: "Group by" }) as HTMLSelectElement;
    expect([...group.options].map((o) => o.textContent)).toEqual(["None", "The other side", "Night"]);
    expect(group.value).toBe("debtor");
  });

  it("leaves At a game out where the troupe has no games", () => {
    render(<Toolbar />);
    fireEvent.click(screen.getByRole("button", { name: "More filters" }));
    expect(screen.getByRole("group", { name: "More filters" })).toBeTruthy();
    expect(screen.queryByLabelText("At a game")).toBeNull();
  });
});

/** The toolbar with its search in the address, as the ledger keeps it. A changed page waits to be drawn on `drawn`. */
function InAddress({ drawn }: { drawn?: Promise<void> }) {
  const [params, setParams] = useSearchParamsUpdate();
  const [first] = useState(params.toString());
  if (drawn && params.toString() !== first) use(drawn);
  const search = readLedger(params);
  return (
    <QueryClientProvider client={new QueryClient()}>
      <BoonToolbar
        search={search}
        update={(change) => setParams((now) => writeLedger(now, changed(readLedger(now), change)), { replace: true })}
        counts={{}}
        characters={characters}
        games={[]}
      />
    </QueryClientProvider>
  );
}

describe("BoonToolbar, a second choice made before the page redraws (#1699)", () => {
  const at = (start: string, drawn?: Promise<void>) => {
    window.history.replaceState(null, "", `/ledger${start}`);
    render(<RouterProvider router={createBrowserRouter([{ path: "/ledger", element: <InAddress drawn={drawn} /> }])} />);
  };
  const button = (name: string) => screen.getByRole("button", { name });
  // Both in one act, so the page is still as it was drawn for the second.
  const quickly = (...presses: (() => void)[]) => act(async () => presses.forEach((press) => press()));
  const kept = () => readLedger(new URLSearchParams(window.location.search));

  it("keeps both of two kinds", async () => {
    at("");
    await quickly(
      () => button("Major").click(),
      () => button("Trivial").click(),
    );
    expect(kept().kinds).toEqual(["trivial", "major"]);
    expect(button("Major").getAttribute("aria-pressed")).toBe("true");
    expect(button("Trivial").getAttribute("aria-pressed")).toBe("true");
  });

  it("takes a kind off again when it is pressed twice", async () => {
    at("?kind=life");
    await quickly(
      () => button("Major").click(),
      () => button("Major").click(),
    );
    expect(kept().kinds).toEqual(["life"]);
  });

  it("takes Flagged only off again when it is pressed twice", async () => {
    at("?from=2026-01-01");
    const flagged = screen.getByRole("checkbox", { name: "Flagged only" });
    await quickly(
      () => flagged.click(),
      () => flagged.click(),
    );
    expect(kept().flagged).toBe(false);
  });

  it("keeps a view and a grouping chosen just before Show every boon", async () => {
    at("?kind=life");
    await quickly(
      () => screen.getByRole("radio", { name: /^Settled/ }).click(),
      () => fireEvent.change(screen.getByRole("combobox", { name: "Group by" }), { target: { value: "night" } }),
      () => button("Show every boon").click(),
    );
    expect(kept()).toMatchObject({ view: "settled", group: "night", kinds: [] });
  });

  it("keeps what is typed in the search box while the page redraws", async () => {
    vi.useFakeTimers();
    let draw = () => {};
    at("", new Promise<void>((done) => (draw = done)));
    const box = () => screen.getByRole("searchbox", { name: "Search the ledger" }) as HTMLInputElement;
    fireEvent.change(box(), { target: { value: "elys" } });
    await act(async () => vi.advanceTimersByTime(300));
    expect(kept().q).toBe("elys");
    expect(box().value).toBe("elys");
    fireEvent.change(box(), { target: { value: "elysium" } });
    await act(async () => draw());
    expect(box().value).toBe("elysium");
    await act(async () => vi.advanceTimersByTime(300));
    expect(kept().q).toBe("elysium");
  });

  it("keeps what is typed over a character picked before", async () => {
    at("?character=c1");
    const box = () => screen.getByRole("combobox", { name: "Character or name" }) as HTMLInputElement;
    expect(box().value).toBe("Agnes Thorne");
    await act(async () => {
      fireEvent.change(box(), { target: { value: "Agnes" } });
    });
    expect(kept().character).toBe("");
    expect(box().value).toBe("Agnes");
  });
});
