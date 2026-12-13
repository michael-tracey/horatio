import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CharacterListOut } from "../api/types";
import { recordKey, setKeeping, setKeptFor } from "./keep";
import { keptAgo, OfflineEntry, readyText } from "./KeptEntry";
import { OldKeptBoundary } from "./OldKeptBoundary";
import { memoryShelf } from "./shelf";
import { forget, restore, save, type Kept } from "./store";

const ME = "11111111-1111-4111-8111-111111111111";
const ROSA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROSE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const pc = { player_id: ME, kind: "pc", status: "active", creation_complete: true, home_troupe_id: null, building_troupe_id: null };
const characters = [
  { ...pc, id: ROSA, name: "Rosa", play_view: true },
  { ...pc, id: PROSE, name: "Prose", play_view: false },
] as unknown as CharacterListOut[];

function signedIn() {
  const client = new QueryClient();
  client.setQueryData(["me"], { id: ME, display_name: "Mina" });
  client.setQueryData(["characters"], characters);
  return client;
}

/** A shelf with the person's characters kept on it, in an older build's record if asked. */
async function kept(build?: string) {
  const shelf = memoryShelf();
  await save(signedIn(), ME, shelf);
  if (build) shelf.items.set(recordKey(ME), { ...(shelf.items.get(recordKey(ME)) as Kept), build });
  setKeeping(ME, "on");
  setKeptFor(ME);
  return shelf;
}

function shown(client: QueryClient, children: ReactNode, path = "/") {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  // Nothing restored from the test before.
  await forget(new QueryClient(), ME, memoryShelf());
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

describe("offline, with only the list of kept characters put back (#1462)", () => {
  it("lists them, each with its Play View where its troupe uses one, and its sheet", async () => {
    const shelf = await kept();
    // The answers themselves in a format this version doesn't read.
    shelf.items.set(recordKey(ME), { ...(shelf.items.get(recordKey(ME)) as Kept), format: 99 });
    const opening = new QueryClient();
    await restore(opening, shelf);
    expect(opening.getQueryData(["me"])).toBeUndefined();
    shown(opening, <OfflineEntry pathname="/characters" />);
    expect(screen.getByRole("heading", { name: "Offline: your kept characters" })).toBeTruthy();
    expect(screen.getByText(/Kept on this device for Mina/)).toBeTruthy();
    const rosa = screen.getByRole("listitem", { name: "Rosa" });
    expect(rosa.querySelector(`a[href="/play/characters/${ROSA}"]`)?.textContent).toBe("Play View");
    expect(rosa.querySelector(`a[href="/characters/${ROSA}"]`)?.textContent).toBe("Sheet");
    const prose = screen.getByRole("listitem", { name: "Prose" });
    expect(prose.querySelector(`a[href^="/play/"]`)).toBeNull();
    expect(prose.querySelector(`a[href="/characters/${PROSE}"]`)).not.toBeNull();
    // No screen named as needing a connection: this is the Characters page's way in.
    expect(screen.queryByText(/^The Characters page needs a connection/)).toBeNull();
  });

  it("names the screen asked for when it isn't the Characters page", async () => {
    const shelf = await kept();
    shelf.items.delete(recordKey(ME));
    await restore(new QueryClient(), shelf);
    shown(new QueryClient(), <OfflineEntry pathname="/account" />);
    expect(screen.getByText("Your account needs a connection.")).toBeTruthy();
    expect(screen.getByRole("listitem", { name: "Rosa" })).toBeTruthy();
  });

  it("with no list kept, the screen needs a connection, as before", () => {
    shown(new QueryClient(), <OfflineEntry pathname="/characters" />);
    expect(screen.getByText("The Characters page needs a connection.")).toBeTruthy();
  });
});

describe("ready offline (#1462)", () => {
  const now = Date.parse("2026-12-13T20:00:00Z");
  const hour = 60 * 60_000;
  const base = { characters: [{ id: ROSA, name: "Rosa" }], refreshedAt: now - 2 * hour, savedAt: now - hour };

  it("says when what's kept here was last all asked afresh, or kept", () => {
    expect(keptAgo(now - 20_000, now)).toBe("kept just now");
    expect(readyText({ ...base, build: undefined }, now)).toMatch(/^Ready offline · kept 2 hours ago/);
    expect(readyText({ ...base, refreshedAt: null }, now)).toMatch(/^Ready offline · kept 1 hour ago/);
  });

  it("says so when an older version kept it, and nothing with no characters kept", async () => {
    const { BUILD } = await import("../build");
    expect(readyText({ ...base, build: BUILD }, now)).toBe("Ready offline · kept 2 hours ago");
    expect(readyText({ ...base, build: "an older build" }, now)).toBe("Ready offline · kept 2 hours ago, by an older version of Horatio");
    expect(readyText({ ...base, characters: [] }, now)).toBeNull();
    expect(readyText(null, now)).toBeNull();
  });
});

describe("a screen that breaks on what an older version kept (#1462)", () => {
  let breaks = true;
  function Sheet() {
    if (breaks) throw new TypeError("Cannot read properties of undefined (reading 'join')");
    return <p>Rosa's sheet</p>;
  }
  class Outer extends Component<{ children: ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() {
      return { failed: true };
    }
    render() {
      return this.state.failed ? <p>Something went wrong on this page.</p> : this.props.children;
    }
  }
  const page = (
    <Outer>
      <OldKeptBoundary>
        <Sheet />
      </OldKeptBoundary>
    </Outer>
  );

  beforeEach(() => {
    breaks = true;
    // React reports each caught error on the console.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("says it was kept by an older version, and shows the screen once it's asked afresh", async () => {
    const shelf = await kept("an older build");
    const opening = new QueryClient();
    await restore(opening, shelf);
    shown(opening, page, `/characters/${ROSA}`);
    expect(screen.getByRole("alert").textContent).toBe("This copy was kept by an older version of Horatio. Connect once to bring it up to date.");

    // Online, everything comes afresh and is kept by this version.
    breaks = false;
    await act(async () => {
      await save(opening, ME, shelf, { at: Date.now(), failed: 0, gone: [] });
    });
    expect(screen.getByText("Rosa's sheet")).toBeTruthy();
  });

  it("leaves any other failure to the page's own boundary", async () => {
    const shelf = await kept();
    await restore(new QueryClient(), shelf);
    shown(new QueryClient(), page, `/characters/${ROSA}`);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Something went wrong on this page.")).toBeTruthy();
  });
});
