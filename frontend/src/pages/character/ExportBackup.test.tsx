// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { CharacterOut } from "../../api/types";
import { ExportBackup } from "./Backup";

// 11:30 pm on 31 October in New York; 1 November in UTC.
const LATE_ON_THE_31ST = new Date("2026-11-01T03:30:00Z");

function open(home: string | null, own: string | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["me"], { id: "wren", preferences: { time_zone: own, date_format: "iso", clock: "24" } });
  client.setQueryData(["troupe", "court"], { time_zone_set: "America/New_York" });
  const character = { id: "agnes", name: "Agnes", home_troupe_id: home, owner_troupe_id: null } as CharacterOut;
  render(
    <QueryClientProvider client={client}>
      <ExportBackup character={character} onDone={() => {}} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ now: LATE_ON_THE_31ST, toFake: ["Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the day a character's backup is named for (#1764)", () => {
  it.each([
    ["its troupe's, whatever the player's own", "court", "Asia/Tokyo", "2026-10-31"],
    ["the player's own, in no troupe", null, "America/Los_Angeles", "2026-10-31"],
    ["UTC's, in no troupe and with no zone chosen", null, null, "2026-11-01"],
  ])("is %s", (_, home, own, day) => {
    open(home, own);
    expect(screen.getByText(`Agnes-${day}.horatio-character.json`)).toBeTruthy();
  });

  it("is the one in the file, once the server has dated it", async () => {
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:it", revokeObjectURL: () => {} }));
    vi.spyOn(api, "GET").mockResolvedValue({ data: { exported_on: "2026-11-02" }, response: new Response(null, { status: 200 }) } as never);
    open("court", null);
    fireEvent.click(screen.getByRole("button", { name: "Download backup" }));
    await waitFor(() => expect(names).toEqual(["Agnes-2026-11-02.horatio-character.json"]));
  });
});
