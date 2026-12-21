import { readFileSync } from "node:fs";
import { expect, test, type Locator } from "@playwright/test";
import { backstoryOptional, closeContextsAfterEach, isNarrow, isPhone, makeCustodian, person, run, setupSection, shots } from "./support";

/** The domain's maps (#1518): the map screen, phone first (#1521). */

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

  // Staff reach the map from Locations until it has a place in the navigation (#1524).
  await l.goto(`/troupes/${troupeId}/locations`);
  await l.getByRole("main").getByRole("link", { name: "Map", exact: true }).click();
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupeId}/map$`));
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
  // Dragging the chosen pin moves it, not the map.
  const handle = drawn.getByRole("button", { name: "Move Harbour Warehouse" });
  await handle.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const from = (await handle.boundingBox())!;
  await l.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await l.mouse.down();
  await l.mouse.move(from.x + from.width / 2 - 40, from.y + from.height / 2 - 30, { steps: 5 });
  await l.mouse.up();
  await expect(l.getByText("Moved Harbour Warehouse.")).toBeVisible();
  const to = (await handle.boundingBox())!;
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
