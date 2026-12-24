import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { AgencyOut, StoryPlaceIn } from "../../api/types";
import { daysProblem, goneBy } from "./storyFade";
import { StoryPlace } from "./StoryPlace";

vi.mock("../maps/WorldMap", () => ({
  default: function FakeWorldMap({ onReady, stories }: { onReady?: (m: unknown) => void; stories: { x: number; y: number }[] }) {
    useEffect(() => onReady?.({ getCenter: () => ({ lng: -79.4, lat: 43.7 }) }), []);
    return <div role="region" aria-label="The world map" data-at={stories.map((s) => `${s.x},${s.y}`).join()} />;
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const HERALD: AgencyOut = { id: "herald", name: "The Boston Herald", description: "", colour: "#8b1e1e", picture: null, discord_channel: null, retired: false };
const base = { troupe_id: "t1", claims_shown: true, looks_back: true, can_edit: true, editing: [], placeable: [], areas: [], pins: [], stories: [], view: null, bounds: null, tile_area: null, image: null };
const city = { ...base, id: "m1", name: "The city", kind: "image", main: true, position: 0, image: { url: "/i", width: 2000, height: 1000 } };
const toronto = { ...base, id: "m2", name: "Toronto", kind: "world", main: false, position: 1, tile_area: { id: "a1", state: "ready", style: "/style.json", west: -79.6, south: 43.5, east: -79.1, north: 43.9 } };

function show({ maps = [city, toronto] as unknown[], on = true, value = null as StoryPlaceIn | null, writes = true } = {}) {
  const answers: Record<string, unknown> = {
    "/api/troupes/{troupe_id}/maps": maps,
    "/api/troupes/{troupe_id}": { id: "t1", map_news: on, map_news_days: 90 },
    "/api/world-maps": { available: true, address_lookup: true, credits: [] },
  };
  vi.spyOn(api, "GET").mockImplementation((async (path: string, init?: { params?: { path?: Record<string, string> } }) => ({
    data: path === "/api/maps/{map_id}" ? [city, toronto].find((m) => m.id === init?.params?.path?.map_id) : answers[path],
    response: new Response(null, { status: 200 }),
  })) as never);
  const changed = vi.fn();
  function Form() {
    const [place, setPlace] = useState(value);
    return (
      <StoryPlace
        troupeId="t1"
        value={place}
        title="Fire"
        agency={HERALD}
        writes={writes}
        onChange={(p) => {
          changed(p);
          setPlace(p);
        }}
      />
    );
  }
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return changed;
}

const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("button", { name }));

describe("where a news story happened (#1639)", () => {
  it("isn't asked in a troupe with no map", async () => {
    show({ maps: [] });
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    expect(screen.queryByText(/Where it happened/)).toBeNull();
  });

  it("is optional, says who will see the place, and is put on the map, moved with the keys and taken off", async () => {
    const changed = show();
    expect(await screen.findByText(/Everyone who can read the story will see the place/)).toBeTruthy();
    await press("Put it on the map");
    expect(await screen.findByText("Tap the map where it happened.")).toBeTruthy();
    expect(changed).not.toHaveBeenCalled();
    await press("Put it in the middle, to move from there");
    const place = { map_id: "m1", point: [0.5, 0.5], address: "", counts_from: null, fades: true, fade_days: null };
    expect(changed).toHaveBeenLastCalledWith(place);
    const here = screen.getByRole("button", { name: /^Fire, Labelled point, unlocked to move/ });
    fireEvent.keyDown(here, { key: "ArrowRight" });
    fireEvent.keyDown(here, { key: "Enter" });
    expect(changed.mock.lastCall![0].point[0]).toBeGreaterThan(0.5);
    expect(screen.getByRole("button", { name: "Fire, News story, The Boston Herald" })).toBeTruthy();
    await press("Take it off the map");
    expect(changed).toHaveBeenLastCalledWith(null);
  });

  it("counts from another day, and fades as the troupe's stories do, in its own time or not at all", async () => {
    const place: StoryPlaceIn = { map_id: "m1", point: [0.2, 0.2], address: "", fades: true };
    const changed = show({ value: place });
    fireEvent.change(await screen.findByLabelText("Counts from (optional)"), { target: { value: "1994-06-01" } });
    expect(changed).toHaveBeenLastCalledWith({ ...place, counts_from: "1994-06-01", fade_days: null });
    expect(screen.getByText(/it has already faded from the map/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("radio", { name: "Fades over 90 days, as the troupe's stories do" }));
    fireEvent.click(screen.getByRole("radio", { name: "Fades over its own number of days" }));
    expect(screen.getByText(/from 1 to 3650/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Days"), { target: { value: "10" } });
    expect(changed).toHaveBeenLastCalledWith({ ...place, counts_from: "1994-06-01", fade_days: 10 });
    fireEvent.click(screen.getByRole("radio", { name: "Doesn't fade" }));
    expect(changed).toHaveBeenLastCalledWith({ ...place, counts_from: "1994-06-01", fades: false, fade_days: null });
    expect(screen.queryByText(/it has already faded/)).toBeNull();
    // Another map has no such point.
    fireEvent.change(screen.getByLabelText("Map"), { target: { value: "m2" } });
    expect(changed).toHaveBeenLastCalledWith(null);
  });

  it("finds an address on a real-world map alone, and says when it can't, with tapping instead", async () => {
    const changed = show();
    await press("Put it on the map");
    await screen.findByText("Tap the map where it happened.");
    expect(screen.queryByLabelText("Or find an address")).toBeNull();
    fireEvent.change(screen.getByLabelText("Map"), { target: { value: "m2" } });
    const answers = [
      { result: "outside", point: null, place: null, message: "That address is outside this map. Check it, or tap the map where it happened.", credit: "© OpenStreetMap contributors" },
      { result: "found", point: [-79.38, 43.65], place: "1 King Street, Toronto", message: null, credit: "© OpenStreetMap contributors" },
    ];
    vi.spyOn(api, "POST").mockImplementation((async () => ({ data: answers.shift(), response: new Response(null, { status: 200 }) })) as never);
    const field = await screen.findByLabelText("Or find an address");
    fireEvent.change(field, { target: { value: "1 King Street" } });
    await press("Find it");
    expect((await screen.findByRole("alert")).textContent).toContain("outside this map");
    expect(changed).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByText(/Found: 1 King Street, Toronto/)).toBeTruthy();
    expect(changed).toHaveBeenLastCalledWith({ map_id: "m2", point: [-79.38, 43.65], address: "1 King Street", counts_from: null, fades: true, fade_days: null });
    expect(screen.getByRole("region", { name: "The world map" }).dataset.at).toBe("-79.38,43.65");
  });

  it("says so while the troupe's maps show no news, with the way to Setup for who runs it", async () => {
    show({ on: false });
    await press("Put it on the map");
    expect((await screen.findByRole("link", { name: "Setup › The world" })).getAttribute("href")).toBe("/troupes/t1/setup/world#setting-map-news");
    cleanup();
    show({ on: false, writes: false });
    await press("Put it on the map");
    expect(await screen.findByText(/maps don't show news yet/)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("how a story fades (#1639)", () => {
  it("takes whole days, up to ten years", () => {
    for (const days of ["", "0", "2.5", "3651", "x"]) expect(daysProblem(days), days).toMatch(/from 1 to 3650/);
    expect(daysProblem("30")).toBeNull();
  });

  it("has gone once its days are up, and not with no day given", () => {
    expect(goneBy("2026-12-01", 10, "2026-12-10")).toBe(false);
    expect(goneBy("2026-12-01", 10, "2026-12-11")).toBe(true);
    expect(goneBy("", 10, "2026-12-11")).toBe(false);
  });
});
