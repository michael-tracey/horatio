import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { CycleTerritoriesOut, MapAreaOut, MapOut, TerritoryUseOut } from "../../api/types";
import { feedingMarks, fedText, notDrawn, patrolText, plate, poacherText } from "./feedingMarks";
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

const asked: string[] = [];
beforeEach(() => {
  asked.length = 0;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const area = (over: Partial<MapAreaOut>): MapAreaOut => ({
  id: "a1",
  kind: "territory",
  name: "Docks",
  points: [
    [0.1, 0.1],
    [0.3, 0.1],
    [0.3, 0.3],
    [0.1, 0.3],
  ],
  claimant: null,
  public: true,
  starts_on: null,
  ends_on: null,
  current: false,
  territory_id: "ft1",
  territory_archived: false,
  editors: [],
  notes: "",
  when: "now",
  faded: 0,
  ...over,
});

const use = (over: Partial<TerritoryUseOut>): TerritoryUseOut => ({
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
  fed: [],
  room: 2,
  crowded: false,
  patrols: [],
  ...over,
});
const fed = (name: string, over = {}) => ({ character_id: name, character_name: name, poaching: false, caught_by: [], answered: false, ...over });

const docks = use({
  fed: [fed("Agnes"), fed("Bram", { poaching: true, caught_by: ["Agnes"], answered: true }), fed("Cara", { poaching: true })],
  crowded: true,
  patrols: [{ character_id: "Agnes", character_name: "Agnes", actions: 2 }],
});
const mill = use({ id: "ft2", name: "Old Mill", room: 10, vessels: 10, fed: [fed("Dora")] });

const city: MapOut = {
  id: "m1",
  troupe_id: "t1",
  name: "The city",
  kind: "image",
  main: true,
  position: 0,
  image: { url: "/api/maps/m1/images/i1", width: 2000, height: 1000 },
  view: null,
  bounds: null,
  tile_area: null,
  claims_shown: true,
  looks_back: true,
  can_edit: true,
  editing: [],
  placeable: [],
  stories: [],
  areas: [area({})],
  pins: [],
};
const cycle = (id: string, name: string, status: string) => ({ id, name, status, closes_at: "", grace_ends_at: "", participants: 0, submitted: 0, responses: 0, written: 0 });
const harvest: CycleTerritoriesOut = { cycle_id: "c1", cycle_name: "Harvest Moon", rack: false, territories: [docks, mill] };
const answers: Record<string, unknown> = {
  "/api/troupes/{troupe_id}/maps": [city],
  "/api/maps/{map_id}": city,
  "/api/maps/{map_id}/as/{user_id}": city,
  "/api/troupes/{troupe_id}/maps/members": [],
  "/api/troupes/{troupe_id}/cycles": [cycle("c2", "Next Moon", "draft"), cycle("c1", "Harvest Moon", "closed")],
  "/api/cycles/{cycle_id}/feeding/territories": harvest,
  "/api/maps/{map_id}/past": { earliest: "2026-01-05", today: "2026-12-24", areas: [{ since: null, until: null, fades_from: null, area: area({}) }], pins: [], stories: [] },
};

function show(at: string, { running = true, territories = true, over = {} }: { running?: boolean; territories?: boolean; over?: Record<string, unknown> } = {}) {
  const all = { ...answers, ...over };
  vi.spyOn(api, "GET").mockImplementation((async (path: string) => {
    asked.push(path);
    if (!(path in all)) return { error: { detail: "No such thing." }, response: new Response(null, { status: 404 }) };
    return { data: all[path], response: new Response(null, { status: 200 }) };
  }) as never);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/troupes/t1/map" element={<MapPage troupeId="t1" running={running} territories={territories} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const FED = "Docks, Feeding territory, 3 fed here, against 2 vessels, overcrowded, poached, patrolled";
const FEEDING = "/api/cycles/{cycle_id}/feeding/territories";

describe("a cycle's feeding on the map (#1626)", () => {
  it("says what came of a territory in words", () => {
    expect(fedText(docks)).toBe("3 fed here, against 2 vessels");
    expect(fedText(use({ room: 1 }))).toBe("No one fed here, against 1 vessel");
    expect(patrolText(docks)).toBe("Patrolled by Agnes (2 actions)");
    expect(patrolText(mill)).toBe("");
    const poacher = (over: object) => fed("Bram", { poaching: true, ...over });
    expect(poacherText(poacher({ caught_by: ["Agnes", "Edda"], answered: true }), true)).toBe("poaching, caught by Agnes and Edda");
    expect(poacherText(poacher({ answered: true }), true)).toBe("poaching, not caught");
    expect(poacherText(poacher({}), true)).toBe("poaching, not answered yet");
    expect(poacherText(poacher({}), false)).toBe("poaching, not caught: no one patrolled");
  });

  it("marks each territory drawn, in the middle of its shape, and lists the rest", () => {
    const areas = [area({}), area({ id: "d1", kind: "district", territory_id: null }), area({ id: "a3", territory_id: "gone" })];
    const [mark, ...more] = feedingMarks(areas, harvest.territories);
    expect(more).toEqual([]);
    expect(mark).toMatchObject({ id: "a1", count: "3/2", signs: ["crowded", "poached", "patrolled"] });
    expect([mark!.x, mark!.y].map((n) => n.toFixed(2))).toEqual(["0.20", "0.20"]);
    expect(plate(mark!).signs).toHaveLength(3);
    expect(plate(mark!).signs.at(-1)! + 16).toBeLessThan(plate(mark!).width);
    expect(notDrawn(areas, harvest.territories).map((t) => t.name)).toEqual(["Old Mill"]);
  });

  it("is off until staff choose a cycle that has opened, and then on the territory, its card, the List and beside the map", async () => {
    show("/troupes/t1/map");
    const map = await screen.findByRole("group", { name: "Map: The city" });
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    const choice = await screen.findByRole("combobox", { name: "Feeding in a cycle" });
    expect(within(choice).getAllByRole("option").map((o) => o.textContent)).toEqual(["Off", "Harvest Moon"]);
    expect(asked).not.toContain(FEEDING);
    expect(map.querySelector("[data-feeding]")).toBeNull();
    fireEvent.change(choice, { target: { value: "c1" } });

    const docksOn = await within(map).findByRole("button", { name: FED });
    const plateOn = map.querySelector("[data-feeding=a1]")!;
    expect(plateOn.textContent).toBe("3/2");
    expect([...plateOn.querySelectorAll("[data-sign]")].map((s) => s.getAttribute("data-sign"))).toEqual(["crowded", "poached", "patrolled"]);
    // A tap on the plate is one on the territory.
    fireEvent.click(plateOn);
    expect(docksOn.getAttribute("aria-pressed")).toBe("true");
    const card = screen.getByRole("region", { name: "Docks" });
    expect(within(card).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Agnes", "Bram, poaching, caught by Agnes", "Cara, poaching, not answered yet"]);
    expect(within(card).getByText("Patrolled by Agnes (2 actions)")).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Open the Feeding tab" }).getAttribute("href")).toBe("/troupes/t1/downtimes/c1/feeding");
    const beside = screen.getByRole("region", { name: "Feeding territories not on this map" });
    expect(within(beside).getByRole("listitem", { name: "Old Mill" }).textContent).toContain("1 fed here, against 10 vessels");

    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(within(screen.getByRole("listitem", { name: "Docks" })).getByText("3 fed here, against 2 vessels")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide feeding" }));
    expect(screen.queryByText(/fed here/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Feeding in a cycle" })).toBeNull();
  });

  it("leaves a day gone by and an edited map without it, and brings it back after", async () => {
    show("/troupes/t1/map?feeding=c1");
    const map = await screen.findByRole("group", { name: "Map: The city" });
    await within(map).findByRole("button", { name: FED });
    fireEvent.click(screen.getByRole("button", { name: "Through time" }));
    fireEvent.click(await screen.findByRole("button", { name: "A month earlier" }));
    expect(within(map).getByRole("button", { name: "Docks, Feeding territory" })).toBeTruthy();
    expect(map.querySelector("[data-feeding]")).toBeNull();
    expect(screen.getByText("A cycle's feeding is shown on today's map only: it comes back with today.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Feeding territories not on this map" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to today" }));
    expect(within(map).getByRole("button", { name: FED })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit the map" }));
    expect(map.querySelector("[data-feeding]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(within(map).getByRole("button", { name: FED })).toBeTruthy();
  });

  it("asks for nothing, and offers nothing, to a player, in the view as one, or where no territories are played", async () => {
    const without = async (at: string, options: Parameters<typeof show>[1]) => {
      show(at, options);
      const map = await screen.findByRole("group", { name: "Map: The city" });
      fireEvent.click(screen.getByRole("button", { name: "Layers" }));
      expect(screen.queryByRole("combobox", { name: "Feeding in a cycle" })).toBeNull();
      expect(map.querySelector("[data-feeding]")).toBeNull();
      expect(asked).not.toContain(FEEDING);
      expect(asked).not.toContain("/api/troupes/{troupe_id}/cycles");
      cleanup();
    };
    await without("/troupes/t1/map?feeding=c1", { running: false, over: { "/api/maps/{map_id}": { ...city, can_edit: false } } });
    await without("/troupes/t1/map?feeding=c1&as=u1", {});
    await without("/troupes/t1/map?feeding=c1", { territories: false });
  });

  it("says a cycle asked for isn't the troupe's, or hasn't opened, and asks for none of it", async () => {
    show("/troupes/t1/map?feeding=c2");
    expect(await screen.findByText(/^That downtime cycle isn't one of this troupe's/)).toBeTruthy();
    expect(asked).not.toContain(FEEDING);
    fireEvent.click(screen.getByRole("button", { name: "Hide feeding" }));
    expect(screen.queryByText(/^That downtime cycle/)).toBeNull();
  });
});
