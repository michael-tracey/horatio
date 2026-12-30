import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { backstoryOptional, closeContextsAfterEach, expectTabOpen, isNarrow, isPhone, makeCustodian, openSections, person, run, setupSection, shots, shutSections, troupeTab } from "./support";

/** The domain's maps (#1518): the map screen, phone first (#1521), and the way to it (#1524). */

closeContextsAfterEach();

// Real-world maps are drawn with WebGL (MapLibre, #1534). CI's runners have no GPU, so Chromium
// draws them in software, with SwiftShader, which it no longer falls back to by itself. These
// tests ask for it, here as on CI, so a machine with a GPU draws them as CI's runners do.
test.use({ launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } });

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

  // The zoom buttons are icons, each saying what it does on hover (#1548). Zoomed out, the picture
  // goes past its whole, to half the size, with room around it; Show the whole map fits it again.
  const image = drawn.locator("image").first();
  const whole = (await image.boundingBox())!.width;
  const shrunk = async () => (await image.boundingBox())!.width / whole;
  const zoomOut = l.getByRole("button", { name: "Zoom out" });
  await expect(zoomOut).toHaveAttribute("title", "Zoom out");
  await expect(l.getByRole("button", { name: "Show the whole map" })).toHaveAttribute("title", "Show the whole map");
  await zoomOut.click();
  await zoomOut.click();
  await expect.poll(shrunk).toBeCloseTo(0.5, 2);
  await l.screenshot(shots("map-zoomed-out"));
  await l.getByRole("button", { name: "Show the whole map" }).click();
  await expect.poll(shrunk).toBeCloseTo(1, 2);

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

  // A second map, a real-world one, on a server with world maps switched off (the e2e stack has
  // them on, #1534, so this page is told they're off): it can't be drawn, and says so; its places
  // are still in the List.
  await l.route("**/api/world-maps", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), available: false } });
  });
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

test("maps: staff give a location a picture and a type, with Undo, seen on the map and its page, and a player sees the picture and description once staff let them, the pin clear of its card (#1608)", async ({ browser }) => {
  const custodian = await person(browser, "locpic-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "locpic-lead");
  const player = await person(browser, "locpic-play");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Pictured Places ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const npc = await send(l, "POST", `/api/troupes/${troupe.id}/npcs`, { name: "Ambrose Tull", wizard: false });
  const given = await l.request.post(`/api/characters/${npc.id}/give-to-player`, { headers: { "X-Horatio": "1" }, data: { handle: player.handle, carried_xp: 0, carried_reason: "" } });
  expect(given.status(), await given.text()).toBe(204);

  const { id } = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "The city", kind: "image" });
  const jpeg = { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") };
  const image = await l.request.post(`/api/maps/${id}/image`, { headers: { "X-Horatio": "1" }, multipart: { file: jpeg } });
  expect(image.status(), await image.text()).toBe(200);
  const about = "Gilt and **velvet**. The Harpies hold court in the third box, and no one sits in the fourth.";
  const opera = await send(l, "POST", `/api/troupes/${troupe.id}/locations`, { name: "Opera House", elysium_since: 1998, description: about });
  await send(l, "POST", `/api/maps/${id}/pins`, { x: 0.5, y: 0.5, location_id: opera.id });

  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(target.page()) ? target.tap() : target.click());

  // On the map, the lead says what kind of place it is, and gives it a picture.
  await l.goto(`/troupes/${troupe.id}/map`);
  const drawn = l.getByRole("group", { name: "Map: The city" });
  await expect(drawn).toBeVisible();
  await tap(l.getByRole("button", { name: "Edit the map" }));
  await tap(drawn.getByRole("button", { name: "Opera House, Elysium" }));
  const panel = l.getByRole("region", { name: "Opera House" });
  await panel.getByLabel("Type of pin").selectOption("Theatre");
  await expect(l.getByText("Opera House is shown as: theatre.")).toBeVisible();
  const typed = drawn.getByRole("button", { name: "Opera House, Elysium · Theatre" });
  await expect(typed.locator("path[data-type=theatre]")).toHaveCount(1);
  await tap(l.getByRole("button", { name: "Undo" }));
  await expect(typed).toHaveCount(0);
  await panel.getByLabel("Type of pin").selectOption("Theatre");
  await expect(typed).toBeVisible();
  await panel.getByLabel("Choose a picture for Opera House").setInputFiles("e2e/portrait.jpg");
  await expect(l.getByText("Added a picture to Opera House.")).toBeVisible();
  const shown = panel.getByRole("img", { name: "The picture of Opera House" });
  await expect(shown).toBeVisible();
  await tap(panel.getByRole("button", { name: "Remove the picture" }));
  await expect(shown).toHaveCount(0);
  await tap(l.getByRole("button", { name: "Undo" }));
  await expect(shown).toBeVisible();
  await l.screenshot(shots("map-location-panel"));
  await tap(l.getByRole("toolbar", { name: "Map tools" }).getByRole("button", { name: "Done" }));

  // The List and the layer show its type too.
  await tap(l.getByRole("radio", { name: "List" }));
  await expect(l.getByRole("listitem", { name: "Opera House" }).getByText("Elysium · Theatre")).toBeVisible();
  await l.screenshot(shots("map-location-list"));
  await tap(l.getByRole("radio", { name: "Map" }));

  // A player sees its type, and neither its picture nor its description: not on its card,
  // and not in what the server sends.
  const p = player.page;
  if (isPhone(p)) await p.setViewportSize({ width: 390, height: 844 });
  type Pin = { name: string; picture: string | null; description: string };
  const pinFor = async (who: Page) => ((await send(who, "GET", `/api/maps/${id}`)).pins as Pin[]).find((x) => x.name === "Opera House")!;
  const address = `${(await pinFor(l)).picture!}/600.webp`;
  expect(await pinFor(p)).toMatchObject({ picture: null, description: "" });
  expect((await p.request.get(address)).status()).toBe(404);
  await p.goto(`/troupes/${troupe.id}/map`);
  const theirs = p.getByRole("group", { name: "Map: The city" });
  const pin = theirs.getByRole("button", { name: "Opera House, Elysium · Theatre" });
  await tap(pin);
  const card = p.getByRole("region", { name: "Opera House" });
  await expect(card.getByText("Elysium · Theatre")).toBeVisible();
  await expect(card.getByRole("img")).toHaveCount(0);
  await expect(card.getByText("velvet")).toHaveCount(0);

  // On the location's page: the same type and picture, and the lead lets players see it.
  await l.goto(`/troupes/${troupe.id}/locations/${opera.id}`);
  const part = l.locator("section").filter({ has: l.getByRole("heading", { name: "Picture and pin" }) });
  await expect(part.getByLabel("Type of pin")).toHaveValue("theatre");
  await expect(part.getByRole("img", { name: "The picture of Opera House" })).toBeVisible();
  const letThem = part.getByRole("switch", { name: "Players who see it on the map see its description and picture" });
  await expect(letThem).not.toBeChecked();
  await tap(letThem);
  await expect(letThem).toBeChecked();
  await l.screenshot(shots("location-picture-and-pin"));

  // Now the player sees both, and the pin stays in sight beside or below its card.
  await p.reload();
  await expect(theirs).toBeVisible();
  await toMiddle(theirs);
  await tap(pin);
  await expect(card.getByText("velvet", { exact: true })).toBeVisible();
  const picture = card.getByRole("img", { name: "The picture of Opera House" });
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
  const offClear = async () => {
    const [at, to] = [(await pin.locator("path[data-type]").boundingBox())!, await inClear(theirs, card.locator(".."))];
    return Math.hypot(at.x + at.width / 2 - to.x, at.y + at.height / 2 - to.y);
  };
  await expect.poll(offClear).toBeLessThan(12);
  await p.screenshot({ ...shots("map-location-card"), fullPage: false });

  // And when it is gone to from its layer, zoomed in.
  await tap(card.getByRole("button", { name: "Close" }));
  const layers = await openLayers(p);
  await layers.getByRole("button", { name: /^Elysiums and the venue/ }).click();
  await p.screenshot({ ...shots("map-location-layer"), fullPage: false });
  await layers.getByRole("button", { name: /^Opera House/ }).click();
  await expect(picture).toBeVisible();
  await expect.poll(offClear).toBeLessThan(12);
  await p.screenshot({ ...shots("map-location-gone-to"), fullPage: false });
});

/** The layers' panel: beside the map on a wide screen, or its sheet, opened, on a phone. */
async function openLayers(p: Page): Promise<Locator> {
  if (!isNarrow(p)) return p.getByRole("group", { name: "Layers" });
  await p.getByRole("button", { name: "Layers" }).click();
  return p.getByRole("dialog", { name: "Layers" }).getByRole("group", { name: "Layers" });
}

test("maps: a layer opens to list its places by name, and pressing one zooms a picture map to it, switched off or while drawing (#1605)", async ({ browser }) => {
  const custodian = await person(browser, "layeritem-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "layeritem-lead");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Layered Court ${run}`, lead_handle: lead.handle });
  const l = lead.page;
  const { id } = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "The city", kind: "image" });
  const picture = await l.request.post(`/api/maps/${id}/image`, {
    headers: { "X-Horatio": "1" },
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  // A district in one corner, a location at the far edge, and a long layer of points.
  await send(l, "POST", `/api/maps/${id}/areas`, { kind: "district", name: "Harbour", points: [[0.02, 0.02], [0.17, 0.02], [0.17, 0.12], [0.02, 0.12]] });
  const mill = await send(l, "POST", `/api/troupes/${troupe.id}/locations`, { name: "Old Mill" });
  await send(l, "POST", `/api/maps/${id}/pins`, { x: 0.98, y: 0.95, location_id: mill.id });
  for (let i = 1; i <= 24; i++) await send(l, "POST", `/api/maps/${id}/pins`, { x: 0.3 + (i % 6) * 0.08, y: 0.3 + Math.floor(i / 6) * 0.08, label: `Lamp ${String(i).padStart(2, "0")}`, public: true });

  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
  await l.goto(`/troupes/${troupe.id}/map`);
  const drawn = l.getByRole("group", { name: "Map: The city" });
  await expect(drawn).toBeVisible();
  // How far a place's middle is from the map's, in screen pixels.
  const offMiddle = async (place: Locator) => {
    const [a, b] = [(await place.boundingBox())!, (await drawn.boundingBox())!];
    return Math.hypot(a.x + a.width / 2 - b.x - b.width / 2, a.y + a.height / 2 - b.y - b.height / 2);
  };

  // By keyboard: the layer opens and closes from its name, and stays switched on.
  let layers = await openLayers(l);
  const districts = layers.getByRole("button", { name: /^Districts/ });
  await expect(districts).toHaveAttribute("aria-expanded", "false");
  await districts.focus();
  await l.keyboard.press("Enter");
  await expect(districts).toHaveAttribute("aria-expanded", "true");
  await expect(layers.getByRole("switch", { name: "Districts" })).toHaveAttribute("aria-checked", "true");
  await l.keyboard.press("Tab");
  await l.keyboard.press("Tab");
  await expect(layers.getByRole("button", { name: "Harbour" })).toBeFocused();
  await l.screenshot(shots("map-layer-open"));

  // An area is fitted to the map, and its card opens; a phone's sheet closes.
  await l.keyboard.press("Enter");
  if (isNarrow(l)) await expect(l.getByRole("dialog", { name: "Layers" })).toBeHidden();
  await expect(l.getByRole("region", { name: "Harbour" })).toBeVisible();
  const harbour = drawn.getByRole("button", { name: "Harbour, District" });
  await expect.poll(() => offMiddle(harbour)).toBeLessThan(3);
  await l.screenshot(shots("map-layer-area"));

  // A pin whose layer is switched off is switched on, and put in the middle of what its card leaves clear (#1608).
  layers = await openLayers(l);
  await layers.getByRole("switch", { name: "Locations" }).click();
  await layers.getByRole("button", { name: /^Locations/ }).click();
  const pin = drawn.getByRole("button", { name: "Old Mill, Location" });
  await expect(pin).toHaveCount(0);
  await layers.getByRole("button", { name: "Old Mill" }).click();
  await expect(l.getByRole("region", { name: "Old Mill" })).toBeVisible();
  const offClear = async () => {
    const [at, to] = [(await pin.locator("circle").first().boundingBox())!, await inClear(drawn, l.getByRole("region", { name: "Old Mill" }).locator(".."))];
    return Math.hypot(at.x + at.width / 2 - to.x, at.y + at.height / 2 - to.y);
  };
  await expect.poll(offClear).toBeLessThan(3);
  await l.screenshot(shots("map-layer-pin"));

  // While staff draw, only the map moves: what is drawn so far stays, and nothing is chosen.
  await l.getByRole("button", { name: "Edit the map" }).click();
  await l.getByRole("button", { name: "Draw an area" }).click();
  await toMiddle(drawn);
  const box = (await drawn.boundingBox())!;
  if (isPhone(l)) await l.touchscreen.tap(box.x + box.width / 2 - 60, box.y + box.height / 2);
  else await l.mouse.click(box.x + box.width / 2 - 60, box.y + box.height / 2);
  const corner = l.getByText(/^Tap the map at each corner of the area: 1 of /);
  await expect(corner).toBeVisible();
  // Down a long layer, to its last place, with the map still in sight beside it.
  layers = await openLayers(l);
  await layers.getByRole("button", { name: /^Labelled points/ }).click();
  const last = layers.getByRole("button", { name: "Lamp 24" });
  await last.scrollIntoViewIfNeeded();
  await expect(layers.getByRole("button", { name: /^Labelled points/ })).toBeInViewport();
  if (!isNarrow(l)) await expect(drawn).toBeInViewport({ ratio: 0.5 });
  await l.screenshot({ ...shots("map-layer-long"), fullPage: false });
  await last.click();
  const lamp = drawn.getByRole("button", { name: "Lamp 24, Labelled point" });
  await expect.poll(() => offMiddle(lamp.locator("circle").first())).toBeLessThan(3);
  await expect(lamp).toHaveAttribute("aria-pressed", "false");
  await expect(corner).toBeVisible();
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
  // Each tool has an icon beside its words, and the three fit in one row, on a phone too (#1548):
  // there Done is its tick alone, which says "Done" on hover and to a screen reader.
  const toolNames = ["Draw an area", "Add a pin", "Done"];
  for (const name of toolNames) await expect(tools.getByRole("button", { name }).locator("svg")).toHaveCount(1);
  await expect(tools.getByRole("button", { name: "Done" })).toHaveAttribute("title", "Done");
  const rows = await Promise.all(toolNames.map(async (name) => Math.round((await tools.getByRole("button", { name }).boundingBox())!.y)));
  expect(new Set(rows).size).toBe(1);
  await l.screenshot(shots("map-tools"));
  await tap(tools.getByRole("button", { name: "Draw an area" }));
  // A tap at a place on the picture, with the map in the middle of the screen, clear of the
  // bars at the top and foot of a phone's; measured each time, as the page may have scrolled.
  const at = async (x: number, y: number) => {
    await toMiddle(drawn);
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
  const unlock = l.getByRole("region", { name: "Harbour Warehouse" }).getByRole("button", { name: "Unlock to move" });
  await expect(unlock).toBeVisible();
  await l.screenshot(shots("map-pinned"));
  // The pin is locked once it is placed (#1627): a drag on it moves the map, and saves nothing.
  const mapId = new URL((await drawn.locator("image").first().getAttribute("href"))!, l.url()).pathname.split("/")[3]!;
  const placed = await pinOf(l, mapId, "Harbour Warehouse");
  let saves = 0;
  l.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().includes("/pins/")) saves += 1;
  });
  const handle = drawn.getByRole("button", { name: "Harbour Warehouse, Location" });
  // Its 44 px target, not the whole pin with its name beside it.
  const target = handle.locator("circle").first();
  const drag = async () => {
    await toMiddle(drawn);
    const from = (await target.boundingBox())!;
    await l.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await l.mouse.down();
    await l.mouse.move(from.x + from.width / 2 - 40, from.y + from.height / 2 - 30, { steps: 5 });
    await l.mouse.up();
    return from;
  };
  await drag();
  expect(await pinOf(l, mapId, "Harbour Warehouse")).toEqual(placed);
  expect(saves).toBe(0);
  // Unlocked, it moves, not the map, once: then it is locked again.
  await tap(unlock);
  await expect(drawn.getByRole("button", { name: "Harbour Warehouse, Location, unlocked to move" })).toBeVisible();
  await l.screenshot(shots("map-pin-unlocked"));
  const from = await drag();
  await expect(l.getByText("Moved Harbour Warehouse.")).toBeVisible();
  const to = (await target.boundingBox())!;
  expect(to.x).toBeLessThan(from.x - 20);
  await expect(unlock).toBeVisible();
  await drag();
  expect(saves).toBe(1);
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

test("maps: staff describe a labelled pin and give it a picture, with Undo, and a player sees them on its card, the picture whole when tapped, a private one's never (#1549)", async ({ browser }) => {
  const custodian = await person(browser, "pinpic-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "pinpic-lead");
  const player = await person(browser, "pinpic-play");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Pinned Pictures ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  await backstoryOptional(custodian.page, troupeId);
  // A player in the troupe: an NPC given to them.
  const l = lead.page;
  const npc = await l.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Odile Marchbank", wizard: false } });
  expect(npc.status(), await npc.text()).toBe(201);
  const given = await l.request.post(`/api/characters/${(await npc.json()).id}/give-to-player`, { headers, data: { handle: player.handle, carried_xp: 0, carried_reason: "" } });
  expect(given.status(), await given.text()).toBe(204);

  // The map, through the API, with a public labelled point, and a private one already described and pictured.
  const jpeg = { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") };
  const map = await l.request.post(`/api/troupes/${troupeId}/maps`, { headers, data: { name: "The coast", kind: "image" } });
  expect(map.status(), await map.text()).toBe(201);
  const mapId = (await map.json()).id;
  const image = await l.request.post(`/api/maps/${mapId}/image`, { headers, multipart: { file: jpeg } });
  expect(image.status(), await image.text()).toBe(200);
  const lighthouse = await l.request.post(`/api/maps/${mapId}/pins`, { headers, data: { x: 0.3, y: 0.3, label: "Old Lighthouse", public: true } });
  expect(lighthouse.status(), await lighthouse.text()).toBe(201);
  const cove = await l.request.post(`/api/maps/${mapId}/pins`, { headers, data: { x: 0.7, y: 0.6, label: "Smugglers' Cove", description: "Under the cliff." } });
  expect(cove.status(), await cove.text()).toBe(201);
  type Pin = { id: string; name: string; picture: string | null };
  const coveId = ((await cove.json()).pins as Pin[]).find((p) => p.name === "Smugglers' Cove")!.id;
  const hidden = await l.request.post(`/api/maps/${mapId}/pins/${coveId}/picture`, { headers, multipart: { file: jpeg } });
  expect(hidden.status(), await hidden.text()).toBe(200);
  const secret = ((await hidden.json()).pins as Pin[]).find((p) => p.id === coveId)!.picture!;

  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(target.page()) ? target.tap() : target.click());

  // The lead describes the lighthouse and gives it a picture, on its panel.
  await l.goto(`/troupes/${troupeId}/map`);
  const drawn = l.getByRole("group", { name: "Map: The coast" });
  await expect(drawn).toBeVisible();
  await tap(l.getByRole("button", { name: "Edit the map" }));
  await tap(drawn.getByRole("button", { name: "Old Lighthouse, Labelled point" }));
  const panel = l.getByRole("region", { name: "Old Lighthouse" });
  const about = panel.getByRole("form", { name: "Description of Old Lighthouse" });
  await about.getByLabel("Description").fill("Its lamp went dark in **1953**. The Nosferatu keep the keeper's cottage.");
  await tap(about.getByRole("button", { name: "Save the description" }));
  await expect(l.getByText("Saved the description of Old Lighthouse.")).toBeVisible();
  await panel.getByLabel("Choose a picture for Old Lighthouse").setInputFiles("e2e/portrait.jpg");
  await expect(l.getByText("Added a picture to Old Lighthouse.")).toBeVisible();
  const shown = panel.getByRole("img", { name: "The picture of Old Lighthouse" });
  await expect(shown).toBeVisible();
  // Taken off and put back with Undo, from the copy the browser kept.
  await tap(panel.getByRole("button", { name: "Remove the picture" }));
  await expect(l.getByText("Took the picture off Old Lighthouse.")).toBeVisible();
  await expect(shown).toHaveCount(0);
  await tap(l.getByRole("button", { name: "Undo" }));
  await expect(l.getByText("Undone.")).toBeVisible();
  await expect(shown).toBeVisible();
  await l.screenshot(shots("map-pin-picture-panel"));
  await tap(l.getByRole("toolbar", { name: "Map tools" }).getByRole("button", { name: "Done" }));

  // The player sees both on the lighthouse's card: the picture the card's width, whole when tapped.
  const p = player.page;
  if (isPhone(p)) await p.setViewportSize({ width: 390, height: 844 });
  await p.goto(`/troupes/${troupeId}/map`);
  const theirs = p.getByRole("group", { name: "Map: The coast" });
  await expect(theirs).toBeVisible();
  await expect(theirs.getByRole("button", { name: /^Smugglers' Cove,/ })).toHaveCount(0);
  await tap(theirs.getByRole("button", { name: "Old Lighthouse, Labelled point" }));
  const card = p.getByRole("region", { name: "Old Lighthouse" });
  await expect(card.getByText("1953", { exact: true })).toBeVisible();
  await expect(card.getByText(/The Nosferatu keep the keeper's cottage\./)).toBeVisible();
  const picture = card.getByRole("img", { name: "The picture of Old Lighthouse" });
  await expect(picture).toBeVisible();
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
  const cardBox = (await card.boundingBox())!;
  const pictureBox = (await picture.boundingBox())!;
  expect(pictureBox.width).toBeGreaterThan(cardBox.width * 0.6);
  expect(pictureBox.x + pictureBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
  await p.screenshot(shots("map-pin-picture-card"));
  await tap(card.getByRole("button", { name: "Show the picture of Old Lighthouse full size" }));
  const whole = p.getByRole("dialog", { name: "Old Lighthouse" });
  await expect(whole.getByRole("img", { name: "The picture of Old Lighthouse" })).toBeVisible();
  await expect(whole.getByRole("img")).toHaveAttribute("src", /\/1200\.webp$/);
  await tap(whole.getByRole("button", { name: "Close" }));
  await expect(whole).toBeHidden();

  // The private cove's picture is refused to the player at its address, and the lead still has it.
  expect((await p.request.get(`${secret}/600.webp`)).status()).toBe(404);
  expect((await l.request.get(`${secret}/600.webp`)).status()).toBe(200);
});

test("maps: staff draw a clan territory, a personal domain and the Rack inside two domains, reassign them, and a clan's colour changed in Setup shows on the map (#1543)", async ({ browser }) => {
  const custodian = await person(browser, "domterr-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "domterr-lead");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Two Domains ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  // Feeding territories are played; a Baron, an NPC, holds the east of the city, and the Camarilla the west.
  await send(l, "PUT", `/api/troupes/${troupe.id}/feeding`, { feeding: "book", territories: true });
  const baron = await send(l, "POST", `/api/troupes/${troupe.id}/npcs`, { name: "Jacques Thibodeaux", wizard: false });
  const made = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Two Courts", kind: "image" });
  const picture = await l.request.post(`/api/maps/${made.id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  const half = (from: number) => [[from, 0.02], [from + 0.48, 0.02], [from + 0.48, 0.98], [from, 0.98]];
  await send(l, "POST", `/api/maps/${made.id}/areas`, { kind: "claim", name: "Prince's domain", claimant: "sect", claimant_name: "Camarilla", points: half(0.01) });
  await send(l, "POST", `/api/maps/${made.id}/areas`, { kind: "claim", name: "The Barony", claimant: "character", claimant_id: baron.id, claimant_title: "Baron", points: half(0.51) });

  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());
  await l.goto(`/troupes/${troupe.id}/map`);
  const drawn = l.getByRole("group", { name: "Map: Two Courts" });
  await expect(drawn).toBeVisible();
  const at = async (x: number, y: number) => {
    await toMiddle(drawn);
    const box = (await drawn.locator("image").first().boundingBox())!;
    const point = { x: box.x + x * box.width, y: box.y + y * box.height };
    if (isPhone(l)) await l.touchscreen.tap(point.x, point.y);
    else await l.mouse.click(point.x, point.y);
  };
  const tools = l.getByRole("toolbar", { name: "Map tools" });
  const corners = (n: number) => tools.getByText(new RegExp(n < 3 ? `: ${n} of at least 3\\.$` : `^${n} points\\.`));
  // A shape, point by point, each tap counted before the next; then what it is: a territory.
  const territory = async (points: [number, number][]) => {
    await tap(tools.getByRole("button", { name: "Draw an area" }));
    for (const [i, [x, y]] of points.entries()) {
      await at(x, y);
      await expect(corners(i + 1)).toBeVisible();
    }
    await tap(drawn.getByRole("button", { name: "Finish the shape at its first point" }));
    const form = l.getByRole("form", { name: "The new area" });
    await tap(form.getByRole("radio", { name: "Territory" }));
    return form;
  };
  const square = (x: number, y: number): [number, number][] => [[x, y], [x + 0.25, y], [x + 0.25, y + 0.2], [x, y + 0.2]];
  await tap(l.getByRole("button", { name: "Edit the map" }));

  // A clan's territory in the Prince's domain, which is offered first, as its border holds it.
  let form = await territory(square(0.1, 0.1));
  await form.getByLabel("Territory name").fill("Rose Quarter");
  await expect(form.getByLabel("Domain").locator("option:checked")).toHaveText("Prince's domain");
  await form.getByLabel("Assigned to").selectOption("clan");
  await form.getByLabel("Clan").selectOption("Toreador");
  for (const control of [form.getByLabel("Assigned to"), form.getByLabel("Clan"), form.getByLabel("Domain")]) {
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await l.screenshot(shots("map-clan-territory"));
  await tap(form.getByRole("button", { name: "Save the feeding territory" }));
  await expect(l.getByText("Drew Rose Quarter.")).toBeVisible();
  const rose = drawn.getByRole("button", { name: "Rose Quarter, Feeding territory of the Toreador" });
  await expect(rose).toHaveAttribute("data-colour", "#e72b99");

  // One reaching across the border into the barony is refused, and says why.
  form = await territory([[0.35, 0.5], [0.65, 0.5], [0.5, 0.65]]);
  await form.getByLabel("Territory name").fill("Over the Line");
  await expect(form.getByLabel("Domain").locator("option:checked")).toHaveText("In no domain");
  await form.getByLabel("Domain").selectOption({ label: "Prince's domain" });
  await tap(form.getByRole("button", { name: "Save the feeding territory" }));
  await expect(tools.getByRole("alert")).toContainText("The territory reaches outside the border of Prince's domain.");
  await tap(form.getByRole("button", { name: "Cancel" }));

  // The Baron's personal domain, in the barony; and the Rack, in the Prince's domain.
  // Clear of the zoom buttons, at the top right on a phone.
  form = await territory(square(0.55, 0.4));
  await form.getByLabel("Territory name").fill("Thibodeaux Wharf");
  await expect(form.getByLabel("Domain").locator("option:checked")).toHaveText("The Barony");
  await form.getByLabel("Assigned to").selectOption("character");
  await form.getByLabel("Character").selectOption({ label: "Jacques Thibodeaux (NPC)" });
  await tap(form.getByRole("button", { name: "Save the feeding territory" }));
  await expect(l.getByText("Drew Thibodeaux Wharf.")).toBeVisible();
  await expect(drawn.getByRole("button", { name: "Thibodeaux Wharf, Personal domain of Jacques Thibodeaux" })).toHaveAttribute("data-style", "personal");
  form = await territory(square(0.1, 0.6));
  await form.getByLabel("Territory name").fill("Union Market");
  await form.getByLabel("Assigned to").selectOption("rack");
  await tap(form.getByRole("button", { name: "Save the feeding territory" }));
  await expect(l.getByText("Drew Union Market.")).toBeVisible();
  await expect(drawn.getByRole("button", { name: "Union Market, The Rack, the domain's best feeding ground" })).toHaveAttribute("data-style", "rack");
  await l.screenshot(shots("map-domains"));

  // Reassigned: the Rose Quarter goes to the Ventrue.
  await tap(rose);
  const panel = l.getByRole("region", { name: "Rose Quarter" });
  await panel.getByLabel("Assigned to").selectOption("clan");
  await panel.getByLabel("Clan").selectOption("Ventrue");
  await tap(panel.getByRole("button", { name: "Save", exact: true }));
  await expect(l.getByText("Saved Rose Quarter.")).toBeVisible();
  const ventrue = drawn.getByRole("button", { name: "Rose Quarter, Feeding territory of the Ventrue" });
  await expect(ventrue).toHaveAttribute("data-colour", "#5177ec");
  await tap(tools.getByRole("button", { name: "Done" }));

  // Feeding sees the new holders: the list of territories says who holds each.
  const listed = await send(l, "GET", `/api/troupes/${troupe.id}/feeding-territories`);
  expect(listed.map((t: { name: string; holder_words: string }) => [t.name, t.holder_words])).toEqual([
    ["Rose Quarter", "the Ventrue"],
    ["Thibodeaux Wharf", "Jacques Thibodeaux"],
    ["Union Market", "the Rack"],
  ]);

  // Each domain's territories switch apart, and the List groups them by domain.
  let layers = l.getByRole("main");
  if (isNarrow(l)) {
    await tap(l.getByRole("button", { name: "Layers" }));
    layers = l.getByRole("dialog", { name: "Layers" });
  }
  await layers.getByRole("switch", { name: "Feeding territories: The Barony" }).click();
  if (isNarrow(l)) await tap(l.getByRole("dialog", { name: "Layers" }).getByRole("button", { name: "Close" }));
  await expect(drawn.getByRole("button", { name: /^Thibodeaux Wharf,/ })).toHaveCount(0);
  await expect(ventrue).toBeVisible();
  await tap(l.getByRole("radio", { name: "List" }));
  await expect(l.getByRole("heading", { name: "Feeding territories: Prince's domain" })).toBeVisible();
  await expect(l.getByRole("heading", { name: "Feeding territories: The Barony" })).toHaveCount(0);

  // Setup › The world: the Ventrue's colour, changed for the troupe, is the map's.
  const world = await setupSection(l, troupe.id, "world");
  const colours = world.getByRole("region", { name: "Clan colours" });
  await colours.getByLabel("Ventrue's colour").fill("#22aa66");
  await expect(l.getByText("Ventrue territories are shown in #22aa66 now.")).toBeVisible();
  await expect(colours.getByRole("listitem", { name: "Ventrue" }).getByText("The troupe's own")).toBeVisible();
  await l.screenshot(shots("setup-clan-colours"));
  await l.goto(`/troupes/${troupe.id}/map`);
  await expect(drawn.getByRole("button", { name: "Rose Quarter, Feeding territory of the Ventrue" })).toHaveAttribute("data-colour", "#22aa66");
});

test("maps: a domain is bordered in its sect's colour: staff say a character's, offered their sheet's, a player sees only what staff said, and a colour changed in Setup shows (#1628)", async ({ browser }) => {
  const custodian = await person(browser, "sectmap-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "sectmap-lead");
  const player = await person(browser, "sectmap-player");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Four Banners ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  await havenVampire(player.page, l, troupe.id, "Ottilie Crane");
  // The Baron passes for an Anarch; the sheet says who they serve.
  const baron = await send(l, "POST", `/api/troupes/${troupe.id}/npcs`, { name: "Corbin Sayle", wizard: false });
  await send(l, "PUT", `/api/characters/${baron.id}/npc/ratings`, { category: "sect", name: "Sabbat", rating: null, detail: "" });
  const made = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Four Courts", kind: "image" });
  const picture = await l.request.post(`/api/maps/${made.id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  const corner = (x: number, y: number) => [[x, y], [x + 0.4, y], [x + 0.4, y + 0.4], [x, y + 0.4]];
  const claims = [
    { name: "Prince's domain", claimant: "sect", claimant_name: "Camarilla", points: corner(0.05, 0.05) },
    { name: "The Pack's ground", claimant: "sect", claimant_name: "Sabbat", public: false, points: corner(0.55, 0.05) },
    { name: "Sayle's barony", claimant: "character", claimant_id: baron.id, claimant_title: "Baron", points: corner(0.05, 0.55) },
    { name: "The Necropolis", claimant: "named", claimant_name: "The Undertakers", claimant_sect: "Independent Alliance", points: corner(0.55, 0.55) },
  ];
  for (const claim of claims) await send(l, "POST", `/api/maps/${made.id}/areas`, { kind: "claim", ...claim });

  for (const page of [l, player.page]) if (isPhone(page)) await page.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());
  await l.goto(`/troupes/${troupe.id}/map`);
  const drawn = l.getByRole("group", { name: "Map: Four Courts" });
  await expect(drawn.getByRole("button", { name: "Prince's domain, Domain claimed by Camarilla" })).toHaveAttribute("data-colour", "#0578ff");
  await expect(drawn.getByRole("button", { name: "The Pack's ground, Domain claimed by Sabbat, secret" })).toHaveAttribute("data-colour", "#fa1900");
  await expect(drawn.getByRole("button", { name: "The Necropolis, Domain claimed by The Undertakers (Independent Alliance)" })).toHaveAttribute("data-colour", "#916eb9");
  const unsaid = drawn.getByRole("button", { name: "Sayle's barony, Domain claimed by Corbin Sayle, Baron", exact: true });
  await expect(unsaid).toHaveAttribute("data-colour", "#7f7f7f");

  // To the player it is a grey claim like any other: nothing hints at a sect.
  const p = player.page;
  await p.goto(`/troupes/${troupe.id}/map`);
  const theirs = p.getByRole("group", { name: "Map: Four Courts" });
  await expect(theirs.getByRole("button", { name: "Sayle's barony, Domain claimed by Corbin Sayle, Baron", exact: true })).toHaveAttribute("data-colour", "#7f7f7f");
  await expect(theirs.getByRole("button", { name: /^The Pack's ground,/ })).toHaveCount(0);
  expect(JSON.stringify(await send(p, "GET", `/api/maps/${made.id}`))).not.toContain("Sabbat");

  // Editing tells staff which claim has none; the sheet's is offered, and staff say the one the Baron is known by.
  await tap(l.getByRole("button", { name: "Edit the map" }));
  const none = l.getByRole("list", { name: "Claims with no sect" });
  await expect(none.getByRole("button")).toHaveText(["Sayle's barony"]);
  await tap(none.getByRole("button", { name: "Sayle's barony" }));
  const panel = l.getByRole("region", { name: "Sayle's barony" });
  const offered = panel.getByRole("button", { name: "Use Sabbat" });
  await expect(offered).toBeVisible();
  const sect = panel.getByLabel("Sect", { exact: true });
  await expect(sect).toHaveValue("");
  for (const control of [offered, sect]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await l.screenshot(shots("map-claim-sect"));
  await sect.selectOption("Anarch");
  await tap(panel.getByRole("button", { name: "Save", exact: true }));
  await expect(l.getByText("Saved Sayle's barony.")).toBeVisible();
  const said = "Sayle's barony, Domain claimed by Corbin Sayle, Baron (Anarch)";
  await expect(drawn.getByRole("button", { name: said })).toHaveAttribute("data-colour", "#558c41");

  await tap(l.getByRole("toolbar", { name: "Map tools" }).getByRole("button", { name: "Done" }));
  await l.screenshot(shots("map-sects"));

  // Setup › The world: the Anarchs' colour, changed for the troupe, is the player's map's, whose card names the sect.
  const world = await setupSection(l, troupe.id, "world");
  const colours = world.getByRole("region", { name: "Sect colours" });
  await colours.getByLabel("Anarch's colour").fill("#22aa66");
  await expect(l.getByText("Anarch domains are shown in #22aa66 now.")).toBeVisible();
  await expect(colours.getByRole("listitem", { name: "Anarch", exact: true }).getByText("The troupe's own")).toBeVisible();
  await p.reload();
  const seen = theirs.getByRole("button", { name: said });
  await expect(seen).toHaveAttribute("data-colour", "#22aa66");
  await (isPhone(p) ? seen.tap() : seen.click());
  await expect(p.getByRole("region", { name: "Sayle's barony" })).toContainText("Domain claimed by Corbin Sayle, Baron (Anarch)");
  await p.screenshot(shots("map-sects-player"));
  await tap(colours.getByRole("button", { name: "Put back Horatio's colour for Anarch", exact: true }));
  await expect(l.getByText("Anarch domains are shown in Horatio's colour again.")).toBeVisible();
});

test("maps: a pin on a domain, unlocked, goes where another domain is tapped, which isn't chosen instead (#1627, #1628)", async ({ browser }) => {
  const custodian = await person(browser, "pinclaim-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "pinclaim-lead");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Belfry Court ${run}`, lead_handle: lead.handle });
  const l = lead.page;
  const made = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Bell Ward", kind: "image" });
  const picture = await l.request.post(`/api/maps/${made.id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  const half = (y: number) => [[0.05, y], [0.7, y], [0.7, y + 0.4], [0.05, y + 0.4]];
  await send(l, "POST", `/api/maps/${made.id}/areas`, { kind: "claim", name: "North side", claimant: "sect", claimant_name: "Camarilla", points: half(0.05) });
  await send(l, "POST", `/api/maps/${made.id}/areas`, { kind: "claim", name: "South side", claimant: "sect", claimant_name: "Sabbat", points: half(0.55) });
  await send(l, "POST", `/api/maps/${made.id}/pins`, { x: 0.3, y: 0.7, label: "Bell Tower" });

  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());
  await l.goto(`/troupes/${troupe.id}/map`);
  const drawn = l.getByRole("group", { name: "Map: Bell Ward" });
  await tap(l.getByRole("button", { name: "Edit the map" }));
  await tap(drawn.getByRole("button", { name: /^Bell Tower,/ }));
  const panel = l.getByRole("region", { name: "Bell Tower" });
  await tap(panel.getByRole("button", { name: "Unlock to move" }));
  await expect(drawn.getByRole("button", { name: /^Bell Tower,.* unlocked to move$/ })).toBeVisible();
  await l.screenshot(shots("map-pin-over-domain"));
  await toMiddle(drawn);
  const box = (await drawn.locator("image").first().boundingBox())!;
  const spot = { x: box.x + 0.5 * box.width, y: box.y + 0.25 * box.height };
  await (isPhone(l) ? l.touchscreen.tap(spot.x, spot.y) : l.mouse.click(spot.x, spot.y));
  await expect(l.getByText("Moved Bell Tower.")).toBeVisible();
  const { pins } = await send(l, "GET", `/api/maps/${made.id}`);
  expect(pins[0].x).toBeCloseTo(0.5, 1);
  expect(pins[0].y).toBeCloseTo(0.25, 1);
  // Locked again, and still the one chosen.
  await expect(panel.getByRole("button", { name: "Unlock to move" })).toBeVisible();
  await expect(l.getByRole("region", { name: "North side" })).toHaveCount(0);
});

test("maps: the feeding territories' list and the map lead to each other, staff draw one from its row, and Revoke has Undo (#1623)", async ({ browser }) => {
  const custodian = await person(browser, "terrlink-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "terrlink-lead");
  const player = await person(browser, "terrlink-play");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Linked Grounds ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const p = player.page;
  await send(l, "PUT", `/api/troupes/${troupe.id}/feeding`, { feeding: "book", territories: true });
  await havenVampire(p, l, troupe.id, "Odile Marchetti");
  const wharf = await send(l, "POST", `/api/troupes/${troupe.id}/feeding-territories`, { name: "Salt Wharf", size: "small" });
  await send(l, "POST", `/api/troupes/${troupe.id}/feeding-territories`, { name: "Tannery Row", size: "small" });
  const addMap = async (name: string) => {
    const made = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name, kind: "image" });
    const picture = await l.request.post(`/api/maps/${made.id}/image`, {
      headers: HEADERS,
      multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
    });
    expect(picture.status(), await picture.text()).toBe(200);
    return made.id as string;
  };
  for (const page of [l, p]) if (isPhone(page)) await page.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());
  const listOf = (page: Page) => page.getByRole("region", { name: "Feeding territories" });
  const row = (page: Page, name: string) => listOf(page).getByRole("listitem").filter({ hasText: name });

  // With no map, a row leads nowhere and says nothing of one.
  await l.goto(`/troupes/${troupe.id}/feeding-territories`);
  await expect(row(l, "Salt Wharf")).toBeVisible();
  await expect(listOf(l).getByText("Not drawn on the map.")).toHaveCount(0);

  // With one, Draw it opens it drawing, the territory chosen.
  const first = await addMap("The waterfront");
  await l.reload();
  await expect(listOf(l).getByText("Not drawn on the map.")).toHaveCount(2);
  await l.screenshot(shots("territories-undrawn"));
  await tap(row(l, "Salt Wharf").getByRole("link", { name: "Draw it on the map: Salt Wharf" }));
  await expect(l).toHaveURL(new RegExp(`/map\\?map=${first}&draw=${wharf.id}$`));
  const tools = l.getByRole("toolbar", { name: "Map tools" });
  await expect(tools.getByText("Drawing Salt Wharf. Tap the map at each corner of the area: 0 of at least 3.")).toBeVisible();
  const drawn = l.getByRole("group", { name: "Map: The waterfront" });
  for (const [i, [x, y]] of ([[0.2, 0.3], [0.5, 0.3], [0.5, 0.6]] as [number, number][]).entries()) {
    await toMiddle(drawn);
    const box = (await drawn.locator("image").first().boundingBox())!;
    const point = { x: box.x + x * box.width, y: box.y + y * box.height };
    if (isPhone(l)) await l.touchscreen.tap(point.x, point.y);
    else await l.mouse.click(point.x, point.y);
    await expect(tools.getByText(i < 2 ? `: ${i + 1} of at least 3.` : "Drawing Salt Wharf. 3 points.")).toBeVisible();
  }
  await tap(drawn.getByRole("button", { name: "Finish the shape at its first point" }));
  const form = l.getByRole("form", { name: "The new area" });
  await expect(form.getByLabel("Feeding territory").locator("option:checked")).toHaveText("Salt Wharf");
  await l.screenshot(shots("territory-draw-it"));
  await tap(form.getByRole("button", { name: "Save the feeding territory" }));
  await expect(l.getByText("Drew Salt Wharf.")).toBeVisible();
  // The address no longer asks for the drawing.
  await expect(l).toHaveURL(new RegExp(`/map\\?map=${first}$`));

  // The map's link goes to its row, and the row back to it, with its card open.
  await tap(l.getByRole("region", { name: "Salt Wharf" }).getByRole("link", { name: "Open the feeding territories" }));
  await expect(l).toHaveURL(new RegExp(`/feeding-territories#territory-${wharf.id}$`));
  await expect(l.locator(`#territory-${wharf.id}`)).toBeInViewport();
  await tap(row(l, "Salt Wharf").getByRole("link", { name: "Show Salt Wharf on the map" }));
  await expect(l.getByRole("region", { name: "Salt Wharf" })).toBeVisible();
  // The address holds when it is opened afresh.
  await l.reload();
  await expect(l.getByRole("region", { name: "Salt Wharf" })).toBeVisible();
  await l.screenshot(shots("territory-on-the-map"));

  // A player has the list, and Show on the map, and nothing to draw with.
  await p.goto(`/troupes/${troupe.id}`);
  await troupeTab(p, "Feeding territories");
  await expect(row(p, "Tannery Row").getByText("Not drawn on the map.")).toBeVisible();
  await expect(p.getByRole("link", { name: /^Draw it/ })).toHaveCount(0);
  await expect(listOf(p).getByRole("button")).toHaveCount(0);
  await p.screenshot(shots("territories-player"));
  await row(p, "Salt Wharf").getByRole("link", { name: "Show Salt Wharf on the map" }).click();
  const card = p.getByRole("region", { name: "Salt Wharf" });
  await expect(card.getByRole("link", { name: "Open the feeding territories" })).toBeVisible();

  // With a second map, Draw it asks which.
  const second = await addMap("The old town");
  await l.goto(`/troupes/${troupe.id}/feeding-territories`);
  await tap(row(l, "Tannery Row").getByRole("button", { name: "Draw it on the map: Tannery Row" }));
  const asked = l.getByRole("dialog", { name: "Draw Tannery Row on which map?" });
  await expect(asked.getByRole("link")).toHaveText(["The waterfront", "The old town"]);
  await expect(asked.getByRole("link", { name: "The old town" })).toHaveAttribute("href", new RegExp(`map=${second}&draw=`));
  await l.screenshot(shots("territory-which-map"));
  await tap(asked.getByRole("button", { name: "Close" }));

  // Revoked, it leaves the list and the player's map; Undo puts back both.
  await tap(row(l, "Salt Wharf").getByRole("button", { name: "Edit Salt Wharf" }));
  await tap(listOf(l).getByRole("button", { name: "Revoke it" }));
  await expect(l.getByText("Salt Wharf is off the list.")).toBeVisible();
  await expect(row(l, "Salt Wharf")).toHaveCount(0);
  await tap(l.getByRole("button", { name: "Undo" }));
  await expect(l.getByText("Salt Wharf is back on the list.")).toBeVisible();
  await expect(row(l, "Salt Wharf").getByRole("link", { name: "Show Salt Wharf on the map" })).toBeVisible();
  await p.reload();
  await expect(card).toBeVisible();
});

test("maps: a territory's card says its size, vessels and area, and whether the player's own characters may feed there, on a picture and a real-world map (#1621)", async ({ browser }) => {
  const custodian = await person(browser, "terrcard-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "terrcard-lead");
  const player = await person(browser, "terrcard-play");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Hunting Grounds ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const p = player.page;
  await send(l, "PUT", `/api/troupes/${troupe.id}/feeding`, { feeding: "book", territories: true });
  await havenVampire(p, l, troupe.id, "Isolde Farrant");
  const listed = (body: Record<string, unknown>) => send(l, "POST", `/api/troupes/${troupe.id}/feeding-territories`, body);
  const rows = await listed({ name: "Tanner's Rows", size: "notable", area: "north of the river", holder_kind: "clan", holder_clan: "Brujah" });
  const coast = await listed({ name: "Gilded Coast", size: "small", held_by: "the Prince" });
  const square = await listed({ name: "Lantern Square", size: "large", holder_kind: "rack" });

  // The three on a picture map, and on a real-world one.
  const pictured = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Painted Grounds", kind: "image" });
  const picture = await l.request.post(`/api/maps/${pictured.id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  const area = await send(l, "POST", `/api/troupes/${troupe.id}/world-maps/areas`, { west: -79.5, south: 43.6, east: -79.25, north: 43.72 });
  await expect.poll(async () => (await send(l, "GET", `/api/world-maps/areas/${area.id}`)).state).toBe("ready");
  const streets = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Street Grounds", kind: "world", view: { lat: 43.655, lon: -79.38, zoom: 13 }, tile_area_id: area.id });
  for (const [i, ground] of [rows, coast, square].entries()) {
    const x = 0.1 + i * 0.3;
    const lon = -79.39 + i * 0.01;
    await send(l, "POST", `/api/maps/${pictured.id}/areas`, { kind: "territory", territory_id: ground.id, points: [[x, 0.3], [x + 0.2, 0.3], [x + 0.2, 0.5]] });
    await send(l, "POST", `/api/maps/${streets.id}/areas`, { kind: "territory", territory_id: ground.id, points: [[lon, 43.65], [lon + 0.008, 43.65], [lon + 0.008, 43.656]] });
  }

  for (const page of [l, p]) if (isPhone(page)) await page.setViewportSize({ width: 390, height: 844 });
  const card = async (page: Page, map: string, ground: { id: string; name: string }) => {
    const tiles = map === streets.id ? tilesFrom(page) : undefined;
    await page.goto(`/troupes/${troupe.id}/map?map=${map}&territory=${ground.id}`);
    // The card opens before the real-world map is drawn, but the page answers nothing while the map's code starts (#1671).
    if (tiles) await expectStreets(page.getByRole("region", { name: "Map: Street Grounds" }), tiles);
    return page.getByRole("region", { name: ground.name, exact: true });
  };
  for (const map of [pictured.id, streets.id]) {
    // Isolde, a Brujah, is the player's only character.
    const hers = await card(p, map, rows);
    await expect(hers.getByText("Notable, 6 vessels · north of the river")).toBeVisible();
    await expect(hers.getByText("You may feed here", { exact: true })).toBeVisible();
    await p.screenshot(shots(map === pictured.id ? "territory-card-picture" : "territory-card-world"));
    // The List says the same of each.
    await p.getByRole("radio", { name: "List" }).click();
    const princes = p.getByRole("listitem", { name: "Gilded Coast" });
    await expect(princes.getByText("Small, 2 vessels", { exact: true })).toBeVisible();
    await expect(princes.getByText("Feeding here is poaching", { exact: true })).toBeVisible();
    await expect(p.getByRole("listitem", { name: "Lantern Square" }).getByText("The Rack: anyone may feed here")).toBeVisible();
  }
  // The lead has no character here: the facts alone.
  const staffs = await card(l, pictured.id, rows);
  await expect(staffs.getByText("Notable, 6 vessels · north of the river")).toBeVisible();
  await expect(staffs.getByText(/feed here|poaching/i)).toHaveCount(0);

  // With a second character, whose own ground the coast becomes, each is named; the List says the same.
  const corin = await havenVampire(p, l, troupe.id, "Corin Wexley");
  await send(l, "PUT", `/api/troupes/${troupe.id}/feeding-territories/${coast.id}`, { name: "Gilded Coast", size: "small", holder_kind: "character", holder_ids: [corin] });
  const shared = await card(p, pictured.id, coast);
  await expect(shared.getByText("Corin Wexley may feed here")).toBeVisible();
  await expect(shared.getByText("Feeding here is poaching for Isolde Farrant")).toBeVisible();
  await p.getByRole("radio", { name: "List" }).click();
  await expect(p.getByRole("listitem", { name: "Gilded Coast" }).getByText("Feeding here is poaching for Isolde Farrant")).toBeVisible();
  const row = p.getByRole("listitem", { name: "Tanner's Rows" });
  await expect(row.getByText("Notable, 6 vessels · north of the river")).toBeVisible();
  await expect(row.getByText("Corin Wexley and Isolde Farrant may feed here")).toBeVisible();
  await p.screenshot(shots("territory-list"));
});

test("maps: staff see a downtime cycle's feeding on a picture and a real-world map, from its Feeding tab or the layers, and no player does (#1626)", async ({ browser }) => {
  const custodian = await person(browser, "mapfeed-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mapfeed-lead");
  const player = await person(browser, "mapfeed-play");
  const poacher = await person(browser, "mapfeed-poac");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Hungry Quarter ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const p = player.page;
  await send(l, "PUT", `/api/troupes/${troupe.id}/feeding`, { feeding: "book", territories: true });
  const thessaly = await havenVampire(p, l, troupe.id, "Thessaly Crowe");
  const barnaby = await havenVampire(poacher.page, l, troupe.id, "Barnaby Quince");
  const linnet = await havenVampire(poacher.page, l, troupe.id, "Linnet Harrow");
  const quay = await send(l, "POST", `/api/troupes/${troupe.id}/feeding-territories`, { name: "Quayside", size: "small", holder_kind: "character", holder_ids: [thessaly] });
  const mill = await send(l, "POST", `/api/troupes/${troupe.id}/feeding-territories`, { name: "Old Mill", size: "notable", held_by: "the Prince" });

  // The Quayside on a picture map and a real-world one; the Old Mill on neither.
  const pictured = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Painted Quarter", kind: "image" });
  const picture = await l.request.post(`/api/maps/${pictured.id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  const area = await send(l, "POST", `/api/troupes/${troupe.id}/world-maps/areas`, { west: -79.5, south: 43.6, east: -79.25, north: 43.72 });
  await expect.poll(async () => (await send(l, "GET", `/api/world-maps/areas/${area.id}`)).state).toBe("ready");
  const view = { lat: 43.655, lon: -79.38, zoom: 13 };
  const streets = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Street Quarter", kind: "world", view, tile_area_id: area.id });
  const drawn = { kind: "territory", territory_id: quay.id };
  await send(l, "POST", `/api/maps/${pictured.id}/areas`, { ...drawn, points: [[0.2, 0.3], [0.8, 0.3], [0.8, 0.6], [0.2, 0.6]] });
  await send(l, "POST", `/api/maps/${pictured.id}/areas`, { kind: "district", name: "Lower Town", starts_on: "2019-03-01", points: [[0.1, 0.8], [0.4, 0.8], [0.4, 0.95]] });
  await send(l, "POST", `/api/maps/${streets.id}/areas`, { ...drawn, points: [[-79.384, 43.654], [-79.376, 43.654], [-79.376, 43.656], [-79.384, 43.656]] });

  // Thessaly feeds at home and patrols it; Barnaby and Linnet poach there, and Barnaby is caught.
  const cycle = await send(l, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Lean Winter",
    closes_at: new Date(Date.now() + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(Date.now() + 9 * 86400e3).toISOString(),
  });
  await send(l, "POST", `/api/cycles/${cycle.id}/open`);
  for (const [page, id, patrols] of [[p, thessaly, [{ territory_id: quay.id, actions: 2 }]], [poacher.page, barnaby, []], [poacher.page, linnet, []]] as const) {
    await send(page, "PUT", `/api/characters/${id}/downtime/answers`, { answers: [], feeding: { territory: quay.id, patrols } });
    await send(page, "POST", `/api/characters/${id}/downtime/submit`);
  }
  const { characters } = await send(l, "GET", `/api/cycles/${cycle.id}/feeding`);
  const caught = characters.find((c: { character_name: string }) => c.character_name === "Barnaby Quince");
  await send(l, "PUT", `/api/cycles/${cycle.id}/participants/${caught.participant_id}/feeding-answer`, { result: "half", caught_by: [thessaly] });

  for (const page of [l, p]) if (isPhone(page)) await page.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());
  // From the cycle's Feeding tab to the troupe's main map.
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/feeding`);
  await expect(l.getByText("Feeding here: Barnaby Quince, Linnet Harrow, Thessaly Crowe, more than its 2 vessels")).toBeVisible();
  await tap(l.getByRole("link", { name: "Show on the map" }));
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupe.id}/map\\?feeding=${cycle.id}$`));
  const map = l.getByRole("group", { name: "Map: Painted Quarter" });
  const plain = "Quayside, Personal domain of Thessaly Crowe";
  const quayOn = map.getByRole("button", { name: `${plain}, 3 fed here, against 2 vessels, overcrowded, poached, patrolled`, exact: true });
  await expect(quayOn).toBeVisible();
  const bar = l.getByRole("region", { name: "Feeding in a cycle" });
  await expect(bar).toContainText("Lean Winter");
  const plate = map.locator("[data-feeding]");
  await expect(plate).toHaveText("3/2");
  await expect(plate.locator("[data-sign]")).toHaveCount(3);
  // The territory with no shape is beside the map.
  const beside = l.getByRole("region", { name: "Feeding territories not on this map" }).getByRole("listitem", { name: mill.name });
  await expect(beside.getByText("No one fed here, against 6 vessels")).toBeVisible();
  await l.screenshot(shots("map-feeding-picture"));

  // A tap on the count opens the territory's card, which names everyone.
  const card = l.getByRole("region", { name: "Quayside", exact: true });
  const says = async () => {
    await expect(card.getByRole("list", { name: "Who fed here" }).getByRole("listitem")).toHaveText([
      "Barnaby Quince, poaching, caught by Thessaly Crowe",
      "Linnet Harrow, poaching, not answered yet",
      "Thessaly Crowe",
    ]);
    await expect(card.getByText("Patrolled by Thessaly Crowe (2 actions)")).toBeVisible();
    await expect(card.getByRole("link", { name: "Open the Feeding tab" })).toHaveAttribute("href", `/troupes/${troupe.id}/downtimes/${cycle.id}/feeding`);
  };
  await tap(plate);
  await says();
  await l.screenshot(shots("map-feeding-card"));
  await tap(card.getByRole("button", { name: "Close" }));

  // A day gone by has none of it, and today has it again.
  await tap(l.getByRole("button", { name: "Through time" }));
  await tap(l.getByRole("button", { name: "A month earlier" }));
  await expect(bar).toContainText("A cycle's feeding is shown on today's map only");
  await expect(map.getByRole("button", { name: plain, exact: true })).toBeVisible();
  await expect(plate).toHaveCount(0);
  await tap(l.getByRole("button", { name: "Back to today" }));
  await expect(quayOn).toBeVisible();

  // The real-world map keeps the cycle, and a tap on the count there, below the shape, opens the card.
  const tiles = tilesFrom(l);
  await l.getByRole("combobox", { name: "Map", exact: true }).selectOption({ label: "Street Quarter" });
  const world = l.getByRole("region", { name: "Map: Street Quarter" });
  await expectStreets(world, tiles);
  await expect(bar).toContainText("Lean Winter");
  await atRest(world);
  await l.screenshot(shots("map-feeding-world"));
  const middle = await onScreen(world, view, -79.38, 43.655);
  if (isPhone(l)) await l.touchscreen.tap(middle.x, middle.y + 34);
  else await l.mouse.click(middle.x, middle.y + 34);
  await says();

  // Off, and on again, among the layers.
  await tap(bar.getByRole("button", { name: "Hide feeding" }));
  await expect(bar).toHaveCount(0);
  await expect(card.getByText(/fed here/)).toHaveCount(0);
  await tap(card.getByRole("button", { name: "Close" }));
  await openLayers(l);
  await l.getByRole("combobox", { name: "Feeding in a cycle" }).selectOption({ label: "Lean Winter" });
  if (isNarrow(l)) await tap(l.getByRole("dialog", { name: "Layers" }).getByRole("button", { name: "Close" }));
  await expect(bar).toContainText("Lean Winter");

  // The view as a player hasn't it; nor has a player, whatever address they open, and the server refuses them.
  await l.goto(`/troupes/${troupe.id}/map?feeding=${cycle.id}&as=${(await send(p, "GET", "/api/auth/me")).id}`);
  await expect(l.getByRole("status", { name: "Whose map this is" })).toBeVisible();
  await p.goto(`/troupes/${troupe.id}/map?feeding=${cycle.id}`);
  for (const page of [l, p]) {
    const shape = page.getByRole("group", { name: "Map: Painted Quarter" }).getByRole("button", { name: /^Quayside, / });
    await expect(shape).toBeVisible();
    await expect(shape).not.toHaveAttribute("aria-label", /fed here/);
    await expect(page.locator("[data-feeding]")).toHaveCount(0);
    await expect(page.getByText(/fed here|patrolled|Lean Winter/i)).toHaveCount(0);
    await expect((await openLayers(page)).getByRole("switch", { name: "Feeding territories" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Feeding in a cycle" })).toHaveCount(0);
  }
  expect((await p.request.get(`/api/cycles/${cycle.id}/feeding/territories`)).status()).toBe(403);
});

test("maps: staff see who controls each location on a picture map, by its flag, card and Controlled by, now and through time, and its controller's player none of it (#1655)", async ({ browser }) => {
  const custodian = await person(browser, "whoserooms-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "whoserooms-lead");
  const player = await person(browser, "whoserooms-play");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Whose Rooms ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const p = player.page;
  const isolde = await havenVampire(p, l, troupe.id, "Isolde Marsh");
  const { id } = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "The held city", kind: "image" });
  const picture = await l.request.post(`/api/maps/${id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  // A theatre Isolde shares, which was Corwin's; a mill of Corwin's; and a yard nobody controls.
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const place = async (x: number, y: number, body: object) => {
    const made = await send(l, "POST", `/api/troupes/${troupe.id}/locations`, body);
    await send(l, "POST", `/api/maps/${id}/pins`, { x, y, location_id: made.id });
    return made.id as string;
  };
  const theatre = await place(0.3, 0.75, { name: "Lyric Theatre", pin_type: "theatre", control: "character", controller_id: isolde, joint_name: "Corwin Tate" });
  await send(l, "POST", `/api/locations/${theatre}/holders`, { kind: "people", starts_on: daysAgo(300), ends_on: daysAgo(100), people: [{ name: "Corwin Tate" }] });
  await place(0.7, 0.75, { name: "Tate's Mill", control: "named", controller_name: "Corwin Tate" });
  await place(0.5, 0.9, { name: "Empty Yard" });
  await send(l, "PATCH", `/api/troupes/${troupe.id}`, { map_past: true });
  for (const page of [l, p]) if (isPhone(page)) await page.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());

  let asked = 0;
  l.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith(`/api/maps/${id}`) && !r.url().includes("/image")) asked += 1;
  });
  await l.goto(`/troupes/${troupe.id}/map`);
  const map = l.getByRole("group", { name: "Map: The held city" });
  const shared = map.getByRole("button", { name: "Lyric Theatre, Location · Theatre, controlled by Isolde Marsh (Brujah), jointly with Corwin Tate", exact: true });
  const mill = map.getByRole("button", { name: "Tate's Mill, Location, controlled by Corwin Tate", exact: true });
  const yard = map.getByRole("button", { name: "Empty Yard, Location", exact: true });
  await expect(shared.locator("[data-flag]")).toHaveCount(2);
  await expect(mill.locator("[data-flag=empty]")).toHaveCount(1);
  await expect(yard.locator("[data-flag]")).toHaveCount(0);
  await l.screenshot(shots("map-control-picture"));
  await tap(shared);
  const card = l.getByRole("region", { name: "Lyric Theatre" });
  await expect(card.getByText("Controlled by Isolde Marsh (Brujah), jointly with Corwin Tate")).toBeVisible();
  await l.screenshot(shots("map-control-card"));
  await tap(card.getByRole("button", { name: "Close" }));

  // Only what Isolde holds; before her, it was Corwin's alone, all from one more request.
  await openLayers(l);
  await l.getByRole("combobox", { name: "Controlled by" }).selectOption({ label: "Isolde Marsh" });
  await l.screenshot(shots("map-control-layers"));
  if (isNarrow(l)) await tap(l.getByRole("dialog", { name: "Layers" }).getByRole("button", { name: "Close" }));
  const bar = l.getByRole("region", { name: "Controlled by" });
  await expect(bar).toContainText("Only what Isolde Marsh controls: 1 location");
  await expect(shared).toBeVisible();
  await expect(mill).toHaveCount(0);
  const before = asked;
  await tap(l.getByRole("button", { name: "Through time" }));
  await l.getByLabel("Or go to a day").fill(daysAgo(200));
  await expect(bar).toContainText("nothing on this map");
  await tap(bar.getByRole("button", { name: "Show every location" }));
  await expect(map.getByRole("button", { name: "Lyric Theatre, Location · Theatre, controlled by Corwin Tate", exact: true })).toBeVisible();
  await expect(yard).toBeVisible();
  await tap(l.getByRole("button", { name: "Play", exact: true }));
  await expect(l.getByRole("slider", { name: "Date" })).toHaveAttribute("aria-valuetext", "Today", { timeout: 20_000 });
  await expect(shared).toBeVisible();
  expect(asked).toBe(before + 1);

  // Isolde's player has their theatre as theirs, and nothing of who shares it or had it before.
  const sent = [p.waitForResponse((r) => r.url().endsWith(`/api/maps/${id}`)), p.waitForResponse((r) => r.url().endsWith(`/api/maps/${id}/past`))];
  await p.goto(`/troupes/${troupe.id}/map`);
  await expect(p.getByRole("button", { name: "Lyric Theatre, A location your character controls · Theatre", exact: true })).toBeVisible();
  await tap(p.getByRole("button", { name: "Through time" }));
  for (const answer of sent) {
    const said = await (await answer).text();
    for (const hidden of ["Corwin", "Tate", daysAgo(300), daysAgo(100)]) expect(said).not.toContain(hidden);
  }
  await expect(p.locator("[data-flag]")).toHaveCount(0);
  await openLayers(p);
  await expect(p.getByRole("combobox", { name: "Controlled by" })).toHaveCount(0);
});

test("maps: staff see who controls a location on a real-world map by its flag, and who did on a day gone by (#1655)", async ({ browser }) => {
  const custodian = await person(browser, "heldstreets-cus");
  const lead = await person(browser, "heldstreets-lea");
  const { l, drawn, tap, tapAt, saved } = await atWorldMap(custodian, lead, `Held Streets ${run}`, { location: "Spire Hotel" });
  const { id, troupe_id } = (await saved()) as unknown as { id: string; troupe_id: string };
  const [hotel] = await send(l, "GET", `/api/troupes/${troupe_id}/locations`);
  await send(l, "PATCH", `/api/locations/${hotel.id}`, { control: "named", controller_name: "Odile Renn", joint_name: "Father Pike" });
  await send(l, "POST", `/api/locations/${hotel.id}/holders`, { kind: "people", starts_on: "1987-01-01", ends_on: "2004-06-01", people: [{ name: "Baron Teague" }] });
  await send(l, "POST", `/api/maps/${id}/pins`, { x: -79.38, y: 43.655, location_id: hotel.id });
  const tiles = tilesFrom(l);
  await l.reload();
  await expectStreets(drawn, tiles);
  await atRest(drawn);
  await l.screenshot(shots("map-control-world"));

  // A tap on the flags, clear of the pin's own 44 px, is a tap on the pin.
  await tapAt(6, -26);
  const card = l.getByRole("region", { name: "Spire Hotel" });
  await expect(card.getByText("Controlled by Odile Renn, jointly with Father Pike")).toBeVisible();
  await tap(card.getByRole("button", { name: "Close" }));
  await tap(l.getByRole("button", { name: "Through time" }));
  await l.getByLabel("Or go to a day").fill("1994-03-05");
  await expect(l.getByRole("region", { name: "Through time" })).toContainText("1994");
  await atRest(drawn);
  await tapAt(0, 0);
  await expect(card.getByText("Controlled by Baron Teague, since 1 Jan 1987")).toBeVisible();
  await l.screenshot(shots("map-control-world-past"));
});

test("maps: a location fades up to its end date, then leaves the players' maps, and is kept on the list as ended, on a picture and a real-world map (#1637)", async ({ browser }) => {
  const custodian = await person(browser, "mapdates-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mapdates-lead");
  const player = await person(browser, "mapdates-play");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Cinder Row ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const p = player.page;
  // A player in the troupe: an NPC given to them.
  const npc = await send(l, "POST", `/api/troupes/${troupe.id}/npcs`, { name: "Maren Ashdown", wizard: false });
  const given = await l.request.post(`/api/characters/${npc.id}/give-to-player`, { headers: HEADERS, data: { handle: player.handle, carried_xp: 0, carried_reason: "" } });
  expect(given.status(), await given.text()).toBe(204);
  const bar = await send(l, "POST", `/api/troupes/${troupe.id}/locations`, { name: "Ruby's Bar", elysium_since: 1998 });

  // Its pin on a picture map, and in the middle of a real-world one.
  const pictured = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Painted Row", kind: "image" });
  const picture = await l.request.post(`/api/maps/${pictured.id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  const area = await send(l, "POST", `/api/troupes/${troupe.id}/world-maps/areas`, { west: -79.5, south: 43.6, east: -79.25, north: 43.72 });
  await expect.poll(async () => (await send(l, "GET", `/api/world-maps/areas/${area.id}`)).state).toBe("ready");
  const streets = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Street Row", kind: "world", view: { lat: 43.655, lon: -79.38, zoom: 14 }, tile_area_id: area.id });
  await send(l, "POST", `/api/maps/${pictured.id}/pins`, { x: 0.5, y: 0.6, location_id: bar.id });
  await send(l, "POST", `/api/maps/${streets.id}/pins`, { x: -79.38, y: 43.655, location_id: bar.id });

  for (const page of [l, p]) if (isPhone(page)) await page.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());
  const daysOn = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

  // From its pin's panel: it ends in ten days, fading over sixty. Undo takes both off, and it is as it was.
  await l.goto(`/troupes/${troupe.id}/map?map=${pictured.id}`);
  const drawn = l.getByRole("group", { name: "Map: Painted Row" });
  await tap(l.getByRole("button", { name: "Edit the map" }));
  await tap(drawn.getByRole("button", { name: "Ruby's Bar, Elysium", exact: true }));
  const dates = l.getByRole("form", { name: "Dates of Ruby's Bar" });
  const set = async () => {
    await dates.getByLabel("Ends on").fill(daysOn(10));
    await dates.getByLabel("Days it fades over").fill("60");
    await tap(dates.getByRole("button", { name: "Save the dates" }));
    await expect(drawn.getByRole("button", { name: "Ruby's Bar, Elysium, fading" })).toBeVisible();
  };
  await set();
  await l.screenshot(shots("map-dates-form"));
  await tap(l.getByRole("button", { name: "Undo" }));
  await expect(drawn.getByRole("button", { name: "Ruby's Bar, Elysium", exact: true })).toBeVisible();
  await expect(dates.getByLabel("Ends on")).toHaveValue("");
  await set();

  // What is typed while the map is read again after the save stays, and saves in its turn (#1706).
  let answer = () => {};
  const held = new Promise<void>((go) => (answer = go));
  await l.route(`**/api/maps/${pictured.id}`, async (route) => {
    await held;
    await route.continue();
  });
  const fade = dates.getByLabel("Days it fades over");
  const saveDates = dates.getByRole("button", { name: "Save the dates" });
  await fade.fill("50");
  const reading = l.waitForRequest((r) => r.url().endsWith(`/api/maps/${pictured.id}`));
  await tap(saveDates);
  await reading;
  await fade.fill("60");
  answer();
  await expect(saveDates).toBeEnabled();
  await expect(fade).toHaveValue("60");
  await tap(saveDates);
  await expect.poll(async () => (await send(l, "GET", `/api/locations/${bar.id}`)).fade_days).toBe(60);

  // The player sees it fainter, taps it as ever, and is told in words when it ends.
  await p.goto(`/troupes/${troupe.id}/map?map=${pictured.id}`);
  const faint = p.getByRole("group", { name: "Map: Painted Row" }).getByRole("button", { name: "Ruby's Bar, Elysium, fading" });
  await expect(faint.locator("g[opacity]")).toHaveCount(1);
  const card = p.getByRole("region", { name: "Ruby's Bar", exact: true });
  if (isPhone(p)) await faint.tap();
  else await faint.click();
  await expect(card.getByText(/^Ends on /)).toBeVisible();
  await p.screenshot(shots("map-fading-picture"));
  const world = p.getByRole("region", { name: "Map: Street Row" });
  const tiles = tilesFrom(p);
  await p.goto(`/troupes/${troupe.id}/map?map=${streets.id}`);
  await expectStreets(world, tiles);
  await toMiddle(world);
  const box = (await world.boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  if (isPhone(p)) await p.touchscreen.tap(middle.x, middle.y);
  else await p.mouse.click(middle.x, middle.y);
  await expect(card.getByText("Elysium, fading", { exact: true })).toBeVisible();
  await expect(card.getByText(/^Ends on /)).toBeVisible();
  await p.screenshot(shots("map-fading-world"));

  // It burnt down two days ago, staff say on its own page: it is marked as ended there and on the list.
  await l.goto(`/troupes/${troupe.id}/locations/${bar.id}`);
  await dates.getByLabel("Ends on").fill(daysOn(-2));
  await tap(dates.getByRole("button", { name: "Save the dates" }));
  await expect(l.getByText("Saved the dates of Ruby's Bar. It has ended, so it's off today's map, and kept.")).toBeVisible();
  await expect(l.getByText("Ended", { exact: true })).toBeVisible();
  await l.screenshot(shots("location-ended"));

  // Neither map sends the player anything of it.
  for (const map of [pictured, streets]) expect(JSON.stringify(await send(p, "GET", `/api/maps/${map.id}`))).not.toContain("Ruby");
  await p.goto(`/troupes/${troupe.id}/map?map=${pictured.id}`);
  await expect(p.getByRole("group", { name: "Map: Painted Row" })).toBeVisible();
  await expect(p.getByRole("button", { name: /Ruby's Bar/ })).toHaveCount(0);

  // Staff's has it once they ask for what has ended.
  await l.goto(`/troupes/${troupe.id}/map?map=${pictured.id}&view=list`);
  const kept = l.getByRole("listitem", { name: "Ruby's Bar" });
  if (isNarrow(l)) await tap(l.getByRole("button", { name: "Layers" }));
  const past = l.getByRole("switch", { name: "Show what has ended" });
  await expect(past).toBeVisible();
  await expect(kept).toHaveCount(0);
  await tap(past);
  if (isNarrow(l)) await tap(l.getByRole("dialog", { name: "Layers" }).getByRole("button", { name: "Close" }));
  await expect(kept.getByText("Elysium, ended", { exact: true })).toBeVisible();
  await expect(kept.getByText(/^Ended on /)).toBeVisible();
  await l.screenshot(shots("map-ended-list"));
});

test("maps: staff keep who held a location and a territory before, and draw a claim's older border, and a narrator, as a player, is told of none (#1638)", async ({ browser }) => {
  const custodian = await person(browser, "wasours-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "wasours-lead");
  const narrator = await person(browser, "wasours-narr");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Former Grounds ${run}`, lead_handle: lead.handle });
  const l = lead.page;
  const p = narrator.page;
  await send(l, "PUT", `/api/troupes/${troupe.id}/feeding`, { feeding: "book", territories: true });
  await send(l, "PUT", `/api/troupes/${troupe.id}/staff`, { handle: narrator.handle, role: "narrator" });
  const chantry = await send(l, "POST", `/api/troupes/${troupe.id}/locations`, { name: "The Chantry", control: "named", controller_name: "Regent Voss" });
  const ground = await send(l, "POST", `/api/troupes/${troupe.id}/feeding-territories`, { name: "Candle Row", size: "small", holder_kind: "rack" });
  const city = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "The old walls", kind: "image" });
  const picture = await l.request.post(`/api/maps/${city.id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  const claimed = await send(l, "POST", `/api/maps/${city.id}/areas`, { kind: "claim", name: "The Walls", claimant: "sect", claimant_name: "Camarilla", points: [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]] });
  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());

  // On the location's page: who holds it now, and an older holder by name, taken back and added again.
  await l.goto(`/troupes/${troupe.id}/locations/${chantry.id}`);
  const held = l.getByRole("list", { name: "Who has held The Chantry" });
  await expect(held.getByRole("listitem", { name: "Regent Voss" })).toContainText("Now, start not known");
  const addTremere = async () => {
    await tap(l.getByRole("button", { name: "Add an older holder" }));
    const form = l.getByRole("form", { name: "Add an older holder" });
    await form.getByLabel("Who held it").fill("the Tremere");
    await tap(l.getByRole("option", { name: /the Tremere/ }));
    await form.getByLabel("From").fill("1987-01-01");
    await form.getByLabel("Until").fill("2004-06-01");
    await tap(form.getByRole("button", { name: "Add", exact: true }));
    await expect(l.getByText("Added the Tremere to who has held The Chantry.")).toBeVisible();
  };
  await addTremere();
  const tremere = held.getByRole("listitem", { name: "the Tremere" });
  await expect(tremere).toContainText("1987");
  await tap(l.getByRole("button", { name: "Undo" }));
  await expect(tremere).toHaveCount(0);
  await addTremere();
  await expect(tremere).toContainText("2004");
  await held.scrollIntoViewIfNeeded();
  await l.screenshot(shots("location-past-holders"));

  // On the territory's row: a clan held it once.
  await l.goto(`/troupes/${troupe.id}/feeding-territories`);
  await tap(l.getByRole("button", { name: "Past holders of Candle Row" }));
  await tap(l.getByRole("button", { name: "Add an older holder" }));
  const form = l.getByRole("form", { name: "Add an older holder" });
  await form.getByLabel("Held by").selectOption("clan");
  await form.getByLabel("Clan").selectOption("Toreador");
  await form.getByLabel("Until").fill("2004-06-01");
  await tap(form.getByRole("button", { name: "Add", exact: true }));
  const rowHeld = l.getByRole("list", { name: "Who has held Candle Row" });
  await expect(rowHeld.getByRole("listitem")).toHaveCount(2);
  await expect(rowHeld.getByRole("listitem", { name: "the Toreador" })).toContainText("start not known");
  await l.screenshot(shots("territory-past-holders"));

  // On the map: an older border, drawn as any area is.
  await l.goto(`/troupes/${troupe.id}/map`);
  const drawn = l.getByRole("group", { name: "Map: The old walls" });
  await tap(l.getByRole("button", { name: "Edit the map" }));
  await tap(drawn.getByRole("button", { name: /^The Walls, / }));
  await tap(l.getByRole("button", { name: "Draw an older border" }));
  const at = async (x: number, y: number) => {
    await toMiddle(drawn);
    const box = (await drawn.locator("image").first().boundingBox())!;
    const point = { x: box.x + x * box.width, y: box.y + y * box.height };
    if (isPhone(l)) await l.touchscreen.tap(point.x, point.y);
    else await l.mouse.click(point.x, point.y);
  };
  for (const [i, [x, y]] of ([[0.3, 0.3], [0.7, 0.3], [0.5, 0.6]] as const).entries()) {
    await at(x, y);
    await expect(l.getByText(i < 2 ? `: ${i + 1} of at least 3.` : "3 points. Tap the first point")).toBeVisible();
  }
  await at(0.3, 0.3);
  const older = l.getByRole("form", { name: "The older border" });
  await older.getByLabel("Until").fill("2004-06-01");
  // Who claimed it then, offered as the claim is now (#1640).
  await expect(older.getByLabel("Claimed by")).toHaveValue("sect");
  await older.getByLabel("Claimed by").selectOption("named");
  await older.getByLabel("Who", { exact: true }).fill("Prince Alder");
  await tap(older.getByRole("button", { name: "Save the older border" }));
  const borders = l.getByRole("region", { name: "The Walls" }).getByRole("list", { name: "Borders" });
  await expect(borders.getByRole("listitem")).toHaveCount(2);
  await expect(borders.getByRole("listitem").nth(1)).toContainText("Prince Alder");
  await borders.scrollIntoViewIfNeeded();
  await l.screenshot(shots("claim-past-borders"));

  // A narrator sees of the city what a player does: the list of territories, and none of this.
  await p.goto(`/troupes/${troupe.id}/feeding-territories`);
  await expect(p.getByText("Candle Row")).toBeVisible();
  await expect(p.getByRole("button", { name: /^Past holders/ })).toHaveCount(0);
  const [claim] = claimed.areas;
  for (const url of [`/api/locations/${chantry.id}/holders`, `/api/troupes/${troupe.id}/feeding-territories/${ground.id}/holders`, `/api/maps/${city.id}/areas/${claim.id}/borders`])
    expect([403, 404]).toContain((await p.request.get(url)).status());
});

test("maps: staff change a territory's name, size, area and holder on the map, and revoke it there, each with Undo, seen on the list and by a player (#1622)", async ({ browser }) => {
  const custodian = await person(browser, "terredit-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "terredit-lead");
  const player = await person(browser, "terredit-play");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Changed Grounds ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const p = player.page;
  await send(l, "PUT", `/api/troupes/${troupe.id}/feeding`, { feeding: "book", territories: true });
  await havenVampire(p, l, troupe.id, "Isaura Quint");
  const listUrl = `/api/troupes/${troupe.id}/feeding-territories`;
  const made = await send(l, "POST", listUrl, { name: "Glass Yard", size: "small", area: "Behind the station", holder_kind: "named", held_by: "The Glaziers" });
  const city = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "The glassworks", kind: "image" });
  const picture = await l.request.post(`/api/maps/${city.id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  await send(l, "POST", `/api/maps/${city.id}/areas`, { kind: "territory", territory_id: made.id, points: [[0.2, 0.3], [0.6, 0.3], [0.6, 0.6], [0.2, 0.6]] });
  const facts = async () => {
    const [t] = await send(l, "GET", listUrl);
    return t && [t.name, t.size, t.area, t.holder_kind, t.holder_words];
  };
  const before = ["Glass Yard", "small", "Behind the station", "named", "The Glaziers"];

  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());
  await l.goto(`/troupes/${troupe.id}/map`);
  const drawn = l.getByRole("group", { name: "Map: The glassworks" });
  await tap(l.getByRole("button", { name: "Edit the map" }));
  await tap(drawn.getByRole("button", { name: /^Glass Yard, / }));

  // All of it at once, with the list's form.
  const form = l.getByRole("form", { name: "About Glass Yard" });
  await form.getByLabel("Name", { exact: true }).fill("Mirror Court");
  await form.getByLabel("Size").selectOption("large");
  await form.getByLabel("Where it is").fill("Past the canal");
  await form.getByLabel("Assigned to").selectOption("clan");
  await form.getByLabel("Clan").selectOption("Toreador");
  for (const label of ["Name", "Size", "Where it is", "Assigned to"]) {
    expect((await form.getByLabel(label, { exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await l.screenshot(shots("map-territory-changed"));
  await tap(form.getByRole("button", { name: "Save", exact: true }));
  await expect(l.getByText("Saved Mirror Court.")).toBeVisible();
  await expect(drawn.getByRole("button", { name: "Mirror Court, Feeding territory of the Toreador" })).toBeVisible();
  expect(await facts()).toEqual(["Mirror Court", "large", "Past the canal", "clan", "the Toreador"]);
  // Undo puts back all of it, the words that name its holder too.
  await tap(l.getByRole("button", { name: "Undo" }));
  await expect(drawn.getByRole("button", { name: /^Glass Yard, / })).toBeVisible();
  expect(await facts()).toEqual(before);

  // Changed again, it is on the list as it is now.
  const panel = l.getByRole("region", { name: "Glass Yard" });
  await panel.getByLabel("Size").selectOption("notable");
  await tap(panel.getByRole("button", { name: "Save", exact: true }));
  await expect(l.getByText("Saved Glass Yard.")).toBeVisible();
  // Its card, once they are done, says so at once.
  await tap(l.getByRole("toolbar", { name: "Map tools" }).getByRole("button", { name: "Done" }));
  await expect(panel.getByText("Notable, 6 vessels · Behind the station")).toBeVisible();
  await tap(panel.getByRole("link", { name: "Open the feeding territories" }));
  await expect(l.getByRole("region", { name: "Feeding territories" }).getByText("Notable, 6 vessels · Behind the station")).toBeVisible();

  // Revoked on the map, it leaves the player's map and the list; Undo puts back both.
  await p.goto(`/troupes/${troupe.id}/map`);
  const theirs = p.getByRole("group", { name: "Map: The glassworks" }).getByRole("button", { name: /^Glass Yard, / });
  await expect(theirs).toBeVisible();
  await l.goto(`/troupes/${troupe.id}/map`);
  await tap(l.getByRole("button", { name: "Edit the map" }));
  await tap(drawn.getByRole("button", { name: /^Glass Yard, / }));
  await expect(panel.getByText(/it leaves the list of feeding territories and every map\./)).toBeVisible();
  await tap(panel.getByRole("button", { name: "Revoke it" }));
  await expect(l.getByText("Revoked Glass Yard: it's off the list of feeding territories and every map.")).toBeVisible();
  expect(await facts()).toBeUndefined();
  await p.reload();
  await expect(p.getByRole("group", { name: "Map: The glassworks" })).toBeVisible();
  await expect(theirs).toHaveCount(0);
  await tap(l.getByRole("button", { name: "Undo" }));
  await expect(l.getByText("Undone.")).toBeVisible();
  expect(await facts()).toEqual(["Glass Yard", "notable", ...before.slice(2)]);
  await p.reload();
  await expect(theirs).toBeVisible();
});

test("maps: a storyteller says where a news story happened, and a player finds it there with the others at that spot, by touch and keyboard, until it is taken down (#1639)", async ({ browser }) => {
  const custodian = await person(browser, "mapnews-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mapnews-lead");
  const player = await person(browser, "mapnews-play");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Newsprint Row ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const p = player.page;
  const npc = await send(l, "POST", `/api/troupes/${troupe.id}/npcs`, { name: "Edda Marlowe", wizard: false });
  const given = await l.request.post(`/api/characters/${npc.id}/give-to-player`, { headers: HEADERS, data: { handle: player.handle, carried_xp: 0, carried_reason: "" } });
  expect(given.status(), await given.text()).toBe(204);
  const { id } = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "The city", kind: "image" });
  const picture = await l.request.post(`/api/maps/${id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  // A story in the middle of the map already, and a pin under it.
  const agency = await send(l, "POST", `/api/troupes/${troupe.id}/agencies`, { name: "The Tide Table", colour: "#204080" });
  const smoke = await send(l, "POST", `/api/troupes/${troupe.id}/posts`, { agency_id: agency.id, title: "Smoke seen", body: "At dusk.", place: { map_id: id, point: [0.5, 0.5], fades: false } });
  await send(l, "POST", `/api/posts/${smoke.id}/publish`, {});
  await send(l, "POST", `/api/maps/${id}/pins`, { x: 0.5, y: 0.5, label: "Ropewalk", public: true });
  for (const page of [l, p]) if (isPhone(page)) await page.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(target.page()) ? target.tap() : target.click());

  // Off until the troupe switches it on: the player's map has none of it.
  expect(JSON.stringify(await send(p, "GET", `/api/maps/${id}`))).not.toContain("Smoke");
  await l.goto(`/troupes/${troupe.id}/setup/world#setting-map-news`);
  const card = l.locator("#setting-map-news");
  await tap(card.getByLabel("Show news stories on the map"));
  await card.getByLabel("Days a story fades over").fill("60");
  await tap(card.getByRole("button", { name: "Save" }));
  await expect(l.getByText("Saved.")).toBeVisible();
  await l.screenshot(shots("map-news-setup"));

  // The lead writes one, and taps where it happened.
  await l.goto(`/troupes/${troupe.id}/news/write`);
  await l.getByLabel("Headline").fill("Fire at the ropewalk");
  const where = l.getByRole("region", { name: "Where it happened" });
  await expect(where.getByText(/Everyone who can read the story will see the place/)).toBeVisible();
  await tap(where.getByRole("button", { name: "Put it on the map" }));
  const small = where.getByRole("group", { name: "Map: The city" });
  await toMiddle(small);
  const box = (await small.boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  if (isPhone(l)) await l.touchscreen.tap(middle.x, middle.y);
  else await l.mouse.click(middle.x, middle.y);
  await expect(small.getByRole("button", { name: "Fire at the ropewalk, News story, The Tide Table" })).toBeVisible();
  await expect(where.getByRole("radio", { name: "Fades over 60 days, as the troupe's stories do" })).toBeChecked();
  await l.screenshot(shots("map-news-form"));
  await tap(l.getByRole("button", { name: "Publish now" }));
  await expect(l.getByRole("heading", { name: "Fire at the ropewalk" })).toBeVisible();

  // The player taps the mark: both stories there, each with its way in; and the pin below it is its own.
  await p.goto(`/troupes/${troupe.id}/map`);
  const drawn = p.getByRole("group", { name: "Map: The city" });
  const mark = drawn.getByRole("button", { name: "2 news stories: Fire at the ropewalk and Smoke seen" });
  await tap(mark);
  const both = p.getByRole("region", { name: "2 news stories here" });
  await expect(both.getByRole("listitem")).toHaveText([/Fire at the ropewalk.*The Tide Table/, /Smoke seen.*The Tide Table/]);
  await p.screenshot(shots("map-news-card"));
  await both.getByRole("button", { name: "Close" }).click();
  await tap(drawn.getByRole("button", { name: "Ropewalk, Labelled point" }));
  await expect(p.getByRole("region", { name: "Ropewalk" })).toBeVisible();
  // The same from the keyboard, to the story itself.
  await mark.press("Enter");
  await both.getByRole("link", { name: "Read the story: Fire at the ropewalk" }).press("Enter");
  await expect(p).toHaveURL(new RegExp(`/troupes/${troupe.id}/news/[0-9a-f-]+$`));
  await expect(p.getByRole("heading", { name: "Fire at the ropewalk" })).toBeVisible();

  // Taken down, it leaves the map.
  await send(l, "POST", `/api/posts/${p.url().split("/").pop()}/unpublish`);
  await p.goto(`/troupes/${troupe.id}/map`);
  await expect(drawn.getByRole("button", { name: "Smoke seen, News story, The Tide Table" })).toBeVisible();
  await expect(drawn.getByRole("button", { name: /Fire at the ropewalk/ })).toHaveCount(0);
});

test("maps: staff look back through a picture map by keyboard and Play, all from one request, and a player only once the troupe lets them, never at a secret (#1640)", async ({ browser }) => {
  const custodian = await person(browser, "backwards-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "backwards-lead");
  const player = await person(browser, "backwards-play");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Bygone Wards ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const p = player.page;
  const npc = await send(l, "POST", `/api/troupes/${troupe.id}/npcs`, { name: "Linnet Farrow", wizard: false });
  const given = await l.request.post(`/api/characters/${npc.id}/give-to-player`, { headers: HEADERS, data: { handle: player.handle, carried_xp: 0, carried_reason: "" } });
  expect(given.status(), await given.text()).toBe(204);
  const { id } = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "The bygone city", kind: "image" });
  const picture = await l.request.post(`/api/maps/${id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  // A claim that was a regent's, smaller; a secret one; and a kiln since gone.
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const drawnOn = async (area: object, older: object) => {
    const { areas } = await send(l, "POST", `/api/maps/${id}/areas`, { kind: "claim", claimant: "sect", ...area });
    const made = areas.find((a: { name: string }) => a.name === (area as { name: string }).name);
    await send(l, "POST", `/api/maps/${id}/areas/${made.id}/borders`, { claimant: "named", public: true, ...older });
  };
  await drawnOn(
    { name: "The Ward", claimant_name: "Camarilla", points: [[0.1, 0.2], [0.9, 0.2], [0.9, 0.8], [0.1, 0.8]] },
    { claimant_name: "Regent Ashby", claimant_sect: "Anarch", starts_on: daysAgo(200), ends_on: daysAgo(100), points: [[0.1, 0.2], [0.5, 0.2], [0.5, 0.8], [0.1, 0.8]] },
  );
  await drawnOn(
    { name: "Hushed Yard", claimant_name: "Sabbat", public: false, points: [[0.6, 0.85], [0.9, 0.85], [0.9, 0.95]] },
    { claimant_name: "Nobody's Friend", starts_on: daysAgo(260), ends_on: daysAgo(50), points: [[0.6, 0.85], [0.9, 0.85], [0.9, 0.95]] },
  );
  await send(l, "POST", `/api/maps/${id}/pins`, { x: 0.7, y: 0.5, label: "The Kiln", public: true, starts_on: daysAgo(200), ends_on: daysAgo(100) });
  for (const page of [l, p]) if (isPhone(page)) await page.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(target.page()) ? target.tap() : target.click());

  // A player isn't offered it, and asking for it anyway is refused.
  const drawn = (page: Page) => page.getByRole("group", { name: "Map: The bygone city" });
  await p.goto(`/troupes/${troupe.id}/map`);
  await expect(drawn(p).getByRole("button", { name: "The Ward, Domain claimed by Camarilla" })).toBeVisible();
  await expect(p.getByRole("button", { name: "Through time" })).toHaveCount(0);
  expect((await p.request.get(`/api/maps/${id}/past`)).status()).toBe(403);

  // Staff go back to the first day with the keyboard, and Play runs on from there.
  let asked = 0;
  l.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith(`/api/maps/${id}`) && !r.url().includes("/image")) asked += 1;
  });
  await l.goto(`/troupes/${troupe.id}/map`);
  await tap(l.getByRole("button", { name: "Through time" }));
  const slider = l.getByRole("slider", { name: "Date" });
  await expect(slider).toHaveAttribute("aria-valuetext", "Today");
  await expect(l.getByRole("button", { name: "Edit the map" })).toBeVisible();
  const before = asked;
  await slider.press("Home");
  await expect(drawn(l).getByRole("button", { name: "Hushed Yard, Domain claimed by Nobody's Friend" })).toBeVisible();
  await expect(drawn(l).getByRole("button", { name: /^The Ward, / })).toHaveCount(0);
  await expect(l.getByRole("button", { name: "Edit the map" })).toHaveCount(0);
  await tap(l.getByRole("button", { name: "Play", exact: true }));
  await expect(drawn(l).getByRole("button", { name: "The Ward, Domain claimed by Regent Ashby" })).toBeVisible();
  await tap(l.getByRole("button", { name: "Pause" }));
  const paused = await slider.getAttribute("aria-valuetext");
  await l.screenshot(shots("map-past-staff"));
  await l.waitForTimeout(1000);
  await expect(slider).toHaveAttribute("aria-valuetext", paused!);
  await tap(l.getByRole("button", { name: "Play", exact: true }));
  await expect(slider).toHaveAttribute("aria-valuetext", "Today", { timeout: 20_000 });
  await expect(drawn(l).getByRole("button", { name: "The Ward, Domain claimed by Camarilla" })).toBeVisible();
  await expect(drawn(l).getByRole("button", { name: /^The Kiln/ })).toHaveCount(0);
  expect(asked).toBe(before);

  // Staff let players look back.
  await send(l, "PATCH", `/api/troupes/${troupe.id}`, { map_past: true });

  // The player's slider begins with what they may know of, and nothing sent speaks of the rest.
  const answer = p.waitForResponse((r) => r.url().endsWith(`/api/maps/${id}/past`));
  await p.reload();
  await tap(p.getByRole("button", { name: "Through time" }));
  const sent = await (await answer).text();
  for (const hidden of ["Hushed", "Nobody", daysAgo(260)]) expect(sent).not.toContain(hidden);
  expect(JSON.parse(sent).earliest).toBe(daysAgo(200));
  await p.getByRole("slider", { name: "Date" }).press("Home");
  const then = drawn(p).getByRole("button", { name: "The Ward, Domain claimed by Regent Ashby" });
  await expect(then).toBeVisible();
  await expect(drawn(p).getByRole("button", { name: /^The Kiln/ })).toBeVisible();
  await p.screenshot(shots("map-past-player"));
  await tap(p.getByRole("button", { name: "Back to today" }));
  await expect(drawn(p).getByRole("button", { name: "The Ward, Domain claimed by Camarilla" })).toBeVisible();
  await expect(then).toHaveCount(0);
});

/**
 * Brings a map to the middle of the screen, and waits until it rests there. Finishing a shape,
 * or choosing where a pin goes, scrolls the panel under the map into view smoothly, and on a
 * busy machine that can end after this scroll and undo it (#1584): so it is done again until
 * the map has stayed put for some frames.
 */
async function toMiddle(map: Locator) {
  await map.evaluate(async (el) => {
    for (let still = 0; still < 5; ) {
      el.scrollIntoView({ block: "center" });
      const { top } = el.getBoundingClientRect();
      await new Promise(requestAnimationFrame);
      still = Math.abs(el.getBoundingClientRect().top - top) < 1 ? still + 1 : 0;
    }
  });
}

/**
 * Puts the mouse over a pin that can be dragged on a real-world map, once it is drawn there:
 * the pointer changes over it, as a person sees. The app says a pin is placed a moment before
 * MapLibre has drawn it, and a press made in between pans the map (#1584).
 */
async function overPin(map: Locator, where: () => Promise<{ x: number; y: number }>) {
  const { mouse } = map.page();
  let point = { x: 0, y: 0 };
  await expect(async () => {
    point = await where();
    await mouse.move(point.x - 60, point.y);
    await mouse.move(point.x, point.y);
    expect(await map.locator("canvas").evaluate((el) => el.style.cursor)).toBe("move");
  }).toPass();
  return point;
}

/**
 * A real-world map's canvas, drawn: the tiles from Horatio's own server, and enough of the city on it to be more than a blank.
 * Wait for it each time such a map is opened or loaded again, before looking for anything on the page or for its absence: the
 * map's code is about a megabyte, and on a busy runner it has taken longer than an expect's own 5 s to load and start (#1671).
 */
async function expectStreets(region: Locator, tiles: Promise<unknown>) {
  await tiles;
  const canvas = region.locator("canvas");
  await expect(canvas).toBeVisible({ timeout: MAP_WAIT });
  // A blank canvas is a few KB as a PNG; streets, water and their names are many times that.
  await expect.poll(async () => (await canvas.screenshot()).length, { timeout: MAP_WAIT }).toBeGreaterThan(STREETS_PNG);
  // The credits OpenStreetMap's licence asks for, in full.
  await expect(region.getByRole("link", { name: "© OpenStreetMap contributors" })).toBeVisible({ timeout: MAP_WAIT });
  await expect(region.getByRole("link", { name: "Protomaps" })).toBeVisible();
}
/** The longest a real-world map may take over each part of that. */
const MAP_WAIT = 30_000;
const STREETS_PNG = 30_000;
/** The answer that brings a world map's tiles, from Horatio's own server (#1520): a part of the file, by range; its address carries when they were taken (#1536). Not `besides` that address. */
const tilesFrom = (page: Page, besides?: string) =>
  page.waitForResponse((r) => /\/api\/map-files\/tiles\/[0-9a-f-]{36}\.pmtiles\?v=\d+$/.test(r.url()) && r.status() === 206 && r.url() !== besides);

type Person = Awaited<ReturnType<typeof person>>;

/**
 * A storyteller at their troupe's real-world map, its streets drawn, and ways to tap it. The map is
 * made through the API, on tiles from the e2e stack's file of Toronto: making one by hand in Setup
 * has a test of its own (#1598). The test signs up the people and names the troupe itself, in full, so
 * `e2eNames.test.ts` can check the names. `areas` are drawn on it, and `location` is there to pin.
 * With `territories`, the troupe plays feeding territories.
 */
async function atWorldMap(custodian: Person, lead: Person, troupeName: string, { areas = [], location, territories = false }: { areas?: object[]; location?: string; territories?: boolean } = {}) {
  makeCustodian(custodian.email);
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  const l = lead.page;
  if (territories) await send(l, "PUT", `/api/troupes/${troupe.id}/feeding`, { feeding: "book", territories: true });
  const area = await send(l, "POST", `/api/troupes/${troupe.id}/world-maps/areas`, { west: -79.5, south: 43.6, east: -79.25, north: 43.72 });
  await expect.poll(async () => (await send(l, "GET", `/api/world-maps/areas/${area.id}`)).state).toBe("ready");
  const { id } = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Toronto", kind: "world", view: { lat: 43.655, lon: -79.38, zoom: 13 }, tile_area_id: area.id });
  for (const drawnOn of areas) await send(l, "POST", `/api/maps/${id}/areas`, drawnOn);
  if (location) await send(l, "POST", `/api/troupes/${troupe.id}/locations`, { name: location });

  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
  const tiles = tilesFrom(l);
  await l.goto(`/troupes/${troupe.id}/map`);
  const drawn = l.getByRole("region", { name: "Map: Toronto" });
  await expectStreets(drawn, tiles);

  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());
  // A point on the map, from its middle, in screen pixels; measured each time, as the bars above
  // the map change as the tools are used.
  const at = async (dx: number, dy: number) => {
    await toMiddle(drawn);
    const box = (await drawn.boundingBox())!;
    return { x: box.x + box.width / 2 + dx, y: box.y + box.height / 2 + dy };
  };
  const tapAt = async (dx: number, dy: number) => {
    const point = await at(dx, dy);
    if (isPhone(l)) await l.touchscreen.tap(point.x, point.y);
    else await l.mouse.click(point.x, point.y);
  };
  type Area = { name: string; kind: string; points: [number, number][] };
  const saved = async () => (await send(l, "GET", `/api/maps/${id}`)) as { id: string; areas: Area[]; tile_area: { west: number; east: number } };
  return { l, drawn, tools: l.getByRole("toolbar", { name: "Map tools" }), tap, at, tapAt, saved };
}

/** That a place, in longitude and latitude, is in the city. */
function expectInTheCity(lon: number, lat: number) {
  expect(lon).toBeGreaterThan(-79.6);
  expect(lon).toBeLessThan(-79.1);
  expect(lat).toBeGreaterThan(43.5);
  expect(lat).toBeLessThan(43.8);
}

// The real-world maps made in Setup and worked with the tools, in order in one worker: drawn without a
// GPU, two at once slow each other enough that MapLibre takes a tap or a drag made as the map settles
// for a pan. Drawing one is slow work on CI, so each test does a part and none nears its time (#1598).
test.describe("maps: real-world maps in Setup", () => {
  test.describe.configure({ mode: "default" });

  test("maps: a storyteller makes a real-world map of the city in Setup, and sees its streets drawn with their credits, there and on the map screen (#1534)", async ({ browser }) => {
    const custodian = await person(browser, "worldmap-cust");
    makeCustodian(custodian.email);
    const lead = await person(browser, "worldmap-lead");
    const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `World Court ${run}`, lead_handle: lead.handle });
    await backstoryOptional(custodian.page, troupe.id);
    const l = lead.page;
    if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
    const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());

    // Setup › The world: a real-world map, found by the city's name. Its tiles are taken from the
    // e2e stack's own small file of Toronto, so they are ready at once.
    const world = await setupSection(l, troupe.id, "world");
    const card = world.getByRole("region", { name: "Maps" });
    await card.getByLabel("Name").fill("Toronto");
    await tap(card.getByRole("radio", { name: "A real-world map" }));
    await card.getByLabel("Where").fill("Toronto");
    let tiles = tilesFrom(l);
    await tap(card.getByRole("button", { name: "Add the map" }));
    await expect(l.getByText("Added the map Toronto.")).toBeVisible();
    const row = card.getByRole("listitem", { name: "Toronto" });
    await expect(row.getByText("Real-world")).toBeVisible();
    const preview = row.getByRole("region", { name: "Map: Toronto" });
    await expectStreets(preview, tiles);
    await tap(row.getByRole("button", { name: "Use this view" }));
    await expect(l.getByText("Toronto opens on this view now.")).toBeVisible();
    // When its map data is from (#1536).
    await expect(row.getByText(/^Map data from .+\.$/)).toBeVisible();
    await l.screenshot(shots("world-map-setup"));

    // The map screen: the streets, with their credits.
    tiles = tilesFrom(l);
    await tap(row.getByRole("link", { name: "Open the map" }));
    const drawn = l.getByRole("region", { name: "Map: Toronto" });
    await expectStreets(drawn, tiles);
    await l.screenshot(shots("world-map"));

    // The view saved from Setup is in longitude and latitude, inside the city.
    const map = await send(l, "GET", `/api/maps/${new URL(l.url()).searchParams.get("map")}`);
    expectInTheCity(map.view.lon, map.view.lat);
  });

  test("maps: a storyteller draws a district and a domain claim on a real-world map's streets, point by point (#1534, #1541)", async ({ browser }) => {
    const custodian = await person(browser, "worlddraw-cust");
    const lead = await person(browser, "worlddraw-lead");
    const { l, drawn, tools, tap, tapAt, saved } = await atWorldMap(custodian, lead, `Drawn Court ${run}`);
    // Each corner is tapped once, and counted before the next: the tools are on the map from the
    // moment Edit the map can be pressed, so not even the first tap is lost (#1541).
    const corners = (n: number) => l.getByText(new RegExp(n < 3 ? `^Tap the map at each corner of the area: ${n} of ` : `^${n} points\\. Tap the first point`));
    const draw = async (points: [number, number][]) => {
      await tap(tools.getByRole("button", { name: "Draw an area" }));
      await expect(corners(0)).toBeVisible();
      for (const [i, [dx, dy]] of points.entries()) {
        await tapAt(dx, dy);
        await expect(corners(i + 1)).toBeVisible();
      }
      await tap(drawn.getByRole("button", { name: "Finish the shape at its first point" }));
      return l.getByRole("form", { name: "The new area" });
    };
    // Any part of the app still to be fetched now comes slowly, as on a phone with a poor signal:
    // the tools must not wait on one, or the first tap is lost (#1541).
    await l.route(/\/assets\/[^/]+\.js$/, async (route) => {
      await new Promise((done) => setTimeout(done, 2_000));
      await route.continue();
    });
    await tap(l.getByRole("button", { name: "Edit the map" }));

    // A district, then a domain claim, each drawn point by point on the streets.
    let form = await draw([[-120, -90], [-30, -90], [-30, -20], [-120, -20]]);
    await form.getByLabel("Name", { exact: true }).fill("St Lawrence");
    await tap(form.getByRole("button", { name: "Save the district" }));
    await expect(l.getByText("Drew St Lawrence.")).toBeVisible();
    form = await draw([[30, 40], [120, 40], [75, 120]]);
    await tap(form.getByRole("radio", { name: "Claim" }));
    await form.getByLabel("Name", { exact: true }).fill("Barony of Yonge");
    await form.getByLabel("Claimed by").selectOption("named");
    await form.getByLabel("Who").fill("The Wharf Rats");
    await tap(form.getByRole("button", { name: "Save the domain claim" }));
    await expect(l.getByText("Drew Barony of Yonge.")).toBeVisible();
    await l.screenshot(shots("world-map-drawn"));

    // Both are in longitude and latitude, inside the city.
    const { areas } = await saved();
    expect(areas.map((a) => [a.name, a.kind]).sort()).toEqual([["Barony of Yonge", "claim"], ["St Lawrence", "district"]]);
    for (const [lon, lat] of areas.flatMap((a) => a.points)) expectInTheCity(lon, lat);
  });

  test("maps: a territory drawn along a domain's sloping border on a real-world map snaps to it and is saved inside it, warned of where it overlaps another, until a corner is dragged to that one's (#1624)", async ({ browser }) => {
    const custodian = await person(browser, "worldsnap-cust");
    const lead = await person(browser, "worldsnap-lead");
    const [west, east] = [[-79.39, 43.662], [-79.372, 43.658]] as const;
    const { l, drawn, tools, tap, saved } = await atWorldMap(custodian, lead, `Bordered Court ${run}`, {
      territories: true,
      areas: [
        { kind: "claim", name: "Barony of Bay", claimant: "named", claimant_name: "The Wharf Rats", points: [west, east, [-79.372, 43.646], [-79.39, 43.646]] },
        { kind: "territory", new_territory: { name: "Kensington Row", size: "small" }, points: [[-79.388, 43.654], [-79.383, 43.654], [-79.383, 43.648], [-79.388, 43.648]] },
      ],
    });
    const view = { lat: 43.655, lon: -79.38, zoom: 13 };
    // Where the border is at a longitude; and a tap a few pixels from a place.
    const border = (lon: number) => west[1] + ((lon - west[0]) / (east[0] - west[0])) * (east[1] - west[1]);
    const tapNear = async (lon: number, lat: number, down = 0) => {
      const { x, y } = await onScreen(drawn, view, lon, lat);
      if (isPhone(l)) await l.touchscreen.tap(x, y + down);
      else await l.mouse.click(x, y + down);
    };
    await tap(l.getByRole("button", { name: "Edit the map" }));
    await tap(tools.getByRole("button", { name: "Draw an area" }));
    await expect(tools.getByText(/: 0 of at least 3\.$/)).toBeVisible();
    const corners = [[-79.385, border(-79.385), 6], [-79.375, border(-79.375), 6], [-79.375, 43.65, 0], [-79.385, 43.651, 0]] as const;
    for (const [i, [lon, lat, down]] of corners.entries()) {
      await tapNear(lon, lat, down);
      await expect(tools.getByText(new RegExp(i < 2 ? `: ${i + 1} of at least 3\\.$` : `^${i + 1} points\\.`))).toBeVisible();
      if (i < 2) await expect(tools.getByText("Snapped to the border of Barony of Bay")).toBeVisible();
      else await expect(tools.getByText(/^Snapped/)).toHaveCount(0);
      if (i === 1) {
        await expect(drawn.locator("[data-snapped]")).toHaveCount(1);
        await l.screenshot(shots("world-map-snapped"));
      }
    }
    await tap(drawn.getByRole("button", { name: "Finish the shape at its first point" }));

    // It overlaps, and says so; the domain whose border it runs along holds it, as the server agrees.
    const form = l.getByRole("form", { name: "The new area" });
    await tap(form.getByRole("radio", { name: "Territory" }));
    await expect(form.getByRole("note", { name: "Overlap" })).toContainText("It overlaps Kensington Row.");
    await form.getByLabel("Territory name").fill("Harbour Row");
    await expect(form.getByLabel("Domain").locator("option:checked")).toHaveText("Barony of Bay");
    await tap(form.getByRole("button", { name: "Save the feeding territory" }));
    await expect(l.getByText("Drew Harbour Row. It overlaps Kensington Row.")).toBeVisible();
    const points = async () => (await saved()).areas.find((a) => a.name === "Harbour Row")!.points;
    for (const [lon, lat] of (await points()).slice(0, 2)) expect(Math.abs(lat - border(lon))).toBeLessThan(1e-9);

    // Its corner dragged near the other's lands on it, and they only touch.
    const from = await onScreen(drawn, view, -79.385, 43.651);
    const to = await onScreen(drawn, view, -79.383, 43.654);
    await l.mouse.move(from.x, from.y);
    await l.mouse.down();
    await l.mouse.move(to.x + 6, to.y - 4, { steps: 6 });
    await expect(tools.getByText("Snapped to a corner of Kensington Row")).toBeVisible();
    await l.mouse.up();
    await expect(l.getByText("Moved a point of Harbour Row.", { exact: true })).toBeVisible();
    await expect(l.getByRole("region", { name: "Harbour Row", exact: true }).getByRole("note", { name: "Overlap" })).toHaveCount(0);
    expect((await points())[3]).toEqual([-79.383, 43.654]);
  });

  test("maps: a storyteller zooms a real-world map out past its part of the world and back, and puts a location's pin on it and drags it (#1534, #1548)", async ({ browser }) => {
    const custodian = await person(browser, "worldzoom-cust");
    const lead = await person(browser, "worldzoom-lead");
    // A claim below the middle of the map and to its right, as the test above draws one.
    const points = [[-79.3774, 43.6525], [-79.3697, 43.6525], [-79.3736, 43.6475]];
    const { l, drawn, tools, tap, at, tapAt, saved } = await atWorldMap(custodian, lead, `Wide Court ${run}`, {
      areas: [{ kind: "claim", name: "Barony of Yonge", claimant: "named", claimant_name: "The Wharf Rats", points }],
      location: "Union Station",
    });
    await tap(l.getByRole("button", { name: "Edit the map" }));
    await expect(tools).toBeVisible();
    await tapAt(75, 65);
    await expect(l.getByRole("region", { name: "Barony of Yonge" })).toBeVisible();

    // Zoomed out, the map goes past its part of the world, to what is around it (#1548). The
    // Barony's first two points, a known longitude apart, give the scale: its part of the world,
    // wider than the map before, comes to be narrower than it. Show the whole map goes back.
    const map = await saved();
    const barony = map.areas.find((a) => a.name === "Barony of Yonge")!;
    const degrees = Math.abs(barony.points[1]![0] - barony.points[0]![0]);
    const handle = (n: number) => l.getByRole("button", { name: `Point ${n} of Barony of Yonge` });
    const partWide = async () => {
      const [a, b] = [(await handle(1).boundingBox())!, (await handle(2).boundingBox())!];
      return (Math.abs(b.x - a.x) / degrees) * (map.tile_area.east - map.tile_area.west);
    };
    const mapWide = (await drawn.boundingBox())!.width;
    const wide = await partWide();
    expect(wide).toBeGreaterThan(mapWide);

    // Its part of the world is the region around the city, about 80 km across, and scrolled as far
    // west as it goes, the map stops at the edge of its tiles, not in the blank past them (#1604).
    expect(map.tile_area.east - map.tile_area.west).toBeCloseTo(0.99, 1);
    for (const n of [2, 4, 8]) {
      await tap(l.getByRole("button", { name: "Zoom out" }));
      // Come to rest before the next: one pressed as the map still moves goes less than a whole step.
      await expect(async () => {
        const now = await partWide();
        expect(now).toBeLessThan((wide / n) * 1.3);
        await l.waitForTimeout(300);
        expect(await partWide()).toBe(now);
      }).toPass({ timeout: 10_000 });
    }
    const aside = Math.min(150, mapWide / 2 - 20);
    for (let i = 0; i < 5; i++) {
      const [a, b] = [await at(-aside, -130), await at(aside, -130)];
      await l.mouse.move(a.x, a.y);
      await l.mouse.down();
      await l.mouse.move(b.x, b.y, { steps: 5 });
      await l.mouse.up();
    }
    const westEdge = async () => {
      const first = (await handle(1).boundingBox())!;
      const west = first.x + first.width / 2 - (barony.points[0]![0] - map.tile_area.west) * (wide / 8 / (map.tile_area.east - map.tile_area.west));
      return Math.abs(west - (await drawn.boundingBox())!.x);
    };
    await expect.poll(westEdge).toBeLessThan(15);

    await expect(async () => {
      await tap(l.getByRole("button", { name: "Zoom out" }));
      expect(await partWide()).toBeLessThan(mapWide * 0.75);
    }).toPass({ timeout: 20_000, intervals: [500] });
    await l.screenshot(shots("world-map-zoomed-out"));
    await tap(l.getByRole("button", { name: "Show the whole map" }));
    await expect.poll(partWide).toBeGreaterThan(mapWide);

    // A pin for the station, where the map is tapped; locked there, so a drag moves the map (#1627);
    // then unlocked and dragged, which moves it, not the map.
    await tap(tools.getByRole("button", { name: "Add a pin" }));
    await expect(tools.getByText("Tap the map where the pin goes.")).toBeVisible();
    await tapAt(0, 60);
    await tap(l.getByRole("region", { name: "The new pin" }).getByRole("button", { name: /Union Station/ }));
    await expect(l.getByText("Placed Union Station's pin.")).toBeVisible();
    const pinned = (await pinOf(l, map.id, "Union Station"))!;
    const still = await at(0, 60);
    await l.mouse.move(still.x, still.y);
    await l.mouse.down();
    await l.mouse.move(still.x + 40, still.y + 30, { steps: 5 });
    await l.mouse.up();
    expect(await pinOf(l, map.id, "Union Station")).toEqual(pinned);
    await tap(l.getByRole("button", { name: "Show the whole map" }));
    const unlock = l.getByRole("region", { name: "Union Station" }).getByRole("button", { name: "Unlock to move" });
    await tap(unlock);
    const from = await overPin(drawn, () => at(0, 60));
    await l.mouse.down();
    await l.mouse.move(from.x + 40, from.y + 30, { steps: 5 });
    await l.mouse.up();
    await expect(l.getByText("Moved Union Station.")).toBeVisible();
    const moved = (await pinOf(l, map.id, "Union Station"))!;
    expect(moved.x).toBeGreaterThan(pinned.x);
    expect(moved.y).toBeLessThan(pinned.y);
    await expect(unlock).toBeVisible();
    await tap(tools.getByRole("button", { name: "Done" }));
    await expect(tools).toBeHidden();
  });

  test("maps: a place pressed in the layers brings a real-world map to it, an area whole and a pin by the edge of its tiles (#1605)", async ({ browser }) => {
    const custodian = await person(browser, "layerworld-cust");
    const lead = await person(browser, "layerworld-lead");
    // A district out of sight of where the map opens.
    const beaches = { kind: "district", name: "The Beaches", points: [[-79.31, 43.665], [-79.29, 43.665], [-79.29, 43.675], [-79.31, 43.675]] };
    const { l, drawn, tapAt, saved } = await atWorldMap(custodian, lead, `Zoomed Court ${run}`, { areas: [beaches] });
    const { id, tile_area } = await saved();
    const edge = 0.0006;
    await send(l, "POST", `/api/maps/${id}/pins`, { x: tile_area.east - edge, y: 43.66, label: "Last Light", public: true });
    const tiles = tilesFrom(l);
    await l.reload();
    await expectStreets(drawn, tiles);
    const goTo = async (layer: RegExp, name: string) => {
      const layers = await openLayers(l);
      await layers.getByRole("button", { name: layer }).click();
      await layers.getByRole("button", { name }).click();
      const card = l.getByRole("region", { name, exact: true });
      await expect(card).toBeVisible();
      await atRest(drawn);
      return card;
    };

    let card = await goTo(/^Districts/, "The Beaches");
    await l.screenshot({ ...shots("world-layer-area"), fullPage: false });
    await card.getByRole("button", { name: "Close" }).click();
    // It is in the middle, and wide on the screen: a tap well to the side is still on it.
    await tapAt(isPhone(l) ? -90 : -200, 0);
    await expect(card).toBeVisible();

    card = await goTo(/^Labelled points/, "Last Light");
    await l.screenshot({ ...shots("world-layer-pin"), fullPage: false });
    await card.getByRole("button", { name: "Close" }).click();
    // The map stops at the edge of its tiles, so the pin is as near the middle as that allows:
    // by the right-hand side, its distance from the edge in zoom 16's pixels.
    const width = (await drawn.boundingBox())!.width;
    await tapAt(width / 2 - (edge * 512 * 2 ** 16) / 360, 0);
    await expect(card).toBeVisible();
  });

  test("maps: a location's pin on a real-world map has its type's icon, and stays clear of its card with a picture and a description (#1608)", async ({ browser }) => {
    const custodian = await person(browser, "locworld-cust");
    const lead = await person(browser, "locworld-lead");
    const { l, drawn, saved } = await atWorldMap(custodian, lead, `Pictured Streets ${run}`);
    const { id } = await saved();
    const { troupe_id } = await send(l, "GET", `/api/maps/${id}`);
    const made = await send(l, "POST", `/api/troupes/${troupe_id}/locations`, { name: "Pier Nine", pin_type: "docks", description: "Crates that no one signs for.\n\n".repeat(6) });
    const picture = await l.request.post(`/api/locations/${made.id}/picture`, {
      headers: { "X-Horatio": "1" },
      multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
    });
    expect(picture.status(), await picture.text()).toBe(200);
    await send(l, "POST", `/api/maps/${id}/pins`, { x: -79.38, y: 43.655, location_id: made.id });
    const tiles = tilesFrom(l);
    await l.reload();
    await expectStreets(drawn, tiles);

    const layers = await openLayers(l);
    await layers.getByRole("button", { name: /^Locations/ }).click();
    await expect(layers.getByRole("img", { name: "Docks" })).toBeVisible();
    await layers.getByRole("button", { name: /^Pier Nine/ }).click();
    const card = l.getByRole("region", { name: "Pier Nine" });
    await expect(card.getByText("Location · Docks")).toBeVisible();
    await expect(card.getByRole("img", { name: "The picture of Pier Nine" })).toBeVisible();
    // The pin is drawn on the canvas: closing the card and pressing where the pin must be opens it again.
    await toMiddle(drawn);
    await atRest(drawn);
    await l.screenshot({ ...shots("world-location-gone-to"), fullPage: false });
    const at = await inClear(drawn, card.locator(".."));
    await card.getByRole("button", { name: "Close" }).click();
    await expect(card).toHaveCount(0);
    if (isPhone(l)) await l.touchscreen.tap(at.x, at.y);
    else await l.mouse.click(at.x, at.y);
    await expect(card).toBeVisible();
    await l.screenshot({ ...shots("world-location-card"), fullPage: false });
  });

  test("maps: a storyteller sees when a real-world map's data is from, and gets newer data from Setup, drawn afresh and once a day (#1536)", async ({ browser }) => {
    const custodian = await person(browser, "mapdata-cust");
    makeCustodian(custodian.email);
    const lead = await person(browser, "mapdata-lead");
    const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Fresh Streets ${run}`, lead_handle: lead.handle });
    const l = lead.page;
    if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
    const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());

    // A part of the city of this test's own: areas are shared by every troupe whose box they cover,
    // and newer data is asked for once a day an area, so another test (or this one on the other
    // project, or again on a retry) must not have asked for it already. Shifted at random, no other
    // area covers it: it reaches north of the one found for "Toronto".
    const shift = Math.random() / 100;
    const box = { west: -79.45 + shift, south: 43.62 + shift, east: -79.3 + shift, north: 43.76 + shift };
    const area = await send(l, "POST", `/api/troupes/${troupe.id}/world-maps/areas`, box);
    await expect.poll(async () => (await send(l, "GET", `/api/world-maps/areas/${area.id}`)).state).toBe("ready");
    await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Fresh Toronto", kind: "world", view: { lat: 43.655, lon: -79.38, zoom: 13 }, tile_area_id: area.id });
    const before = await send(l, "GET", `/api/world-maps/areas/${area.id}`);

    let tiles = tilesFrom(l);
    const world = await setupSection(l, troupe.id, "world");
    const row = world.getByRole("region", { name: "Maps" }).getByRole("listitem", { name: "Fresh Toronto" });
    const preview = row.getByRole("region", { name: "Map: Fresh Toronto" });
    await expectStreets(preview, tiles);
    await expect(row.getByText(/^Map data from .+\.$/)).toBeVisible();

    // Newer data, taken again from the e2e stack's file of Toronto as the same area, into a file that
    // replaces the old one once whole; the preview is drawn afresh from it, under its new address.
    tiles = tilesFrom(l, (await tiles).url());
    await tap(row.getByRole("button", { name: "Get newer map data" }));
    await expect(l.getByText("Getting newer map data for Fresh Toronto.")).toBeVisible();
    await expectStreets(preview, tiles);
    const after = await send(l, "GET", `/api/world-maps/areas/${area.id}`);
    expect([after.id, after.state, after.refreshing]).toEqual([area.id, "ready", false]);
    expect(after.tiles).not.toBe(before.tiles);
    expect(after.tiles.split("?")[0]).toBe(before.tiles.split("?")[0]);

    // Once a day an area: the button waits, and says till when.
    await expect(row.getByRole("button", { name: "Get newer map data" })).toBeDisabled();
    await expect(row.getByText(/^Newer map data can be asked for once a day: again from /)).toBeVisible();
    await l.screenshot(shots("world-map-newer-data"));
    const again = await l.request.post(`/api/troupes/${troupe.id}/world-maps/areas/${area.id}/refresh`, { headers: HEADERS });
    expect(again.status()).toBe(429);
  });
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

/** A real-world map at rest: drawn the same twice, some way apart. */
async function atRest(map: Locator) {
  let was = "";
  await expect
    .poll(async () => {
      const before = was;
      was = (await map.locator("canvas").screenshot()).toString("base64");
      return was === before;
    }, { timeout: 20_000, intervals: [400] })
    .toBe(true);
}

/** Where the pin a card is about must be: the middle of the map, unless the card covers that; then the middle of what the card leaves clear, on its bigger side. */
async function inClear(map: Locator, card: Locator): Promise<{ x: number; y: number }> {
  const [m, c] = [(await map.boundingBox())!, (await card.boundingBox())!];
  const [right, bottom] = [c.x + c.width, c.y + c.height];
  const middle = { x: m.x + m.width / 2, y: m.y + m.height / 2 };
  if (middle.x > right + 30 || middle.y > bottom + 30) return middle;
  const [beside, below] = [m.x + m.width - right, m.y + m.height - bottom];
  return beside > below ? { x: right + beside / 2, y: middle.y } : { x: middle.x, y: bottom + below / 2 };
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

test("maps: a storyteller sees the map as a player sees it, with nothing of theirs to change, and goes back to the whole of it (#1625)", async ({ browser }) => {
  const custodian = await person(browser, "mapasplay-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mapasplay-lead");
  const player = await person(browser, "mapasplay-play");
  const rival = await person(browser, "mapasplay-riva");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Seen by Others ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const oriel = await havenVampire(player.page, l, troupe.id, "Oriel Marsh");
  const tobias = await havenVampire(rival.page, l, troupe.id, "Tobias Slate");

  // A public claim and a secret one, both players' Havens, and a pin for staff alone.
  const { id } = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "The watched city", kind: "image" });
  const picture = await l.request.post(`/api/maps/${id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  const claim = { kind: "claim", claimant: "sect" };
  await send(l, "POST", `/api/maps/${id}/areas`, { ...claim, name: "Court Domain", claimant_name: "Camarilla", points: [[0.1, 0.5], [0.9, 0.5], [0.9, 0.9], [0.1, 0.9]] });
  await send(l, "POST", `/api/maps/${id}/areas`, { ...claim, name: "Hidden Ground", claimant_name: "Sabbat", public: false, points: [[0.1, 0.05], [0.4, 0.05], [0.4, 0.3], [0.1, 0.3]] });
  for (const [name, owner, x] of [["Oriel's Attic", oriel, 0.3], ["Tobias's Vault", tobias, 0.7]] as const) {
    const haven = await send(l, "POST", `/api/troupes/${troupe.id}/locations`, { name, kind: "haven", rating: 2, haven_of_id: owner });
    await send(l, "POST", `/api/maps/${id}/pins`, { x, y: 0.7, location_id: haven.id });
  }
  await send(l, "POST", `/api/maps/${id}/pins`, { x: 0.7, y: 0.2, label: "Ambush Point" });
  // And a feeding territory of Oriel's.
  await send(l, "PUT", `/api/troupes/${troupe.id}/feeding`, { feeding: "book", territories: true });
  const alley = await send(l, "POST", `/api/troupes/${troupe.id}/feeding-territories`, { name: "Attic Alley", size: "small", holder_kind: "character", holder_ids: [oriel] });
  await send(l, "POST", `/api/maps/${id}/areas`, { kind: "territory", territory_id: alley.id, points: [[0.45, 0.32], [0.6, 0.32], [0.6, 0.44]] });

  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(l) ? target.tap() : target.click());
  // The map is the last of several things a page asks for, one after another. On a busy
  // machine they can take longer than the wait for its places, so that begins once it is here (#1750).
  const withMap = async (page: Page, path: string, load: () => Promise<unknown>) => {
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === path);
    await load();
    expect((await answered).status()).toBe(200);
  };
  await withMap(l, `/api/maps/${id}`, () => l.goto(`/troupes/${troupe.id}/map`));
  const drawn = l.getByRole("group", { name: "Map: The watched city" });
  const secret = drawn.getByRole("button", { name: "Hidden Ground, Domain claimed by Sabbat, secret" });
  await expect(secret).toBeVisible();

  await tap(l.getByRole("button", { name: "See it as a player" }));
  const dialog = l.getByRole("dialog", { name: "See the map as a player" });
  const choice = dialog.getByRole("combobox", { name: "Character, or a member with none" });
  const option = dialog.getByRole("option", { name: /^Oriel Marsh/ });
  await expect(option).toHaveCount(1);
  await choice.selectOption({ label: (await option.textContent())! });
  await l.screenshot(shots("map-as-player-choose"));
  await tap(dialog.getByRole("button", { name: "See their map" }));

  // The player's map: their own Haven, and none of what staff keep to themselves.
  const bar = l.getByRole("status", { name: "Whose map this is" });
  await expect(bar).toContainText("with all their characters here: Oriel Marsh.");
  const own = drawn.getByRole("button", { name: "Oriel's Attic, Your character's Haven" });
  await expect(own).toBeVisible();
  await expect(drawn.getByRole("button", { name: "Court Domain, Domain claimed by Camarilla" })).toBeVisible();
  await expect(secret).toHaveCount(0);
  await expect(drawn.getByRole("button", { name: /Tobias's Vault|Ambush Point/ })).toHaveCount(0);
  const userId = new URL(l.url()).searchParams.get("as");
  expect(await send(l, "GET", `/api/maps/${id}/as/${userId}`)).toEqual(await send(player.page, "GET", `/api/maps/${id}`));

  // The player could move it; from here nobody can.
  await tap(own);
  const card = l.getByRole("region", { name: "Oriel's Attic" });
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "Move" })).toHaveCount(0);
  await expect(l.getByRole("button", { name: "Edit the map" })).toHaveCount(0);
  await l.screenshot(shots("map-as-player"));

  // The List and a reload keep to the player's view; where they may feed is about their character.
  await tap(l.getByRole("radio", { name: "List" }));
  const fed = l.getByRole("listitem", { name: "Attic Alley" });
  await expect(fed.getByText("You may feed here", { exact: true })).toBeVisible();
  await expect(l.getByRole("listitem", { name: "Oriel's Attic" })).toBeVisible();
  await expect(l.getByRole("listitem", { name: /Hidden Ground|Tobias's Vault|Ambush Point/ })).toHaveCount(0);
  await withMap(l, `/api/maps/${id}/as/${userId}`, () => l.reload());
  await expect(l.getByRole("listitem", { name: "Oriel's Attic" })).toBeVisible();
  await expect(l.getByRole("listitem", { name: /Hidden Ground|Tobias's Vault|Ambush Point/ })).toHaveCount(0);

  await tap(bar.getByRole("button", { name: "Back to yours" }));
  await expect(bar).toHaveCount(0);
  await expect(l.getByRole("listitem", { name: "Hidden Ground" })).toBeVisible();
  await expect(l.getByRole("listitem", { name: "Tobias's Vault" })).toBeVisible();
  await expect(fed).toBeVisible();
  await expect(fed.getByText(/feed here|poaching/i)).toHaveCount(0);

  // A player has no such button, and the server refuses them.
  const p = player.page;
  await withMap(p, `/api/maps/${id}`, () => p.goto(`/troupes/${troupe.id}/map`));
  await expect(p.getByRole("group", { name: "Map: The watched city" })).toBeVisible();
  await expect(p.getByRole("button", { name: "See it as a player" })).toHaveCount(0);
  expect((await p.request.get(`/api/maps/${id}/as/${userId}`)).status()).toBe(403);
});

test("maps: staff let a Prince's player and a Baron's each edit their own domain, never another's, and take the tools away again (#1542)", async ({ browser }) => {
  const custodian = await person(browser, "domedit-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "domedit-lead");
  const prince = await person(browser, "domedit-prince");
  const baron = await person(browser, "domedit-baron");
  const neighbour = await person(browser, "domedit-neigh");
  const made = await custodian.page.request.post("/api/troupes", { headers: HEADERS, data: { name: `Domain Editors ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  await backstoryOptional(custodian.page, troupeId);
  const l = lead.page;
  await send(l, "PUT", `/api/troupes/${troupeId}/feeding`, { feeding: "book", territories: true });
  await havenVampire(prince.page, l, troupeId, "Lucretia Vell");
  await havenVampire(baron.page, l, troupeId, "Jacques Morrow");
  const hester = await havenVampire(neighbour.page, l, troupeId, "Hester Pike");

  // The Camarilla's domain to the south, under its Prince; a secret barony to the north; Hester's Haven.
  const { id: mapId } = await send(l, "POST", `/api/troupes/${troupeId}/maps`, { name: "The contested city", kind: "image" });
  const picture = await l.request.post(`/api/maps/${mapId}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  await send(l, "POST", `/api/maps/${mapId}/areas`, { kind: "claim", name: "Camarilla Domain", claimant: "sect", claimant_name: "Camarilla", points: [[0.1, 0.45], [0.9, 0.45], [0.9, 0.9], [0.1, 0.9]] });
  await send(l, "POST", `/api/maps/${mapId}/areas`, { kind: "claim", name: "Northern Barony", claimant: "named", claimant_name: "Baron Morrow", public: false, points: [[0.1, 0.05], [0.9, 0.05], [0.9, 0.4], [0.1, 0.4]] });
  const cellar = await send(l, "POST", `/api/troupes/${troupeId}/locations`, { name: "Hester's Cellar", kind: "haven", rating: 2, haven_of_id: hester });
  await send(l, "POST", `/api/maps/${mapId}/pins`, { x: 0.82, y: 0.85, location_id: cellar.id });

  const tap = async (page: Page, target: Locator) => (isPhone(page) ? target.tap() : target.click());
  for (const page of [l, prince.page, baron.page]) if (isPhone(page)) await page.setViewportSize({ width: 390, height: 844 });

  // The lead makes Lucretia an editor of the Camarilla's domain, its feeding grounds alone.
  await l.goto(`/troupes/${troupeId}/map`);
  const staffMap = l.getByRole("group", { name: "Map: The contested city" });
  await tap(l, l.getByRole("button", { name: "Edit the map" }));
  await tap(l, staffMap.getByRole("button", { name: "Camarilla Domain, Domain claimed by Camarilla" }));
  const panel = l.getByRole("region", { name: "Camarilla Domain" });
  const add = panel.getByRole("form", { name: "Add a domain editor" });
  await add.getByRole("combobox", { name: "Add a character" }).fill("Lucretia");
  await tap(l, add.getByRole("option", { name: /Lucretia Vell/ }));
  await tap(l, add.getByRole("button", { name: "Add the editor" }));
  await expect(l.getByText("Lucretia Vell can edit Camarilla Domain's feeding grounds now.")).toBeVisible();
  const editors = panel.getByRole("list", { name: "Editors" });
  await expect(editors.getByRole("combobox", { name: "What Lucretia Vell edits" })).toHaveValue("feeding");
  await l.screenshot(shots("domain-editors"));

  // Her player gets "Edit my domain", and never sees Hester's Haven.
  const p = prince.page;
  await p.goto(`/troupes/${troupeId}/map`);
  const theirs = p.getByRole("group", { name: "Map: The contested city" });
  await expect(theirs.getByRole("button", { name: "Camarilla Domain, Domain claimed by Camarilla" })).toBeVisible();
  await expect(theirs.getByRole("button", { name: /^Hester's Cellar,/ })).toHaveCount(0);
  await expect(theirs.getByRole("button", { name: /^Northern Barony,/ })).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Edit the map" })).toHaveCount(0);
  await tap(p, p.getByRole("button", { name: "Edit my domain" }));
  const tools = p.getByRole("toolbar", { name: "Map tools" });
  await expect(tools.getByRole("button", { name: "Add a pin" })).toHaveCount(0);
  await expect(tools.getByRole("button", { name: "Draw an area" })).toHaveCount(0);

  // She proclaims feeding territories inside her domain: one for a clan, and her own personal domain.
  const at = async (x: number, y: number) => {
    await toMiddle(theirs);
    const box = (await theirs.locator("image").first().boundingBox())!;
    const point = { x: box.x + x * box.width, y: box.y + y * box.height };
    if (isPhone(p)) await p.touchscreen.tap(point.x, point.y);
    else await p.mouse.click(point.x, point.y);
  };
  const corners = (n: number) => tools.getByText(new RegExp(n < 3 ? `: ${n} of at least 3\\.$` : `^${n} points\\.`));
  const proclaim = async (points: [number, number][]) => {
    await tap(p, tools.getByRole("button", { name: "Draw a territory" }));
    for (const [i, [x, y]] of points.entries()) {
      await at(x, y);
      await expect(corners(i + 1)).toBeVisible();
    }
    await tap(p, theirs.getByRole("button", { name: "Finish the shape at its first point" }));
    return p.getByRole("form", { name: "The new territory" });
  };
  const square = (x: number, y: number): [number, number][] => [[x, y], [x + 0.2, y], [x + 0.2, y + 0.12], [x, y + 0.12]];
  let form = await proclaim(square(0.15, 0.5));
  await expect(form.getByLabel("Size")).toHaveCount(0);
  await form.getByLabel("Territory name").fill("Velvet Row");
  await form.getByLabel("Assigned to").selectOption("clan");
  await form.getByLabel("Clan").selectOption("Toreador");
  await p.screenshot(shots("domain-editor-territory"));
  await tap(p, form.getByRole("button", { name: "Save the territory" }));
  await expect(p.getByText("Drew Velvet Row.")).toBeVisible();
  await expect(theirs.getByRole("button", { name: "Velvet Row, Feeding territory of the Toreador" })).toBeVisible();
  form = await proclaim(square(0.6, 0.5));
  await form.getByLabel("Territory name").fill("Vell Gardens");
  await form.getByLabel("Assigned to").selectOption("character");
  // Names only, from the troupe's Who's Who.
  await form.getByLabel("Character").selectOption({ label: "Lucretia Vell" });
  await tap(p, form.getByRole("button", { name: "Save the territory" }));
  await expect(p.getByText("Drew Vell Gardens.")).toBeVisible();
  await expect(theirs.getByRole("button", { name: "Vell Gardens, Personal domain of Lucretia Vell" })).toBeVisible();
  // A shape reaching over her border is refused, and says why.
  form = await proclaim([[0.3, 0.3], [0.5, 0.3], [0.4, 0.6]]);
  await form.getByLabel("Territory name").fill("Over the Wall");
  await tap(p, form.getByRole("button", { name: "Save the territory" }));
  await expect(tools.getByRole("alert")).toContainText("The territory reaches outside the border of Camarilla Domain.");
  await tap(p, form.getByRole("button", { name: "Cancel" }));
  // Her border is staff's at this level.
  await tap(p, theirs.getByRole("button", { name: "Camarilla Domain, Domain claimed by Camarilla" }));
  await expect(p.getByText("This is your domain. Its border is staff's to move.")).toBeVisible();
  await expect(theirs.getByRole("button", { name: "Point 1 of Camarilla Domain" })).toHaveCount(0);
  // Staff are told what she proclaimed.
  await expect.poll(async () => ((await send(l, "GET", "/api/notifications")) as { items: { summary: string }[] }).items.map((n) => n.summary).join("\n")).toContain("Lucretia Vell changed Camarilla Domain on the map The contested city: drew Velvet Row, held by the Toreador; drew Vell Gardens, held by Lucretia Vell.");

  // Raised to borders, she adds a point to the border.
  await editors.getByRole("combobox", { name: "What Lucretia Vell edits" }).selectOption("borders");
  await expect(l.getByText("Lucretia Vell can edit Camarilla Domain's borders and feeding grounds now.")).toBeVisible();
  await p.reload();
  await tap(p, p.getByRole("button", { name: "Edit my domain" }));
  await tap(p, theirs.getByRole("button", { name: "Camarilla Domain, Domain claimed by Camarilla" }));
  await tap(p, theirs.getByRole("button", { name: "Point 2 of Camarilla Domain" }));
  await expect(p.getByText(/Point 2 of 4 is chosen/)).toBeVisible();
  await tap(p, p.getByRole("button", { name: "Add a point after it" }));
  await expect(p.getByText("Added a point to Camarilla Domain. Drag it where it goes.")).toBeVisible();
  await expect(theirs.getByRole("button", { name: "Point 5 of Camarilla Domain" })).toBeVisible();
  await p.screenshot(shots("domain-editor-border"));

  // The Baron's player edits the barony, shown to him though it's secret, and not the Prince's domain.
  await tap(l, staffMap.getByRole("button", { name: "Northern Barony, Domain claimed by Baron Morrow, secret" }));
  const barony = l.getByRole("region", { name: "Northern Barony" }).getByRole("form", { name: "Add a domain editor" });
  await barony.getByRole("combobox", { name: "Add a character" }).fill("Jacques");
  await tap(l, barony.getByRole("option", { name: /Jacques Morrow/ }));
  await barony.getByLabel("May edit").selectOption("borders");
  await tap(l, barony.getByRole("button", { name: "Add the editor" }));
  await expect(l.getByText("Jacques Morrow can edit Northern Barony's borders and feeding grounds now.")).toBeVisible();
  const b = baron.page;
  await b.goto(`/troupes/${troupeId}/map`);
  const his = b.getByRole("group", { name: "Map: The contested city" });
  await tap(b, b.getByRole("button", { name: "Edit my domain" }));
  await tap(b, his.getByRole("button", { name: "Northern Barony, Domain claimed by Baron Morrow, secret" }));
  await expect(his.getByRole("button", { name: "Point 1 of Northern Barony" })).toBeVisible();
  await tap(b, his.getByRole("button", { name: "Camarilla Domain, Domain claimed by Camarilla" }));
  await expect(b.getByText("Only staff change this.")).toBeVisible();
  await expect(his.getByRole("button", { name: "Point 1 of Camarilla Domain" })).toHaveCount(0);
  const refused = await b.request.patch(`/api/maps/${mapId}/areas/${(await send(l, "GET", `/api/maps/${mapId}`)).areas.find((a: { name: string }) => a.name === "Camarilla Domain").id}`, {
    headers: HEADERS,
    data: { points: [[0, 0], [1, 0], [1, 1]] },
  });
  expect(refused.status()).toBe(403);

  // Staff take Lucretia's tools away: what she drew stays, and her button goes.
  await tap(l, staffMap.getByRole("button", { name: "Camarilla Domain, Domain claimed by Camarilla" }));
  await tap(l, l.getByRole("region", { name: "Camarilla Domain" }).getByRole("button", { name: "Remove Lucretia Vell" }));
  await expect(l.getByText("Lucretia Vell no longer edits Camarilla Domain.")).toBeVisible();
  await p.reload();
  await expect(theirs.getByRole("button", { name: "Camarilla Domain, Domain claimed by Camarilla" })).toBeVisible();
  await expect(p.getByRole("button", { name: "Edit my domain" })).toHaveCount(0);
  const kept = (await send(l, "GET", `/api/maps/${mapId}`)).areas.find((a: { name: string }) => a.name === "Camarilla Domain");
  expect(kept.points).toHaveLength(5);
});

test("maps: on a picture map a point snaps to a border near it unless that is switched off, an overlap is warned of, and a domain's editor learns nothing of a secret claim by either (#1624)", async ({ browser }) => {
  const custodian = await person(browser, "snapedge-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "snapedge-lead");
  const prince = await person(browser, "snapedge-prince");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Bordering Court ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  await send(l, "PUT", `/api/troupes/${troupe.id}/feeding`, { feeding: "book", territories: true });
  const editor = await havenVampire(prince.page, l, troupe.id, "Isolde Marchetti");
  const { id } = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "The bordered city", kind: "image" });
  const picture = await l.request.post(`/api/maps/${id}/image`, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(picture.status(), await picture.text()).toBe(200);
  // A domain with a sloping border, a territory in it, and a secret claim over the domain's east.
  type Areas = { areas: { id: string; name: string; points: [number, number][] }[] };
  const border = (x: number) => 0.5 - ((x - 0.1) / 0.8) * 0.1;
  const court: Areas = await send(l, "POST", `/api/maps/${id}/areas`, { kind: "claim", name: "Marchetti Court", claimant: "sect", claimant_name: "Camarilla", points: [[0.1, border(0.1)], [0.9, border(0.9)], [0.9, 0.95], [0.1, 0.95]] });
  const courtId = court.areas.find((a) => a.name === "Marchetti Court")!.id;
  await send(l, "POST", `/api/maps/${id}/areas`, { kind: "territory", new_territory: { name: "Lantern Row", size: "small" }, domain_id: courtId, points: [[0.15, 0.6], [0.4, 0.6], [0.4, 0.8], [0.15, 0.8]] });
  await send(l, "POST", `/api/maps/${id}/areas`, { kind: "claim", name: "Hidden Chantry", claimant: "named", claimant_name: "The Tremere", public: false, points: [[0.6, 0.6], [0.8, 0.6], [0.8, 0.8], [0.6, 0.8]] });
  await send(l, "PUT", `/api/maps/${id}/areas/${courtId}/editors/${editor}`, { level: "feeding" });

  // The map as one of them sees it, and a press `right` and `down` pixels from a place on it.
  const at = async (page: Page) => {
    if (isPhone(page)) await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/troupes/${troupe.id}/map`);
    const drawn = page.getByRole("group", { name: "Map: The bordered city" });
    await expect(drawn).toBeVisible();
    const press = async (target: Locator) => (isPhone(page) ? target.tap() : target.click());
    const spot = async (x: number, y: number, right = 0, down = 0) => {
      await toMiddle(drawn);
      const box = (await drawn.locator("image").first().boundingBox())!;
      return { x: box.x + x * box.width + right, y: box.y + y * box.height + down };
    };
    const tools = page.getByRole("toolbar", { name: "Map tools" });
    const draw = async (points: [x: number, y: number, right: number, down: number, says: string][]) => {
      for (const [i, [x, y, right, down, says]] of points.entries()) {
        const point = await spot(x, y, right, down);
        if (isPhone(page)) await page.touchscreen.tap(point.x, point.y);
        else await page.mouse.click(point.x, point.y);
        await expect(tools.getByText(new RegExp(i < 2 ? `: ${i + 1} of at least 3\\.$` : `^${i + 1} points\\.`))).toBeVisible();
        if (says) await expect(tools.getByText(says, { exact: true })).toBeVisible();
        else await expect(tools.getByText(/^Snapped/)).toHaveCount(0);
        await expect(drawn.locator("[data-snapped]")).toHaveCount(says ? 1 : 0);
      }
    };
    return { drawn, press, spot, tools, draw };
  };

  // The lead draws a territory along the sloping border and over Lantern Row, and is warned.
  const { drawn, press, spot, tools, draw } = await at(l);
  await press(l.getByRole("button", { name: "Edit the map" }));
  await press(tools.getByRole("button", { name: "Draw an area" }));
  const along = "Snapped to the border of Marchetti Court";
  await draw([[0.28, 0.7, 0, 0, ""], [0.52, 0.87, 0, 0, ""], [0.7, border(0.7), 0, 6, along], [0.3, border(0.3), 0, 6, along]]);
  await l.screenshot(shots("map-snapped"));
  await press(drawn.getByRole("button", { name: "Finish the shape at its first point" }));
  const form = l.getByRole("form", { name: "The new area" });
  await press(form.getByRole("radio", { name: "Territory" }));
  await expect(form.getByRole("note", { name: "Overlap" })).toContainText("It overlaps Lantern Row.");
  await l.screenshot(shots("map-overlap"));
  await form.getByLabel("Territory name").fill("Gallows Row");
  await expect(form.getByLabel("Domain").locator("option:checked")).toHaveText("Marchetti Court");
  await press(form.getByRole("button", { name: "Save the feeding territory" }));
  await expect(l.getByText("Drew Gallows Row. It overlaps Lantern Row.")).toBeVisible();

  // Its point dragged near Lantern Row's corner lands on it: they touch, and nothing is warned of.
  const point = async () => ((await send(l, "GET", `/api/maps/${id}`)) as Areas).areas.find((a) => a.name === "Gallows Row")!.points[0]!;
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await l.mouse.move(from.x, from.y);
    await l.mouse.down();
    await l.mouse.move(to.x, to.y, { steps: 6 });
  };
  await drag(await spot(0.28, 0.7), await spot(0.4, 0.6, 5, -4));
  await expect(tools.getByText("Snapped to a corner of Lantern Row", { exact: true })).toBeVisible();
  await l.mouse.up();
  await expect(l.getByText("Moved a point of Gallows Row.", { exact: true })).toBeVisible();
  expect(await point()).toEqual([0.4, 0.6]);
  await expect(l.getByRole("region", { name: "Gallows Row" }).getByRole("note", { name: "Overlap" })).toHaveCount(0);

  // With snapping off it goes where it is put, a few pixels away.
  const snapping = tools.getByRole("switch", { name: "Snap to borders" });
  await expect(snapping).toBeChecked();
  await press(snapping);
  await expect(snapping).not.toBeChecked();
  await drag(await spot(0.4, 0.6), await spot(0.4, 0.6, 8, -3));
  await expect(tools.getByText(/^Snapped/)).toHaveCount(0);
  await l.mouse.up();
  await expect.poll(async () => (await point())[0]).toBeGreaterThan(0.405);

  // The domain's editor snaps to what she sees, and not to the secret claim, nor hears of it.
  const p = prince.page;
  const hers = await at(p);
  await hers.press(p.getByRole("button", { name: "Edit my domain" }));
  await hers.press(hers.tools.getByRole("button", { name: "Draw a territory" }));
  await hers.draw([[0.8, 0.8, 4, 4, ""], [0.4, 0.8, 4, 4, "Snapped to a corner of Lantern Row"], [0.7, 0.7, 0, 0, ""]]);
  await hers.press(hers.drawn.getByRole("button", { name: "Finish the shape at its first point" }));
  const yard = p.getByRole("form", { name: "The new territory" });
  await expect(yard.getByRole("note", { name: "Overlap" })).toContainText("It overlaps Gallows Row.");
  await yard.getByLabel("Territory name").fill("Quiet Yard");
  await hers.press(yard.getByRole("button", { name: "Save the territory" }));
  await expect(p.getByText("Drew Quiet Yard. It overlaps Gallows Row.", { exact: true })).toBeVisible();
  await expect(p.getByText("Hidden Chantry")).toHaveCount(0);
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

  // It is locked there: a drag on it moves the map, and the pin stays (#1627).
  const drag = async () => {
    // Where the pin is now: the bar over the map comes and goes, and the map moves with it.
    const at = (await pin.boundingBox())!;
    const from = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
    await o.mouse.move(from.x, from.y);
    await o.mouse.down();
    await o.mouse.move(from.x + 30, from.y, { steps: 3 });
    await o.mouse.move(from.x + 60, from.y, { steps: 3 });
    await o.mouse.up();
  };
  await drag();
  expect(await pinOf(o, map.id, "The Belfry")).toEqual(placed);
  await o.getByRole("button", { name: "Show the whole map" }).click();

  // They move it with Move on its card: then dragged with a mouse, or put with a tap on a phone.
  if (isPhone(o)) await pin.tap();
  else await pin.click();
  await o.getByRole("region", { name: "The Belfry" }).getByRole("button", { name: "Move" }).click();
  await expect(o.getByRole("status").filter({ hasText: "Tap the map where you'd move The Belfry to, or drag it." })).toBeVisible();
  await expect(drawn.getByRole("button", { name: "The Belfry, Your character's Haven, unlocked to move" })).toBeVisible();
  await o.screenshot(shots("map-pin-moving"));
  if (isPhone(o)) await tap(middle.x + 60, middle.y);
  else await drag();
  await expect.poll(async () => (await pinOf(o, map.id, "The Belfry"))!.x).toBeGreaterThan(placed.x + 0.01);
  await expect(drawn.getByRole("button", { name: /unlocked to move/ })).toHaveCount(0);

  // The lead says its player can't move it any more, in the map's tools: the card has no locks.
  await l.goto(`/troupes/${troupe.id}/map`);
  const staffPin = l.getByRole("group", { name: "Map: Pin city" }).getByRole("button", { name: "The Belfry, Haven" });
  if (isPhone(l)) await staffPin.tap();
  else await staffPin.click();
  const staffCard = l.getByRole("region", { name: "The Belfry" });
  await expect(staffCard).toBeVisible();
  await expect(staffCard.getByRole("button", { name: /Move|Lock|Unlock/ })).toHaveCount(0);
  await l.getByRole("button", { name: "Edit the map" }).click();
  const may = staffCard.getByRole("switch", { name: "Its player can move it" });
  await expect(may).toBeChecked();
  await may.click();
  await expect(l.getByText("Only staff can move The Belfry's pin now.")).toBeVisible();
  await expect(may).not.toBeChecked();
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
  // A real-world map with no part of the world chosen, so it shows as a List. Addresses are
  // looked up in the e2e stack's made-up gazetteer (HORATIO_FAKE_ADDRESSES), not Nominatim.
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

/** Where a longitude and latitude are on the page, on a world map that shows `view` in the middle of `region`: as MapLibre projects them, in Web Mercator with 512 px tiles. */
async function onScreen(region: Locator, view: { lat: number; lon: number; zoom: number }, lon: number, lat: number) {
  const size = 512 * 2 ** view.zoom;
  const x = (lo: number) => ((lo + 180) / 360) * size;
  const y = (la: number) => ((1 - Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360)) / Math.PI) / 2) * size;
  await toMiddle(region);
  const box = (await region.boundingBox())!;
  return { x: box.x + box.width / 2 + x(lon) - x(view.lon), y: box.y + box.height / 2 + y(lat) - y(view.lat) };
}

test("maps: a player's Haven is pinned on a real-world map from its address, they drag it, and they see their own layers alone (#1534)", async ({ browser }) => {
  const custodian = await person(browser, "worldpin-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "worldpin-lead");
  const owner = await person(browser, "worldpin-owner");
  const rival = await person(browser, "worldpin-rival");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Haven Streets ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;

  // The lead's real-world map, through the API, on tiles from the e2e stack's file of Toronto.
  const area = await send(l, "POST", `/api/troupes/${troupe.id}/world-maps/areas`, { west: -79.5, south: 43.6, east: -79.25, north: 43.72 });
  await expect.poll(async () => (await send(l, "GET", `/api/world-maps/areas/${area.id}`)).state).toBe("ready");
  const map = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Lantern Wards", kind: "world", view: { lat: 43.655, lon: -79.38, zoom: 13 }, tile_area_id: area.id });
  // A district, a public claim and a secret one; a location of staff's.
  for (const drawn of [
    { kind: "district", name: "Cabbagetown", points: [[-79.37, 43.66], [-79.36, 43.66], [-79.36, 43.67]] },
    { kind: "claim", name: "Harbour Barony", claimant: "named", claimant_name: "Baron Ash", points: [[-79.39, 43.64], [-79.38, 43.64], [-79.38, 43.645]] },
    { kind: "claim", name: "Sabbat Docks", claimant: "sect", claimant_name: "Sabbat", public: false, points: [[-79.36, 43.64], [-79.35, 43.64], [-79.35, 43.645]] },
  ])
    await send(l, "POST", `/api/maps/${map.id}/areas`, drawn);
  const depot = await send(l, "POST", `/api/troupes/${troupe.id}/locations`, { name: "Tram Depot" });
  await send(l, "POST", `/api/maps/${map.id}/pins`, { x: -79.37, y: 43.65, location_id: depot.id });

  // Each player names their character's Haven with its address; Horatio places both from the
  // made-up gazetteer, inside the tiles.
  const lark = await havenVampire(owner.page, l, troupe.id, "Lark Ashby");
  const quill = await havenVampire(rival.page, l, troupe.id, "Quill Darrow");
  await send(owner.page, "POST", `/api/characters/${lark}/haven`, { name: "The Lantern", address: "40 Front Street" });
  await send(rival.page, "POST", `/api/characters/${quill}/haven`, { name: "Quill's Attic", address: "9 Sumach Street" });
  await expect.poll(async () => (await pinOf(l, map.id, "The Lantern"))?.auto, { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => (await pinOf(l, map.id, "Quill's Attic"))?.auto, { timeout: 15_000 }).toBe(true);
  // The map opens on the Lantern.
  const placed = (await pinOf(l, map.id, "The Lantern"))!;
  const view = { lat: placed.y, lon: placed.x, zoom: 14 };
  await send(l, "PATCH", `/api/maps/${map.id}`, { view });

  // The player sees the streets, and on them their own Haven.
  const o = owner.page;
  if (isPhone(o)) await o.setViewportSize({ width: 390, height: 844 });
  const tiles = tilesFrom(o);
  await o.goto(`/troupes/${troupe.id}/map`);
  const drawn = o.getByRole("region", { name: "Map: Lantern Wards" });
  await expectStreets(drawn, tiles);
  await o.screenshot(shots("world-map-player"));
  const pin = await onScreen(drawn, view, placed.x, placed.y);
  if (isPhone(o)) await o.touchscreen.tap(pin.x, pin.y);
  else await o.mouse.click(pin.x, pin.y);
  const card = o.getByRole("region", { name: "The Lantern" });
  await expect(card.getByText("Your character's Haven")).toBeVisible();
  await card.getByRole("button", { name: "Close" }).click();
  await expect(card).toBeHidden();

  // It is locked: a drag on it moves the map alone (#1627).
  const still = await onScreen(drawn, view, placed.x, placed.y);
  await o.mouse.move(still.x, still.y);
  await o.mouse.down();
  await o.mouse.move(still.x + 60, still.y, { steps: 5 });
  await o.mouse.up();
  expect(await pinOf(l, map.id, "The Lantern")).toEqual(placed);
  await o.getByRole("button", { name: "Show the whole map" }).click();

  // With Move they drag it a street or two along; it stops following the address.
  const again = await onScreen(drawn, view, placed.x, placed.y);
  if (isPhone(o)) await o.touchscreen.tap(again.x, again.y);
  else await o.mouse.click(again.x, again.y);
  await card.getByRole("button", { name: "Move" }).click();
  await expect(card).toBeHidden();
  const from = await overPin(drawn, () => onScreen(drawn, view, placed.x, placed.y));
  await o.mouse.down();
  await o.mouse.move(from.x + 30, from.y, { steps: 3 });
  await o.mouse.move(from.x + 60, from.y, { steps: 3 });
  await o.mouse.up();
  await expect.poll(async () => (await pinOf(o, map.id, "The Lantern"))!.x).toBeGreaterThan(placed.x);
  const moved = (await pinOf(o, map.id, "The Lantern"))!;
  expect(moved.auto).toBe(false);
  expect(moved.y).toBeCloseTo(placed.y, 3);

  // Their layers alone: the district, the public claim and their Haven; nothing of staff's, the
  // secret claim or the other player's Haven.
  let layers = o.getByRole("group", { name: "Layers" });
  if (isNarrow(o)) {
    await o.getByRole("button", { name: "Layers" }).click();
    layers = o.getByRole("dialog", { name: "Layers" }).getByRole("group", { name: "Layers" });
  }
  await expect(layers.getByRole("switch")).toHaveCount(3);
  for (const name of ["Districts", "Domain claims", "Havens"]) await expect(layers.getByRole("switch", { name })).toBeVisible();
  if (isNarrow(o)) await o.getByRole("dialog", { name: "Layers" }).getByRole("button", { name: "Close" }).click();
  await o.getByRole("radio", { name: "List" }).click();
  for (const shown of ["Cabbagetown", "Harbour Barony", "The Lantern"]) await expect(o.getByRole("listitem", { name: shown })).toBeVisible();
  for (const hidden of ["Sabbat Docks", "Tram Depot", "Quill's Attic"]) await expect(o.getByRole("listitem", { name: hidden })).toHaveCount(0);
});

test("maps: a pin on a real-world map let go of outside it is saved there once, and follows the mouse no more; a cancelled touch puts it back, and a shaky tap chooses it (#1590, #1593)", async ({ browser }) => {
  const custodian = await person(browser, "pinoff-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "pinoff-lead");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Pins Adrift ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const view = { lat: 43.655, lon: -79.38, zoom: 13 };
  const area = await send(l, "POST", `/api/troupes/${troupe.id}/world-maps/areas`, { west: -79.5, south: 43.6, east: -79.25, north: 43.72 });
  await expect.poll(async () => (await send(l, "GET", `/api/world-maps/areas/${area.id}`)).state).toBe("ready");
  const map = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Adrift Wards", kind: "world", view, tile_area_id: area.id });
  await send(l, "POST", `/api/maps/${map.id}/pins`, { x: view.lon, y: view.lat, label: "Lost Mitten" });

  if (isPhone(l)) await l.setViewportSize({ width: 390, height: 844 });
  const tiles = tilesFrom(l);
  await l.goto(`/troupes/${troupe.id}/map`);
  const drawn = l.getByRole("region", { name: "Map: Adrift Wards" });
  await expectStreets(drawn, tiles);
  let saves = 0;
  l.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().includes(`/api/maps/${map.id}/pins/`)) saves += 1;
  });

  const placed = () => onScreen(drawn, view, view.lon, view.lat);
  const cdp = await l.context().newCDPSession(l);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", at?: { x: number; y: number }) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [at] : [] });
  // The pin's panel, once the tools are open.
  const card = l.getByRole("region", { name: "Lost Mitten" });
  const unlock = card.getByRole("button", { name: "Unlock to move" });

  // Until it is unlocked a drag on it moves the map, not the pin, and saves nothing (#1627).
  const start = await placed();
  if (isPhone(l)) {
    await touch("touchStart", start);
    await touch("touchMove", { x: start.x + 20, y: start.y - 20 });
    await touch("touchMove", { x: start.x + 40, y: start.y - 40 });
    await touch("touchEnd");
  } else {
    await l.mouse.move(start.x, start.y);
    await l.mouse.down();
    await l.mouse.move(start.x + 40, start.y - 40, { steps: 5 });
    await l.mouse.up();
  }
  expect((await pinOf(l, map.id, "Lost Mitten"))!.x).toBe(view.lon);
  expect(saves).toBe(0);
  const whole = () => l.getByRole("button", { name: "Show the whole map" }).click();
  await whole();
  await l.getByRole("button", { name: "Edit the map" }).click();

  // A press that wanders a little is a tap: it chooses the pin, and moves and saves nothing (#1593).
  const near = await placed();
  const shaky = { x: near.x + 4, y: near.y + 3 };
  if (isPhone(l)) {
    await touch("touchStart", near);
    await touch("touchMove", shaky);
    await touch("touchEnd");
  } else {
    await l.mouse.move(near.x, near.y);
    await l.mouse.down();
    await l.mouse.move(shaky.x, shaky.y, { steps: 2 });
    await l.mouse.up();
  }
  await expect(card).toBeVisible();
  expect(saves).toBe(0);
  await whole();
  await unlock.click();

  // Dragged off and back again it is no tap, however near it ends: it is saved, and locked again.
  let from: { x: number; y: number };
  if (!isPhone(l)) {
    from = await overPin(drawn, placed);
    await l.mouse.down();
    await l.mouse.move(from.x + 40, from.y, { steps: 3 });
    await l.mouse.move(from.x + 2, from.y, { steps: 3 });
    await l.mouse.up();
    await expect.poll(async () => (await pinOf(l, map.id, "Lost Mitten"))!.x).toBeGreaterThan(view.lon);
    await unlock.click();
    expect(saves).toBe(1);
    saves = 0;
  }

  // Picked up in the middle of the map, and let go of above it: with the mouse, or with a finger on a phone.
  from = await overPin(drawn, placed);
  const top = (await drawn.boundingBox())!.y;
  const away = { x: from.x + 40, y: top - 15 };
  if (isPhone(l)) {
    await touch("touchStart", from);
    await touch("touchMove", { x: from.x + 40, y: from.y - 40 });
    await touch("touchCancel");
    // Back where it was, to be picked up again; nothing saved.
    from = await overPin(drawn, placed);
    expect(saves).toBe(0);
    await touch("touchStart", from);
    await touch("touchMove", { x: from.x + 40, y: from.y - 40 });
    await touch("touchMove", away);
    await touch("touchEnd");
  } else {
    await l.mouse.down();
    await l.mouse.move(from.x + 40, from.y - 40, { steps: 3 });
    await l.mouse.move(away.x, away.y, { steps: 5 });
    await l.mouse.up();
  }
  await expect.poll(async () => (await pinOf(l, map.id, "Lost Mitten"))!.y).toBeGreaterThan(view.lat);
  const kept = (await pinOf(l, map.id, "Lost Mitten"))!;
  const where = await onScreen(drawn, view, kept.x, kept.y);
  expect(Math.hypot(where.x - away.x, where.y - away.y)).toBeLessThan(2);

  // The mouse back over the map takes no pin with it, and a click there puts none down.
  await l.mouse.move(from.x - 60, from.y + 40, { steps: 3 });
  await l.mouse.down();
  await l.mouse.up();
  expect(await pinOf(l, map.id, "Lost Mitten")).toEqual(kept);
  expect(saves).toBe(1);
});

test("maps: a news story's address is looked up on a real-world map, said plainly when it can't be found, and a player finds the story there, and in the News alone once its place is taken away (#1639)", async ({ browser }) => {
  const custodian = await person(browser, "streetnews-cus");
  makeCustodian(custodian.email);
  const lead = await person(browser, "streetnews-lea");
  const player = await person(browser, "streetnews-pla");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Gazette Streets ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const p = player.page;
  const npc = await send(l, "POST", `/api/troupes/${troupe.id}/npcs`, { name: "Osric Venn", wizard: false });
  const given = await l.request.post(`/api/characters/${npc.id}/give-to-player`, { headers: HEADERS, data: { handle: player.handle, carried_xp: 0, carried_reason: "" } });
  expect(given.status(), await given.text()).toBe(204);
  const area = await send(l, "POST", `/api/troupes/${troupe.id}/world-maps/areas`, { west: -79.5, south: 43.6, east: -79.25, north: 43.72 });
  await expect.poll(async () => (await send(l, "GET", `/api/world-maps/areas/${area.id}`)).state).toBe("ready");
  const map = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Gazette Wards", kind: "world", view: { lat: 43.655, lon: -79.38, zoom: 13 }, tile_area_id: area.id });
  await send(l, "POST", `/api/troupes/${troupe.id}/agencies`, { name: "The Night Wire", colour: "#204080" });
  await send(l, "PATCH", `/api/troupes/${troupe.id}`, { map_news: true });
  for (const page of [l, p]) if (isPhone(page)) await page.setViewportSize({ width: 390, height: 844 });
  const tap = async (target: Locator) => (isPhone(target.page()) ? target.tap() : target.click());

  await l.goto(`/troupes/${troupe.id}/news/write`);
  await l.getByLabel("Headline").fill("Theft on Front Street");
  const where = l.getByRole("region", { name: "Where it happened" });
  const small = where.getByRole("region", { name: "Map: Gazette Wards" });
  const smallTiles = tilesFrom(l);
  await tap(where.getByRole("button", { name: "Put it on the map" }));
  await expectStreets(small, smallTiles);
  const address = where.getByLabel("Or find an address");
  await address.fill("1 Nowhere Lane");
  await tap(where.getByRole("button", { name: "Find it" }));
  await expect(where.getByRole("alert")).toContainText(/tap the map where it happened/i);
  // One the stack's made-up lookup puts near the middle of the map.
  await address.fill("111 Front Street");
  await tap(where.getByRole("button", { name: "Find it" }));
  await expect(where.getByText(/Found: 111 Front Street/)).toBeVisible();
  // The map flies there and draws new streets, and with no graphics card the page answers nothing meanwhile (#1696).
  await atRest(small);
  await l.screenshot(shots("map-news-address"));
  // Published, the page is read again, and the map drawn again with the story on it, before the story opens and is asked for.
  const opened = l.waitForResponse((r) => /\/api\/posts\/[0-9a-f-]{36}$/.test(r.url()) && r.request().method() === "GET" && r.ok());
  await tap(l.getByRole("button", { name: "Publish now" }));
  await opened;
  await expect(l.getByRole("heading", { name: "Theft on Front Street" })).toBeVisible();
  const [story] = (await send(p, "GET", `/api/maps/${map.id}`)).stories;
  expect(story).toMatchObject({ title: "Theft on Front Street", agency: "The Night Wire", colour: "#204080" });

  // The player taps its mark among the streets.
  const tiles = tilesFrom(p);
  await p.goto(`/troupes/${troupe.id}/map`);
  const drawn = p.getByRole("region", { name: "Map: Gazette Wards" });
  await expectStreets(drawn, tiles);
  const at = await onScreen(drawn, { lat: 43.655, lon: -79.38, zoom: 13 }, story.x, story.y);
  // The mark stands over its spot.
  if (isPhone(p)) await p.touchscreen.tap(at.x, at.y - 20);
  else await p.mouse.click(at.x, at.y - 20);
  const card = p.getByRole("region", { name: "Theft on Front Street" });
  await expect(card.getByText(/The Night Wire/)).toBeVisible();
  await p.screenshot(shots("map-news-world"));
  await tap(card.getByRole("link", { name: "Read the story" }));
  await expect(p).toHaveURL(new RegExp(`/news/${story.id}$`));

  // Its place taken away, it is off the map, and still in the News.
  await send(l, "PUT", `/api/posts/${story.id}`, { ...(await writtenAs(l, story.id)), place: null });
  expect((await send(p, "GET", `/api/maps/${map.id}`)).stories).toEqual([]);
  await p.reload();
  await expect(p.getByRole("heading", { name: "Theft on Front Street" })).toBeVisible();
});

test("maps: a real-world map goes back to a day typed in, shows who claimed the domain then, and comes back to today (#1640)", async ({ browser }) => {
  const custodian = await person(browser, "olderstreet-cus");
  const lead = await person(browser, "olderstreet-lea");
  const block = [[-79.4, 43.645], [-79.36, 43.645], [-79.36, 43.665], [-79.4, 43.665]];
  const { l, drawn, tap, tapAt, saved } = await atWorldMap(custodian, lead, `Older Streets ${run}`, { areas: [{ kind: "claim", name: "The Core", claimant: "sect", claimant_name: "Camarilla", points: block }] });
  const map = await saved();
  const [core] = map.areas as unknown as { id: string }[];
  await send(l, "POST", `/api/maps/${map.id}/areas/${core!.id}/borders`, { starts_on: "1987-01-01", ends_on: "2004-06-01", points: block, claimant: "named", claimant_name: "Baron Teague", claimant_sect: "Anarch", public: true });

  await tap(l.getByRole("button", { name: "Through time" }));
  await expect(l.getByRole("slider", { name: "Date" })).toHaveAttribute("aria-valuetext", "Today");
  await l.getByLabel("Or go to a day").fill("1994-03-05");
  await expect(l.getByRole("region", { name: "Through time" })).toContainText("1994");
  await tapAt(0, 0);
  const card = l.getByRole("region", { name: "The Core" });
  await expect(card.getByText(/Baron Teague/)).toBeVisible();
  await l.screenshot(shots("map-past-world"));

  // Played on, the streets stay drawn under it.
  await tap(l.getByRole("button", { name: "Play", exact: true }));
  await expect(l.getByRole("region", { name: "Through time" })).toContainText("1995");
  await tap(l.getByRole("button", { name: "Pause" }));
  expect((await drawn.locator("canvas").screenshot()).length).toBeGreaterThan(STREETS_PNG);
  await tap(l.getByRole("button", { name: "Back to today" }));
  await tapAt(0, 0);
  await expect(card.getByText(/Camarilla/)).toBeVisible();
  await expect(card.getByText(/Baron Teague/)).toHaveCount(0);
});

/** A story as its form would send it back. */
async function writtenAs(page: Page, id: string) {
  const post = await send(page, "GET", `/api/posts/${id}`);
  return { agency_id: post.agency_id, title: post.title, body: post.body };
}
