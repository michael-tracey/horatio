import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api/client";
import type { CharacterOut, LocationCatalogueOut, LocationDetailOut, RetainerOut, StatusOut } from "./api/types";
import { ToastProvider } from "./components/Toast";
import { DEFAULT_PREFERENCES } from "./hooks";
import { RetainerSection } from "./pages/character/Retainers";
import { AddStatus } from "./pages/character/StatusCard";
import { LocationDates } from "./pages/maps/PinDetails";
import { useSaving } from "./pages/maps/PlacePicture";
import { StoryPlace } from "./pages/news/StoryPlace";
import { RetainerPools } from "./pages/play/RetainerPools";
import { Breaches } from "./pages/troupe/Breaches";
import { ruleDay } from "./troupeDay";

/*
 * What is dated today is dated on the troupe's clock (#1746), as the API dates it: here it is
 * the night of the 29th for the person, in New York, and already the 30th for the troupe.
 */

const sent = vi.fn();
const city = { id: "m1", troupe_id: "t1", name: "The city", kind: "image", main: true, position: 0, image: { url: "/i", width: 2000, height: 1000 }, claims_shown: true, looks_back: true, can_edit: true, editing: [], placeable: [], areas: [], pins: [], stories: [], view: null, bounds: null, tile_area: null };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T23:30:00Z") });
  sent.mockClear();
  const answers: Record<string, unknown> = {
    "/api/troupes/{troupe_id}": { id: "t1", time_zone: "Pacific/Auckland", time_zone_set: "Pacific/Auckland", map_news: true, map_news_days: 90 },
    "/api/characters/{character_id}/retainers": { can_edit: true, can_link: false, retainers: [], skills: [], disciplines: [], animal_benefits: [] },
    "/api/troupes/{troupe_id}/maps": [city],
  };
  vi.spyOn(api, "GET").mockImplementation((async (path: string) =>
    path in answers ? { data: answers[path], response: new Response(null, { status: 200 }) } : { error: { detail: "No such thing." }, response: new Response(null, { status: 404 }) }) as never);
  const change = (async (_: string, init: { body: unknown }) => {
    sent(init.body);
    return { data: { warnings: [] }, response: new Response(null, { status: 200 }) };
  }) as never;
  vi.spyOn(api, "POST").mockImplementation(change);
  vi.spyOn(api, "PATCH").mockImplementation(change);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const show = (what: ReactNode) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], { id: "u1", preferences: { ...DEFAULT_PREFERENCES, time_zone: "America/New_York", date_format: "iso" } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ToastProvider>{what}</ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

const retainer = (over: Partial<RetainerOut>) => ({ id: "r1", name: "Old Tobias", dots: 2, bought: true, description: "", from_merit: "", lost: null, lost_on: null, npc_id: null, ghoul: false, animal: false, benefits: [], specialties: [], discipline: "", powers: [], bonuses: [], back_games: 0, ...over }) as unknown as RetainerOut;
const character = { id: "c1", name: "Isaura Quill", kind: "pc", home_troupe_id: "t1", owner_troupe_id: null } as unknown as CharacterOut;

function Dated() {
  return <LocationDates location={{ id: "l1", troupe_id: "t1", name: "The Gilt Lantern", starts_on: null, ends_on: null, fade_days: null }} changes={useSaving()} />;
}

describe("the troupe's day (#1746)", () => {
  it("is the one on the clock it chose, and UTC's with none chosen, as its rules go by", () => {
    expect(ruleDay({ time_zone_set: "Pacific/Auckland" })).toBe("2026-12-30");
    expect(ruleDay({ time_zone_set: "America/New_York" }, new Date("2026-12-30T02:00:00Z"))).toBe("2026-12-29");
    expect(ruleDay({ time_zone_set: null }, new Date("2026-12-30T02:00:00Z"))).toBe("2026-12-30");
    expect(ruleDay(null, new Date("2026-12-30T02:00:00Z"))).toBe("2026-12-30");
  });

  it("is the day a breach of Elysium is recorded for", async () => {
    show(<Breaches location={{ id: "l1", troupe_id: "t1", name: "The Gilt Lantern", elysium_since: 1990, breaches: [] } as unknown as LocationDetailOut} catalogue={{ characters: [] } as unknown as LocationCatalogueOut} />);
    fireEvent.click(screen.getByRole("button", { name: "Record a breach" }));
    await waitFor(() => expect((screen.getByLabelText("When") as HTMLInputElement).value).toBe("2026-12-30"));
    fireEvent.change(screen.getByLabelText("When"), { target: { value: "2026-12-01" } });
    expect((screen.getByLabelText("When") as HTMLInputElement).value).toBe("2026-12-01");
  });

  it("is the day a status is given", async () => {
    const status = { troupe_id: "t1", troupe_name: "The city", addable: [], held: [], suppressed: [], fleeting: 0, fleeting_cap: 5, acting: "staff" } as unknown as StatusOut;
    show(<AddStatus character={character} status={status} onDone={() => {}} />);
    await waitFor(() => expect((screen.getByLabelText("When") as HTMLInputElement).value).toBe("2026-12-30"));
  });

  it("is the day a Retainer is lost", async () => {
    show(<RetainerSection character={character} retainers={[retainer({})]} label="Retainers" />);
    fireEvent.click(await screen.findByRole("button", { name: /^Edit Old Tobias/ }));
    await waitFor(() => expect(vi.mocked(api.GET).mock.calls.some(([path]) => path === "/api/troupes/{troupe_id}")).toBe(true));
    await new Promise((go) => setTimeout(go, 20));
    fireEvent.change(screen.getByLabelText("Status of Old Tobias"), { target: { value: "killed" } });
    expect((screen.getByLabelText("Lost on, Old Tobias") as HTMLInputElement).value).toBe("2026-12-30");
  });

  it("says when a place given an end date has ended", async () => {
    show(<Dated />);
    await waitFor(() => expect(vi.mocked(api.GET).mock.calls.some(([path]) => path === "/api/troupes/{troupe_id}")).toBe(true));
    fireEvent.change(screen.getByLabelText(/^Ends on/), { target: { value: "2026-12-30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the dates" }));
    expect(await screen.findByText("Saved the dates of The Gilt Lantern. It has ended, so it's off today's map, and kept.")).toBeTruthy();
  });

  it("is the day a news story has faded by", async () => {
    show(<StoryPlace troupeId="t1" value={{ map_id: "m1", point: [0.2, 0.2], address: "", counts_from: "2026-12-20", fades: true, fade_days: 10 }} title="Fire" writes onChange={() => {}} />);
    expect(await screen.findByText(/it has already faded from the map/)).toBeTruthy();
  });
});

describe("a day the API gives (#1746)", () => {
  it("is the same day in every zone, for a lost Retainer on the sheet and at a game", async () => {
    const lost = retainer({ lost: "killed", lost_on: "2026-12-20", back_on: "2027-01-05", away: true, neglected_on: "2026-12-01", followers: { here: 1, most: 2, next_on: "2027-02-01" } });
    show(<RetainerSection character={character} retainers={[lost]} label="Retainers" />);
    await waitFor(() => expect(document.body.textContent).toContain("killed 2026-12-20"));
    expect(document.body.textContent).toContain("Its dots come back on 2027-01-05.");
    expect(document.body.textContent).toContain("Neglected since 2026-12-01");
    expect(document.body.textContent).toContain("Another arrives on 2027-02-01");
    cleanup();
    show(<RetainerPools retainers={[lost]} tracks={[]} tap={() => {}} />);
    await waitFor(() => expect(document.body.textContent).toContain("Killed 2026-12-20. Its dots come back on 2027-01-05."));
    expect(document.body.textContent).toContain("Another arrives on 2027-02-01");
  });
});
