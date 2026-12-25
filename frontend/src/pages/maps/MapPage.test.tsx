import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { MapMemberOut, MapOut, MapSummaryOut } from "../../api/types";
import { MapPage } from "./MapPage";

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

/** Answers each GET by its path; anything else is a 404. */
function answering(answers: Record<string, unknown>) {
  vi.spyOn(api, "GET").mockImplementation((async (path: string, init?: { params?: { path?: Record<string, string> } }) => {
    const key = path === "/api/maps/{map_id}" ? `/api/maps/${init?.params?.path?.map_id}` : path;
    if (!(key in answers)) return { error: { detail: "No such thing." }, response: new Response(null, { status: 404 }) };
    return { data: answers[key], response: new Response(null, { status: 200 }) };
  }) as never);
}

function show(running: boolean, at = "/troupes/t1/map") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/troupes/t1/map" element={<MapPage troupeId="t1" running={running} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const summary = (over: Partial<MapSummaryOut>): MapSummaryOut => ({ id: "m1", troupe_id: "t1", name: "The city", kind: "image", main: true, position: 0, image: null, ...over });

const picture: MapOut = {
  ...summary({ image: { url: "/api/maps/m1/images/i1", width: 2000, height: 1000 } }),
  view: null,
  bounds: null,
  tile_area: null,
  claims_shown: true,
  looks_back: false,
  can_edit: false,
  editing: [],
  placeable: [],
  stories: [],
  areas: [
    {
      id: "d1",
      kind: "district",
      name: "Old Town",
      points: [
        [0.1, 0.1],
        [0.4, 0.1],
        [0.4, 0.4],
      ],
      claimant: null,
      public: true,
      starts_on: null,
      ends_on: null,
      current: false,
      territory_id: null,
      territory_archived: false,
      editors: [],
      notes: "",
      when: "now",
      faded: 0,
    },
  ],
  pins: [
    {
      id: "e1",
      layer: "elysiums",
      location_id: "l1",
      name: "Opera House",
      x: 0.5,
      y: 0.5,
      venue: false,
      mine: false,
      public: false,
      auto: false,
      placed_from: "",
      locked: false,
      movable: false,
      description: "",
      picture: null,
      pin_type: null,
      details_shown: false,
      quests: [],
      notes: "",
      when: "now",
      faded: 0,
    },
  ],
};

describe("the map screen (#1521)", () => {
  it("points staff to Setup › The world when the troupe has no map", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [] });
    show(true);
    expect(await screen.findByText("This troupe has no map yet.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Setup" }).getAttribute("href")).toBe("/troupes/t1/setup/world#setting-maps");
  });

  it("tells a player there's no map yet, with nothing to do about it", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [] });
    show(false);
    expect(await screen.findByText("There's no map of the domain yet.")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("draws a picture map's areas and pins, and a tapped pin opens its card", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": picture });
    show(false);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    expect(within(map).getByRole("button", { name: "Old Town, District" })).toBeTruthy();
    fireEvent.click(within(map).getByRole("button", { name: "Opera House, Elysium" }));
    const card = screen.getByRole("region", { name: "Opera House" });
    expect(within(card).getByText("Elysium")).toBeTruthy();
    // A player has no record to open.
    expect(within(card).queryByRole("link")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Opera House" })).toBeNull();
  });

  it("shows news where it happened: a mark for each spot, whose card has every story there (#1639)", async () => {
    const fire = { id: "s1", title: "Fire at the docks", agency: "The Herald", colour: "#8b1e1e", x: 0.5, y: 0.5, starts_on: "2026-12-01", ends_on: "2027-03-01", when: "now" as const, fade_days: null, faded: 0.3 };
    const stories = [fire, { ...fire, id: "s2", title: "Smoke seen", ends_on: null, faded: 0 }, { ...fire, id: "s3", title: "A theft", x: 0.8 }];
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, stories } });
    show(false);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(within(map).getByRole("button", { name: "2 news stories: Fire at the docks and Smoke seen" }));
    let card = screen.getByRole("region", { name: "2 news stories here" });
    expect(within(card).getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual(["Fire at the docks", "Smoke seen"]);
    expect(within(card).getByRole("link", { name: "Read the story: Smoke seen" }).getAttribute("href")).toBe("/troupes/t1/news/s2");
    expect(within(card).getByText(/leaves the map on .*\(fading\)/)).toBeTruthy();
    // From the keyboard, another; and the pin at the first spot is still there to tap.
    fireEvent.keyDown(within(map).getByRole("button", { name: "A theft, News story, The Herald, fading" }), { key: "Enter" });
    card = screen.getByRole("region", { name: "A theft" });
    expect(within(card).getAllByRole("link")).toHaveLength(1);
    fireEvent.click(within(map).getByRole("button", { name: "Opera House, Elysium" }));
    expect(screen.getByRole("region", { name: "Opera House" })).toBeTruthy();
    // The List has them too.
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(within(screen.getByRole("listitem", { name: "Smoke seen" })).getByRole("link", { name: "Read the story" })).toBeTruthy();
  });

  it("shows a labelled pin's picture and description on its card, the picture whole when tapped (#1549)", async () => {
    const station = {
      ...picture.pins[0]!,
      id: "p2",
      layer: "labels" as const,
      location_id: null,
      name: "Central Station",
      public: true,
      description: "Trains, **day and night**.",
      picture: "/api/maps/m1/pins/p2/pictures/x1",
    };
    const described = { ...picture, pins: [station] };
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": described });
    show(false);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(within(map).getByRole("button", { name: "Central Station, Labelled point" }));
    const card = screen.getByRole("region", { name: "Central Station" });
    expect(within(card).getByText("day and night").tagName).toBe("STRONG");
    const shown = within(card).getByRole("img", { name: "The picture of Central Station" });
    expect(shown.getAttribute("src")).toBe("/api/maps/m1/pins/p2/pictures/x1/600.webp");
    fireEvent.click(within(card).getByRole("button", { name: "Show the picture of Central Station full size" }));
    const whole = screen.getByRole("dialog", { name: "Central Station" });
    expect(within(whole).getByRole("img").getAttribute("src")).toBe("/api/maps/m1/pins/p2/pictures/x1/1200.webp");
  });

  it("names a location's type on its card, in its layer and in the List, and tells staff alone when players don't see its description (#1608)", async () => {
    const opera = { ...picture.pins[0]!, pin_type: "theatre" as const, description: "Gilt and **velvet**." };
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, can_edit: true, pins: [opera] } });
    show(true);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    const pin = within(map).getByRole("button", { name: "Opera House, Elysium · Theatre" });
    expect(pin.querySelector("path[data-type=theatre]")).not.toBeNull();
    fireEvent.click(pin);
    const card = screen.getByRole("region", { name: "Opera House" });
    expect(within(card).getByText("Elysium · Theatre")).toBeTruthy();
    expect(within(card).getByText("velvet").tagName).toBe("STRONG");
    expect(within(card).getByText("Only staff see this.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("button", { name: /^Elysiums and the venue/ }));
    expect(within(screen.getByRole("list", { name: "Elysiums and the venue" })).getByRole("img", { name: "Theatre" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    const row = screen.getByRole("listitem", { name: "Opera House" });
    expect(within(row).getByText("Elysium · Theatre").querySelector("svg[data-type=theatre]")).not.toBeNull();
    cleanup();

    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, pins: [{ ...opera, details_shown: false }] } });
    show(false);
    fireEvent.click(await screen.findByRole("button", { name: "Opera House, Elysium · Theatre" }));
    expect(screen.queryByText("Only staff see this.")).toBeNull();
  });

  it("switches a layer off on the map and in the List", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": picture });
    show(false);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("switch", { name: "Districts" }));
    expect(within(map).queryByRole("button", { name: "Old Town, District" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(screen.queryByRole("heading", { name: "Districts" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Elysiums and the venue" })).toBeTruthy();
    expect(screen.getByRole("listitem", { name: "Opera House" })).toBeTruthy();
  });

  it("opens a layer from its name to list its places, its switch apart (#1605)", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, areas: [...picture.areas, { ...picture.areas[0]!, id: "d2", name: "" }] } });
    show(false);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    const layers = screen.getByRole("group", { name: "Layers" });
    const districts = within(layers).getByRole("button", { name: /^Districts/ });
    expect(districts.getAttribute("aria-expanded")).toBe("false");
    expect(within(layers).queryByRole("list")).toBeNull();
    fireEvent.click(districts);
    expect(districts.getAttribute("aria-expanded")).toBe("true");
    const listed = within(layers).getByRole("list", { name: "Districts" });
    expect(within(listed).getAllByRole("button").map((b) => b.textContent)).toEqual(["Unnamed", "Old Town"]);
    // Opening it left it switched on; a second layer can be open with it.
    expect(within(map).getByRole("button", { name: "Old Town, District" })).toBeTruthy();
    fireEvent.click(within(layers).getByRole("button", { name: /^Elysiums and the venue/ }));
    expect(within(layers).getAllByRole("list")).toHaveLength(2);
    fireEvent.click(districts);
    expect(within(layers).queryByRole("list", { name: "Districts" })).toBeNull();
  });

  it("goes to a place pressed in its layer, switching the layer on, and closes a phone's sheet (#1605)", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": picture });
    show(false);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    const zoomed = () => map.querySelector(":scope > g")!.getAttribute("transform")!;
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("switch", { name: "Elysiums and the venue" }));
    expect(within(map).queryByRole("button", { name: "Opera House, Elysium" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Elysiums and the venue/ }));
    fireEvent.click(screen.getByRole("button", { name: "Opera House" }));
    expect(screen.queryByRole("group", { name: "Layers" })).toBeNull();
    expect(within(map).getByRole("button", { name: "Opera House, Elysium" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Opera House" })).toBeTruthy();
    await waitFor(() => expect(zoomed()).toMatch(/scale\(4\)/), { timeout: 3000 });
    // The sheet opens again with the layer still open.
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    expect(screen.getByRole("switch", { name: "Elysiums and the venue" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("list", { name: "Elysiums and the venue" })).toBeTruthy();
  });

  it("moves only the map to a place pressed while staff draw, keeping the drawing (#1605)", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, can_edit: true } });
    show(true);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(screen.getByRole("button", { name: "Edit the map" }));
    fireEvent.click(screen.getByRole("button", { name: "Draw an area" }));
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("button", { name: /^Districts/ }));
    fireEvent.click(screen.getByRole("button", { name: "Old Town" }));
    await waitFor(() => expect(map.querySelector(":scope > g")!.getAttribute("transform")).toMatch(/scale\(2\.[45]/), { timeout: 3000 });
    expect(within(map).getByRole("button", { name: "Old Town, District" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText(/^Tap the map at each corner of the area/)).toBeTruthy();
  });

  it("goes to a place from the List with Show on the map, and names places without buttons where no map can be drawn (#1605)", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": picture });
    show(false, "/troupes/t1/map?view=list");
    fireEvent.click(await screen.findByRole("button", { name: "Show Opera House on the map" }));
    const map = screen.getByRole("group", { name: "Map: The city" });
    await waitFor(() => expect(map.querySelector(":scope > g")!.getAttribute("transform")).toMatch(/scale\(4\)/), { timeout: 3000 });
    cleanup();
    answering({ "/api/troupes/{troupe_id}/maps": [summary({})], "/api/maps/m1": { ...picture, image: null } });
    show(false);
    fireEvent.click(await screen.findByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("button", { name: /^Districts/ }));
    expect(within(screen.getByRole("list", { name: "Districts" })).getByText("Old Town")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Old Town" })).toBeNull();
  });

  it("opens at the territory its address asks for, with its card open and a link to its row, for a player too (#1623)", async () => {
    const docks = { ...picture.areas[0]!, id: "a9", kind: "territory" as const, name: "Docks", territory_id: "ft1" };
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, areas: [...picture.areas, docks] } });
    show(false, "/troupes/t1/map?map=m1&territory=ft1");
    const card = await screen.findByRole("region", { name: "Docks" });
    expect(within(card).getByRole("link", { name: "Open the feeding territories" }).getAttribute("href")).toBe("/troupes/t1/feeding-territories#territory-ft1");
    const map = screen.getByRole("group", { name: "Map: The city" });
    await waitFor(() => expect(map.querySelector(":scope > g")!.getAttribute("transform")).toMatch(/scale\(2\.[45]/), { timeout: 3000 });
    // Closed, it stays closed.
    fireEvent.click(within(card).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Docks" })).toBeNull();
    expect(screen.queryByText(/isn't drawn on this map/)).toBeNull();
  });

  it("says a territory's size, area and whether the player may feed there, on its card and in the List (#1621)", async () => {
    const docks = {
      ...picture.areas[0]!,
      id: "a9",
      kind: "territory" as const,
      name: "Docks",
      territory_id: "ft1",
      territory: { size: "small" as const, size_name: "Small", vessels: 2, area: "by the lake", feeders: [{ character_id: "c1", name: "Agnes", may_feed: false }] },
    };
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, areas: [...picture.areas, docks] } });
    show(false, "/troupes/t1/map?map=m1&territory=ft1");
    const card = await screen.findByRole("region", { name: "Docks" });
    expect(within(card).getByText("Small, 2 vessels · by the lake")).toBeTruthy();
    expect(within(card).getByText("Feeding here is poaching")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    const row = screen.getByRole("listitem", { name: "Docks" });
    expect(within(row).getByText("Small, 2 vessels · by the lake")).toBeTruthy();
    expect(within(row).getByText("Feeding here is poaching")).toBeTruthy();
    // A district has neither.
    expect(screen.getByRole("listitem", { name: "Old Town" }).textContent).not.toMatch(/vessels|poaching|feed/);
  });

  it("says a territory asked for isn't on the map, in the same words whatever the reason, and never lets a player draw (#1623)", async () => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": picture });
    for (const asked of ["territory", "draw"]) {
      show(false, `/troupes/t1/map?map=m1&${asked}=ft1`);
      expect(await screen.findByText("That feeding territory isn't drawn on this map.")).toBeTruthy();
      expect(screen.queryByRole("toolbar", { name: "Map tools" })).toBeNull();
      cleanup();
    }
  });

  it("opens on the map asked for, with a choice of the troupe's maps", async () => {
    const second = summary({ id: "m2", name: "Outside the city", main: false });
    answering({
      "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image }), second],
      "/api/maps/m2": { ...picture, ...second, image: null, areas: [], pins: [] },
    });
    show(true, "/troupes/t1/map?map=m2");
    expect(await screen.findByText(/This map has no picture yet/)).toBeTruthy();
    const choice = screen.getByRole("combobox", { name: "Map" }) as HTMLSelectElement;
    expect(choice.value).toBe("m2");
    expect([...choice.options].map((o) => o.text)).toEqual(["The city (main map)", "Outside the city"]);
  });

  it("says when real-world maps are off here, and keeps the List", async () => {
    const world: MapOut = { ...picture, kind: "world", image: null, view: { lat: 43.65, lon: -79.38, zoom: 12 } };
    answering({
      "/api/troupes/{troupe_id}/maps": [summary({ kind: "world" })],
      "/api/maps/m1": world,
      "/api/world-maps": { available: false, address_lookup: false, credits: [] },
    });
    show(false);
    expect(await screen.findByText(/Real-world maps aren't switched on on this server/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(screen.getByRole("listitem", { name: "Old Town" })).toBeTruthy();
    // With no map to show it on, the List has no Show on the map.
    expect(screen.queryByRole("button", { name: /on the map/ })).toBeNull();
  });
});

describe("the map as a player sees it (#1625)", () => {
  const members: MapMemberOut[] = [
    { user_id: "u1", name: "Sam", handle: "sam", role: null, keeps_maps: false, characters: [{ id: "c1", name: "Agnes", home: true }, { id: "c2", name: "Clara", home: true }] },
    { user_id: "u2", name: "Noor", handle: "noor", role: "narrator", keeps_maps: false, characters: [] },
    { user_id: "u3", name: "Lee", handle: "lee", role: "storyteller", keeps_maps: true, characters: [{ id: "c3", name: "Boris", home: true }] },
    { user_id: "u4", name: "Vic", handle: "vic", role: null, keeps_maps: false, characters: [{ id: "c4", name: "Wanda", home: false }] },
  ];
  const secret = { ...picture.areas[0]!, id: "d2", name: "Secret quarter" };
  // The docks, where staff's own character may feed and the player's may not (#1621).
  const docks = (name: string, may_feed: boolean) => ({
    ...picture.areas[0]!,
    id: "a9",
    kind: "territory" as const,
    name: "Docks",
    territory_id: "ft1",
    territory: { size: "small" as const, size_name: "Small", vessels: 2, area: "", feeders: [{ character_id: name, name, may_feed }] },
  });
  const staffs: MapOut = { ...picture, can_edit: true, areas: [...picture.areas, secret, docks("Boris", true)] };
  // The player's own flags: they edit a domain, move their Haven's pin and have a place to put on the map.
  const players: MapOut = {
    ...picture,
    areas: [
      ...picture.areas,
      { ...picture.areas[0]!, id: "k1", kind: "claim", name: "The Barony", claimant: { kind: "named", character_id: null, name: "Morrow", title: "", sect: "Anarch", colour: "#123456" }, current: true },
      docks("Agnes", false),
    ],
    editing: [{ domain_id: "k1", level: "borders" }],
    placeable: [{ location_id: "l9", name: "Clara's Haven", layer: "havens", ended: false }],
    pins: [...picture.pins, { ...picture.pins[0]!, id: "h1", layer: "havens", location_id: "l2", name: "Agnes's Haven", x: 0.2, y: 0.8, mine: true, movable: true }],
  };
  const answers = {
    "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })],
    "/api/maps/m1": staffs,
    "/api/maps/{map_id}/as/{user_id}": players,
    "/api/troupes/{troupe_id}/maps/members": members,
  };

  it("shows staff the map the server gives for the player, says whose it is, and goes back to theirs", async () => {
    answering(answers);
    show(true);
    const map = await screen.findByRole("group", { name: "Map: The city" });
    expect(within(map).getByRole("button", { name: "Secret quarter, District" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "See it as a player" }));
    const choice = await screen.findByRole("combobox", { name: "Character, or a member with none" });
    expect(within(choice).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Choose one",
      "Agnes (Sam)",
      "Boris (Lee)",
      "Clara (Sam)",
      "Noor (@noor), narrator",
      "Vic (@vic), visiting with Wanda",
    ]);
    fireEvent.change(choice, { target: { value: "c1" } });
    fireEvent.click(screen.getByRole("button", { name: "See their map" }));

    const bar = await screen.findByRole("status", { name: "Whose map this is" });
    expect(bar.textContent).toContain("The map as Sam sees it, with all their characters here: Agnes and Clara.");
    const theirs = await screen.findByRole("group", { name: "Map: The city" });
    expect(await within(theirs).findByRole("button", { name: "Agnes's Haven, Your character's Haven" })).toBeTruthy();
    expect(within(theirs).queryByRole("button", { name: "Secret quarter, District" })).toBeNull();
    expect(api.GET).toHaveBeenCalledWith("/api/maps/{map_id}/as/{user_id}", { params: { path: { map_id: "m1", user_id: "u1" } } });

    fireEvent.click(within(bar).getByRole("button", { name: "Back to yours" }));
    expect(await screen.findByRole("button", { name: "Secret quarter, District" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Whose map this is" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit the map" })).toBeTruthy();
  });

  it("says where the player's characters may feed, not staff's, and draws a claim in its sect's colour", async () => {
    answering(answers);
    show(true, "/troupes/t1/map?as=u1");
    const barony = await screen.findByRole("button", { name: "The Barony, Domain claimed by Morrow (Anarch)" });
    expect(barony.parentElement!.querySelector('[stroke="#123456"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    const row = () => within(screen.getByRole("listitem", { name: "Docks" }));
    expect(row().getByText("Feeding here is poaching")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to yours" }));
    expect(await screen.findByRole("listitem", { name: "Secret quarter" })).toBeTruthy();
    expect(row().getByText("You may feed here")).toBeTruthy();
  });

  it("offers nothing to change, whatever the player may", async () => {
    answering(answers);
    show(true, "/troupes/t1/map?as=u1&place=l2");
    fireEvent.click(await screen.findByRole("button", { name: "Agnes's Haven, Your character's Haven" }));
    expect(screen.getByRole("region", { name: "Agnes's Haven" })).toBeTruthy();
    for (const name of ["Move", "Edit the map", "Edit my domain", "Place Clara's Haven", "See it as a player", "Cancel"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Show past claims" })).toBeNull();
  });

  it("says when the one chosen keeps the maps, and keeps the way back when there is no such member", async () => {
    answering(answers);
    show(true, "/troupes/t1/map?as=u3");
    expect(await screen.findByText(/They keep the troupe's maps, so they really see everything/)).toBeTruthy();
    cleanup();
    const { "/api/maps/{map_id}/as/{user_id}": _, ...gone } = answers;
    answering(gone);
    show(true, "/troupes/t1/map?as=u9");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Map: The city" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to yours" }));
    expect(await screen.findByRole("button", { name: "Secret quarter, District" })).toBeTruthy();
  });

  it("never shows staff's map for the player's while it is on its way, nor asks for one for a player", async () => {
    answering(answers);
    const get = vi.mocked(api.GET).getMockImplementation()!;
    let answer = () => {};
    vi.mocked(api.GET).mockImplementation((async (path: string, init: never) => {
      if (path === "/api/maps/{map_id}/as/{user_id}") await new Promise<void>((done) => (answer = done));
      return get(path as never, init);
    }) as never);
    show(true);
    fireEvent.click(await screen.findByRole("button", { name: "See it as a player" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Character, or a member with none" }), { target: { value: "u2" } });
    fireEvent.click(screen.getByRole("button", { name: "See their map" }));
    expect(await screen.findByText(/The map as/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Map: The city" })).toBeNull();
    answer();
    expect(await screen.findByRole("group", { name: "Map: The city" })).toBeTruthy();
    cleanup();

    vi.mocked(api.GET).mockClear();
    answering({ ...answers, "/api/maps/m1": picture });
    show(false, "/troupes/t1/map?as=u1");
    expect(await screen.findByRole("button", { name: "Old Town, District" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "See it as a player" })).toBeNull();
    expect(screen.queryByRole("status", { name: "Whose map this is" })).toBeNull();
    expect(vi.mocked(api.GET).mock.calls.some(([path]) => (path as string).includes("/as/"))).toBe(false);
  });
});

describe("who controls each location, for the staff who keep them (#1655)", () => {
  const museum = picture.pins[0]!;
  const kit = { character_id: "c1", name: "Kit", clan: "Toreador", colour: "#e72b99" };
  const voss = { character_id: null, name: "Voss", clan: null, colour: null };
  const club = { ...museum, id: "p2", location_id: "l2", layer: "locations" as const, name: "The Club", control: { by: [kit, voss], since: "2026-01-05" }, quests: [{ id: "q1", name: "Burn it down" }] };
  const bank = { ...museum, id: "p3", location_id: "l3", layer: "locations" as const, name: "The Bank", control: { by: [voss], since: null } };
  const was = (since: string | null, until: string | null) => ({ since, until, fades_from: null });
  const past = {
    earliest: "2025-11-14",
    today: "2026-02-10",
    areas: [],
    stories: [],
    pins: [
      { ...was(null, null), pin: museum },
      { ...was(null, "2026-01-05"), pin: { ...club, control: { by: [{ character_id: "c9", name: "Zed", clan: null, colour: null }], since: null }, quests: [] } },
      { ...was("2026-01-05", null), pin: { ...club, quests: [] } },
      { ...was("2025-11-14", null), pin: bank },
    ],
  };
  const PAST = "/api/maps/{map_id}/past";
  const open = async (pins: MapOut["pins"], running = true) => {
    answering({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, can_edit: running, looks_back: true, pins }, [PAST]: past });
    show(running);
    return screen.findByRole("group", { name: "Map: The city" });
  };
  const pins = () => within(screen.getByRole("group", { name: "Map: The city" })).queryAllByRole("button").map((b) => b.getAttribute("aria-label")).filter((n) => !n!.includes("District"));

  it("flies flags from the pin in the controllers' clans' colours, and says who on it, its card, the layers and the List", async () => {
    const map = await open([museum, club]);
    const pin = within(map).getByRole("button", { name: "The Club, Location, controlled by Kit (Toreador), jointly with Voss" });
    expect([...pin.querySelectorAll("[data-flag]")].map((f) => f.getAttribute("data-flag"))).toEqual(["#e72b99", "empty"]);
    // The focus ring's circle stays first.
    expect(pin.firstElementChild!.tagName).toBe("circle");
    expect(within(map).getByRole("button", { name: "Opera House, Elysium" }).querySelector("[data-flag]")).toBeNull();
    fireEvent.click(pin);
    const card = screen.getByRole("region", { name: "The Club" });
    expect(card.textContent).toMatch(/Controlled by Kit \(Toreador\), jointly with Voss, since 5 Jan 2026/);
    expect(within(card).getByRole("link", { name: "Quest under way: Burn it down" }).getAttribute("href")).toBe("/troupes/t1/quests/q1");
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("button", { name: /^Locations/ }));
    expect(within(screen.getByRole("list", { name: "Locations" })).getByRole("img", { name: "Controlled by Kit (Toreador), jointly with Voss" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(screen.getByRole("listitem", { name: "The Club" }).textContent).toContain("Controlled by Kit (Toreador), jointly with Voss");
    expect(screen.getByRole("listitem", { name: "Opera House" }).textContent).not.toMatch(/controlled/i);
  });

  it("shows only what one controller holds, on the map and in the List, now and back through time, with no more requests", async () => {
    await open([museum, club, bank]);
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    const whose = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Controlled by" });
    expect([...whose().options].map((o) => o.text)).toEqual(["Anyone or no one", "Kit", "Voss"]);
    fireEvent.change(whose(), { target: { value: "c1" } });
    const bar = screen.getByRole("region", { name: "Controlled by" });
    expect(bar.textContent).toContain("Only what Kit controls: 1 location");
    expect(pins()).toEqual(["The Club, Location, controlled by Kit (Toreador), jointly with Voss"]);
    fireEvent.click(screen.getByRole("button", { name: "Through time" }));
    fireEvent.change(await screen.findByRole("slider", { name: "Date" }), { target: { value: "0" } });
    expect(bar.textContent).toContain("Only what Kit controls: nothing on this map");
    expect(pins()).toEqual([]);
    // Whoever only held one then can be chosen now.
    expect([...whose().options].map((o) => o.text)).toEqual(["Anyone or no one", "Kit", "Voss", "Zed"]);
    fireEvent.change(whose(), { target: { value: "c9" } });
    expect(pins()).toEqual(["The Club, Location, controlled by Zed"]);
    fireEvent.click(screen.getByRole("button", { name: "Show every location" }));
    expect(pins()).toHaveLength(3);
    expect(vi.mocked(api.GET).mock.calls.filter(([path]) => String(path).startsWith("/api/maps/"))).toHaveLength(2);
    // Every location is there to edit.
    fireEvent.change(whose(), { target: { value: "c1" } });
    fireEvent.click(screen.getByRole("button", { name: "Back to today" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit the map" }));
    expect(pins()).toHaveLength(3);
    expect(screen.queryByRole("combobox", { name: "Controlled by" })).toBeNull();
  });

  it("has nothing of it where the server sends none, as to a player", async () => {
    await open([museum, { ...club, mine: true, control: null, quests: [] }], false);
    expect(pins()).toEqual(["The Club, A location your character controls", "Opera House, Elysium"]);
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    expect(screen.queryByRole("combobox", { name: "Controlled by" })).toBeNull();
    expect(document.querySelector("[data-flag]")).toBeNull();
  });
});

describe("looking back through the map (#1640)", () => {
  const district = picture.areas[0]!;
  const museum = picture.pins[0]!;
  const was = (since: string | null, until: string | null) => ({ since, until, fades_from: null });
  const past = {
    earliest: "2025-11-14",
    today: "2026-02-10",
    areas: [
      { ...was(null, null), area: district },
      { ...was("2025-11-14", "2026-01-01"), area: { ...district, id: "c1", kind: "claim", name: "The Docks", current: true, claimant: { kind: "named", character_id: null, name: "The Anarchs", title: "" } } },
    ],
    pins: [{ ...was("2026-01-01", null), pin: museum }],
    stories: [],
  };
  const PAST = "/api/maps/{map_id}/past";
  const answers = (over: Partial<MapOut> = {}, found: object = past) => ({ "/api/troupes/{troupe_id}/maps": [summary({ image: picture.image })], "/api/maps/m1": { ...picture, looks_back: true, ...over }, [PAST]: found });
  const asked = () => vi.mocked(api.GET).mock.calls.filter(([path]) => String(path).endsWith("/past")).length;
  const drawn = () => within(screen.getByRole("group", { name: "Map: The city" })).queryAllByRole("button").map((b) => b.getAttribute("aria-label"));
  const TODAY = ["Old Town, District", "Opera House, Elysium"];
  const FIRST = ["Old Town, District", "The Docks, Domain claimed by The Anarchs"];

  const open = async (over: Partial<MapOut> = {}, found?: object) => {
    answering(answers(over, found));
    show(!!over.can_edit);
    fireEvent.click(await screen.findByRole("button", { name: "Through time" }));
  };

  it("isn't offered to a player whose troupe keeps it to staff, nor asked for", async () => {
    answering(answers({ looks_back: false }));
    show(false);
    await screen.findByRole("group", { name: "Map: The city" });
    expect(screen.queryByRole("button", { name: "Through time" })).toBeNull();
    expect(asked()).toBe(0);
  });

  it("goes to a month with the slider, says the day in words, and comes back to today, all in one request", async () => {
    await open({ can_edit: true });
    const slider = await screen.findByRole("slider", { name: "Date" });
    expect(slider.getAttribute("aria-valuetext")).toBe("Today");
    expect(drawn()).toEqual(TODAY);
    fireEvent.change(slider, { target: { value: "1" } });
    expect(slider.getAttribute("aria-valuetext")).toBe("1 December 2025");
    expect(screen.getByRole("region", { name: "Through time" }).textContent).toContain("The map on 1 December 2025");
    expect(drawn()).toEqual(FIRST);
    // Looking at the past changes nothing: no tools.
    expect(screen.queryByRole("button", { name: "Edit the map" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "A month later" }));
    expect(drawn()).toEqual(TODAY);
    expect(slider.getAttribute("aria-valuetext")).toBe("1 January 2026");
    // A year back is further than there is.
    fireEvent.keyDown(slider, { key: "PageDown" });
    expect(slider.getAttribute("aria-valuetext")).toBe("14 November 2025");
    fireEvent.click(screen.getByRole("button", { name: "Back to today" }));
    expect(slider.getAttribute("aria-valuetext")).toBe("Today");
    expect(screen.queryByRole("button", { name: "Back to today" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit the map" })).toBeTruthy();
    expect(asked()).toBe(1);
  });

  it("goes to a day typed, once it is one the map has", async () => {
    await open();
    const day = await screen.findByLabelText("Or go to a day");
    fireEvent.change(day, { target: { value: "0002-12-31" } });
    expect(drawn()).toEqual(TODAY);
    fireEvent.change(day, { target: { value: "2025-12-31" } });
    expect(drawn()).toEqual(FIRST);
    expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe("31 December 2025");
    // Back from a day between two months is to the month it is in.
    fireEvent.click(screen.getByRole("button", { name: "A month earlier" }));
    expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe("1 December 2025");
  });

  it("plays through the months to today, pausing when asked, with no more requests", async () => {
    await open();
    const slider = await screen.findByRole("slider");
    vi.useFakeTimers();
    try {
      const tick = () => act(() => void vi.advanceTimersByTime(700));
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
      const seen = [slider.getAttribute("aria-valuetext")];
      tick();
      seen.push(slider.getAttribute("aria-valuetext"));
      expect(drawn()).toEqual(FIRST);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      expect(screen.getByText("Paused on 1 December 2025")).toBeTruthy();
      tick();
      expect(slider.getAttribute("aria-valuetext")).toBe("1 December 2025");
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
      for (let i = 0; i < 3; i++) {
        tick();
        seen.push(slider.getAttribute("aria-valuetext"));
      }
      expect(seen).toEqual(["14 November 2025", "1 December 2025", "1 January 2026", "1 February 2026", "Today"]);
      expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
      expect(screen.getByText("Played through to today")).toBeTruthy();
      expect(asked()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the layers' switches, and says the day in the List", async () => {
    await open();
    fireEvent.change(await screen.findByRole("slider"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    fireEvent.click(screen.getByRole("switch", { name: "Domain claims" }));
    expect(drawn()).toEqual(["Old Town, District"]);
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(screen.getByRole("listitem", { name: "Old Town" })).toBeTruthy();
    expect(screen.queryByRole("listitem", { name: "Opera House" })).toBeNull();
    expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe("14 November 2025");
  });

  it("says so where nothing on the map has a past", async () => {
    await open({}, { ...past, earliest: null });
    expect(await screen.findByText(/there is no past to look back through yet/)).toBeTruthy();
    expect(screen.queryByRole("slider")).toBeNull();
  });
});
