import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { backstoryOptional, closeContextsAfterEach, expectTabOpen, isNarrow, isPhone, makeCustodian, openSections, person, run, setupSection, shots, shutSections, troupeTab } from "./support";

/** The domain's maps (#1518): the map screen, phone first (#1521), and the way to it (#1524). */

closeContextsAfterEach();

test("maps: a picture map shows its district and pins, taps open a card, the layers switch, and the List says the same", async ({ browser }) => {
  const custodian = await person(browser, "mapscreen-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mapscreen-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Domain of Maps ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  await backstoryOptional(custodian.page, troupeId);

  // The staff tools are #1522's: the lead makes the map through the API, with its picture,
  // a district, an Elysium's pin and a labelled point.
  const l = lead.page;
  const map = await l.request.post(`/api/troupes/${troupeId}/maps`, { headers, data: { name: "The city", kind: "image" } });
  expect(map.status(), await map.text()).toBe(201);
  const mapId = (await map.json()).id;
  const picture = await l.request.post(`/api/maps/${mapId}/image`, {
    headers,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  const district = await l.request.post(`/api/maps/${mapId}/areas`, {
    headers,
    data: { kind: "district", name: "Old Town", points: [[0.1, 0.55], [0.45, 0.55], [0.45, 0.9], [0.1, 0.9]] },
  });
  expect(district.status(), await district.text()).toBe(201);
  const opera = await l.request.post(`/api/troupes/${troupeId}/locations`, { headers, data: { name: "Opera House", elysium_since: 1998 } });
  expect(opera.status(), await opera.text()).toBe(201);
  const operaId = (await opera.json()).id;
  const pinned = await l.request.post(`/api/maps/${mapId}/pins`, { headers, data: { x: 0.7, y: 0.7, location_id: operaId } });
  expect(pinned.status(), await pinned.text()).toBe(201);
  const label = await l.request.post(`/api/maps/${mapId}/pins`, { headers, data: { x: 0.3, y: 0.25, label: "Lighthouse", public: true } });
  expect(label.status(), await label.text()).toBe(201);

  // A phone the size of most: 390 × 844.
  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });

  // Staff reach the map from the City heading (#1524): in the sidebar on a wide screen, in the
  // troupe menu on a phone, with Locations beside it.
  await l.goto(`/troupes/${troupeId}`);
  let city = l.getByRole("navigation", { name: "Troupe", exact: true }).getByRole("list", { name: "City", exact: true });
  if (isPhone(l)) {
    await l.getByRole("button", { name: "Open the troupe menu" }).click();
    city = l.getByRole("dialog", { name: "Troupe menu" }).getByRole("list", { name: "City", exact: true });
  }
  await expect(city.getByRole("link")).toHaveText(["Map", "Locations"]);
  await city.getByRole("link", { name: "Map", exact: true }).click();
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupeId}/map$`));
  await expectTabOpen(l, "City", "Map");
  const drawn = l.getByRole("group", { name: "Map: The city" });
  await expect(drawn).toBeVisible();
  await expect(drawn.getByRole("button", { name: "Old Town, District" })).toBeVisible();
  await expect(drawn.getByRole("button", { name: "Lighthouse, Labelled point" })).toBeVisible();
  await l.screenshot(shots("map-picture"));

  // Tapping the Elysium's pin opens its card, with the location's record for staff.
  const pin = drawn.getByRole("button", { name: "Opera House, Elysium" });
  if (isPhone(l)) await pin.tap();
  else await pin.click();
  const card = l.getByRole("region", { name: "Opera House" });
  await expect(card.getByText("Elysium", { exact: true })).toBeVisible();
  await expect(card.getByRole("link", { name: "Open the location" })).toHaveAttribute("href", `/troupes/${troupeId}/locations/${operaId}`);
  // Every control on the map is at least 44 px.
  for (const control of [card.getByRole("button", { name: "Close" }), l.getByRole("button", { name: "Zoom in" }), l.getByRole("radio", { name: "List" })]) {
    const box = await control.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
  await l.screenshot(shots("map-card"));
  await card.getByRole("button", { name: "Close" }).click();
  await expect(card).toBeHidden();

  // The layers: in a sheet from below on a phone, in a panel beside the map on a wide screen.
  let layers = l.getByRole("group", { name: "Layers" });
  if (isNarrow(l)) {
    await l.getByRole("button", { name: "Layers" }).click();
    layers = l.getByRole("dialog", { name: "Layers" }).getByRole("group", { name: "Layers" });
  }
  await expect(layers.getByRole("switch")).toHaveCount(3);
  await layers.getByRole("switch", { name: "Districts" }).click();
  await expect(layers.getByRole("switch", { name: "Districts" })).toHaveAttribute("aria-checked", "false");
  if (isNarrow(l)) {
    await l.screenshot(shots("map-layers-sheet"));
    await l.getByRole("dialog", { name: "Layers" }).getByRole("button", { name: "Close" }).click();
  }
  await expect(drawn.getByRole("button", { name: "Old Town, District" })).toHaveCount(0);
  await expect(drawn.getByRole("button", { name: "Opera House, Elysium" })).toBeVisible();

  // The List follows the switches: by layer, each place with what it is.
  await l.getByRole("radio", { name: "List" }).click();
  await expect(l).toHaveURL(/view=list/);
  await expect(l.getByRole("heading", { name: "Districts" })).toHaveCount(0);
  await expect(l.getByRole("heading", { name: "Elysiums and the venue" })).toBeVisible();
  await expect(l.getByRole("heading", { name: "Labelled points" })).toBeVisible();
  const lighthouse = l.getByRole("listitem", { name: "Lighthouse" });
  await expect(lighthouse.getByText("Labelled point")).toBeVisible();
  await l.screenshot(shots("map-list"));
  if (isNarrow(l)) await l.getByRole("button", { name: "Layers" }).click();
  await l.getByRole("switch", { name: "Districts" }).click();
  if (isNarrow(l)) await l.getByRole("dialog", { name: "Layers" }).getByRole("button", { name: "Close" }).click();
  await expect(l.getByRole("heading", { name: "Districts" })).toBeVisible();
  await expect(l.getByRole("listitem", { name: "Old Town" }).getByText("District", { exact: true })).toBeVisible();

  // Show on the map goes back to the map with the place's card open.
  await l.getByRole("button", { name: "Show Opera House on the map" }).click();
  await expect(drawn).toBeVisible();
  await expect(l.getByRole("region", { name: "Opera House" })).toBeVisible();

  // A second map, a real-world one: with world maps off here, as in every test, it can't be
  // drawn, and says so; its places are still in the List.
  const world = await l.request.post(`/api/troupes/${troupeId}/maps`, { headers, data: { name: "Toronto", kind: "world", view: { lat: 43.65, lon: -79.38, zoom: 13 } } });
  expect(world.status(), await world.text()).toBe(201);
  const worldId = (await world.json()).id;
  const harbour = await l.request.post(`/api/maps/${worldId}/areas`, {
    headers,
    data: { kind: "district", name: "Harbourfront", points: [[-79.39, 43.64], [-79.37, 43.64], [-79.37, 43.645]] },
  });
  expect(harbour.status(), await harbour.text()).toBe(201);
  await l.reload();
  const choice = l.getByRole("combobox", { name: "Map" });
  await expect(choice).toHaveValue(mapId);
  await choice.selectOption({ label: "Toronto" });
  await expect(l.getByText("Real-world maps aren't switched on on this server, so this map can't be drawn. Its places are in the List.")).toBeVisible();
  await l.getByRole("radio", { name: "List" }).click();
  await expect(l.getByRole("listitem", { name: "Harbourfront" })).toBeVisible();
});

test("maps: a storyteller builds a map from nothing, drawing a claim, ending it and pinning a location, and a player gets none of the tools (#1522)", async ({ browser }) => {
  const custodian = await person(browser, "mapbuild-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mapbuild-lead");
  const player = await person(browser, "mapbuild-play");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Domain Builders ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  await backstoryOptional(custodian.page, troupeId);
  // A location to pin, and a player in the troupe: an NPC given to them.
  const l = lead.page;
  const warehouse = await l.request.post(`/api/troupes/${troupeId}/locations`, { headers, data: { name: "Harbour Warehouse" } });
  expect(warehouse.status(), await warehouse.text()).toBe(201);
  const npc = await l.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Tobias Quillfeather", wizard: false } });
  expect(npc.status(), await npc.text()).toBe(201);
  const given = await l.request.post(`/api/characters/${(await npc.json()).id}/give-to-player`, { headers, data: { handle: player.handle, carried_xp: 0, carried_reason: "" } });
  expect(given.status(), await given.text()).toBe(204);

  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());

  // Setup › The world: a picture map, with its picture.
  const world = await setupSection(l, troupeId, "world");
  const card = world.getByRole("region", { name: "Maps" });
  await expect(card.getByText("No maps yet.")).toBeVisible();
  await card.getByLabel("Name").fill("The Old City");
  await card.getByLabel("Picture").setInputFiles("e2e/portrait.jpg");
  await tap(card.getByRole("button", { name: "Add the map" }));
  await expect(l.getByText("Added the map The Old City.")).toBeVisible();
  const row = card.getByRole("listitem", { name: "The Old City" });
  await expect(row.getByText("Main map")).toBeVisible();
  await expect(row.getByRole("img", { name: "The picture of The Old City" })).toBeVisible();
  await l.screenshot(shots("map-setup"));
  await tap(row.getByRole("link", { name: "Open the map" }));

  // Editing is a mode of its own, so a drag pans and taps draw only once asked.
  const drawn = l.getByRole("group", { name: "Map: The Old City" });
  await expect(drawn).toBeVisible();
  await tap(l.getByRole("button", { name: "Edit the map" }));
  const tools = l.getByRole("toolbar", { name: "Map tools" });
  await tap(tools.getByRole("button", { name: "Draw an area" }));
  // A tap at a place on the picture, with the map in the middle of the screen, clear of the
  // bars at the top and foot of a phone's; measured each time, as the page may have scrolled.
  const at = async (x: number, y: number) => {
    await drawn.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const picture = (await drawn.locator("image").first().boundingBox())!;
    const point = { x: picture.x + x * picture.width, y: picture.y + y * picture.height };
    if (isPhone(l)) await l.touchscreen.tap(point.x, point.y);
    else await l.mouse.click(point.x, point.y);
  };
  await at(0.3, 0.3);
  await at(0.7, 0.3);
  await at(0.7, 0.6);
  await at(0.3, 0.6);
  await expect(tools.getByText("4 points. Tap the first point to finish, or tap on for more.")).toBeVisible();
  const finish = drawn.getByRole("button", { name: "Finish the shape at its first point" });
  for (const control of [finish, tools.getByRole("button", { name: "Take back a point" }), tools.getByRole("button", { name: "Done" })]) {
    const box = await control.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
  await l.screenshot(shots("map-drawing"));
  await tap(finish);

  // It's a domain claim, named in words.
  const form = l.getByRole("form", { name: "The new area" });
  await tap(form.getByRole("radio", { name: "Claim" }));
  await form.getByLabel("Name", { exact: true }).fill("Barony of the Wharf");
  await form.getByLabel("Claimed by").selectOption("named");
  await form.getByLabel("Who").fill("The Wharf Rats");
  await l.screenshot(shots("map-new-claim"));
  await tap(form.getByRole("button", { name: "Save the domain claim" }));
  await expect(l.getByText("Drew Barony of the Wharf.")).toBeVisible();
  const claim = drawn.getByRole("button", { name: "Barony of the Wharf, Domain claimed by The Wharf Rats" });
  await expect(claim).toBeVisible();

  // Ending it keeps it as history: off the map until past claims are shown.
  const panel = l.getByRole("region", { name: "Barony of the Wharf" });
  await tap(panel.getByRole("button", { name: "End the claim" }));
  await expect(l.getByText("Ended the claim on Barony of the Wharf. It's kept as the domain's history.")).toBeVisible();
  await expect(claim).toHaveCount(0);
  // The switch is with the layers: beside the map on a wide screen, in their sheet on a phone.
  let layers = l.getByRole("main");
  if (isNarrow(l)) {
    await tap(l.getByRole("button", { name: "Layers" }));
    layers = l.getByRole("dialog", { name: "Layers" });
  }
  await layers.getByRole("switch", { name: "Show past claims" }).click();
  if (isNarrow(l)) await tap(l.getByRole("dialog", { name: "Layers" }).getByRole("button", { name: "Close" }));
  await expect(drawn.getByRole("button", { name: "Barony of the Wharf, Domain claimed by The Wharf Rats, not current" })).toBeVisible();

  // A pin for the warehouse, found among the troupe's locations.
  await tap(tools.getByRole("button", { name: "Add a pin" }));
  await expect(tools.getByText("Tap the map where the pin goes.")).toBeVisible();
  await at(0.75, 0.7);
  const newPin = l.getByRole("region", { name: "The new pin" });
  await tap(newPin.getByRole("button", { name: /Harbour Warehouse/ }));
  await expect(l.getByText("Placed Harbour Warehouse's pin.")).toBeVisible();
  await expect(drawn.getByRole("button", { name: "Harbour Warehouse, Location" })).toBeVisible();
  await expect(l.getByRole("region", { name: "Harbour Warehouse" }).getByText("Drag the pin on the map to move it.")).toBeVisible();
  await l.screenshot(shots("map-pinned"));
  // Dragging the pin moves it, not the map, as players drag theirs (#1523).
  const handle = drawn.getByRole("button", { name: "Harbour Warehouse, Location" });
  await handle.evaluate((el) => el.scrollIntoView({ block: "center" }));
  // Its 44 px target, not the whole pin with its name beside it.
  const target = handle.locator("circle").first();
  const from = (await target.boundingBox())!;
  await l.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await l.mouse.down();
  await l.mouse.move(from.x + from.width / 2 - 40, from.y + from.height / 2 - 30, { steps: 5 });
  await l.mouse.up();
  await expect(l.getByText("Moved Harbour Warehouse.")).toBeVisible();
  const to = (await target.boundingBox())!;
  expect(to.x).toBeLessThan(from.x - 20);
  await tap(tools.getByRole("button", { name: "Done" }));
  await expect(tools).toBeHidden();

  // A player sees the map, with none of the tools, nor the ended claim or the staff's location.
  const p = player.page;
  if (isPhone(p)) await p.setViewportSize({ width: 390, height: 844 });
  await p.goto(`/troupes/${troupeId}/map`);
  const theirs = p.getByRole("group", { name: "Map: The Old City" });
  await expect(theirs).toBeVisible();
  await expect(p.getByRole("button", { name: "Edit the map" })).toHaveCount(0);
  await expect(p.getByRole("toolbar", { name: "Map tools" })).toHaveCount(0);
  await expect(theirs.getByRole("button")).toHaveCount(0);
  await expect(p.getByRole("switch", { name: "Show past claims" })).toHaveCount(0);
});

/** The player's troupe tabs in sight: the row holding The setting on a wide screen, the section picker's sheet on a phone. */
async function playerTabs(p: Page) {
  if (isPhone(p)) return openSections(p);
  const main = p.locator("main");
  return main.getByRole("navigation").filter({ has: p.getByRole("link", { name: "The setting", exact: true }) });
}

const HEADERS = { "X-Horatio": "1" };

/** A request that must succeed, with its answer. */
async function send(page: Page, method: "GET" | "POST" | "PUT" | "PATCH", url: string, data?: object) {
  const response = await page.request.fetch(url, { method, headers: HEADERS, data: method === "GET" ? undefined : (data ?? {}) });
  expect(response.status(), await response.text()).toBeLessThan(300);
  return response.json();
}

/** A vampire with two dots of Haven, made by `owner` and accepted at home in the troupe by its lead. */
async function havenVampire(owner: Page, lead: Page, troupeId: string, name: string): Promise<string> {
  const { id } = await send(owner, "POST", "/api/characters", { splat: "vampire", name });
  await send(owner, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
  const picks: Record<string, [string, number][]> = {
    attributes: [["Physical", 3], ["Social", 7], ["Mental", 5]],
    focus_physicals: [["Dexterity", 1]],
    focus_mentals: [["Intelligence", 1]],
    focus_socials: [["Manipulation", 1]],
    skills: [["Leadership", 4], ["Subterfuge", 3], ["Academics", 3], ["Awareness", 2], ["Empathy", 2], ["Investigation", 2], ["Dodge", 1], ["Drive", 1], ["Medicine", 1], ["Security", 1]],
    backgrounds: [["Resources", 3], ["Haven", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  };
  for (const [category, list] of Object.entries(picks))
    await send(owner, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
  await send(owner, "POST", `/api/characters/${id}/creation/complete`);
  const asked = await send(owner, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupeId });
  await send(lead, "POST", `/api/approvals/${asked.id}/approve`);
  return id;
}

test("maps: a player's Map tab comes once the troupe has a map, beside The setting, and shows its public places and their own Haven alone (#1524)", async ({ browser }) => {
  const custodian = await person(browser, "citymap-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "citymap-lead");
  const player = await person(browser, "citymap-player");
  const rival = await person(browser, "citymap-rival");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Domain of Havens ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  await backstoryOptional(custodian.page, troupeId);
  const l = lead.page;
  const mira = await havenVampire(player.page, l, troupeId, "Mira Vane");
  const rook = await havenVampire(rival.page, l, troupeId, "Rook Hale");

  // No map yet: the player's tabs are as they were, with no Map among them.
  const p = player.page;
  await p.goto(`/troupes/${troupeId}`);
  let tabs = await playerTabs(p);
  await expect(tabs.getByRole("link", { name: "The setting" }).last()).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Map", exact: true })).toHaveCount(0);
  await shutSections(p);

  // The lead draws the city through the API (the staff tools are #1522's): a district, a public
  // claim and a secret one, each character's Haven, a location of staff's, and a point for staff.
  const map = await l.request.post(`/api/troupes/${troupeId}/maps`, { headers, data: { name: "The domain", kind: "image" } });
  expect(map.status(), await map.text()).toBe(201);
  const mapId = (await map.json()).id;
  const picture = await l.request.post(`/api/maps/${mapId}/image`, {
    headers,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  const areas = [
    { kind: "district", name: "Old Quarter", points: [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]] },
    { kind: "claim", name: "Harbour Barony", claimant: "named", claimant_name: "Baron Ash", points: [[0.5, 0.1], [0.9, 0.1], [0.9, 0.4]] },
    { kind: "claim", name: "Sabbat Ground", claimant: "sect", claimant_name: "Sabbat", public: false, points: [[0.5, 0.5], [0.9, 0.5], [0.9, 0.9]] },
  ];
  for (const area of areas) {
    const drawn = await l.request.post(`/api/maps/${mapId}/areas`, { headers, data: area });
    expect(drawn.status(), await drawn.text()).toBe(201);
  }
  const places = [
    { name: "Mira's Loft", kind: "haven", rating: 2, haven_of_id: mira, x: 0.2, y: 0.6 },
    { name: "Rook's Cellar", kind: "haven", rating: 2, haven_of_id: rook, x: 0.3, y: 0.7 },
    { name: "The Warehouse", rating: 2, x: 0.6, y: 0.8 },
  ];
  for (const { x, y, ...place } of places) {
    const location = await l.request.post(`/api/troupes/${troupeId}/locations`, { headers, data: place });
    expect(location.status(), await location.text()).toBe(201);
    const pinned = await l.request.post(`/api/maps/${mapId}/pins`, { headers, data: { x, y, location_id: (await location.json()).id } });
    expect(pinned.status(), await pinned.text()).toBe(201);
  }
  const point = await l.request.post(`/api/maps/${mapId}/pins`, { headers, data: { x: 0.8, y: 0.2, label: "Stash" } });
  expect(point.status(), await point.text()).toBe(201);

  // Now the player has Map, beside The setting.
  await p.reload();
  tabs = await playerTabs(p);
  // Once the troupe's maps have loaded.
  await expect(tabs.getByRole("link", { name: "Map", exact: true }).last()).toBeVisible();
  const names = (await tabs.getByRole("link").allTextContents()).map((name) => name.trim());
  expect(names[names.lastIndexOf("The setting") + 1]).toBe("Map");
  await shutSections(p);
  await troupeTab(p, "Map");
  await expect(p).toHaveURL(new RegExp(`/troupes/${troupeId}/map$`));
  await expectTabOpen(p, "Troupe", "Map");

  // The district and the public claim, and Mira's Haven, marked as theirs; nothing of staff's, nor Rook's Haven.
  const drawn = p.getByRole("group", { name: "Map: The domain" });
  await expect(drawn.getByRole("button", { name: "Old Quarter, District" })).toBeVisible();
  await expect(drawn.getByRole("button", { name: "Harbour Barony, Domain claimed by Baron Ash" })).toBeVisible();
  await expect(drawn.getByRole("button", { name: "Mira's Loft, Your character's Haven" })).toBeVisible();
  for (const hidden of ["Sabbat Ground", "Rook's Cellar", "The Warehouse", "Stash"]) await expect(drawn.getByRole("button", { name: new RegExp(`^${hidden},`) })).toHaveCount(0);
  await p.screenshot(shots("map-player"));

  // The lead, on the same map, sees all of it.
  await l.goto(`/troupes/${troupeId}/map`);
  const all = l.getByRole("group", { name: "Map: The domain" });
  for (const shown of ["Sabbat Ground", "Rook's Cellar", "The Warehouse", "Stash"]) await expect(all.getByRole("button", { name: new RegExp(`^${shown},`) })).toBeVisible();
});

type Pin = { name: string; x: number; y: number; auto: boolean; placed_from: string; locked: boolean };
const pinOf = async (page: Page, mapId: string, name: string): Promise<Pin | undefined> =>
  ((await send(page, "GET", `/api/maps/${mapId}`)) as { pins: Pin[] }).pins.find((p) => p.name === name);

test("maps: a player places their Haven's pin by hand on a picture map and moves it, until staff lock it where it is", async ({ browser }) => {
  const custodian = await person(browser, "mappin-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mappin-lead");
  const owner = await person(browser, "mappin-owner");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Pinned Court ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const map = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Pin city", kind: "image" });
  const picture = await l.request.post(`/api/maps/${map.id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  const odile = await havenVampire(owner.page, l, troupe.id, "Odile Marsh");
  await send(owner.page, "POST", `/api/characters/${odile}/haven`, { name: "The Belfry", address: "2 Steeple Row" });

  const o = owner.page;
  if (isPhone(o)) await o.setViewportSize({ width: 390, height: 844 });
  const tap = async (x: number, y: number) => {
    if (isPhone(o)) await o.touchscreen.tap(x, y);
    else await o.mouse.click(x, y);
  };
  // On a picture there are no streets to find an address on: the player places their Haven by hand.
  await o.goto(`/troupes/${troupe.id}/map`);
  const drawn = o.getByRole("group", { name: "Map: Pin city" });
  await expect(drawn).toBeVisible();
  await o.getByRole("button", { name: "Place The Belfry" }).click();
  await expect(o.getByRole("status").filter({ hasText: "Tap the map where The Belfry is." })).toBeVisible();
  const box = (await drawn.boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await tap(middle.x, middle.y);
  const pin = drawn.getByRole("button", { name: "The Belfry, Your character's Haven" });
  await expect(pin).toBeVisible();
  const placed = (await pinOf(o, map.id, "The Belfry"))!;
  expect(placed.x).toBeCloseTo(0.5, 1);
  expect([placed.auto, placed.placed_from]).toEqual([false, "2 Steeple Row"]);
  await o.screenshot(shots("map-pin-placed"));

  // They move it: dragged with a mouse, or with Move and a tap on a phone.
  if (isPhone(o)) {
    await pin.tap();
    await o.getByRole("region", { name: "The Belfry" }).getByRole("button", { name: "Move" }).tap();
    await expect(o.getByRole("status").filter({ hasText: "Tap the map where you'd move The Belfry to." })).toBeVisible();
    await tap(middle.x + 60, middle.y);
  } else {
    // Where the pin is now: the bar over the map has gone, and the map moved up.
    const at = (await pin.boundingBox())!;
    const from = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
    await o.mouse.move(from.x, from.y);
    await o.mouse.down();
    await o.mouse.move(from.x + 30, from.y, { steps: 3 });
    await o.mouse.move(from.x + 60, from.y, { steps: 3 });
    await o.mouse.up();
  }
  await expect.poll(async () => (await pinOf(o, map.id, "The Belfry"))!.x).toBeGreaterThan(placed.x + 0.01);

  // The lead locks it where it is: its player can't move it any more.
  await l.goto(`/troupes/${troupe.id}/map`);
  const staffPin = l.getByRole("group", { name: "Map: Pin city" }).getByRole("button", { name: "The Belfry, Haven" });
  if (isPhone(l)) await staffPin.tap();
  else await staffPin.click();
  const staffCard = l.getByRole("region", { name: "The Belfry" });
  await staffCard.getByRole("button", { name: "Lock where it is" }).click();
  await expect(staffCard.getByRole("button", { name: "Unlock" })).toBeVisible();
  await o.reload();
  if (isPhone(o)) await pin.tap();
  else await pin.click();
  const card = o.getByRole("region", { name: "The Belfry" });
  await expect(card.getByText("Staff have locked it where it is.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Move" })).toHaveCount(0);
  expect((await pinOf(o, map.id, "The Belfry"))!.locked).toBe(true);
});

test("maps: a Haven is placed from its address on a real-world map, follows it, and an address not found says so with Place it by hand", async ({ browser }) => {
  const custodian = await person(browser, "mapaddr-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mapaddr-lead");
  const owner = await person(browser, "mapaddr-owner");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Address Court ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  // A real-world map. Addresses are looked up in the e2e stack's made-up gazetteer
  // (HORATIO_FAKE_ADDRESSES), not Nominatim; its tiles are off, so it shows as a List.
  const world = await send(lead.page, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Pin Toronto", kind: "world", view: { lat: 43.65, lon: -79.38, zoom: 13 } });
  const petra = await havenVampire(owner.page, lead.page, troupe.id, "Petra Lune");

  // Petra's player names her Haven with its address; saving doesn't wait for the lookup.
  const o = owner.page;
  await o.goto(`/characters/${petra}`);
  const panel = o.getByRole("region", { name: "Your Haven" });
  await panel.getByRole("button", { name: "Name your Haven and choose its advantages" }).click();
  const dialog = o.getByRole("dialog", { name: "Your Haven" });
  await dialog.getByLabel("Name", { exact: true }).fill("The Larder");
  await dialog.getByLabel("Address", { exact: true }).fill("12 Test Street");
  await dialog.getByRole("button", { name: "Put it on the list" }).click();
  await expect(dialog).toBeHidden();
  await expect(panel).toContainText("The Larder · 12 Test Street");

  // Horatio places it from the address, in the background.
  await expect.poll(async () => (await pinOf(o, world.id, "The Larder"))?.placed_from, { timeout: 15_000 }).toBe("12 Test Street");
  const placed = (await pinOf(o, world.id, "The Larder"))!;
  expect(placed.auto).toBe(true);
  await o.goto(`/troupes/${troupe.id}/map?view=list`);
  await expect(o.getByRole("listitem", { name: "The Larder" }).getByText("Your character's Haven")).toBeVisible();

  // Moved by hand, it stays put when the address changes, and the panel offers to place it from the new one.
  const pinId = ((await send(o, "GET", `/api/maps/${world.id}`)) as { pins: { id: string; name: string }[] }).pins.find((p) => p.name === "The Larder")!.id;
  await send(o, "PATCH", `/api/maps/${world.id}/pins/${pinId}`, { x: -79.5, y: 43.7 });
  await o.goto(`/characters/${petra}`);
  await panel.getByRole("button", { name: "Edit your Haven" }).click();
  await dialog.getByLabel("Address", { exact: true }).fill("14 Test Street");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  const onMap = panel.getByRole("group", { name: "On the map" });
  await expect(onMap.getByText("Its pin on Pin Toronto was put there by hand, so it stayed where it was when the address changed.")).toBeVisible({ timeout: 15_000 });
  expect((await pinOf(o, world.id, "The Larder"))!.x).toBe(-79.5);
  await o.screenshot(shots("map-haven-new-address"));
  await onMap.getByRole("button", { name: "Place from the new address" }).click();
  await expect(onMap.getByRole("button", { name: "Place from the new address" })).toHaveCount(0);
  const again = (await pinOf(o, world.id, "The Larder"))!;
  expect([again.auto, again.placed_from]).toEqual([true, "14 Test Street"]);

  // An address the lookup can't find says so, with Place it by hand.
  await panel.getByRole("button", { name: "Edit your Haven" }).click();
  await dialog.getByLabel("Address", { exact: true }).fill("1 Nowhere Lane");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(onMap.getByText("OpenStreetMap doesn't know this address. Check it, or place it by hand.")).toBeVisible({ timeout: 15_000 });
  const havenId = (await send(o, "GET", `/api/characters/${petra}/haven`)).haven.id;
  await expect(onMap.getByRole("link", { name: "Place it by hand" })).toHaveAttribute("href", `/troupes/${troupe.id}/map?map=${world.id}&place=${havenId}`);
  await o.screenshot(shots("map-haven-not-found"));
});
