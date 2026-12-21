import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { backstoryOptional, closeContextsAfterEach, expectTabOpen, isNarrow, isPhone, makeCustodian, openSections, person, run, shots, shutSections, troupeTab } from "./support";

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

/** The player's troupe tabs in sight: the row holding The setting on a wide screen, the section picker's sheet on a phone. */
async function playerTabs(p: Page) {
  if (isPhone(p)) return openSections(p);
  const main = p.locator("main");
  return main.getByRole("navigation").filter({ has: p.getByRole("link", { name: "The setting", exact: true }) });
}

/** An active character of `owner`'s, at home in the troupe with two dots of Haven, as the lead approved it. */
async function homeCharacter(owner: Page, lead: Page, troupeId: string, name: string): Promise<string> {
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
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
  const mira = await homeCharacter(player.page, l, troupeId, "Mira Vane");
  const rook = await homeCharacter(rival.page, l, troupeId, "Rook Hale");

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
  await expect(tabs.getByRole("link", { name: "The setting" }).last()).toBeVisible();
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
