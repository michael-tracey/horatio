import { expect, test, type Locator, type Page } from "@playwright/test";
import { ATTRIBUTES_AND_FOCUSES, backstoryOptional, builtVampire, characterTab, closeContextsAfterEach, creatingVampire, makeCustodian, openNewTroupe, openScene, PASSWORD, person, run, shots, topBar, undoInHeader, tabSettings, setupSection } from "./support";

/** The Play View at a game: blood, feeding, the Beast and derangements. */

closeContextsAfterEach();

test("the Play View's Sheet tab puts the archetype in the subheader, and says what each trait does", async ({ browser }) => {
  const { page: p } = await person(browser, "play-glossary");
  await p.getByLabel("Name").fill("Footnote");
  await p.getByRole("button", { name: "Create" }).click();
  await expect(p.getByRole("heading", { name: "Concept" })).toBeVisible();
  const id = new URL(p.url()).pathname.split("/")[2]!;
  const put = async (url: string, data: object) => {
    const response = await p.request.put(url, { headers: { "X-Horatio": "1" }, data });
    expect(response.status(), await response.text()).toBe(200);
  };
  await put(`/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
  await put(`/api/characters/${id}/traits`, { category: "archetype", name: "Loner", rating: null });
  await put(`/api/characters/${id}/traits`, { category: "sect", name: "Camarilla", rating: null });
  await put(`/api/characters/${id}/creation/categories/skills`, { picks: [{ name: "Athletics", rating: 2 }] });
  await put(`/api/characters/${id}/creation/categories/backgrounds`, { picks: [{ name: "Generation", rating: 1 }] });
  await p.goto(`/play/characters/${id}?tab=sheet`);
  await expect(p.getByRole("heading", { name: "Footnote" })).toBeVisible();

  // The clan, archetype and sect are in the subheader, each with an ⓘ, and have no panels of their own.
  await expect(p.getByText("Loner", { exact: true })).toBeVisible();
  await expect(p.getByRole("heading", { name: "Skills" })).toBeVisible();
  for (const part of ["Archetype", "Clan", "Sect"]) await expect(p.getByRole("heading", { name: part, exact: true })).toHaveCount(0);
  await p.getByRole("button", { name: "About Loner" }).click();
  await expect(p.getByText("You can't work within the system.")).toBeVisible();
  await expect(p.getByText("MET: VTM p. 87")).toBeVisible();
  await p.keyboard.press("Escape");
  await p.getByRole("button", { name: "About Brujah" }).click();
  await expect(p.getByText("In-clan disciplines: Celerity, Potence, Presence.")).toBeVisible();
  await p.keyboard.press("Escape");

  // A skill opens to what it lets you do, from the book, with the page.
  await p.getByRole("button", { name: "Athletics", exact: true }).click();
  await expect(p.getByText("Swimming, climbing and jumping are simple actions for you")).toBeVisible();
  await expect(p.getByText("MET: VTM p. 92")).toBeVisible();
  // So does a background, and both stay open.
  await p.getByRole("button", { name: "Generation", exact: true }).click();
  await expect(p.getByText("MET: VTM pp. 100-102")).toBeVisible();
  await expect(p.getByText("Swimming, climbing and jumping are simple actions for you")).toBeVisible();
  await p.screenshot(shots("play-sheet-info"));
});

test("a troupe's house wording on a power shows on the Play View, marked as the troupe's, under the book's summary (#433)", async ({ browser }) => {
  const custodian = await person(browser, "wording-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "wording-lead");
  const player = await person(browser, "wording-player");
  const troupeName = `Hall of Glosses ${run}`;
  const headers = { "X-Horatio": "1" };
  await custodian.page.reload();
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: troupeName, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId: string = (await made.json()).id;
  await backstoryOptional(lead.page, troupeId);

  // The lead gives Presence the troupe's own wording, added to the book's.
  const l = lead.page;
  await l.goto(`/troupes/${troupeId}/setup/rules/book-traits`);
  await l.getByLabel("Category").selectOption({ label: "Disciplines" });
  await l.getByRole("searchbox", { name: "Search book traits" }).fill("presence");
  await l.getByRole("list", { name: "Book traits found" }).getByRole("button", { name: /^Presence/ }).click();
  await l.getByLabel("House wording").fill("Majesty lasts one scene here, not an hour.");
  await expect(l.getByLabel("How players see it")).toContainText("Majesty lasts one scene here, not an hour.");
  await l.getByRole("button", { name: "Save", exact: true }).click();
  const changed = l.locator("section").filter({ has: l.getByRole("heading", { name: "Changed in this troupe", exact: true }) });
  await expect(changed.getByRole("listitem").filter({ hasText: "Presence" })).toContainText("Own wording, added to the book's");

  // A player's Brujah with Presence makes the troupe home.
  const p = player.page;
  const id = await builtVampire(p, "Gloss", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  const asked = await p.request.post(`/api/characters/${id}/home-troupe`, { headers, data: { troupe_id: troupeId } });
  expect(asked.status(), await asked.text()).toBeLessThan(300);
  const [request] = await (await l.request.get(`/api/troupes/${troupeId}/approvals`)).json();
  const approved = await l.request.post(`/api/approvals/${request.id}/approve`, { headers, data: {} });
  expect(approved.status(), await approved.text()).toBeLessThan(300);

  // On the Play View's Sheet tab, Presence opens to the troupe's wording, marked so, under the book's.
  await p.goto(`/play/characters/${id}?tab=sheet`);
  await p.getByRole("button", { name: "Presence", exact: true }).click();
  const wording = p.getByTestId("house-wording");
  await expect(wording).toContainText("House rule");
  await expect(wording).toContainText("Majesty lasts one scene here, not an hour.");
  await p.screenshot(shots("play-house-wording"));

  // The House rules tab lists it under Changed wording.
  await p.goto(`/troupes/${troupeId}/house-rules`);
  const worded = p.locator("section").filter({ has: p.getByRole("heading", { name: "Changed wording", exact: true }) });
  await expect(worded).toContainText("Majesty lasts one scene here, not an hour.");
});

test("a troupe switches Play View tabs off: Pools goes from a player's Play View, and with every tab off its PCs have no Play while staff still run NPCs and scenes (#673)", async ({ browser }) => {
  const custodian = await person(browser, "tabs-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "tabs-lead");
  const player = await person(browser, "tabs-player");
  const troupeName = `Paper Court ${run}`;
  const headers = { "X-Horatio": "1" };
  await custodian.page.reload();
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: troupeName, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId: string = (await made.json()).id;
  await backstoryOptional(lead.page, troupeId);

  // A player's Brujah makes the troupe home.
  const l = lead.page;
  const p = player.page;
  const id = await builtVampire(p, "Quire", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  const asked = await p.request.post(`/api/characters/${id}/home-troupe`, { headers, data: { troupe_id: troupeId } });
  expect(asked.status(), await asked.text()).toBeLessThan(300);
  const [request] = await (await l.request.get(`/api/troupes/${troupeId}/approvals`)).json();
  const approved = await l.request.post(`/api/approvals/${request.id}/approve`, { headers, data: {} });
  expect(approved.status(), await approved.text()).toBeLessThan(300);
  // And an NPC the lead runs.
  const npc = await l.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Folio", wizard: false } });
  expect(npc.status(), await npc.text()).toBe(201);
  const folio: string = (await npc.json()).id;

  // Every tab is on until the troupe switches one off.
  await p.goto(`/characters/${id}`);
  await p.getByRole("link", { name: "Play", exact: true }).click();
  const tabs = p.getByRole("tablist", { name: "Play View" });
  await expect(tabs.getByRole("tab", { name: "Pools" })).toBeVisible();

  // The lead switches Pools off in Setup › Game nights, through At game's Settings › link (#784, #909, #1515).
  await l.goto(`/troupes/${troupeId}/at-game`);
  const setting = (await tabSettings(l, "Game nights")).getByRole("region", { name: "Play View tabs", exact: true });
  const pools = setting.getByRole("switch", { name: "Pools", exact: true });
  await expect(pools).toBeChecked();
  await pools.click();
  await expect(pools).not.toBeChecked();

  // The player's Play View has no Pools tab; a link to it opens on the Tracker, as their settings choose.
  await p.goto(`/play/characters/${id}?tab=pools`);
  await expect(tabs.getByRole("tab", { name: "Sheet" })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: "Pools" })).toHaveCount(0);
  await expect(tabs.getByRole("tab", { name: "Tracker" })).toHaveAttribute("aria-selected", "true");
  await p.screenshot(shots("play-tabs-no-pools"));

  // Then every tab off: the last one says what that does before it's saved.
  for (const name of ["Sheet", /^Tracker/, /^Status/, "Equipment"]) {
    const box = setting.getByRole("switch", typeof name === "string" ? { name, exact: true } : { name });
    await box.click();
    await expect(box).not.toBeChecked();
  }
  await setting.getByRole("switch", { name: "Throws", exact: true }).click();
  const asking = setting.getByRole("alertdialog", { name: "Turn the Play View off for players" });
  await expect(asking).toContainText("the troupe doesn't use the Play View for players: their characters have no Play");
  await expect(asking).toContainText("Staff still run NPCs and scenes");
  // The card alone: a full-page screenshot can flip Setup's wide layout and remount the card, losing the question.
  await setting.screenshot({ path: shots("play-tabs-last-off").path });
  await asking.getByRole("button", { name: "Turn the Play View off for players" }).click();
  await expect(setting.getByText("The Play View is off for players.")).toBeVisible();

  // The character has no Play button, and its Play View says why.
  await p.goto(`/characters/${id}`);
  await expect(p.getByRole("heading", { name: /^Quire/ })).toBeVisible();
  await expect(p.getByRole("link", { name: "Play", exact: true })).toHaveCount(0);
  await p.goto(`/play/characters/${id}`);
  await expect(p.getByText("Quire's troupe doesn't use the Play View.")).toBeVisible();

  // The lead still opens the NPC's Play View, with every tab, Pools too.
  await l.goto(`/characters/${folio}`);
  await l.getByRole("link", { name: "Play", exact: true }).click();
  const npcTabs = l.getByRole("tablist", { name: "Play View" });
  await expect(npcTabs.getByRole("tab", { name: "Pools" })).toBeVisible();
  await expect(npcTabs.getByRole("tab", { name: "Tracker" })).toBeVisible();

  // And runs a scene with it from At game.
  await l.goto(`/troupes/${troupeId}/at-game`);
  await l.getByRole("link", { name: "Open the scenes" }).click();
  await expect(l.getByRole("heading", { name: "Scenes", exact: true })).toBeVisible();
  const sceneId = await openScene(l, troupeId, "The bindery");
  const pinned = await l.request.put(`/api/troupes/${troupeId}/scenes/${sceneId}/characters/${folio}`, { headers });
  expect(pinned.status(), await pinned.text()).toBe(200);
  // A PC with no Play View isn't put in a scene.
  const refused = await l.request.put(`/api/troupes/${troupeId}/scenes/${sceneId}/characters/${id}`, { headers });
  expect(refused.status()).toBe(409);
  await l.reload();
  await expect(l.getByRole("article", { name: "Folio" })).toContainText("Willpower");
});

test("a notepad on the Pools tab: its player writes it, with no signal too, and the storytellers read it on the Play View and the sheet (#1410)", async ({ browser }) => {
  const custodian = await person(browser, "notepad-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "notepad-lead");
  const player = await person(browser, "notepad-player");
  const troupeName = `Inkwell Court ${run}`;
  const headers = { "X-Horatio": "1" };
  await custodian.page.reload();
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: troupeName, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId: string = (await made.json()).id;
  await backstoryOptional(lead.page, troupeId);

  // A player's Brujah makes the troupe home.
  const l = lead.page;
  const p = player.page;
  const id = await builtVampire(p, "Scrivener", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  const asked = await p.request.post(`/api/characters/${id}/home-troupe`, { headers, data: { troupe_id: troupeId } });
  expect(asked.status(), await asked.text()).toBeLessThan(300);
  const [request] = await (await l.request.get(`/api/troupes/${troupeId}/approvals`)).json();
  const approved = await l.request.post(`/api/approvals/${request.id}/approve`, { headers, data: {} });
  expect(approved.status(), await approved.text()).toBeLessThan(300);

  // The player writes in the notepad under the pools; it saves as they type.
  await p.goto(`/play/characters/${id}?tab=pools`);
  const notepad = p.getByRole("region", { name: "Notepad" });
  const writing = notepad.getByRole("textbox", { name: "Notepad" });
  await writing.fill("+1 Social with the Sheriff tonight");
  await expect(notepad.getByText("Saved", { exact: true })).toBeVisible();

  // With no signal it waits on the phone, and saves when the signal returns.
  await p.context().setOffline(true);
  await writing.fill("+1 Social with the Sheriff tonight\nOwes Mara a minor boon");
  await expect(notepad.getByText("Kept on this device; it saves when there's a signal")).toBeVisible();
  await p.context().setOffline(false);
  await expect(notepad.getByText("Saved", { exact: true })).toBeVisible();
  await p.screenshot(shots("play-notepad"));

  // Kept from game to game: a Reset leaves it.
  const reset = await p.request.post(`/api/characters/${id}/play/reset`, { headers, data: {} });
  expect(reset.status(), await reset.text()).toBe(200);
  await p.reload();
  await expect(writing).toHaveValue("+1 Social with the Sheriff tonight\nOwes Mara a minor boon");

  // The lead reads it on the character's Play View, and can't change it.
  await l.goto(`/play/characters/${id}?tab=pools`);
  const read = l.getByRole("region", { name: "Notepad" });
  await expect(read).toContainText("Owes Mara a minor boon");
  await expect(read).toContainText("Scrivener's player writes it");
  await expect(read.getByRole("textbox")).toHaveCount(0);
  // And on the sheet.
  await l.goto(`/characters/${id}`);
  await expect(l.getByText("Play View notepad")).toBeVisible();
  await expect(l.getByText("Owes Mara a minor boon")).toBeVisible();
});

test("at a game, the Play View tracks blood and uses, offline too, and the storytellers reset the troupe", async ({ browser }) => {
  const custodian = await person(browser, "play-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "play-lead");
  const troupeName = `Court of Candles ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  // An NPC the lead runs at game, made straight through the API: Generation 2 (12
  // blood, 2 a turn), Herd 2, Physical 5, Social 4, Mental 3, Dodge 2, Intimidation 3
  // and Celerity 2.
  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Lucien", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const npc = (await made.json()).id;
  for (const [category, name, rating] of [
    ["clan", "Toreador", null],
    ["backgrounds", "Generation", 2],
    ["backgrounds", "Herd", 2],
    ["attributes", "Physical", 5],
    ["attributes", "Social", 4],
    ["attributes", "Mental", 3],
    ["skills", "Dodge", 2],
    ["skills", "Intimidation", 3],
    ["disciplines", "Celerity", 2],
    ["disciplines", "Potence", 2],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category, name, rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  }

  // A house rule: characters start a game with 8 blood.
  await setupSection(p, troupeId, "game-nights");
  const startingBlood = p.getByRole("region", { name: "Blood at the start of a game" });
  await startingBlood.getByRole("radio", { name: "This much" }).check();
  await startingBlood.getByLabel("Starting blood").fill("8");
  await startingBlood.getByRole("button", { name: "Save", exact: true }).click();
  await expect(p.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(startingBlood.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

  // Play, from the sheet.
  await p.goto(`/characters/${npc}/sheet`);
  await p.getByRole("link", { name: "Play", exact: true }).click();
  await expect(p.getByRole("heading", { name: "Lucien" })).toBeVisible();
  await expect(p.getByLabel("Blood: 8 of 12")).toBeVisible();
  await expect(p.getByText("2 blood a turn")).toBeVisible();
  // The header names the generation two dots of Generation give, not "Generation 2".
  await expect(p.getByText("9th generation")).toBeVisible();
  // Quick notes start on, but Blood, Willpower and healing never stop to ask.
  await expect(p.getByLabel("Quick notes")).toBeChecked();
  await p.getByRole("button", { name: "Spend Blood", exact: true }).click();
  await expect(p.getByLabel("Blood: 7 of 12")).toBeVisible();
  await expect(p.getByRole("dialog", { name: "Note for this spend" })).toHaveCount(0);
  await expect(p.getByText("Blood 8 → 7")).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
  // The tap says what it did in a toast, with Undo; Undo for it is in the header too.
  await expect(p.getByText("Spent 1 Blood · 7/12")).toBeVisible();
  const header = p.getByRole("banner");
  await expect(await undoInHeader(p, "Blood 8 → 7")).toBeEnabled();
  // The boxes are only to look at: brushing one changes nothing.
  const bloodPanel = p.locator("section").filter({ has: p.getByLabel("Blood: 7 of 12") });
  await bloodPanel.locator("[aria-hidden=true] > span").first().click();
  await bloodPanel.locator("[aria-hidden=true] > span").last().click();
  await expect(p.getByLabel("Blood: 7 of 12")).toBeVisible();
  await expect(p.getByText("Blood 7 → 6")).toHaveCount(0);
  // Humanity's "−" is outlined, not filled red like spending Blood.
  await expect(p.getByRole("button", { name: "Spend Humanity" })).not.toHaveClass(/(^|\s)bg-blood(\s|$)/);
  await expect(p.getByRole("button", { name: "Spend Blood", exact: true })).toHaveClass(/(^|\s)bg-blood(\s|$)/);
  // On a phone the screen is kept on by default; the switch in the header turns it off,
  // remembered on this device. A computer has no switch (#1246).
  const awake = header.getByRole("button", { name: "Keep the screen on" });
  if (test.info().project.name === "phone") {
    await expect(awake).toHaveAttribute("aria-pressed", "true");
    await awake.click();
    await expect(awake).toHaveAttribute("aria-pressed", "false");
    await p.reload();
    await expect(awake).toHaveAttribute("aria-pressed", "false");
    await awake.click();
    await expect(awake).toHaveAttribute("aria-pressed", "true");
  } else {
    await expect(awake).toHaveCount(0);
  }

  await p.getByLabel("Quick notes").uncheck();

  // The Pools tab, loaded once with the page: initiative with and without
  // Celerity, Dodge, and what each power does. The Sheet tab has the stats.
  await p.getByRole("tab", { name: "Pools" }).click();
  const initiative = p.getByRole("listitem").filter({ hasText: /^Initiative/ });
  await expect(initiative.getByText("5", { exact: true })).toBeVisible();
  // The pools come first; the switches are in a drawer from the button at the foot.
  const switches = p.getByRole("button", { name: "Forms, powers and modifiers" });
  await expect(switches).toHaveAccessibleDescription("Nothing in use");
  await expect(switches).toHaveAttribute("aria-expanded", "false");
  await expect(p.getByRole("heading", { name: "Forms and powers in use" })).toHaveCount(0);
  await p.evaluate(() => window.scrollTo(0, 0));
  await expect(p.locator("main section h2").first()).toBeInViewport();
  // It stays at the foot of the screen whatever the scroll, and the last panel clears it.
  await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(switches).toBeInViewport();
  const foot = await switches.boundingBox();
  const last = await p.locator("main section").last().boundingBox();
  expect(last!.y + last!.height).toBeLessThanOrEqual(foot!.y);
  await p.evaluate(() => window.scrollTo(0, 0));
  await switches.click();
  await expect(switches).toHaveAttribute("aria-expanded", "true");
  await expect(p.getByRole("dialog", { name: "Forms, powers and modifiers" })).toBeVisible();
  // Celerity switched on: Alacrity adds its two powers to initiative, until it is off.
  await p.getByLabel("Celerity on").check();
  await expect(initiative.getByText("7", { exact: true })).toBeVisible();
  // Taps on any tab say what they did, and Undo is in the header there too.
  await expect(p.getByText("Celerity switched on")).toBeVisible();
  await expect(await undoInHeader(p, /Celerity on/)).toBeEnabled();
  await expect(initiative).toContainText("Physical 5 + Alacrity 2");
  await expect(p.getByRole("region", { name: "Switched on now" })).toContainText("On: Celerity");
  // Without Quickness (#601), nothing more with it.
  await expect(p.getByText(/^Quickness \(p\. 214\)/)).toHaveCount(0);
  await expect(switches).toHaveAccessibleDescription(/In use: Celerity/);
  await p.getByLabel("Celerity on").uncheck();
  await expect(switches).toHaveAccessibleDescription("Nothing in use");
  await expect(initiative.getByText("5", { exact: true })).toBeVisible();
  await expect(p.getByRole("listitem").filter({ hasText: /^Dodge/ }).getByText("7", { exact: true }).first()).toBeVisible();
  await expect(p.getByText("Alacrity", { exact: true })).toBeVisible();
  // Each attack shows what a hit does, with Potence's Might in the breakdown.
  const unarmed = p.getByRole("listitem").filter({ hasText: /^Unarmed attack/ });
  await expect(unarmed.getByText("Damage 2 (1 unarmed + 1 Might) · exceptional 3")).toBeVisible();
  // The Blood rule is said once, over Combat, not under every attack.
  await expect(p.getByText("Spend Blood for +1 Physical each, up to 2 a turn.")).toHaveCount(1);
  // The player's own modifier: Social pools go up while it is on, with Fame in the breakdown.
  const social = p.getByRole("listitem").filter({ hasText: /^Resisting Social powers/ });
  await expect(social).not.toContainText("Fame");
  await p.getByLabel("Your own modifier").fill("Fame");
  await p.getByLabel("Amount").fill("2");
  await p.getByLabel("Applies to").selectOption("Social");
  await p.getByLabel("When (a note)").fill("against mortals");
  await p.getByRole("button", { name: "Add modifier" }).click();
  await expect(social).toContainText("Fame 2");
  await expect(p.getByText("+2 Social pools, against mortals")).toBeVisible();
  await expect(switches).toHaveAccessibleDescription(/In use: \+2 Fame/);
  // Escape closes the drawer and puts focus back on the button; the button opens it again.
  await p.keyboard.press("Escape");
  await expect(p.getByRole("dialog", { name: "Forms, powers and modifiers" })).toHaveCount(0);
  await expect(switches).toBeFocused();
  await switches.click();
  // Switched off, it drops back and waits at the foot of the tab.
  await p.getByLabel("Fame on").click();
  await expect(p.getByLabel("Fame on")).not.toBeChecked();
  await expect(social).not.toContainText("Fame");
  await expect(p.getByRole("heading", { name: "Switched off" })).toBeVisible();
  await p.getByLabel("Fame on").click();
  await expect(social).toContainText("Fame 2");
  await p.keyboard.press("Escape");
  // Other tests (issue #371): attribute + skill, with the player's own modifiers; the
  // storyteller may name another attribute, and one tap counts it.
  const others = p.locator("section").filter({ has: p.getByRole("heading", { name: "Other tests" }) });
  const intimidation = others.getByRole("listitem").filter({ hasText: /^Intimidation/ });
  await expect(intimidation).toContainText("Social 4 + Intimidation 3 + Fame 2");
  await expect(intimidation.getByText("9", { exact: true })).toBeVisible();
  await others.getByRole("radio", { name: "Mental", exact: true }).click();
  await expect(intimidation).toContainText("Mental 3 + Intimidation 3");
  await expect(intimidation.getByText("6", { exact: true })).toBeVisible();
  await others.getByRole("radio", { name: "As listed" }).click();
  await expect(intimidation.getByText("9", { exact: true })).toBeVisible();
  // Dodge is in Combat, not again here.
  await expect(others.getByRole("listitem").filter({ hasText: /^Dodge/ })).toHaveCount(0);
  await p.screenshot(shots("play-pools"));
  await p.getByRole("tab", { name: "Sheet" }).click();
  await expect(p.getByRole("heading", { name: "Attributes" })).toBeVisible();
  await expect(p.getByRole("tab", { name: "Sheet" })).toHaveAttribute("aria-selected", "true");
  await p.screenshot(shots("play-sheet"));
  await p.getByRole("tab", { name: "Tracker" }).click();

  // No signal: the tap waits on the phone, and goes when the signal returns.
  // The toast's Undo works offline too: the undo waits with it.
  await p.context().setOffline(true);
  await p.getByRole("button", { name: "Spend Blood", exact: true }).click();
  const spent = p.getByText("Spent 1 Blood · 6/12");
  await expect(spent).toBeVisible();
  await p.screenshot(shots("play-toast"));
  await spent.locator("..").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(p.getByText("Undone · Blood 7/12")).toBeVisible();
  await expect(p.getByLabel("Blood: 7 of 12")).toBeVisible();
  await expect(p.getByText("Undid: Blood 7 → 6")).toBeVisible();
  await p.getByRole("button", { name: "Spend Willpower", exact: true }).click();
  await expect(p.getByLabel("Willpower: 5 of 6")).toBeVisible();
  await expect(p.getByRole("status")).toContainText("Offline, 3 taps waiting");
  // A phone shows the short form, "Offline · 3" (#1246).
  const waitingWords = p.getByRole("status").getByText("taps waiting", { exact: true });
  if (test.info().project.name === "phone") await expect(waitingWords).toBeHidden();
  else await expect(waitingWords).toBeVisible();
  await p.screenshot(shots("play-offline"));
  await p.context().setOffline(false);
  await expect(p.getByRole("status")).toHaveText("Saved");
  // Undo in the header takes it back.
  await (await undoInHeader(p, "Willpower 6 → 5")).click();
  await expect(p.getByText("Undid: Willpower 6 → 5")).toBeVisible();
  await expect(p.getByLabel("Willpower: 6 of 6")).toBeVisible();

  // Quick notes: what a Herd point was for. Then aggravated damage.
  await p.getByLabel("Quick notes").check();
  await p.getByRole("button", { name: "Use Herd" }).click();
  // The note field waits to be tapped, so the keyboard doesn't come up by itself.
  await expect(p.getByLabel(/What was Herd for/)).not.toBeFocused();
  await expect(p.getByRole("dialog").getByRole("button", { name: "Skip the note" })).toBeVisible();
  await p.getByLabel(/What was Herd for/).fill("fed at the club");
  await p.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(p.getByText("Herd 2 → 1")).toBeVisible();
  await expect(p.getByText("“fed at the club”")).toBeVisible();
  await p.getByLabel("Quick notes").uncheck();
  await p.getByRole("button", { name: "+ Aggravated" }).click();
  await expect(p.getByText("Health: took 1 aggravated (0 → 1 marked)")).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
  // The server has it all: a reload shows the same.
  await p.reload();
  await expect(p.getByLabel("Blood: 7 of 12")).toBeVisible();
  await expect(p.getByText("Backgrounds · 1 of 2 left")).toBeVisible();
  await p.screenshot(shots("play"));

  // After the game the lead resets the whole troupe, from People → At game.
  await p.goto(`/troupes/${troupeId}/at-game`);
  await expect(p.getByText("Blood 7/12")).toBeVisible();
  await p.getByRole("button", { name: "Reset everyone…" }).click();
  await p.getByRole("button", { name: "Reset everyone for the next game" }).click();
  await expect(p.getByText("1 character was reset.")).toBeVisible();
  await expect(p.getByText("Blood 8/12")).toBeVisible();
  await p.screenshot(shots("play-troupe"));

  // A fresh game, with the last one's log kept.
  await p.getByRole("link", { name: "Lucien" }).click();
  await expect(p.getByLabel("Blood: 8 of 12")).toBeVisible();
  await expect(p.getByText("Game 2")).toBeVisible();
  await p.getByRole("button", { name: /Game 1 ·/ }).click();
  await expect(p.getByText("“fed at the club”")).toBeVisible();

  // The modifier is still there after the Reset, and prints beside the pools it changes while it is on.
  await p.getByRole("tab", { name: "Pools" }).click();
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await expect(p.getByLabel("Fame on")).toBeChecked();
  await p.goto(`/print/characters/${npc}`);
  await expect(p.getByText("(+2 Fame)", { exact: true })).toBeVisible();
  await expect(p.getByText("2 damage (3 exceptional)", { exact: true })).toBeVisible();
  await p.goBack();

  // With ratings as pips in Settings, the Sheet and Pools tabs show pips too:
  // Physical 5 of ten, Celerity 2, and its powers' levels.
  const asPips = await p.request.patch("/api/preferences", { headers, data: { ratings: "pips" } });
  expect(asPips.status(), await asPips.text()).toBe(200);
  await p.reload();
  await p.getByRole("tab", { name: "Sheet" }).click();
  await expect(p.getByRole("img", { name: "5 dots" }).first()).toBeVisible();
  await expect(p.getByRole("heading", { name: "Attributes" })).toBeVisible();
  await p.screenshot(shots("play-sheet-pips"));
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(p.getByText("Alacrity", { exact: true })).toBeVisible();
  await expect(p.getByRole("img", { name: "2 dots" }).first()).toBeVisible();
  await p.screenshot(shots("play-pools-pips"));

  // Blood, Willpower and health are in a strip under the tabs here too, and "−" spends from it (#370).
  const strip = p.getByRole("banner").getByRole("group", { name: "Blood, Willpower and health" });
  await expect(strip.getByRole("button", { name: "Blood 8 of 12: open the Tracker" })).toBeVisible();
  await expect(strip.getByRole("button", { name: "Health 0 of 9 marked: open the Tracker" })).toBeVisible();
  await strip.getByRole("button", { name: "Spend Blood" }).click();
  await expect(p.getByText("Spent 1 Blood · 7/12")).toBeVisible();
  await expect(strip.getByRole("button", { name: "Blood 7 of 12: open the Tracker" })).toBeVisible();
  await (await undoInHeader(p, "Blood 8 → 7")).click();
  await expect(strip.getByRole("button", { name: "Blood 8 of 12: open the Tracker" })).toBeVisible();
  // Use on Celerity spends its Blood and switches it on: one tap, with one Undo for both.
  await expect(initiative.getByText("5", { exact: true })).toBeVisible();
  await p.getByRole("button", { name: "Use Celerity, 1 Blood" }).click();
  const used = p.getByText("Spent 1 Blood · 7/12 · Celerity switched on");
  await expect(used).toBeVisible();
  await expect(strip.getByRole("button", { name: "Blood 7 of 12: open the Tracker" })).toBeVisible();
  await expect(initiative.getByText("7", { exact: true })).toBeVisible();
  await expect(p.getByRole("region", { name: "Switched on now" })).toContainText("On: Celerity");
  // The screen as the player sees it, the strip at the top: not a full page, where the sticky header strays.
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.screenshot({ ...shots("play-pools-use"), fullPage: false });
  await used.locator("..").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(p.getByText("Undone · Blood 8/12")).toBeVisible();
  await expect(strip.getByRole("button", { name: "Blood 8 of 12: open the Tracker" })).toBeVisible();
  await expect(initiative.getByText("5", { exact: true })).toBeVisible();
  await expect(p.getByRole("region", { name: "Switched on now" })).toHaveCount(0);
  // Potence's powers cost nothing, so they have no Use button.
  await expect(p.getByRole("button", { name: /^Use Might/ })).toHaveCount(0);
  // A name in the strip opens the Tracker, which has the full trackers and no strip.
  await strip.getByRole("button", { name: "Blood 8 of 12: open the Tracker" }).click();
  await expect(p.getByRole("tab", { name: "Tracker" })).toHaveAttribute("aria-selected", "true");
  await expect(p.getByLabel("Blood: 8 of 12")).toBeVisible();
  await expect(strip).toHaveCount(0);
  await expect(p.getByText("Undid: Celerity on")).toBeVisible();
  await expect(p.getByText("Undid: Blood 8 → 7")).toHaveCount(2);
});

test("on a narrow phone the Play View's back link keeps the character's whole name, with taps waiting too (#1256)", async ({ browser }) => {
  const custodian = await person(browser, "backlink-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "backlink-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Long Names ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;
  const name = "Ottaviano Montefeltro della Rovere";
  const npc = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name, wizard: false } });
  expect(npc.status(), await npc.text()).toBe(201);
  const id = (await npc.json()).id;

  await p.goto(`/play/characters/${id}`);
  const bar = p.locator("header").first();
  const back = bar.getByRole("link", { name: `← ${name}` });
  const undo = bar.getByRole("button", { name: "Undo", exact: true });
  await expect(back).toBeVisible();
  const box = async (l: Locator) => (await l.boundingBox())!;
  // The name is all there, not cut short with "…".
  const whole = () => back.locator("span").evaluate((e) => e.scrollWidth <= e.clientWidth);
  if (test.info().project.name !== "phone") {
    // A computer's top bar is one line, as before.
    expect(await whole()).toBe(true);
    const middle = async (l: Locator) => (await box(l)).y + (await box(l)).height / 2;
    expect(Math.abs((await middle(back)) - (await middle(undo)))).toBeLessThan(2);
    return;
  }
  const screenOn = bar.getByRole("button", { name: "Keep the screen on" });
  for (const width of [375, 360]) {
    await p.setViewportSize({ width, height: 667 });
    for (const waiting of [false, true]) {
      if (waiting) {
        // No signal and two taps waiting: the pill at its widest, with the sheet's time under it.
        await p.context().setOffline(true);
        await p.getByRole("button", { name: "Spend Willpower", exact: true }).click();
        await p.getByRole("button", { name: "Restore Willpower", exact: true }).click();
        await expect(p.getByRole("status")).toContainText("Offline, 2 taps waiting");
        await expect(bar.getByText(/^Your sheet as of /)).toBeVisible();
      }
      // The name has the line to itself, over the controls, and nothing is wider than the phone.
      const at = `${width}px, ${waiting ? "taps waiting" : "saved"}`;
      expect(await whole(), at).toBe(true);
      expect((await box(back)).y + (await box(back)).height, at).toBeLessThanOrEqual((await box(undo)).y);
      expect(await p.evaluate(() => document.documentElement.scrollWidth), at).toBeLessThanOrEqual(width);
      // Undo and the switch keep their 40px tap targets.
      expect((await box(undo)).height, at).toBeGreaterThanOrEqual(40);
      expect((await box(screenOn)).height, at).toBeGreaterThanOrEqual(40);
      if (waiting) {
        await p.screenshot(shots(`play-back-link-${width}`));
        await p.context().setOffline(false);
        await expect(p.getByRole("status")).toHaveText("Saved");
      }
    }
  }
});

test("Use on an elder power whose player chooses how much to spend: Promises Like Steel's 1 to 3 Blood (#824)", async ({ browser }) => {
  const { page: p } = await person(browser, "promise-weaver");
  // A Kiasyd elder (Generation 3) with Mytherceria 5 and Promises Like Steel (Vol. 2 pp. 217-218).
  const id = await builtVampire(
    p,
    "Gwenhwyfar",
    "Lasombra: Kiasyd",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Mytherceria", 2], ["Dominate", 1], ["Obtenebration", 1]] },
    [
      ["disciplines", "Mytherceria", 5],
      ["elder_disciplines", "Mytherceria: Promises Like Steel", 1],
    ],
  );
  const blood = (await (await p.request.get(`/api/characters/${id}/play`)).json()).blood;
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  const promises = p.getByRole("listitem").filter({ hasText: /^Mytherceria: Promises Like Steel/ });
  // A button for each amount: the more spent, the less time the target has.
  for (const n of [1, 2, 3]) await expect(promises.getByRole("button", { name: `Use Mytherceria: Promises Like Steel, ${n} Blood` })).toBeVisible();
  await promises.getByRole("button", { name: "Use Mytherceria: Promises Like Steel, 2 Blood" }).click();
  await expect(p.getByText(`Spent 2 Blood on Mytherceria: Promises Like Steel · ${blood.value - 2}/${blood.most}`)).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
});

test("Use on an elder power: Projectile spends 1 Blood on each attack, and switches itself on the first time (#588)", async ({ browser }) => {
  const { page: p } = await person(browser, "elder-thrower");
  // A Pretender Elder (Generation 3) with Celerity 5 and its elder power Projectile: Physical 7, Firearms 2.
  const id = await builtVampire(
    p,
    "Hesper",
    "Brujah",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]] },
    [
      ["disciplines", "Celerity", 5],
      ["elder_disciplines", "Celerity: Projectile", 1],
    ],
  );
  const blood = (await (await p.request.get(`/api/characters/${id}/play`)).json()).blood;
  const left = (spent: number) => `${blood.value - spent}/${blood.most}`;
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  const firearms = p.getByRole("listitem").filter({ hasText: /^Firearms attack/ });
  await expect(firearms.getByText("9", { exact: true })).toBeVisible();
  // What it does, with its page (#587).
  await expect(p.getByRole("listitem").filter({ hasText: /^Celerity: Projectile/ })).toContainText("1 Blood per thrown or firearms attack: +3 to the attack and 1 more damage, even without the rest of Celerity. (MET: VTM p. 214)");

  // The first Use spends the Blood and switches Projectile on: +3 to the attack.
  const use = p.getByRole("button", { name: "Use Celerity: Projectile, 1 Blood" });
  await use.click();
  await expect(p.getByText(`Spent 1 Blood · ${left(1)} · Celerity: Projectile switched on`)).toBeVisible();
  await expect(firearms.getByText("12", { exact: true })).toBeVisible();
  await expect(p.getByRole("region", { name: "Switched on now" })).toContainText("On: Celerity: Projectile");
  await p.screenshot(shots("play-pools-use-elder"));

  // The next attack pays again, and Projectile stays on.
  await use.click();
  await expect(p.getByText(`Spent 1 Blood on Celerity: Projectile · ${left(2)}`)).toBeVisible();
  await expect(firearms.getByText("12", { exact: true })).toBeVisible();
  await expect(p.getByRole("region", { name: "Switched on now" })).toContainText("On: Celerity: Projectile");
  await expect.poll(async () => (await (await p.request.get(`/api/characters/${id}/play`)).json()).blood.value).toBe(blood.value - 2);
});

test("casting a ritual from the Pools tab: its Blood spent, its time and test shown, and Undo gives it back (#1368)", async ({ browser }) => {
  const { page: p } = await person(browser, "rite-caster");
  // A Tremere with Path of Blood 2, Occult 2, and a level 1 and a level 2 Thaumaturgy ritual (core pp. 202, 204-205).
  const id = await builtVampire(
    p,
    "Odalys Fenn",
    "Tremere",
    {
      ...ATTRIBUTES_AND_FOCUSES,
      skills: ATTRIBUTES_AND_FOCUSES.skills.map(([name, rating]): [string, number] => [name === "Firearms" ? "Occult" : name, rating]),
      backgrounds: [["Herd", 3], ["Fame", 2], ["Generation", 1]],
      disciplines: [["Thaumaturgy: Path of Blood", 2], ["Auspex", 1], ["Dominate", 1]],
    },
    [
      ["rituals", "Thaumaturgy: Blood Mastery", 1],
      ["rituals", "Thaumaturgy: Burning Blade", 2],
    ],
  );
  const play = async () => (await (await p.request.get(`/api/characters/${id}/play`)).json()) as { blood: { value: number; most: number } };
  const { blood } = await play();
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();

  // The rituals by kind, with their test: Mental 3 + Occult 2 against Mental + Willpower (core p. 187).
  const thaumaturgy = p.getByRole("group", { name: "Thaumaturgy rituals" });
  await expect(thaumaturgy.getByRole("listitem").filter({ hasText: /^Thaumaturgy rituals/ }).getByText("5", { exact: true })).toBeVisible();
  await expect(thaumaturgy).toContainText("Test: Mental + Occult against Mental + Willpower.");
  // A level 2 ritual takes 10 minutes, said in words: there is no timer.
  const blade = thaumaturgy.getByRole("listitem").filter({ hasText: /Burning Blade/ });
  await expect(blade).toContainText("Burning Blade · 10 minutes");

  // Casting spends its 1 Blood, naming it; Undo gives it back.
  await blade.getByRole("button", { name: "Cast Burning Blade, 1 Blood" }).click();
  const cast = p.getByText(`Spent 1 Blood on Burning Blade (Thaumaturgy ritual) · ${blood.value - 1}/${blood.most}`);
  await expect(cast).toBeVisible();
  await expect.poll(async () => (await play()).blood.value).toBe(blood.value - 1);
  await cast.locator("..").getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await play()).blood.value).toBe(blood.value);
});

test("uses that heal: Mens Sana heals 1 normal for 1 Blood, and Second Wind turns aggravated to normal, each with one Undo (#825)", async ({ browser }) => {
  const { page: p } = await person(browser, "use-mender");
  // A Salubri with Valeren 3 (Mens Sana, core p. 166) and, with Fortitude 3 and Potence 1, the technique Second Wind (core p. 231).
  const id = await builtVampire(
    p,
    "Tobiah Lark",
    "Salubri",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Fame", 2], ["Resources", 1]], disciplines: [["Valeren", 2], ["Auspex", 1], ["Fortitude", 1]] },
    [
      ["disciplines", "Valeren", 3],
      ["disciplines", "Fortitude", 3],
      ["disciplines", "Potence", 1],
      ["techniques", "Second Wind", 1],
    ],
  );
  const play = async () => (await (await p.request.get(`/api/characters/${id}/play`)).json()) as { blood: { value: number; most: number }; health: { marks: string[] } };
  const took = (damage: "normal" | "aggravated", amount: number) => ({ id: crypto.randomUUID(), happened_at: new Date().toISOString(), kind: "change", tracker: "health", amount, damage });
  await play();
  const sent = await p.request.post(`/api/characters/${id}/play/taps`, { headers: { "X-Horatio": "1" }, data: { taps: [took("normal", 2), took("aggravated", 2)] } });
  expect(sent.status(), await sent.text()).toBeLessThan(300);
  const { blood } = await play();
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();

  // Mens Sana's use says what it does, what it costs and how often: twice a turn with Wits.
  const mens = p.getByRole("list", { name: "Uses of Mens Sana" });
  await expect(mens).toContainText("Twice a turn. (p. 166)");
  await mens.getByRole("button", { name: "Mens Sana: Heal 1 normal · 1 Blood" }).click();
  await expect(p.getByText(`Spent 1 Blood on Mens Sana · ${blood.value - 1}/${blood.most} · Healed 1 normal · 3/9 marked`)).toBeVisible();
  await expect.poll(async () => (await play()).health.marks).toEqual(["normal", "aggravated", "aggravated"]);

  // Second Wind: every aggravated box becomes normal, for 1 Blood; one Undo takes it all back.
  await p.getByRole("button", { name: "Second Wind: Aggravated to normal · 1 Blood" }).click();
  const wind = p.getByText(/^Spent 1 Blood on Second Wind/);
  await expect(wind).toBeVisible();
  await expect.poll(async () => (await play()).health.marks).toEqual(["normal", "normal", "normal"]);
  await wind.locator("..").getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await play()).health.marks.filter((m) => m === "aggravated").length).toBe(2);
  await expect.poll(async () => (await play()).blood.value).toBe(blood.value - 1);
});

test("a power's charges: Kineticism stores charges up to its most, spends them on its powers and techniques, and lets them go when a fight ends (#826)", async ({ browser }) => {
  const { page: p } = await person(browser, "charge-keeper");
  // A Caitiff with Inceptor, so Kineticism in-clan (Vol. 2 Issue 1 p. 46), raised to Kineticism 3 (Vol. 2 pp. 72-74) and,
  // with Potence 2, the technique Kinetic Wave (p. 76): 4 charges at most.
  const send = async (method: "POST" | "PUT", url: string, data: object) => {
    const response = await p.request.fetch(url, { method, headers: { "X-Horatio": "1" }, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const { id } = (await send("POST", "/api/characters", { splat: "vampire", name: "Wenzel Brack" })) as { id: string };
  await send("PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Caitiff", rating: null });
  await send("PUT", `/api/characters/${id}/creation/categories/merits`, { picks: [{ name: "Inceptor", rating: 3 }] });
  for (const discipline of ["Kineticism", "Celerity", "Potence"]) await send("PUT", `/api/characters/${id}/traits`, { category: "extra_in_clan_disciplines", name: discipline, rating: 1 });
  const build: Record<string, [string, number][]> = {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Herd", 3], ["Generation", 2], ["Fame", 1]],
    disciplines: [["Kineticism", 2], ["Celerity", 1], ["Potence", 1]],
  };
  for (const [category, picks] of Object.entries(build))
    await send("PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: picks.map(([name, rating]) => ({ name, rating })) });
  await send("POST", `/api/characters/${id}/creation/complete`, {});
  await send("POST", `/api/characters/${id}/xp/self-entered`, { amount: 200, reason: "Played elsewhere" });
  for (const [category, name, rating] of [
    ["disciplines", "Kineticism", 3],
    ["disciplines", "Potence", 2],
    ["techniques", "Kinetic Wave", 1],
  ] as const)
    await send("PUT", `/api/characters/${id}/traits`, { category, name, rating });
  const play = async () => (await (await p.request.get(`/api/characters/${id}/play`)).json()) as { charges: { key: string; value: number; most: number }[] };
  await expect.poll(async () => (await play()).charges.map((c) => [c.key, c.value, c.most])).toEqual([["charge:Kineticism", 0, 4]]);
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();

  const counter = p.getByRole("listitem", { name: "Kineticism charges" });
  await expect(counter).toContainText("Kineticism charges 0 / 4");
  await expect(counter).toContainText("Vol. 2, p. 72");
  // Nothing to spend yet: the spends wait for a charge.
  const blunt = p.getByRole("button", { name: "Kinetic Dampening: Blunt an exceptional success · 2 charges" });
  await expect(blunt).toBeDisabled();

  // Accumulate stores them, one a press, never past the most.
  const store = p.getByRole("button", { name: "Accumulate: Store a charge" });
  for (let i = 0; i < 4; i++) await store.click();
  await expect(counter).toContainText("Kineticism charges 4 / 4");
  await expect(store).toBeDisabled();

  // Kinetic Dampening spends 2, and the technique Kinetic Wave 1.
  await blunt.click();
  await expect(counter).toContainText("Kineticism charges 2 / 4");
  await p.getByRole("button", { name: "Kinetic Wave: Reach for the turn · 1 charge" }).click();
  await expect(counter).toContainText("Kineticism charges 1 / 4");
  await p.screenshot(shots("play-pools-charges"));

  // Going into a fight keeps 1; when it ends, they all go.
  await store.click();
  await store.click();
  await counter.getByRole("button", { name: "Kineticism charges: Going into a fight" }).click();
  await expect(counter).toContainText("Kineticism charges 1 / 4");
  await counter.getByRole("button", { name: "Kineticism charges: Fight over" }).click();
  await expect(counter).toContainText("Kineticism charges 0 / 4");
  await expect.poll(async () => (await play()).charges[0]!.value).toBe(0);
});

test("Mantle of Sutekh's tithes are kept past the Blood pool while it lasts, and go when it ends (#854)", async ({ browser }) => {
  const { page: p } = await person(browser, "sutekh-tither");
  // A Follower of Set luminary (Generation 5) with Serpentis 5 and Mantle of Sutekh (Vol. 2 pp. 239-240).
  const id = await builtVampire(
    p,
    "Khaemwaset",
    "Followers of Set",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Obfuscate", 2], ["Presence", 1], ["Serpentis", 1]] },
    [
      ["backgrounds", "Generation", 4],
      ["backgrounds", "Generation", 5],
      ["disciplines", "Serpentis", 5],
      // A luminary power needs an elder power of its discipline (Vol. 2 p. 192).
      ["elder_disciplines", "Serpentis: Dust Devil", 1],
      ["luminary_disciplines", "Serpentis: Mantle of Sutekh", 1],
    ],
  );
  const play = async () => (await (await p.request.get(`/api/characters/${id}/play`)).json()) as { blood: { value: number; most: number } };
  const { blood } = await play();
  // A full pool to start from.
  const fill = { id: crypto.randomUUID(), happened_at: new Date().toISOString(), kind: "change", tracker: "blood", amount: blood.most };
  const sent = await p.request.post(`/api/characters/${id}/play/taps`, { headers: { "X-Horatio": "1" }, data: { taps: [fill] } });
  expect(sent.status(), await sent.text()).toBeLessThan(300);
  await p.goto(`/play/characters/${id}?tab=pools`);
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await p.getByLabel("Serpentis: Mantle of Sutekh on").check();
  await p.keyboard.press("Escape");

  // Two tithes from a full pool: kept past it.
  const tithe = p.getByRole("button", { name: /Mantle of Sutekh: Tithe: \+1 Blood/ });
  await tithe.click();
  await expect.poll(async () => (await play()).blood.value).toBe(blood.most + 1);
  await tithe.click();
  await expect.poll(async () => (await play()).blood.value).toBe(blood.most + 2);
  await p.getByRole("tab", { name: "Tracker" }).click();
  await expect(p.getByLabel(`Blood: ${blood.most + 2} of ${blood.most}`)).toBeVisible();

  // Its end takes the Blood over the pool, unspent.
  await p.getByRole("tab", { name: "Pools" }).click();
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await p.getByLabel("Serpentis: Mantle of Sutekh on").uncheck();
  await expect.poll(async () => (await play()).blood.value).toBe(blood.most);
});

test("allies a power calls up: Arms of the Abyss rise together for 1 Blood, each with its own health, dismissed one by one, gone next game (#827)", async ({ browser }) => {
  const { page: p } = await person(browser, "arms-raiser");
  // A Lasombra with Obtenebration 3: three Arms of the Abyss at once (core pp. 148-149).
  const id = await builtVampire(
    p,
    "Ines Tenebra",
    "Lasombra",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Fame", 2], ["Resources", 1]], disciplines: [["Obtenebration", 2], ["Dominate", 1], ["Potence", 1]] },
    [["disciplines", "Obtenebration", 3]],
  );
  type Ally = { key: string; name: string; out: boolean; health: { value: number } | null };
  const play = async () => (await (await p.request.get(`/api/characters/${id}/play`)).json()) as { blood: { value: number }; summons: { key: string; allies: Ally[] }[] };
  const allies = async () => (await play()).summons.find((s) => s.key === "Arms of the Abyss")!.allies;
  const { blood } = await play();
  await p.goto(`/play/characters/${id}?tab=pools`);

  await p.getByRole("button", { name: "Arms of the Abyss: Raise the Arms · 1 Blood" }).click();
  await expect.poll(async () => (await allies()).filter((a) => a.out).length).toBe(3);
  await expect.poll(async () => (await play()).blood.value).toBe(blood.value - 1);
  // All three out: the use is off until one is dismissed.
  await expect(p.getByRole("button", { name: "Arms of the Abyss: Raise the Arms · 1 Blood" })).toBeDisabled();

  await p.getByRole("tab", { name: "Tracker" }).click();
  const card = p.getByRole("article", { name: "Allies: Arm of the Abyss" });
  await expect(card).toContainText("3 of 3 out");
  await card.getByRole("button", { name: "Spend Arm of the Abyss 1: health" }).click();
  // A spend asks what it was for, as a Retainer's does.
  await p.getByRole("dialog", { name: "Note for this spend" }).getByRole("button", { name: "Skip the note" }).click();
  await expect(card.getByLabel("Arm of the Abyss 1: health: 3 of 4")).toBeVisible();
  await card.getByRole("button", { name: "Dismiss Arm of the Abyss 2" }).click();
  await expect(card).toContainText("2 of 3 out");
  await expect.poll(async () => (await allies()).map((a) => [a.out, a.health?.value])).toEqual([
    [true, 3],
    [false, 4],
    [true, 4],
  ]);

  // The next game starts with none out.
  const reset = await p.request.post(`/api/characters/${id}/play/reset`, { headers: { "X-Horatio": "1" }, data: {} });
  expect(reset.status(), await reset.text()).toBeLessThan(300);
  await p.reload();
  await expect(card).toContainText("0 of 3 out");
});

test("a power kept until undone: Heart of Darkness's heart stays out through Reset until it is turned off, and Use again asks first (#822)", async ({ browser }) => {
  const { page: p } = await person(browser, "heart-keeper");
  // A Follower of Set with Serpentis 5: Heart of Darkness (core p. 161).
  const id = await builtVampire(
    p,
    "Nebet",
    "Followers of Set",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Obfuscate", 2], ["Presence", 1], ["Serpentis", 1]] },
    [["disciplines", "Serpentis", 5]],
  );
  const headers = { "X-Horatio": "1" };
  const reset = async () => {
    // The page sends its taps in the background: Reset only once the server has them (#1085).
    await expect(p.getByRole("status")).toHaveText("Saved");
    const response = await p.request.post(`/api/characters/${id}/play/reset`, { headers, data: {} });
    expect(response.status(), await response.text()).toBe(200);
    await p.reload();
  };
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  await p.getByRole("button", { name: /^Use Heart of Darkness: heart removed, 1 Blood/ }).click();
  await expect(p.getByText(/Heart of Darkness: heart removed switched on/)).toBeVisible();
  const banner = p.getByRole("region", { name: "Switched on now" });
  await expect(banner).toContainText("Kept: Heart of Darkness: heart removed");

  // Reset ends the game, but the heart stays out.
  await reset();
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(banner).toContainText("Kept: Heart of Darkness: heart removed");
  const switches = p.getByRole("button", { name: "Forms, powers and modifiers" });
  await switches.click();
  const drawer = p.getByRole("dialog", { name: "Forms, powers and modifiers" });
  await expect(drawer.getByLabel("Heart of Darkness: heart removed on")).toBeChecked();
  await expect(drawer).toContainText("Kept through Reset until you turn it off.");
  await expect(drawer).toContainText("Frenzy resisted as if with 1 Beast trait fewer");
  await drawer.getByRole("button", { name: "Close" }).first().click();

  // Using it again replaces it, so it asks first.
  await p.getByRole("button", { name: /^Use Heart of Darkness: heart removed, 1 Blood/ }).click();
  const again = p.getByRole("dialog", { name: "Use it again?" });
  await expect(again).toContainText("Using it again replaces it: a character carries one at a time.");
  await again.getByRole("button", { name: "Cancel" }).click();
  await expect(again).toBeHidden();

  // Turned off, it stays off through the next Reset.
  await banner.getByRole("button", { name: "Switch Heart of Darkness: heart removed off" }).click();
  await expect(banner).toHaveCount(0);
  await reset();
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(banner).toHaveCount(0);
});

test("defences that aren't a flat bonus: Rampart of Faith follows Morality and Beast traits, Rockheart resists with Physical + Survival (#602)", async ({ browser }) => {
  const { page: p } = await person(browser, "rampart-keeper");
  const pool = (name: string) => p.getByRole("listitem").filter({ hasText: new RegExp(`^${name}`) });
  const play = async (id: string) => (await (await p.request.get(`/api/characters/${id}/play`)).json()) as { willpower: { value: number }; blood: { value: number; most: number } };

  // A Salubri Pretender Elder with Valeren 5 and Rampart of Faith: Mental 3, Humanity 5, no Beast traits.
  const salubri = await builtVampire(
    p,
    "Ithiel",
    "Salubri",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Fame", 2], ["Resources", 1]], disciplines: [["Valeren", 2], ["Auspex", 1], ["Fortitude", 1]] },
    [
      ["disciplines", "Valeren", 5],
      ["elder_disciplines", "Valeren: Rampart of Faith", 1],
    ],
  );
  const { willpower, blood } = await play(salubri);
  await p.goto(`/play/characters/${salubri}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  // Each defence counts Willpower, so each offers Rampart of Faith for 1 Blood: Humanity 5 − 0 Beast traits.
  const mental = pool("Resisting Mental powers");
  await expect(mental.getByText(String(3 + willpower.value), { exact: true })).toBeVisible();
  const rampart = mental.getByRole("listitem").filter({ hasText: "For 1 Blood" });
  await expect(rampart).toContainText("(+5 Rampart of Faith)");
  await expect(rampart.getByText(String(3 + willpower.value + 5), { exact: true })).toBeVisible();
  for (const name of ["Resisting Social powers", "Resisting Physical powers"]) await expect(pool(name)).toContainText("(+5 Rampart of Faith)");
  await expect(p.getByText(/Instead, with Rockheart/)).toHaveCount(0);
  // Using it spends the Blood.
  await p.getByRole("button", { name: "Use Valeren: Rampart of Faith, 1 Blood" }).click();
  await expect(p.getByText(`Spent 1 Blood on Valeren: Rampart of Faith · ${blood.value - 1}/${blood.most}`)).toBeVisible();
  await p.screenshot(shots("play-pools-rampart"));

  // A Beast trait takes one off it.
  await p.getByRole("tab", { name: "Tracker" }).click();
  await p.getByRole("button", { name: "Gain a Beast traits point" }).click();
  await expect(p.getByLabel("Beast traits: 1 of 5")).toBeVisible();
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(rampart).toContainText("(+4 Rampart of Faith)");
  await expect(rampart.getByText(String(3 + willpower.value + 4), { exact: true })).toBeVisible();

  // A Gargoyle Luminary Elder with Rockheart: Physical 7, Survival 4.
  const skills = ATTRIBUTES_AND_FOCUSES.skills!.filter(([name]) => name !== "Brawl");
  const gargoyle = await builtVampire(
    p,
    "Petronel",
    "Gargoyles",
    { ...ATTRIBUTES_AND_FOCUSES, skills: [["Survival", 4], ...skills], backgrounds: [["Generation", 3], ["Fame", 2], ["Herd", 1]], disciplines: [["Visceratika", 2], ["Fortitude", 1], ["Potence", 1]] },
    [
      ["backgrounds", "Generation", 4],
      ["backgrounds", "Generation", 5],
      ["disciplines", "Visceratika", 5],
      // A luminary power needs an elder power of its discipline (Vol. 2 p. 192).
      ["elder_disciplines", "Visceratika: Furnace of Steel", 1],
      ["luminary_disciplines", "Visceratika: Rockheart", 1],
    ],
  );
  await p.goto(`/play/characters/${gargoyle}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  // Mental and Social defence offer Physical + Survival instead, without Willpower; Physical defence doesn't.
  for (const name of ["Resisting Mental powers", "Resisting Social powers"]) {
    const instead = pool(name).getByRole("listitem").filter({ hasText: "Instead, with Rockheart" });
    await expect(instead).toContainText("(Physical 7 + Survival 4)");
    await expect(instead.getByText("11", { exact: true })).toBeVisible();
  }
  await expect(pool("Resisting Physical powers")).not.toContainText("Rockheart");
  await expect(pool("Resisting Social powers")).toContainText("A Willpower spent to retest a Social power comes straight back (Rockheart)");
  await expect(p.getByText("Rockheart: 1 Blood wins a frenzy test outright")).toBeVisible();
  await expect(p.getByText(/For 1 Blood/)).toHaveCount(0);
  await p.screenshot(shots("play-pools-rockheart"));
});

test("Displacement Aura: Dodge with Mental + Stealth, saying so, and Physical + Dodge again while Grappled, offline too (#1249)", async ({ browser }) => {
  const { page: p } = await person(browser, "aura-displacer");
  // A Salubri with Mental 7 and Physical 3, Stealth 4 and Dodge 3, who buys Obfuscate 2 and,
  // with Fortitude 1, the technique Displacement Aura (Vol. 2 Issue 1 p. 63).
  const id = await builtVampire(
    p,
    "Shimon Haze",
    "Salubri",
    {
      ...ATTRIBUTES_AND_FOCUSES,
      attributes: [["Mental", 7], ["Social", 5], ["Physical", 3]],
      skills: [["Stealth", 4], ["Dodge", 3], ["Brawl", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
      backgrounds: [["Generation", 3], ["Fame", 2], ["Resources", 1]],
      disciplines: [["Valeren", 2], ["Auspex", 1], ["Fortitude", 1]],
    },
    [
      ["disciplines", "Obfuscate", 2],
      ["techniques", "Displacement Aura", 1],
    ],
  );
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  const dodge = p.getByRole("listitem").filter({ hasText: /^Dodge/ });
  // Mental 7 + Stealth 4 in place of Physical 3 + Dodge 3, each saying why.
  await expect(dodge.getByText("11", { exact: true })).toBeVisible();
  await expect(dodge).toContainText("Mental (Displacement Aura) 7 + Stealth (Displacement Aura) 4");
  // Attacks are still made on Physical.
  await expect(p.getByRole("listitem").filter({ hasText: /^Unarmed attack/ })).toContainText("Physical 3 + Brawl 3");
  await p.screenshot(shots("play-pools-displacement-aura"));

  // Grappled, the aura is gone: with no signal too, as every switch is worked out on the phone.
  await p.context().setOffline(true);
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  const grappled = p.getByLabel("Grappled on");
  await expect(grappled.locator("xpath=..")).toContainText("Dodge without Displacement Aura");
  await grappled.check();
  await p.keyboard.press("Escape");
  await expect(dodge.getByText("6", { exact: true })).toBeVisible();
  await expect(dodge).toContainText("Physical 3 + Dodge 3");
  await expect(dodge).not.toContainText("Displacement Aura");

  // Free of the grapple, it's back.
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await p.getByLabel("Grappled on").uncheck();
  await p.keyboard.press("Escape");
  await expect(dodge.getByText("11", { exact: true })).toBeVisible();
  await p.context().setOffline(false);
});

test("flaws as switches: Flesh of the Corpse's Physical lost a hit at a time, and Amphetamine's -1 Mental for its hour (#1265)", async ({ browser }) => {
  const { page: p } = await person(browser, "corpse-flesh");
  // A Gangrel with Flesh of the Corpse (core p. 262) and Addiction (Amphetamine) (p. 259).
  const id = await builtVampire(p, "Mortimer Vale", "Gangrel", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]],
    disciplines: [["Protean", 2], ["Animalism", 1], ["Fortitude", 1]],
    flaws: [["Flesh of the Corpse", 5], ["Addiction (Amphetamine)", 2]],
  });
  await p.goto(`/play/characters/${id}?tab=pools`);
  const row = (name: RegExp) => p.getByRole("main").getByRole("listitem").filter({ hasText: name }).first();
  const physical = row(/^Resisting Physical powers/);
  const mental = row(/^Resisting Mental powers/);
  await expect(physical).toBeVisible();
  const physicalBefore = Number(await physical.locator("strong").first().textContent());
  const mentalBefore = Number(await mental.locator("strong").first().textContent());

  // Two hits of 2 or more damage so far: 2 Physical lost, in every pool made on it.
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  const drawer = p.getByRole("dialog", { name: "Forms, powers and modifiers" });
  await drawer.getByLabel("Flesh of the Corpse on").check();
  const lost = drawer.getByRole("group", { name: "Flesh of the Corpse: qualities" });
  await lost.getByRole("button", { name: "Physical lost: 2" }).click();
  await expect(lost).toContainText("Physical lost: 2: -2 Physical");

  // The first hour of the game: -1 Mental.
  await drawer.getByLabel("Amphetamine: first hour, or after feeding on").check();
  await drawer.getByRole("button", { name: "Close" }).first().click();
  await expect(physical.locator("strong").first()).toHaveText(String(physicalBefore - 2));
  await expect(mental.locator("strong").first()).toHaveText(String(mentalBefore - 1));
});

test("Divine Image: +2 Social in the Other tests while it's on, not in the defences or powers, offline too (#1273)", async ({ browser }) => {
  const { page: p } = await person(browser, "divine-countenance");
  // A Follower of Set elder (Generation 3) with Serpentis 5 and Divine Image (core p. 222): Social 5.
  const id = await builtVampire(
    p,
    "Meritamen",
    "Followers of Set",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Obfuscate", 2], ["Presence", 1], ["Serpentis", 1]] },
    [
      ["disciplines", "Serpentis", 5],
      ["elder_disciplines", "Serpentis: Divine Image", 1],
    ],
  );
  await p.goto(`/play/characters/${id}?tab=pools`);
  const others = p.locator("section").filter({ has: p.getByRole("heading", { name: "Other tests" }) });
  const empathy = others.getByRole("listitem").filter({ hasText: /^Empathy/ });
  const investigation = others.getByRole("listitem").filter({ hasText: /^Investigation/ });
  const row = (name: RegExp) => p.getByRole("main").getByRole("listitem").filter({ hasText: name }).first();
  const resisting = row(/^Resisting Social powers/);
  const presence = row(/^Presence/);
  await expect(empathy).toContainText("Social 5 + Empathy 2");
  await expect(empathy.locator("strong").first()).toHaveText("7");
  const resistingBefore = await resisting.locator("strong").first().textContent();
  const presenceBefore = await presence.locator("strong").first().textContent();

  // On, with no signal too, as the phone works the pools out itself.
  await p.context().setOffline(true);
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  const drawer = p.getByRole("dialog", { name: "Forms, powers and modifiers" });
  const divine = drawer.getByLabel("Serpentis: Divine Image on");
  await expect(divine.locator("xpath=..")).toContainText("+2 Social for other tests");
  await divine.check();
  await drawer.getByRole("button", { name: "Close" }).first().click();
  await expect(empathy).toContainText("Social (Divine Image) 7 + Empathy 2");
  await expect(empathy.locator("strong").first()).toHaveText("9");
  // A test the storyteller makes on Mental isn't a Social pool, until she names Social.
  await expect(investigation.locator("strong").first()).toHaveText("4");
  await others.getByRole("radio", { name: "Social", exact: true }).click();
  await expect(investigation).toContainText("Social (Divine Image) 7 + Investigation 1");
  await expect(investigation.locator("strong").first()).toHaveText("8");
  await others.getByRole("radio", { name: "As listed" }).click();
  // Resisting a power, and the powers' own pools, are not mundane challenges.
  await expect(resisting.locator("strong").first()).toHaveText(resistingBefore!);
  await expect(presence.locator("strong").first()).toHaveText(presenceBefore!);
  await p.screenshot(shots("play-pools-divine-image"));

  // Off, it's Social 5 again.
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await drawer.getByLabel("Serpentis: Divine Image on").uncheck();
  await drawer.getByRole("button", { name: "Close" }).first().click();
  await expect(empathy.locator("strong").first()).toHaveText("7");
  await p.context().setOffline(false);
  await expect(p.getByRole("status")).toHaveText("Saved");
});

test("Flesh of Marble: two Protective Gear qualities picked each use, each against the attacks it guards (#599)", async ({ browser }) => {
  const { page: p } = await person(browser, "marble-skin");
  // A Gangrel elder (Generation 3) with Protean 5 and Flesh of Marble (Vol. 2 p. 232).
  const id = await builtVampire(
    p,
    "Galatea",
    "Gangrel",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Protean", 2], ["Animalism", 1], ["Fortitude", 1]] },
    [
      ["disciplines", "Protean", 5],
      ["elder_disciplines", "Protean: Flesh of Marble", 1],
    ],
  );
  await p.goto(`/play/characters/${id}?tab=pools`);
  const row = (name: RegExp) => p.getByRole("main").getByRole("listitem").filter({ hasText: name }).first();
  const dodge = row(/^Dodge/);
  await expect(dodge).toBeVisible();
  const before = Number(await dodge.locator("strong").first().textContent());
  const against = (attacks: RegExp) => dodge.getByRole("listitem").filter({ hasText: attacks });

  // Use spends its Blood and switches it on; its qualities are picked in the drawer.
  await p.getByRole("button", { name: "Use Protean: Flesh of Marble, 1 Blood" }).click();
  await expect(p.getByText(/Protean: Flesh of Marble switched on$/)).toBeVisible();
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  const qualities = p.getByRole("group", { name: "Protean: Flesh of Marble: qualities" });
  await expect(qualities).toContainText("Pick two each use (0 picked).");
  await qualities.getByRole("button", { name: "Ballistic" }).click();
  await expect(p.getByText("Picked Ballistic for Protean: Flesh of Marble", { exact: true })).toBeVisible();
  await qualities.getByRole("button", { name: "Rugged" }).click();
  await expect(qualities).toContainText("Rugged: The first Physical hit does 2 less damage (MET: VTM p. 519)");

  // Ballistic: +3 against firearms and +1 against the rest, each a line under Dodge; Dodge itself stays.
  await expect(against(/^Against firearms/)).toContainText("(+3 Flesh of Marble: Ballistic)");
  await expect(against(/^Against firearms/).locator("strong")).toHaveText(String(before + 3));
  await expect(against(/^Against Brawl, Melee and thrown weapons/).locator("strong")).toHaveText(String(before + 1));
  await expect(dodge.locator("strong").first()).toHaveText(String(before));

  // A third drops the oldest: Hardened in Ballistic's place turns the split round.
  await qualities.getByRole("button", { name: "Hardened" }).click();
  await expect(p.getByText("Picked Hardened for Protean: Flesh of Marble: dropped Ballistic (2 at most)")).toBeVisible();
  await expect(qualities.getByRole("button", { name: "Ballistic" })).toHaveAttribute("aria-pressed", "false");
  await expect(against(/^Against firearms/).locator("strong")).toHaveText(String(before + 1));
  await expect(against(/^Against Brawl, Melee and thrown weapons/)).toContainText("(+3 Flesh of Marble: Hardened)");
  await expect(against(/^Against Brawl, Melee and thrown weapons/).locator("strong")).toHaveText(String(before + 3));
  await p.getByRole("dialog", { name: "Forms, powers and modifiers" }).getByRole("button", { name: "Close" }).click();
  await expect(p.getByRole("region", { name: "Switched on now" })).toContainText("On: Protean: Flesh of Marble (Rugged, Hardened)");
  await p.screenshot(shots("play-pools-flesh-of-marble"));

  // Switched off, the qualities go with it, and using it again means picking again.
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await p.getByLabel("Protean: Flesh of Marble on").uncheck();
  await expect(against(/^Against/)).toHaveCount(0);
  await p.getByLabel("Protean: Flesh of Marble on").check();
  await expect(qualities).toContainText("(0 picked)");
});

test("a power's own options: Mythic Form's two qualities picked each use, Tough's levels going when it's dropped (#821)", async ({ browser }) => {
  const { page: p } = await person(browser, "mythic-wyrm");
  // A Gangrel luminary (Generation 5) with Protean 5 and Mythic Form (Vol. 2 p. 234).
  const id = await builtVampire(
    p,
    "Tarasque",
    "Gangrel",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Protean", 2], ["Animalism", 1], ["Fortitude", 1]] },
    [
      ["backgrounds", "Generation", 4],
      ["backgrounds", "Generation", 5],
      ["disciplines", "Protean", 5],
      // A luminary power needs an elder power of its discipline (Vol. 2 p. 192).
      ["elder_disciplines", "Protean: Earth Control", 1],
      ["luminary_disciplines", "Protean: Mythic Form", 1],
    ],
  );
  await p.goto(`/play/characters/${id}?tab=pools`);
  const row = (name: RegExp) => p.getByRole("main").getByRole("listitem").filter({ hasText: name }).first();
  const dodge = row(/^Dodge/);
  await expect(dodge).toBeVisible();
  const before = Number(await dodge.locator("strong").first().textContent());

  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await p.getByLabel("Protean: Mythic Form on").check();
  const qualities = p.getByRole("group", { name: "Protean: Mythic Form: qualities" });
  await expect(qualities).toContainText("Pick two each use (0 picked).");
  await qualities.getByRole("button", { name: "Agile" }).click();
  await expect(p.getByText("Picked Agile for Protean: Mythic Form", { exact: true })).toBeVisible();
  await expect(qualities).toContainText("Agile: +3 Dodge (Vol. 2, p. 234)");
  await expect(dodge.locator("strong").first()).toHaveText(String(before + 3));
  await qualities.getByRole("button", { name: "Tough" }).click();
  await p.getByRole("dialog", { name: "Forms, powers and modifiers" }).getByRole("button", { name: "Close" }).click();
  await expect(p.getByRole("region", { name: "Switched on now" })).toContainText("On: Protean: Mythic Form (Agile, Tough)");

  // Tough's four Healthy levels are on the tracker while it's picked.
  await p.getByRole("tab", { name: "Tracker" }).click();
  await expect(p.getByText("+4 Healthy from Protean: Mythic Form: Tough")).toBeVisible();
  await expect(p.getByLabel("unmarked, from the form")).toHaveCount(4);

  // A third quality drops the oldest: Agile goes, and Dodge with it.
  await p.getByRole("tab", { name: "Pools" }).click();
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await qualities.getByRole("button", { name: "Vicious" }).click();
  await expect(p.getByText("Picked Vicious for Protean: Mythic Form: dropped Agile (2 at most)")).toBeVisible();
  await expect(dodge.locator("strong").first()).toHaveText(String(before));
  await qualities.getByRole("button", { name: "Tough" }).click();
  await expect(p.getByText("Dropped Tough from Protean: Mythic Form", { exact: true })).toBeVisible();
  await p.getByRole("dialog", { name: "Forms, powers and modifiers" }).getByRole("button", { name: "Close" }).click();
  await p.getByRole("tab", { name: "Tracker" }).click();
  await expect(p.getByLabel("unmarked, from the form")).toHaveCount(0);
  await expect(p.getByRole("status")).toHaveText("Saved");
});

test("Malleable Visage's alien beauty: -2 Social and the Appearance focus, kept through Reset, paused in Horrid Form (#812)", async ({ browser }) => {
  const { page: p } = await person(browser, "visage-sculptor");
  // A Tzimisce with Vicissitude 4: Malleable Visage (core p. 168) and Horrid Form (core p. 169).
  const id = await builtVampire(
    p,
    "Mirela",
    "Tzimisce",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Vicissitude", 2], ["Animalism", 1], ["Auspex", 1]] },
    [["disciplines", "Vicissitude", 4]],
  );
  const headers = { "X-Horatio": "1" };
  await p.goto(`/play/characters/${id}?tab=pools`);
  const social = p.getByRole("main").getByRole("listitem").filter({ hasText: /^Resisting Social powers/ }).first();
  await expect(social).toBeVisible();
  const before = Number(await social.locator("strong").first().textContent());

  // Used, it asks what the sculpting is for; alien beauty costs 2 Social.
  await p.getByRole("button", { name: /^Use Malleable Visage: reshaped, 1 Blood/ }).click();
  await expect(p.getByText(/Malleable Visage: reshaped switched on/)).toBeVisible();
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  const drawer = p.getByRole("dialog", { name: "Forms, powers and modifiers" });
  const options = drawer.getByRole("group", { name: "Malleable Visage: reshaped: qualities" });
  await options.getByRole("button", { name: "Alien beauty" }).click();
  await expect(options).toContainText("Alien beauty: -2 Social; The Appearance focus; Beautiful, if slightly alien. (p. 168)");
  await drawer.getByRole("button", { name: "Close" }).first().click();
  await expect(social.locator("strong").first()).toHaveText(String(before - 2));
  const banner = p.getByRole("region", { name: "Switched on now" });
  await expect(banner).toContainText("Kept: Malleable Visage: reshaped (Alien beauty)");

  // In Horrid Form it's paused: only the form's -3 Social counts.
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await drawer.getByLabel("Horrid Form on").check();
  await expect(drawer).toContainText("Paused while you're in a form: it changes your normal form only.");
  await drawer.getByRole("button", { name: "Close" }).first().click();
  await expect(social.locator("strong").first()).toHaveText(String(before - 3));

  // Reset ends the form; the new face stays. The switch is saved in the background:
  // Reset only once the server has it, as the Play View's own Reset waits (#1085).
  await expect(p.getByRole("status")).toHaveText("Saved");
  const response = await p.request.post(`/api/characters/${id}/play/reset`, { headers, data: {} });
  expect(response.status(), await response.text()).toBe(200);
  await p.reload();
  await expect(banner).toContainText("Kept: Malleable Visage: reshaped (Alien beauty)");
  await expect(social.locator("strong").first()).toHaveText(String(before - 2));
});

test("Bonecraft on yourself: Tough gives Physical for Healthy levels, kept through Reset, Crippled only for others (#813)", async ({ browser }) => {
  const { page: p } = await person(browser, "bone-sculptor");
  // A Tzimisce with Vicissitude 3: Bonecraft (core pp. 168-169).
  const id = await builtVampire(
    p,
    "Dragomir",
    "Tzimisce",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Vicissitude", 2], ["Animalism", 1], ["Auspex", 1]] },
    [["disciplines", "Vicissitude", 3]],
  );
  const headers = { "X-Horatio": "1" };
  await p.goto(`/play/characters/${id}?tab=pools`);
  const physical = p.getByRole("main").getByRole("listitem").filter({ hasText: /^Resisting Physical powers/ }).first();
  await expect(physical).toBeVisible();
  const before = Number(await physical.locator("strong").first().textContent());

  // Used on yourself, it turns on and asks which modification; Tough gives up Physical.
  await p.getByRole("button", { name: /^Use Bonecraft: remade, 1 Blood/ }).click();
  await expect(p.getByText(/Bonecraft: remade switched on/)).toBeVisible();
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  const drawer = p.getByRole("dialog", { name: "Forms, powers and modifiers" });
  const options = drawer.getByRole("group", { name: "Bonecraft: remade: qualities" });
  // Crippled is for someone else only (core p. 169).
  await expect(options.getByRole("button", { name: "Crippled" })).toHaveCount(0);
  await options.getByRole("button", { name: "Tough: 2" }).click();
  await expect(options).toContainText("Tough: 2: -2 Physical; +2 Healthy");
  await drawer.getByRole("button", { name: "Close" }).first().click();
  await expect(physical.locator("strong").first()).toHaveText(String(before - 2));
  const banner = p.getByRole("region", { name: "Switched on now" });
  await expect(banner).toContainText("Kept: Bonecraft: remade (Tough: 2)");

  // Reset keeps it: what it gave up comes back only when it's undone. Only once the pick is saved (#1085).
  await expect(p.getByRole("status")).toHaveText("Saved");
  const response = await p.request.post(`/api/characters/${id}/play/reset`, { headers, data: {} });
  expect(response.status(), await response.text()).toBe(200);
  await p.reload();
  await expect(banner).toContainText("Kept: Bonecraft: remade (Tough: 2)");
  await expect(physical.locator("strong").first()).toHaveText(String(before - 2));
});

test("Bonecraft's Body Weaponry: its weapon's qualities picked by the weapon rules, kept through Reset, and reformed for 1 Blood (#876)", async ({ browser }) => {
  const { page: p } = await person(browser, "bone-armourer");
  // A Tzimisce with Vicissitude 3: Bonecraft, whose Body Weaponry is a weapon (core p. 169).
  const id = await builtVampire(
    p,
    "Vaclav",
    "Tzimisce",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Vicissitude", 2], ["Animalism", 1], ["Auspex", 1]] },
    [["disciplines", "Vicissitude", 3]],
  );
  const headers = { "X-Horatio": "1" };
  await p.goto(`/play/characters/${id}?tab=pools`);
  await p.getByRole("button", { name: /^Use Bonecraft: remade, 1 Blood/ }).click();
  await expect(p.getByText(/Bonecraft: remade switched on/)).toBeVisible();
  // The reform Use waits for Body Weaponry: not offered yet.
  await expect(p.getByRole("button", { name: /Reform the body weapon/ })).toHaveCount(0);

  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  const drawer = p.getByRole("dialog", { name: "Forms, powers and modifiers" });
  await drawer.getByRole("group", { name: "Bonecraft: remade: qualities" }).getByRole("button", { name: "Body Weaponry" }).click();
  // Its weapon is built by the weapon rules: two melee qualities, as a standard weapon has.
  const weapon = drawer.getByRole("group", { name: "Body Weaponry: qualities" });
  await expect(weapon).toContainText("Body Weaponry: pick two (0 picked).");
  await weapon.getByRole("button", { name: "Accurate" }).click();
  await expect(p.getByText("Picked Accurate for Bonecraft: remade: Body Weaponry", { exact: true })).toBeVisible();
  await weapon.getByRole("button", { name: "Reach" }).click();
  await expect(weapon).toContainText("Accurate: +2 wild card bonus");
  await drawer.getByRole("button", { name: "Close" }).first().click();
  const banner = p.getByRole("region", { name: "Switched on now" });
  await expect(banner).toContainText("Kept: Bonecraft: remade (Body Weaponry: Accurate and Reach)");

  // Reset keeps it, weapon and all (kept until undone), once the server has the picks.
  const weaponPicked = async () => {
    const play = await (await p.request.get(`/api/characters/${id}/play`)).json();
    return play.powers.find((x: { key: string }) => x.key === "Bonecraft")?.option_picks?.[0]?.picked;
  };
  await expect.poll(weaponPicked).toEqual(["Accurate", "Reach"]);
  const response = await p.request.post(`/api/characters/${id}/play/reset`, { headers, data: {} });
  expect(response.status(), await response.text()).toBe(200);
  await p.reload();
  await expect(banner).toContainText("Kept: Bonecraft: remade (Body Weaponry: Accurate and Reach)");

  // Broken, it is reformed for 1 Blood, beside Bonecraft's own Use.
  await expect(p.getByRole("button", { name: /^Use Bonecraft: remade, 1 Blood/ })).toBeVisible();
  await p.getByRole("button", { name: /Reform the body weapon · 1 Blood/ }).click();
  await expect(p.getByText(/^Spent 1 Blood on Bonecraft/)).toBeVisible();
});

test("a power used on another of the home troupe: Fleshcraft's alien beauty reaches their Play View, they dispute it, and whoever used it ends it (#823)", async ({ browser }) => {
  const custodian = await person(browser, "onothers-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "onothers-lead");
  const sculptor = await person(browser, "onothers-sculpt");
  const sitter = await person(browser, "onothers-sitter");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Flesh and Bone ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  await backstoryOptional(custodian.page, troupeId);
  const home = async (page: Page, id: string) => {
    const asked = await page.request.post(`/api/characters/${id}/home-troupe`, { headers, data: { troupe_id: troupeId } });
    expect(asked.status(), await asked.text()).toBeLessThan(300);
    const approved = await lead.page.request.post(`/api/approvals/${(await asked.json()).id}/approve`, { headers, data: {} });
    expect(approved.status(), await approved.text()).toBeLessThan(300);
  };
  // A Tzimisce with Fleshcraft (Vicissitude 2, core p. 168), and another player's Toreador.
  const nadia = await builtVampire(sculptor.page, "Nadia", "Tzimisce", { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Vicissitude", 2], ["Animalism", 1], ["Auspex", 1]] });
  const corvin = await builtVampire(sitter.page, "Corvin", "Toreador", { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Auspex", 2], ["Celerity", 1], ["Presence", 1]] });
  await home(sculptor.page, nadia);
  await home(sitter.page, corvin);

  const t = sitter.page;
  await t.goto(`/play/characters/${corvin}?tab=pools`);
  const social = t.getByRole("main").getByRole("listitem").filter({ hasText: /^Resisting Social powers/ }).first();
  await expect(social).toBeVisible();
  const before = Number(await social.locator("strong").first().textContent());

  // Nadia uses it on Corvin: whom, and what the sculpting is for.
  const s = sculptor.page;
  await s.goto(`/play/characters/${nadia}?tab=pools`);
  await s.getByRole("button", { name: "Use Fleshcraft: reshaped on someone else, 1 Blood" }).click();
  const picker = s.getByRole("dialog", { name: "Fleshcraft: reshaped: on whom?" });
  await picker.getByLabel("On whom").selectOption({ label: "Corvin" });
  await picker.getByRole("radio", { name: /^Alien beauty/ }).check();
  await picker.getByRole("button", { name: "Use · 1 Blood" }).click();
  const mine = s.getByRole("list", { name: "Your powers on others" });
  await expect(mine).toContainText("Fleshcraft: reshaped (Alien beauty) on Corvin");

  // It counts on Corvin's Play View at once: -2 Social.
  await t.reload();
  const fromOthers = t.getByRole("list", { name: "On you, from others" });
  await expect(fromOthers).toContainText("Nadia used Fleshcraft: reshaped (Alien beauty) on you");
  await expect(social.locator("strong").first()).toHaveText(String(before - 2));
  // Corvin disputes it to the storytellers; it stays on until Nadia or staff end it.
  await fromOthers.getByRole("button", { name: "Dispute" }).click();
  await fromOthers.getByLabel("Why, for the storytellers").fill("Corvin never agreed to be sculpted.");
  await fromOthers.getByRole("button", { name: "Dispute it" }).click();
  await expect(fromOthers).toContainText("Disputed to the storytellers: Corvin never agreed to be sculpted.");
  await expect(social.locator("strong").first()).toHaveText(String(before - 2));

  // Nadia sees the dispute and ends it; Corvin's face is his own again.
  await s.reload();
  await expect(mine).toContainText("Disputed to the storytellers: Corvin never agreed to be sculpted.");
  await mine.getByRole("button", { name: "End Fleshcraft: reshaped on Corvin" }).click();
  await expect(mine).toHaveCount(0);
  await t.reload();
  await expect(social.locator("strong").first()).toHaveText(String(before));
  await expect(t.getByRole("region", { name: "Powers used on others" })).toHaveCount(0);
});

test("a lasting condition: staff put Fear the Void Below on a character for two games, its player sees it on the Tracker, and a hidden Conditioning stays staff's (#1372)", async ({ browser }) => {
  const custodian = await person(browser, "cond-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "cond-lead");
  const player = await person(browser, "cond-player");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Lasting Marks ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  await backstoryOptional(custodian.page, troupeId);
  const mirela = await builtVampire(player.page, "Mirela", "Ventrue", { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Dominate", 2], ["Fortitude", 1], ["Presence", 1]] });
  const asked = await player.page.request.post(`/api/characters/${mirela}/home-troupe`, { headers, data: { troupe_id: troupeId } });
  expect(asked.status(), await asked.text()).toBeLessThan(300);
  const approved = await lead.page.request.post(`/api/approvals/${(await asked.json()).id}/approve`, { headers, data: {} });
  expect(approved.status(), await approved.text()).toBeLessThan(300);

  // The storyteller puts Fear the Void Below on her from the book's list, which fills in its page and clock.
  const l = lead.page;
  await l.goto(`/characters/${mirela}`);
  const card = l.locator("section").filter({ has: l.getByRole("heading", { name: "Conditions", exact: true }) });
  await expect(card.getByText("None on Mirela now.")).toBeVisible();
  await card.getByRole("button", { name: "Put one on" }).click();
  let dialog = l.getByRole("dialog", { name: "A condition on Mirela" });
  await dialog.getByLabel("From the book").selectOption({ label: "Fear the Void Below (p. 127)" });
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Fear the Void Below");
  await expect(dialog.getByRole("spinbutton", { name: "Games", exact: true })).toHaveValue("2");
  await expect(dialog.getByRole("spinbutton", { name: "Months", exact: true })).toHaveValue("1");
  await dialog.getByLabel("Put there by").fill("Prince Ottavio");
  await dialog.getByRole("button", { name: "Put it on" }).click();
  await expect(dialog).toBeHidden();
  const shown = card.locator("li[data-condition='Fear the Void Below']");
  await expect(shown).toContainText(/Ends after 2 more games, and not before/);
  await expect(shown).toContainText("Daimoinon: Fear the Void Below · put there by Prince Ottavio · p. 127");

  // Then a Conditioning she doesn't know of: hidden, until staff end it.
  await card.getByRole("button", { name: "Put one on" }).click();
  dialog = l.getByRole("dialog", { name: "A condition on Mirela" });
  await dialog.getByLabel("From the book").selectOption({ label: "Conditioning (pp. 135-136)" });
  await expect(dialog.getByRole("checkbox", { name: "Hidden from the player" })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "When staff end it" })).toBeChecked();
  await dialog.getByRole("button", { name: "Put it on" }).click();
  await expect(dialog).toBeHidden();
  const hidden = card.locator("li[data-condition='Conditioning']");
  await expect(hidden).toContainText("Hidden from the player");
  await expect(hidden).toContainText("Until staff end it");
  await l.screenshot(shots("conditions-staff"));

  // Her player sees Fear the Void Below on the Tracker and her sheet, and nothing of the Conditioning.
  const p = player.page;
  await p.goto(`/play/characters/${mirela}?tab=tracker`);
  const tracker = p.getByRole("region", { name: "Conditions" });
  await expect(tracker.getByRole("listitem", { name: "Fear the Void Below" })).toContainText(/Ends after 2 more games/);
  await expect(tracker.getByRole("listitem", { name: "Conditioning" })).toHaveCount(0);
  await p.screenshot(shots("conditions-tracker"));
  await p.goto(`/characters/${mirela}`);
  const hers = p.locator("section").filter({ has: p.getByRole("heading", { name: "Conditions", exact: true }) });
  await expect(hers.locator("li[data-condition='Fear the Void Below']")).toBeVisible();
  await expect(hers.getByText("Conditioning")).toHaveCount(0);
  await expect(hers.getByRole("button", { name: "Put one on" })).toHaveCount(0);

  // Staff end it early: it goes from her Tracker, and stays in the card's history.
  await shown.getByRole("button", { name: "End Fear the Void Below" }).click();
  await shown.getByRole("button", { name: "End it" }).click();
  await expect(card.getByText("Ended (1)")).toBeVisible();
  await p.goto(`/play/characters/${mirela}?tab=tracker`);
  await expect(p.getByLabel(/^Blood: \d+ of \d+$/)).toBeVisible();
  await expect(p.getByRole("region", { name: "Conditions" })).toHaveCount(0);
});

test("timed powers as switches: Armor of Terra's own qualities under Dodge, and Fleshcraft's attack in Combat (#820)", async ({ browser }) => {
  const { page: p } = await person(browser, "terra-flesh");
  // A Gargoyle elder (Generation 3) with Visceratika 4.
  const id = await builtVampire(
    p,
    "Zdenek",
    "Gargoyles",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Visceratika", 2], ["Fortitude", 1], ["Potence", 1]] },
    [["disciplines", "Visceratika", 4]],
  );
  await p.goto(`/play/characters/${id}?tab=pools`);
  const row = (name: RegExp) => p.getByRole("main").getByRole("listitem").filter({ hasText: name }).first();
  const dodge = row(/^Dodge/);
  await expect(dodge).toBeVisible();
  const before = Number(await dodge.locator("strong").first().textContent());
  const against = (attacks: RegExp) => dodge.getByRole("listitem").filter({ hasText: attacks });

  // Armor of Terra (core p. 171): Hardened and Ballistic without picking, each a line under Dodge.
  await p.getByRole("button", { name: "Use Armor of Terra, 1 Blood" }).click();
  await expect(p.getByText(/Armor of Terra switched on$/)).toBeVisible();
  await expect(against(/^Against firearms/)).toContainText("+1 Armor of Terra: Hardened");
  await expect(against(/^Against firearms/)).toContainText("+3 Armor of Terra: Ballistic");
  await expect(against(/^Against firearms/).locator("strong")).toHaveText(String(before + 4));
  await expect(against(/^Against Brawl, Melee and thrown weapons/).locator("strong")).toHaveText(String(before + 4));
  await expect(dodge.locator("strong").first()).toHaveText(String(before));

  const switches = p.getByRole("button", { name: "Forms, powers and modifiers" });
  await switches.click();
  const drawer = p.getByRole("dialog", { name: "Forms, powers and modifiers" });
  await expect(drawer).toContainText("Hardened, Ballistic");
  // Switched off, its qualities go.
  await p.getByLabel("Armor of Terra on").uncheck();
  await drawer.getByRole("button", { name: "Close" }).click();
  await expect(against(/^Against/)).toHaveCount(0);

  // A Tzimisce with Vicissitude 2: Fleshcraft (core p. 168) is a Brawl attack in Combat while it's on, 1 damage nothing reduces.
  const tzimisce = await builtVampire(
    p,
    "Vaclava",
    "Tzimisce",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Vicissitude", 2], ["Animalism", 1], ["Auspex", 1]] },
    [],
  );
  await p.goto(`/play/characters/${tzimisce}?tab=pools`);
  await expect(row(/^Dodge/)).toBeVisible();
  const flesh = p.getByRole("listitem").filter({ hasText: /^Fleshcraft attack/ });
  await expect(flesh).toHaveCount(0);
  await p.getByRole("button", { name: "Use Fleshcraft, 1 Blood" }).click();
  await expect(flesh).toContainText("against Physical + Dodge");
  await expect(flesh).toContainText("Damage 1, nothing reduces it · exceptional 2");
  await switches.click();
  await expect(drawer).toContainText("Fleshcraft attack in Combat: 1 damage that nothing reduces");
  await p.getByLabel("Fleshcraft on").uncheck();
  await drawer.getByRole("button", { name: "Close" }).click();
  await expect(flesh).toHaveCount(0);
});

test("Mercurial Vitality counts Potence a dot higher while on, and Quickened Blood makes Celerity's Use free (#849)", async ({ browser }) => {
  const { page: p } = await person(browser, "vital-quickener");
  // A Tzimisce with Vicissitude 2, Potence 1, Fortitude 1 and Celerity 2, and the techniques
  // Mercurial Vitality (core p. 229) and Quickened Blood (core p. 230).
  const id = await builtVampire(
    p,
    "Dobromila",
    "Tzimisce",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Vicissitude", 2], ["Animalism", 1], ["Auspex", 1]] },
    [
      ["disciplines", "Potence", 1],
      ["disciplines", "Fortitude", 1],
      ["disciplines", "Celerity", 2],
      ["techniques", "Mercurial Vitality", 1],
      ["techniques", "Quickened Blood", 1],
    ],
  );
  const play = async () => (await (await p.request.get(`/api/characters/${id}/play`)).json()) as { blood: { value: number; most: number } };
  const { blood } = await play();
  await p.goto(`/play/characters/${id}?tab=pools`);
  const unarmed = p.getByRole("listitem").filter({ hasText: /^Unarmed attack/ });
  await expect(unarmed.getByText("Damage 1 (unarmed) · exceptional 2")).toBeVisible();

  // Mercurial Vitality: Potence counts as 2 for the turn, so Might's point is in the damage.
  await p.getByRole("button", { name: "Use Mercurial Vitality, 1 Blood" }).click();
  await expect(p.getByText(/Mercurial Vitality switched on$/)).toBeVisible();
  await expect(unarmed.getByText("Damage 2 (1 unarmed + 1 Might) · exceptional 3")).toBeVisible();
  const switches = p.getByRole("button", { name: "Forms, powers and modifiers" });
  await switches.click();
  const drawer = p.getByRole("dialog", { name: "Forms, powers and modifiers" });
  await expect(drawer).toContainText("Potence counts as 2");
  await expect(drawer).toContainText("Fortitude counts as 2");
  await expect(drawer).toContainText("Fortitude 2, Mettle:");
  await p.getByLabel("Mercurial Vitality on").uncheck();
  await expect(unarmed.getByText("Damage 1 (unarmed) · exceptional 2")).toBeVisible();

  // Quickened Blood on: Celerity's Use spends nothing, and switches Celerity on.
  await p.getByLabel("Quickened Blood on").check();
  await drawer.getByRole("button", { name: "Close" }).click();
  await p.getByRole("button", { name: "Use Celerity, free while Quickened Blood is on" }).click();
  await expect(p.getByText(/Celerity switched on$/)).toBeVisible();
  await expect(p.getByRole("button", { name: "Use Celerity, free while Quickened Blood is on" })).toBeDisabled();
  await expect(p.getByRole("status")).toHaveText("Saved");
  await expect.poll(async () => (await play()).blood.value).toBe(blood.value - 1);
});

test("Azhi Dahaka gives every attribute focus: on the sheet and the Play View, from the power, and counted in its powers (#598)", async ({ browser }) => {
  const { page: p } = await person(browser, "azhi-seeker");
  // A Tzimisce Luminary Elder (Generation 5) with Vicissitude 5, whose own Social focus is Manipulation.
  const id = await builtVampire(
    p,
    "Vasilisa",
    "Tzimisce",
    {
      ...ATTRIBUTES_AND_FOCUSES,
      focus_socials: [["Manipulation", 1]],
      backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]],
      disciplines: [["Vicissitude", 2], ["Animalism", 1], ["Auspex", 1]],
    },
    [
      ["disciplines", "Vicissitude", 5],
      ["backgrounds", "Generation", 5],
      // A luminary power needs an elder power of its discipline (Vol. 2 p. 192).
      ["elder_disciplines", "Vicissitude: Cocoon", 1],
      ["luminary_disciplines", "Vicissitude: Azhi Dahaka", 1],
    ],
  );

  // The sheet has every focus, those it lacked marked as given by the power.
  await p.goto(`/characters/${id}`);
  const row = (name: string) => p.locator("main li").filter({ hasText: new RegExp(`^${name}(?![a-z])`) });
  for (const focus of ["Dexterity", "Stamina", "Appearance", "Charisma", "Intelligence", "Perception"]) await expect(row(focus)).toContainText("from Vicissitude: Azhi Dahaka");
  await expect(row("Manipulation")).not.toContainText("from Vicissitude: Azhi Dahaka");

  // The Play View's Sheet tab lists them by attribute, and says which the power gives.
  await p.goto(`/play/characters/${id}?tab=sheet`);
  await expect(p.getByText("(Appearance, Charisma, Manipulation)")).toBeVisible();
  await p.getByRole("button", { name: /^Social/ }).click();
  await expect(p.getByText("Charisma (from Vicissitude: Azhi Dahaka): Charm and the force of your personality.", { exact: false })).toBeVisible();
  await expect(p.getByText("Manipulation: Getting people to do what you want", { exact: false })).toBeVisible();

  // On the Pools tab, Vicissitude's powers say what the focuses add: Malleable Visage's Charisma.
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(p.getByText("Your focus: One standard action, no hands needed.")).toBeVisible();
  await p.screenshot(shots("play-pools-azhi-dahaka"));
});

test("a power that hurts through its own test: Psychic Assault's pool and damage show beside the attacks once it's used, until it's off (#600)", async ({ browser }) => {
  const { page: p } = await person(browser, "elder-assault");
  // A Pretender Elder (Generation 3) with Auspex 5 and its elder power Psychic Assault: Mental 3, Investigation 1.
  const id = await builtVampire(
    p,
    "Ilaria",
    "Toreador",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Auspex", 2], ["Celerity", 1], ["Presence", 1]] },
    [
      ["disciplines", "Auspex", 5],
      ["elder_disciplines", "Auspex: Psychic Assault", 1],
    ],
  );
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(p.getByRole("listitem").filter({ hasText: /^Unarmed attack/ })).toBeVisible();
  const assault = p.getByRole("listitem").filter({ hasText: /^Psychic Assault/ });
  await expect(assault).toHaveCount(0);

  // Use spends the Blood and switches it on: the Auspex test pool, and 4 damage nothing reduces (core p. 213).
  await p.getByRole("button", { name: "Use Auspex: Psychic Assault, 1 Blood" }).click();
  await expect(p.getByText(/Spent 1 Blood · \d+\/\d+ · Auspex: Psychic Assault switched on/)).toBeVisible();
  await expect(assault.getByText("4", { exact: true })).toBeVisible();
  await expect(assault).toContainText("Mental 3 + Investigation 1 · against Mental + Willpower");
  await expect(assault).toContainText("Damage 4, nothing reduces it · exceptional 5");
  await p.screenshot(shots("play-pools-power-damage"));

  // The drawer says what its switch does; switched off, the pool goes.
  const switches = p.getByRole("button", { name: "Forms, powers and modifiers" });
  await switches.click();
  await expect(p.getByRole("dialog", { name: "Forms, powers and modifiers" })).toContainText("Psychic Assault in Combat: 4 damage that nothing reduces");
  await p.getByLabel("Auspex: Psychic Assault on").uncheck();
  await expect(switches).toHaveAccessibleDescription("Nothing in use");
  await expect(assault).toHaveCount(0);
});

test("an elder power adds its notes to another power's switch: Quickness with Celerity (#601)", async ({ browser }) => {
  const { page: p } = await person(browser, "quick-elder");
  // A Pretender Elder (Generation 3) with Celerity 5 and its elder power Quickness.
  const id = await builtVampire(
    p,
    "Lark",
    "Brujah",
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]] },
    [
      ["disciplines", "Celerity", 5],
      ["elder_disciplines", "Celerity: Quickness", 1],
    ],
  );
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  const quickness = "Quickness (p. 214): An extra round of actions, one simple and one standard, taken in the third Celerity round.";
  // With Celerity's switch, under the power's name and page.
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  const drawer = p.getByRole("dialog", { name: "Forms, powers and modifiers" });
  await expect(drawer.getByRole("listitem").filter({ hasText: /^Celerity/ })).toContainText(quickness);
  await expect(p.getByRole("region", { name: "Switched on now" })).toHaveCount(0);
  // Switched on, it is in the banner too, and goes with it.
  await drawer.getByLabel("Celerity on").check();
  const banner = p.getByRole("region", { name: "Switched on now" });
  await expect(banner).toContainText("On: Celerity");
  await expect(banner).toContainText(quickness);
  await drawer.getByLabel("Celerity on").uncheck();
  await expect(banner).toHaveCount(0);
  // Each power on has its own Off in the banner, which works like its switch (#697).
  await drawer.getByLabel("Celerity on").check();
  await drawer.getByRole("button", { name: "Close" }).click();
  await banner.getByRole("button", { name: "Switch Celerity off" }).click();
  await expect(banner).toHaveCount(0);
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await expect(drawer.getByLabel("Celerity on")).not.toBeChecked();
});

test("Killer Instincts: +2 Accurate and Brutal on a line of their own against the hunted target, on the Play View and in a Scene (#613)", async ({ browser }) => {
  const custodian = await person(browser, "instinct-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "instinct-lead");
  const troupeName = `Ashen Spoor ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  // An NPC with Killer Instincts (Vol. 2 p. 84): Physical 5, Brawl 3, Melee 2, Firearms 1, Athletics 1.
  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Sefa", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const npc = (await made.json()).id;
  for (const [category, name, rating] of [
    ["clan", "Gangrel", null],
    ["attributes", "Physical", 5],
    ["attributes", "Mental", 3],
    ["skills", "Brawl", 3],
    ["skills", "Melee", 2],
    ["skills", "Firearms", 1],
    ["skills", "Athletics", 1],
    ["skills", "Dodge", 2],
    ["elder_disciplines", "Spiritus: Killer Instincts", 1],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category, name, rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  }

  // Off, each attack is as it was, with no line for the hunted target.
  await p.goto(`/play/characters/${npc}?tab=pools`);
  await expect(p.getByRole("heading", { name: "Sefa" })).toBeVisible();
  const attacks = { "Unarmed attack": 8, "Melee attack": 7, "Firearms attack": 6, "Thrown or bow attack": 6 };
  const row = (name: string) => p.getByRole("main").getByRole("listitem").filter({ hasText: new RegExp(`^${name}`) }).first();
  const hunted = (name: string) => row(name).getByRole("listitem").filter({ hasText: /^Against your hunted target/ });
  await expect(row("Unarmed attack").locator("strong").first()).toHaveText("8");
  await expect(p.getByText(/Against your hunted target/)).toHaveCount(0);

  // On, the totals stay, and each Physical attack has its line: +2 Accurate, and Brutal with what it does (core p. 516).
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  const drawer = p.getByRole("dialog", { name: "Forms, powers and modifiers" });
  await expect(drawer).toContainText("Against your hunted target: +2 attacks (Accurate), Brutal");
  await drawer.getByLabel("Spiritus: Killer Instincts on").check();
  await drawer.getByRole("button", { name: "Close" }).click();
  for (const [name, total] of Object.entries(attacks)) {
    await expect(row(name).locator("strong").first()).toHaveText(String(total));
    await expect(hunted(name)).toContainText("Against your hunted target (+2 Accurate), Brutal");
    await expect(hunted(name).locator("strong")).toHaveText(String(total + 2));
    await expect(hunted(name)).toContainText("Brutal: win on the larger pool: exceptional success (p. 516)");
  }
  await expect(row("Dodge")).not.toContainText("hunted target");
  await p.screenshot(shots("play-pools-killer-instincts"));

  // The Scene view's pools list shows the same line.
  const scene = await p.context().newPage();
  await openScene(scene, troupeId, "Sefa's quarry");
  await scene.getByRole("combobox", { name: "Add to the scene" }).fill("Sefa");
  await scene.getByRole("option", { name: /Sefa/ }).click();
  const card = scene.getByRole("article", { name: "Sefa" });
  await expect(card).toContainText("Attack Unarmed 8 (1 dmg) · Melee 7");
  await card.getByRole("button", { name: /^Pools/ }).click();
  const unarmed = card.getByRole("region", { name: "Combat" }).getByRole("listitem").filter({ hasText: /^Unarmed attack/ }).first();
  const line = unarmed.getByRole("listitem").filter({ hasText: /^Against your hunted target/ });
  await expect(line).toContainText("Against your hunted target (+2 Accurate), Brutal");
  await expect(line.locator("strong")).toHaveText("10");
  await expect(line).toContainText("Brutal: win on the larger pool: exceptional success (p. 516)");
  await scene.close();

  // Off again, the lines go.
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await drawer.getByLabel("Spiritus: Killer Instincts on").uncheck();
  await expect(p.getByText(/Against your hunted target \(/)).toHaveCount(0);
});

test("kept on the phone, a player's character opens with no signal: the sheet, the Play View and its powers, and taps go when the signal returns (#502)", async ({ browser }) => {
  // The player's own phone, with the service worker that keeps the app, and asked the first time they sign in.
  const { page: p } = await person(browser, "offline-keeper", { serviceWorkers: "allow", storageState: { cookies: [], origins: [] } });
  const question = p.getByRole("dialog", { name: "Your own phone?" });
  await expect(question).toContainText("Is this your own phone?");
  const id = await builtVampire(p, "Nocturne", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  await question.getByRole("button", { name: "Yes, keep them here" }).click();
  await expect(question).toBeHidden();

  // Account › This device says what is kept here.
  await p.goto("/account/device");
  await expect(p.getByRole("radio", { name: "On: my characters work offline" })).toHaveAttribute("aria-checked", "true");
  const kept = p.getByRole("group", { name: "Kept on this device" });
  await p.getByRole("button", { name: "Update now" }).click();
  await expect(kept).toContainText("Kept here now: Nocturne");
  await expect(kept).toContainText(/Updated .* · about \d+ KB/);
  // Everything kept came: no word of screens left as they were (#619).
  await expect(kept).not.toContainText("The last try");
  await p.screenshot(shots("offline-device"));
  await p.evaluate(async () => void (await navigator.serviceWorker.ready));

  // No signal: the app opens to the player's characters, kept on the phone.
  await p.context().setOffline(true);
  await p.goto("/characters");
  await expect(p.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await expect(p.getByLabel("Connection")).toContainText(/^Offline · your characters as of /);
  await p.getByRole("link", { name: /Nocturne/ }).click();
  await expect(p.getByRole("heading", { name: /Nocturne/ })).toBeVisible();
  await expect(p.getByText("Brawl", { exact: true }).first()).toBeVisible();
  // A screen between games needs a connection, and says so.
  await characterTab(p, "Downtime");
  await expect(p.getByText("The Downtime tab needs a connection.")).toBeVisible();
  await p.screenshot(shots("offline-needs-connection"));

  // The Play View: a tap waits on the phone, through a reload, and the powers are there.
  await p.goto(`/play/characters/${id}`);
  await expect(p.getByRole("heading", { name: "Nocturne" })).toBeVisible();
  await p.getByRole("button", { name: "Spend Willpower", exact: true }).click();
  await expect(p.getByRole("status")).toContainText("Offline, 1 tap waiting");
  await expect(p.getByText(/^Your sheet as of /)).toBeVisible();
  await p.reload();
  await expect(p.getByRole("status")).toContainText("Offline, 1 tap waiting");
  await p.getByRole("button", { name: "Spend Willpower", exact: true }).click();
  await expect(p.getByRole("status")).toContainText("Offline, 2 taps waiting");
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(p.getByText("Celerity", { exact: true }).first()).toBeVisible();
  await p.screenshot(shots("offline-play"));

  // The signal returns: the taps go.
  await p.context().setOffline(false);
  await expect(p.getByRole("status")).toHaveText("Saved");
  const view = await (await p.request.get(`/api/characters/${id}/play`)).json();
  expect(view.willpower.value).toBe(view.willpower.most - 2);

  // Signing out with a tap not yet sent warns first, then clears the phone.
  const me = await (await p.request.get("/api/auth/me")).json();
  await p.route("**/play/taps", (route) => route.fulfill({ status: 503, json: { detail: "Down for a moment." } }));
  await p.getByRole("tab", { name: "Tracker" }).click();
  await p.getByRole("button", { name: "Spend Willpower", exact: true }).click();
  await expect(p.getByRole("status")).toContainText("Saving, 1 tap waiting");
  await p.goto("/characters");
  await (await topBar(p)).getByRole("button", { name: "Sign out" }).click();
  const leaving = p.getByRole("dialog", { name: "Sign out?" });
  await expect(leaving).toContainText("1 tap hasn't been sent yet. Sign out anyway?");
  await leaving.getByRole("button", { name: "Sign out anyway" }).click();
  await expect(p).toHaveURL((url) => url.pathname === "/" && url.search === "");
  await expect(p.getByRole("heading", { name: "Welcome to Horatio", level: 1 })).toBeVisible();
  expect(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("horatio.play.") || k === "horatio.offline.who"))).toEqual([]);
  const left = await p.evaluate(
    (key) =>
      new Promise((done) => {
        const opened = indexedDB.open("horatio-offline");
        opened.onsuccess = () => {
          const got = opened.result.transaction("kept").objectStore("kept").get(key);
          got.onsuccess = () => done(got.result ?? null);
        };
      }),
    `person:${me.id}`,
  );
  expect(left).toBeNull();
});

test("a character kept on the phone stops opening with no signal once the phone has heard it is no longer theirs, and never for a fault of the server's (#1737)", async ({ browser }) => {
  const { page: p } = await person(browser, "offline-lost", { serviceWorkers: "allow", storageState: { cookies: [], origins: [] } });
  const question = p.getByRole("dialog", { name: "Your own phone?" });
  const id = await builtVampire(p, "Lanternjaw", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  await question.getByRole("button", { name: "Yes, keep them here" }).click();
  await expect(question).toBeHidden();
  await p.goto("/account/device");
  await p.getByRole("button", { name: "Update now" }).click();
  await expect(p.getByRole("group", { name: "Kept on this device" })).toContainText("Kept here now: Lanternjaw");
  await p.evaluate(async () => void (await navigator.serviceWorker.ready));
  const name = p.getByRole("heading", { name: "Lanternjaw" });
  const header = p.getByRole("status").filter({ hasText: /Saving|Saved|Offline/ });

  // The server is having trouble: the copy stays, and opens with no signal, with a tap to send.
  const trouble = { status: 503, json: { detail: "Down for a moment." } };
  await p.route(`**/api/characters/${id}/**`, (route) => route.fulfill(trouble));
  const refused = p.waitForResponse((r) => r.url().endsWith(`/characters/${id}/play`) && r.status() === 503);
  await p.goto(`/play/characters/${id}`);
  await refused;
  await expect(name).toBeVisible();
  await p.context().setOffline(true);
  await p.reload();
  await expect(name).toBeVisible();
  await p.getByRole("button", { name: "Spend Willpower", exact: true }).click();
  await expect(header).toContainText("Offline, 1 tap waiting");

  // It has moved to another player: with signal the phone hears so, and says the tap is lost.
  await p.unrouteAll();
  const gone = { status: 404, json: { detail: "No such character." } };
  await p.route(`**/api/characters/${id}`, (route) => route.fulfill(gone));
  await p.route(`**/api/characters/${id}/**`, (route) => route.fulfill(gone));
  await p.route("**/api/characters", (route) => route.fulfill({ json: [] }));
  await p.context().setOffline(false);
  await expect(name).toHaveCount(0, { timeout: 40_000 });
  await expect(p.getByText("Some taps could not be saved: No such character.")).toBeVisible({ timeout: 20_000 });

  // No signal again: neither it nor its name is on the phone.
  await p.context().setOffline(true);
  await p.reload();
  await expect(p.getByText(/needs a connection/).first()).toBeVisible();
  await expect(p.getByText("Lanternjaw")).toHaveCount(0);
  await p.screenshot(shots("offline-lost"));
  await p.goto("/characters");
  await expect(p.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await expect(p.getByText("Lanternjaw")).toHaveCount(0);
  await p.context().setOffline(false);
});

test("taps still waiting for a character that has moved to someone else are said to be lost, wherever the player is, and only then go (#1747)", async ({ browser }) => {
  const custodian = await person(browser, "stucktap-cust");
  makeCustodian(custodian.email);
  const heir = await person(browser, "stucktap-heir");
  const { page: p } = await person(browser, "stucktap-play", { serviceWorkers: "allow", storageState: { cookies: [], origins: [] } });
  const question = p.getByRole("dialog", { name: "Your own phone?" });
  const id = await builtVampire(p, "Thistledown", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  await question.getByRole("button", { name: "Yes, keep them here" }).click();
  await expect(question).toBeHidden();
  await p.goto("/account/device");
  await p.getByRole("button", { name: "Update now" }).click();
  await expect(p.getByRole("group", { name: "Kept on this device" })).toContainText("Kept here now: Thistledown");
  await p.evaluate(async () => void (await navigator.serviceWorker.ready));

  // At a game with no signal, a tap waits, and the player goes on to their characters.
  await p.goto(`/play/characters/${id}`);
  await expect(p.getByRole("heading", { name: "Thistledown" })).toBeVisible();
  await p.context().setOffline(true);
  await p.getByRole("button", { name: "Spend Willpower", exact: true }).click();
  await expect(p.getByRole("status").filter({ hasText: /Saving|Saved|Offline/ })).toContainText("Offline, 1 tap waiting");
  // By the app's own links: as a page is left for another address, Playwright's offline slips for a moment, the
  // browser says it's online, and the tap can go (#1793).
  await p.getByRole("link", { name: "← Thistledown" }).click();
  await (await topBar(p)).getByRole("link", { name: "Characters", exact: true }).click();
  await expect(p.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await expect(p.getByLabel("Connection")).toContainText("1 tap waiting to send");

  // Meanwhile it moves to another player. The server is in trouble as the signal comes back: the tap waits.
  await custodian.page.reload();
  const moved = await custodian.page.request.post(`/api/characters/${id}/move`, { headers: { "X-Horatio": "1" }, data: { handle: heir.handle, reason: "The player asked" } });
  expect(moved.status(), await moved.text()).toBe(204);
  const taps = `**/api/characters/${id}/play/taps`;
  const trouble = [taps, "**/api/characters"];
  for (const url of trouble) await p.route(url, (route) => route.fulfill({ status: 503, json: { detail: "Down for a moment." } }));
  const failed = p.waitForResponse((r) => r.url().endsWith("/play/taps") && r.status() === 503);
  await p.context().setOffline(false);
  await failed;
  const lost = p.getByRole("dialog", { name: "Taps that couldn't be saved" });
  await expect(lost).toBeHidden();
  const waiting = () => p.evaluate((of) => Object.entries(localStorage).find(([key]) => key.startsWith(`horatio.play.${of}`))?.[1] ?? null, id);
  expect(await waiting()).not.toBeNull();

  // The server answers: it says so once, by the name the player knew, and nothing of where it went.
  // The list comes first, and what is kept of the character goes from the phone meanwhile.
  for (const url of trouble) await p.unroute(url);
  await p.route(`**/api/characters/${id}/play`, async (route) => {
    await new Promise((go) => setTimeout(go, 1500));
    await route.continue();
  });
  await p.reload();
  await expect(lost).toContainText("You can no longer open Thistledown's Play View, so 1 tap waiting on this device couldn't be saved.");
  await expect(lost).not.toContainText("stucktap");
  expect(await waiting()).not.toBeNull();
  await p.screenshot(shots("taps-lost"));
  await lost.getByRole("button", { name: "OK" }).click();
  await expect(lost).toBeHidden();
  expect(await waiting()).toBeNull();
  await p.reload();
  await expect(p.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await expect(p.getByText("Thistledown")).toHaveCount(0);
  await expect(lost).toBeHidden();
});

test("a notepad not yet saved for a character that has moved to someone else is shown to copy, never to whoever else signs in on the phone, and goes once let go (#1762)", async ({ browser }) => {
  const custodian = await person(browser, "lostnote-cust");
  makeCustodian(custodian.email);
  const heir = await person(browser, "lostnote-heir");
  const { page: p, email } = await person(browser, "lostnote-play");
  const id = await builtVampire(p, "Candlewick", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  const headers = { "X-Horatio": "1" };

  // The server is in trouble as they write, so the words wait on the phone.
  await p.goto(`/play/characters/${id}?tab=pools`);
  const writing = p.getByRole("textbox", { name: "Notepad" });
  await expect(writing).toBeVisible();
  const saves = `**/api/characters/${id}/play/notepad`;
  await p.route(saves, (route) => route.fulfill({ status: 503, json: { detail: "Down for a moment." } }));
  const words = "Owes Mara a minor boon\nThe key is under the third stair";
  const failed = p.waitForResponse((r) => r.url().endsWith("/play/notepad") && r.status() === 503);
  await writing.fill(words);
  await failed;

  // It moves to the other player, who signs in on the same phone: they see and send nothing of it.
  await custodian.page.reload();
  const moved = await custodian.page.request.post(`/api/characters/${id}/move`, { headers, data: { handle: heir.handle, reason: "The player asked" } });
  expect(moved.status(), await moved.text()).toBe(204);
  await p.unroute(saves);
  const signIn = async (as: string) => {
    expect((await p.request.post("/api/auth/logout", { headers })).ok()).toBe(true);
    const signed = await p.request.post("/api/auth/login", { headers, data: { login: as, password: PASSWORD } });
    expect(signed.status(), await signed.text()).toBeLessThan(300);
  };
  await signIn(heir.email);
  await p.goto(`/play/characters/${id}?tab=pools`);
  await expect(writing).toHaveValue("");
  await p.goto("/characters");
  await expect(p.getByRole("heading", { name: "Your characters" })).toBeVisible();
  const lost = p.getByRole("dialog", { name: "What couldn't be saved" });
  await expect(lost).toBeHidden();

  // The first player back on it is shown their words, and nothing of where the character went.
  await signIn(email);
  await p.goto("/characters");
  await expect(lost).toContainText("You can no longer open Candlewick's Play View, so what you last wrote in its notepad couldn't be saved");
  await expect(lost.getByRole("textbox", { name: "Candlewick's notepad" })).toHaveValue(words);
  await expect(lost).not.toContainText("lostnote");
  await p.screenshot(shots("notepad-lost"));

  // Only closed, it is there the next time; let go, it isn't.
  await lost.getByRole("button", { name: "Close" }).click();
  await expect(lost).toBeHidden();
  await p.reload();
  await lost.getByRole("button", { name: "Delete the words from this device" }).click();
  await expect(lost).toBeHidden();
  expect(await p.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain("third stair");
  const read = await heir.page.request.get(`/api/characters/${id}/play/notepad`);
  expect((await read.json()).text).toBe("");
});

test("a page left open never sends its taps or notepad as whoever signed in since on the phone: they wait for the player who made them (#1785)", async ({ browser }) => {
  const custodian = await person(browser, "oldpage-cust");
  makeCustodian(custodian.email);
  const heir = await person(browser, "oldpage-heir");
  const { page: p } = await person(browser, "oldpage-play");
  const id = await builtVampire(p, "Merrowdown", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  const headers = { "X-Horatio": "1" };
  const willpower = async () => (await (await heir.page.request.get(`/api/characters/${id}/play`)).json()).willpower;

  // The server is in trouble, so a tap and the words wait on the page.
  await p.goto(`/play/characters/${id}?tab=pools`);
  const writing = p.getByRole("textbox", { name: "Notepad" });
  await expect(writing).toBeVisible();
  const sends = /\/play\/(notepad|taps)$/;
  await p.route(sends, (route) => route.fulfill({ status: 503, json: { detail: "Down for a moment." } }));
  const answered = (what: string, status: number) => p.waitForResponse((r) => r.url().endsWith(`/play/${what}`) && r.request().method() !== "GET" && r.status() === status);
  const down = Promise.all([answered("notepad", 503), answered("taps", 503)]);
  const words = "The lantern is hollow";
  await writing.fill(words);
  await p.getByRole("button", { name: "Spend Willpower", exact: true }).click();
  await down;

  // It moves to the other player, who signs in on the same phone while the page is still open.
  await custodian.page.reload();
  const moved = await custodian.page.request.post(`/api/characters/${id}/move`, { headers, data: { handle: heir.handle, reason: "The player asked" } });
  expect(moved.status(), await moved.text()).toBe(204);
  const before = await willpower();
  expect((await p.request.post("/api/auth/logout", { headers })).ok()).toBe(true);
  const signed = await p.request.post("/api/auth/login", { headers, data: { login: heir.email, password: PASSWORD } });
  expect(signed.status(), await signed.text()).toBeLessThan(300);

  // The page tries again by itself, with their session: refused, both wait where they were.
  const refused = Promise.all([answered("notepad", 401), answered("taps", 401)]);
  await p.unroute(sends);
  await refused;
  const kept = await p.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(kept).toContain(words);
  expect(kept).toContain(`horatio.play.${id}.`);
  await expect(p.getByText(/couldn't save|could not be saved/i)).toHaveCount(0);
  expect((await (await heir.page.request.get(`/api/characters/${id}/play/notepad`)).json()).text).toBe("");
  expect(await willpower()).toEqual(before);
});

test("signing out asks about a notepad not yet saved, and leaves one someone else wrote on the same phone (#1770)", async ({ browser }) => {
  const guest = await person(browser, "outnote-guest");
  const { page: p, email } = await person(browser, "outnote-play");
  const id = await builtVampire(p, "Tallowmere", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  await p.goto(`/play/characters/${id}?tab=pools`);
  // The server is in trouble throughout, so the words wait on the phone.
  await p.route("**/play/notepad", (route) => route.fulfill({ status: 503, json: { detail: "Down for a moment." } }));
  const failed = p.waitForResponse((r) => r.url().endsWith("/play/notepad") && r.status() === 503);
  await p.getByRole("textbox", { name: "Notepad" }).fill("The candles are counterfeit");
  await failed;
  const headers = { "X-Horatio": "1" };
  const signIn = async (login: string) => {
    const signed = await p.request.post("/api/auth/login", { headers, data: { login, password: PASSWORD } });
    expect(signed.status(), await signed.text()).toBeLessThan(300);
    await p.goto("/characters");
    await expect(p.getByRole("heading", { name: "Your characters" })).toBeVisible();
  };
  const words = () => p.evaluate(() => JSON.stringify({ ...localStorage }).includes("counterfeit"));
  const leaving = p.getByRole("dialog", { name: "Sign out?" });
  const landed = p.getByRole("heading", { name: "Welcome to Horatio", level: 1 });

  // Their session ends, and someone else signs in and out: nothing is asked of them, and the words stay.
  expect((await p.request.post("/api/auth/logout", { headers })).ok()).toBe(true);
  await signIn(guest.email);
  await (await topBar(p)).getByRole("button", { name: "Sign out" }).click();
  await expect(landed).toBeVisible();
  expect(await words()).toBe(true);

  // The one who wrote them is asked, and may change their mind.
  await signIn(email);
  await (await topBar(p)).getByRole("button", { name: "Sign out" }).click();
  await expect(leaving).toContainText("What you wrote in Tallowmere's notepad hasn't been saved yet. Sign out anyway? It'll be lost.");
  await p.screenshot(shots("sign-out-notepad"));
  await leaving.getByRole("button", { name: "Cancel" }).click();
  await expect(leaving).toBeHidden();
  expect(await words()).toBe(true);
  await (await topBar(p)).getByRole("button", { name: "Sign out" }).click();
  await leaving.getByRole("button", { name: "Sign out anyway" }).click();
  await expect(landed).toBeVisible();
  expect(await words()).toBe(false);
});

test("signing out asks nothing about taps someone else made on the same phone, and leaves them to be sent when they sign in again (#1782)", async ({ browser }) => {
  const guest = await person(browser, "othertap-guest");
  const { page: p, email } = await person(browser, "ownertap-play");
  const id = await builtVampire(p, "Smoulderwick", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  const willpower = async () => (await (await p.request.get(`/api/characters/${id}/play`)).json()).willpower;
  const { value: before } = await willpower();

  // The server is in trouble, so a tap waits on the phone; then their session ends.
  const taps = "**/play/taps";
  await p.route(taps, (route) => route.fulfill({ status: 503, json: { detail: "Down for a moment." } }));
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("button", { name: "Spend Willpower", exact: true }).click();
  await expect(p.getByRole("status").filter({ hasText: /Saving|Saved|Offline/ })).toContainText("1 tap waiting");
  const headers = { "X-Horatio": "1" };
  const signIn = async (login: string) => {
    const signed = await p.request.post("/api/auth/login", { headers, data: { login, password: PASSWORD } });
    expect(signed.status(), await signed.text()).toBeLessThan(300);
    await p.goto("/characters");
    await expect(p.getByRole("heading", { name: "Your characters" })).toBeVisible();
  };
  const waiting = () => p.evaluate((of) => Object.keys(localStorage).filter((key) => key.startsWith(`horatio.play.${of}`)).length, id);
  expect((await p.request.post("/api/auth/logout", { headers })).ok()).toBe(true);

  // Someone else signs in with the server well again: nothing of it is sent, or asked as they sign out.
  await p.unroute(taps);
  let sent = 0;
  p.on("request", (request) => {
    if (request.url().endsWith("/play/taps")) sent += 1;
  });
  await signIn(guest.email);
  await (await topBar(p)).getByRole("button", { name: "Sign out" }).click();
  await expect(p.getByRole("heading", { name: "Welcome to Horatio", level: 1 })).toBeVisible();
  expect(sent).toBe(0);
  expect(await waiting()).toBe(1);

  // Whoever made it signs in again, and it goes.
  await signIn(email);
  await expect.poll(waiting).toBe(0);
  expect((await willpower()).value).toBe(before - 1);
});

test("online only, nothing is kept: with no signal, the app says it needs a connection (#502)", async ({ browser }) => {
  // A browser that answered "No, online only" (the suite's), with the service worker.
  const { page: p } = await person(browser, "offline-borrow", { serviceWorkers: "allow" });
  await p.goto("/account/device");
  await expect(p.getByRole("radio", { name: "Off: online only" })).toHaveAttribute("aria-checked", "true");
  await expect(p.getByText("Nothing is kept here. For a borrowed or shared phone.")).toBeVisible();
  await p.evaluate(async () => void (await navigator.serviceWorker.ready));
  await p.context().setOffline(true);
  await p.reload();
  await expect(p.getByText("Your account needs a connection.")).toBeVisible();
  await p.goto("/characters");
  await expect(p.getByText("The Characters page needs a connection.")).toBeVisible();
});

/** Change what the phone keeps for a person, as a new version of the app (or a new format) would find it. */
async function changeKept(p: Page, userId: string, change: Record<string, unknown>) {
  await p.evaluate(
    ({ key, change }) =>
      new Promise<void>((done, fail) => {
        const opened = indexedDB.open("horatio-offline");
        opened.onerror = () => fail(opened.error);
        opened.onsuccess = () => {
          const store = opened.result.transaction("kept", "readwrite").objectStore("kept");
          const got = store.get(key);
          got.onsuccess = () => {
            const put = store.put({ ...got.result, ...change }, key);
            put.onsuccess = () => done();
            put.onerror = () => fail(put.error);
          };
        };
      }),
    { key: `person:${userId}`, change },
  );
}

test("after a new version, kept characters still open with no signal: an older version's answers come back, and the list of them when nothing else can (#1462)", async ({ browser }) => {
  const { page: p } = await person(browser, "offline-new-version", { serviceWorkers: "allow", storageState: { cookies: [], origins: [] } });
  const question = p.getByRole("dialog", { name: "Your own phone?" });
  const id = await builtVampire(p, "Vesper", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  await question.getByRole("button", { name: "Yes, keep them here" }).click();
  await expect(question).toBeHidden();
  await p.goto("/account/device");
  await p.getByRole("button", { name: "Update now" }).click();
  const kept = p.getByRole("group", { name: "Kept on this device" });
  await expect(kept).toContainText("Kept here now: Vesper");
  await expect(kept).toContainText(/Ready offline · kept /);
  // The Characters page says so too.
  await p.goto("/characters");
  const ready = p.getByRole("group", { name: "This device" });
  await expect(ready).toContainText("Ready offline · kept ");
  await expect(ready).not.toContainText("older version");
  const me = await (await p.request.get("/api/auth/me")).json();
  await p.evaluate(async () => void (await navigator.serviceWorker.ready));

  // A new version takes over, and the phone opens it with no signal: what the older one kept comes back.
  await p.context().setOffline(true);
  await p.reload();
  await expect(p.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await changeKept(p, me.id, { build: "an older build" });
  await p.reload();
  await expect(p.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await expect(ready).toContainText("by an older version of Horatio");
  await p.getByRole("link", { name: /Vesper/ }).click();
  await expect(p.getByRole("heading", { name: /Vesper/ })).toBeVisible();
  await p.goto(`/play/characters/${id}`);
  await expect(p.getByRole("heading", { name: "Vesper" })).toBeVisible();
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(p.getByText("Celerity", { exact: true }).first()).toBeVisible();

  // The signal returns: it's all asked afresh at once, and kept by this version.
  await p.context().setOffline(false);
  await p.goto("/characters");
  await expect(ready).toBeVisible();
  await expect(ready).not.toContainText("older version", { timeout: 20_000 });
  await expect(ready).toContainText("Ready offline · kept ");

  // Kept in a format this version can't read: the list of kept characters is the way in, from / and /characters.
  await p.context().setOffline(true);
  await p.reload();
  await expect(p.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await changeKept(p, me.id, { format: 999 });
  await p.reload();
  const entry = p.getByRole("region", { name: "Your kept characters" });
  await expect(entry.getByRole("heading", { name: "Offline: your kept characters" })).toBeVisible();
  const vesper = entry.getByRole("listitem", { name: "Vesper" });
  await expect(vesper).toContainText(/kept /);
  await expect(vesper.getByRole("link", { name: "Play View" })).toHaveAttribute("href", `/play/characters/${id}`);
  await expect(vesper.getByRole("link", { name: "Sheet" })).toHaveAttribute("href", `/characters/${id}`);
  await p.screenshot(shots("offline-kept-list"));
  await p.goto("/");
  await expect(p.getByRole("heading", { name: "Offline: your kept characters" })).toBeVisible();
  await p.context().setOffline(false);
});

test("Throws on the Play View: rock, paper or scissors, the last three kept, with no signal too, and the Play View can open on it (#668)", async ({ browser }) => {
  const { page: p } = await person(browser, "rps-thrower");
  await p.getByLabel("Name").fill("Corvina");
  await p.getByRole("button", { name: "Create" }).click();
  await expect(p.getByRole("heading", { name: "Concept" })).toBeVisible();
  const id = new URL(p.url()).pathname.split("/")[2]!;
  const thrown = /^(Rock|Paper|Scissors)$/;

  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Throws" }).click();
  const throws = p.getByRole("region", { name: "Throws" });
  await expect(throws).toContainText("Throw for rock, paper or scissors");
  await throws.getByRole("button", { name: "Throw" }).click();
  // The count-in, then the throw, large, with its word, and the word again upside
  // down above it for the player across the table (#740).
  await expect(throws.getByRole("img", { name: thrown })).toBeVisible();
  const word = (await throws.getByRole("img", { name: thrown }).getAttribute("aria-label"))!;
  await expect(throws.getByTestId("throw-word-flipped")).toHaveText(word);
  await expect(throws.getByRole("img", { name: thrown }).getByText(word, { exact: true })).toHaveCount(2);
  const past = throws.getByRole("region", { name: "Last throws" }).getByRole("listitem");
  await expect(past).toHaveCount(1);
  // On a small phone the throw, both words and the Throw button fit without scrolling.
  const size = p.viewportSize()!;
  await p.setViewportSize({ width: 375, height: 667 });
  await p.evaluate(() => window.scrollTo(0, 0));
  await expect(throws.getByTestId("throw-word-flipped")).toBeInViewport();
  await expect(throws.getByRole("img", { name: thrown }).getByText(word, { exact: true }).last()).toBeInViewport();
  await expect(throws.getByRole("button", { name: "Throw" })).toBeInViewport();
  await p.screenshot({ ...shots("throws-small-phone"), animations: "disabled" });
  await p.setViewportSize(size);

  // Nothing goes to the server, so it throws with no signal.
  await p.context().setOffline(true);
  for (const count of [2, 3, 3]) {
    await throws.getByRole("button", { name: "Throw" }).click();
    await expect(throws.getByRole("button", { name: "Throw" })).toBeEnabled();
    await expect(past).toHaveCount(count);
  }
  await expect(throws.getByRole("img", { name: thrown })).toBeVisible();
  await expect(past.first()).toContainText(/Rock|Paper|Scissors/);
  await p.context().setOffline(false);
  await p.screenshot({ ...shots("throws"), animations: "disabled" });

  // Preferences › the Play View opens on Throws, here in Ultra goth.
  await p.goto("/account/preferences");
  const saved = p.waitForResponse((r) => r.url().endsWith("/api/preferences") && r.ok());
  await p.getByRole("radiogroup", { name: "The Play View opens on" }).getByRole("radio", { name: "Throws" }).click();
  await saved;
  const goth = await p.request.patch("/api/preferences", { headers: { "X-Horatio": "1" }, data: { theme: "ultragoth" } });
  expect(goth.status(), await goth.text()).toBe(200);
  await p.goto(`/play/characters/${id}`);
  await expect(p.locator("html")).toHaveAttribute("data-theme", "ultragoth");
  await expect(p.getByRole("tab", { name: "Throws" })).toHaveAttribute("aria-selected", "true");
  // The last throws stay for the browser tab.
  await expect(past).toHaveCount(3);
  await throws.getByRole("button", { name: "Throw" }).click();
  await expect(throws.getByRole("button", { name: "Throw" })).toBeEnabled();
  await expect(throws.getByRole("img", { name: thrown })).toBeVisible();
  await p.screenshot({ ...shots("throws-ultragoth"), animations: "disabled" });
});

test("a troupe uploads its own rock, paper and scissors, names the set and previews it in Dark and Ultra goth (#670)", async ({ browser }) => {
  const custodian = await person(browser, "throwpix-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "throwpix-lead");
  const headers = { "X-Horatio": "1" };
  await custodian.page.reload();
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Bone Throwers ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId: string = (await made.json()).id;

  const l = lead.page;
  const card = (await setupSection(l, troupeId, "game-nights")).getByRole("region", { name: "Throw pictures", exact: true });
  await expect(card.getByText("None yet")).toHaveCount(3);

  // A small PNG for each: Horatio keeps it whole on a transparent square.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  for (const which of ["Rock", "Paper"]) {
    await card.getByLabel(`Choose a picture for ${which}`).setInputFiles({ name: `${which}.png`, mimeType: "image/png", buffer: png });
    await expect(card.getByRole("img", { name: `The troupe's ${which.toLowerCase()}` })).toBeVisible();
  }
  await expect(card.getByText("Add the rest: the set is offered only with all three.")).toBeVisible();
  await card.getByLabel("Choose a picture for Scissors").setInputFiles({ name: "Scissors.png", mimeType: "image/png", buffer: png });
  await expect(card.getByRole("img", { name: "The troupe's scissors" })).toBeVisible();
  await expect(card.getByText("Add the rest: the set is offered only with all three.")).toHaveCount(0);

  await card.getByLabel(/Title for the set/).fill("Land of the Sky bones");
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

  // The preview shows all three as the Throws tab would, in Dark, then Ultra goth.
  const preview = card.getByRole("region", { name: "Preview" });
  for (const which of ["Rock", "Paper", "Scissors"]) await expect(preview.getByRole("img", { name: which, exact: true })).toBeVisible();
  const panel = preview.getByTestId("throw-preview");
  await expect(panel).toHaveCSS("background-color", "rgb(30, 25, 34)");
  await preview.getByRole("radio", { name: "Ultra goth" }).check();
  await expect(panel).toHaveCSS("background-color", "rgb(19, 16, 17)");

  // Replacing one keeps the set; removing the set goes back to Horatio's.
  const old = await card.getByRole("img", { name: "The troupe's rock" }).getAttribute("src");
  await card.getByLabel("Choose a picture for Rock").setInputFiles({ name: "Rock2.png", mimeType: "image/png", buffer: png });
  await expect(card.getByRole("img", { name: "The troupe's rock" })).not.toHaveAttribute("src", old!);
  await card.getByRole("button", { name: "Remove the set" }).click();
  await card.getByRole("alertdialog", { name: "Remove the throw pictures" }).getByRole("button", { name: "Remove them" }).click();
  await expect(card.getByText("None yet")).toHaveCount(3);
  await expect(card.getByRole("region", { name: "Preview" })).toHaveCount(0);

  await l.goto(`/troupes/${troupeId}/log`);
  await expect(l.getByText("gave the troupe a new picture for Rock.")).toBeVisible();
  await expect(l.getByText("named the troupe's throw pictures: Land of the Sky bones.")).toBeVisible();
  await expect(l.getByText("removed the troupe's throw pictures.")).toBeVisible();
});

test("a player chooses a troupe's own throw pictures in Settings, and the Throws tab shows them (#671)", async ({ browser }) => {
  const custodian = await person(browser, "throwpick-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "throwpick-lead");
  const player = await person(browser, "throwpick-play");
  const headers = { "X-Horatio": "1" };
  await custodian.page.reload();
  const pebbleName = `Pebble Court ${run}`;
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: pebbleName, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId: string = (await made.json()).id;
  // The player plays in it, here as one of its narrators.
  const staffed = await lead.page.request.put(`/api/troupes/${troupeId}/staff`, { headers, data: { handle: player.handle, role: "narrator" } });
  expect(staffed.status(), await staffed.text()).toBe(200);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

  const p = player.page;
  await p.getByLabel("Name").fill("Ottilie");
  await p.getByRole("button", { name: "Create" }).click();
  await expect(p.getByRole("heading", { name: "Concept" })).toBeVisible();
  const id = new URL(p.url()).pathname.split("/")[2]!;

  // Until the troupe has all three, only Horatio's are offered.
  await p.goto("/account/preferences");
  const choice = p.getByRole("radiogroup", { name: "Throw pictures" });
  await expect(choice.getByRole("radio")).toHaveCount(1);
  await expect(choice.getByRole("radio", { name: /Horatio's/ })).toHaveAttribute("aria-checked", "true");
  for (const which of ["rock", "paper", "scissors"]) {
    const sent = await lead.page.request.post(`/api/troupes/${troupeId}/throw-images/${which}`, { headers, multipart: { file: { name: `${which}.png`, mimeType: "image/png", buffer: png } } });
    expect(sent.status(), await sent.text()).toBe(200);
  }
  await p.reload();
  const pebbles = choice.getByRole("radio", { name: new RegExp(pebbleName) });
  await pebbles.click();
  await expect(p.getByText(`Throw pictures: ${pebbleName}. Saved.`)).toBeVisible();
  await expect(pebbles).toHaveAttribute("aria-checked", "true");

  // The Throws tab throws with the troupe's pictures, read in to keep for no signal.
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Throws" }).click();
  const throws = p.getByRole("region", { name: "Throws" });
  await throws.getByRole("button", { name: "Throw" }).click();
  const face = throws.getByRole("img", { name: /^(Rock|Paper|Scissors)$/ });
  await expect(face).toBeVisible();
  await expect(face.locator("img")).toHaveAttribute("src", /^data:image\/webp;base64,/);
  await p.screenshot({ ...shots("throws-troupe-pictures"), animations: "disabled" });

  // Back to Horatio's own.
  await p.goto("/account/preferences");
  await choice.getByRole("radio", { name: /Horatio's/ }).click();
  await expect(p.getByText("Throw pictures: Horatio's. Saved.")).toBeVisible();
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Throws" }).click();
  await throws.getByRole("button", { name: "Throw" }).click();
  await expect(face).toBeVisible();
  await expect(face.locator("img")).toHaveCount(0);
});

test("throwing by flipping the phone face down and back up, on a phone, and switching it off (#669)", async ({ browser }) => {
  test.skip(test.info().project.name !== "phone", "the phone's orientation sensor");
  const { page: p } = await person(browser, "phone-flipper");
  await p.getByLabel("Name").fill("Lisandra");
  await p.getByRole("button", { name: "Create" }).click();
  await expect(p.getByRole("heading", { name: "Concept" })).toBeVisible();
  const id = new URL(p.url()).pathname.split("/")[2]!;
  /** Readings from the orientation sensor, as the phone sends them: beta front to back, gamma side to side. */
  const orient = (betas: number[]) =>
    p.evaluate((bs) => {
      for (const beta of bs) window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", { beta, gamma: 0, alpha: 0 }));
    }, betas);
  const flip = [0, 60, 120, 180, 170, 120, 60, 0];

  // Hold the sheet back until the switch shows: the Play View remakes the Throws tab when it
  // arrives, and the switch must stay without waiting for another reading (#837).
  let sheet!: () => void;
  const held = new Promise<void>((done) => (sheet = done));
  await p.route(`**/api/characters/${id}/play`, async (route) => {
    await held;
    await route.continue();
  });
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Throws" }).click();
  const throws = p.getByRole("region", { name: "Throws" });
  await expect(throws.getByRole("button", { name: "Throw" })).toBeVisible();
  // Offered once the sensor reads, on unless turned off.
  await orient([0]);
  const flipping = throws.getByRole("checkbox", { name: "Throw by flipping" });
  await expect(flipping).toBeChecked();
  sheet();
  await expect(p.getByRole("button", { name: /^Blood \d+ of \d+: open the Tracker$/ })).toBeVisible();
  await p.unroute(`**/api/characters/${id}/play`);
  await expect(flipping).toBeChecked();
  await expect(throws).toContainText("Flip the phone face down and back up to throw.");

  // A flip throws: as the screen comes back up it counts in, as the button does (#756).
  await orient(flip);
  await expect(throws.getByText(/^(Rock|Paper|Scissors)…$/)).toBeVisible();
  await expect(throws.getByRole("img", { name: /^(Rock|Paper|Scissors)$/ })).toBeVisible();
  const past = throws.getByRole("region", { name: "Last throws" }).getByRole("listitem");
  await expect(past).toHaveCount(1);
  // Tilting it to read isn't a flip.
  await orient([0, 40, 90, 120, 90, 40, 0]);
  await p.waitForTimeout(1500);
  await expect(past).toHaveCount(1);

  // Switched off, flips throw nothing, and it stays off on this phone.
  await flipping.uncheck();
  await orient(flip);
  await p.waitForTimeout(300);
  await expect(past).toHaveCount(1);
  await p.goto("/account/preferences");
  await expect(p.getByRole("switch", { name: "Throw by flipping" })).not.toBeChecked();
});

test("flaws that cost: Diluted Blood's dearer Quietus, Blood Rot's damage undone with its Blood, and Tenuous Loyalty's first retest (#1617)", async ({ browser }) => {
  const { page: p } = await person(browser, "flaw-payer");
  // An Assamite with Assamite: Diluted Blood (Vol. 2 p. 269) and Blood Rot (core p. 260).
  const id = await builtVampire(p, "Yusuf Halloran", "Assamite", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]],
    disciplines: [["Quietus", 2], ["Celerity", 1], ["Obfuscate", 1]],
    flaws: [["Assamite: Diluted Blood", 2], ["Blood Rot", 5]],
  });
  const play = async (of = id) => (await (await p.request.get(`/api/characters/${of}/play`)).json()) as { blood: { value: number; most: number }; willpower: { value: number }; health: { marks: string[] } };
  const { blood } = await play();
  await p.goto(`/play/characters/${id}?tab=pools`);

  // Silence of Death costs 2 Blood rather than 1, and says why; each Blood does 1 normal damage, said in the same toast.
  await expect(p.getByText("1 more with Diluted Blood").first()).toBeVisible();
  await p.getByRole("button", { name: /Silence of Death.*2 Blood/ }).click();
  const spent = p.getByText(/^Spent 2 Blood on Silence of Death/);
  await expect(spent).toContainText("Took 2 normal from Blood Rot");
  await expect.poll(async () => (await play()).health.marks).toEqual(["normal", "normal"]);
  expect((await play()).blood.value).toBe(blood.value - 2);

  // One Undo takes back the Blood and its damage.
  await spent.locator("..").getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await play()).health.marks).toEqual([]);
  await expect.poll(async () => (await play()).blood.value).toBe(blood.value);

  // On the Tracker, a Blood spent hurts, and one healed with or lost doesn't.
  await p.getByRole("tab", { name: "Tracker" }).click();
  await expect(p.getByRole("list", { name: "From your flaws" }).first()).toContainText("Blood Rot:");
  await p.getByRole("button", { name: "Spend Blood", exact: true }).click();
  await expect.poll(async () => (await play()).health.marks).toEqual(["normal"]);
  await p.getByRole("button", { name: "Take off 1 Blood healed with, lost or corrected: no damage" }).click();
  await expect.poll(async () => (await play()).blood.value).toBe(blood.value - 2);
  expect((await play()).health.marks).toEqual(["normal"]);
  await p.screenshot(shots("play-flaw-damage"));

  // A Sabbat Brujah with Tenuous Loyalty (core p. 454), in no troupe, so only the player knows of three strong Vinculums.
  const other = await builtVampire(
    p,
    "Petronel Sharpe",
    "Brujah",
    {
      ...ATTRIBUTES_AND_FOCUSES,
      backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]],
      disciplines: [["Potence", 2], ["Celerity", 1], ["Presence", 1]],
      flaws: [["Tenuous Loyalty", 3]],
    },
    [],
    "Sabbat",
  );
  const { willpower } = await play(other);
  await p.goto(`/play/characters/${other}?tab=pools`);
  await p.getByRole("button", { name: "Throw Dodge" }).click();
  const challenge = p.getByRole("region", { name: "Challenge" });
  const throws = p.getByRole("region", { name: "Throws" });
  const beats: Record<string, string> = { Rock: "Paper", Paper: "Scissors", Scissors: "Rock" };
  const lose = async () => {
    await challenge.getByLabel("Their pool").fill("40");
    await throws.getByRole("button", { name: "Throw", exact: true }).click();
    const mine = (await throws.getByRole("img", { name: /^(Rock|Paper|Scissors)$/ }).getAttribute("aria-label"))!;
    await throws.getByRole("button", { name: `They showed ${beats[mine]!}` }).click();
  };
  await lose();
  const retests = throws.getByRole("group", { name: "Retests" });
  await expect(retests.getByRole("list", { name: "From your flaws" })).toContainText("Tenuous Loyalty:");
  await expect(retests.getByRole("button", { name: /^Spend 1 Willpower to retest, with those Vinculums/ })).toBeVisible();
  await p.screenshot(shots("throws-flaw-retest"));
  await retests.getByRole("button", { name: /^Spend 2 Willpower to retest/ }).click();
  await expect(throws.getByText("Retest with Willpower: throw again.")).toBeVisible();
  await expect.poll(async () => (await play(other)).willpower.value).toBe(willpower.value - 2);

  // The game's next one is back to 1.
  await p.getByRole("tab", { name: "Pools" }).click();
  await p.getByRole("button", { name: "Throw Dodge" }).click();
  await lose();
  await expect(retests.getByRole("button", { name: /^Spend 1 Willpower to retest/ })).toBeVisible();
  await expect(retests.getByRole("button", { name: /^Spend 2 Willpower/ })).toHaveCount(0);
});

test("throwing a pool from the Pools tab: the overbid, a tie on pools, a Willpower retest from the tracker and their overbid (#698)", async ({ browser }) => {
  const { page: p } = await person(browser, "pool-thrower");
  const id = await builtVampire(p, "Ferrante", "Brujah", { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]], disciplines: [["Potence", 2], ["Celerity", 1], ["Presence", 1]] });
  await p.goto(`/play/characters/${id}?tab=pools`);
  const dodge = p.getByRole("main").getByRole("listitem").filter({ hasText: /^Dodge/ }).first();
  await expect(dodge).toBeVisible();
  const pool = Number(await dodge.locator("strong").first().textContent());

  // Throw takes Dodge to the Throws tab, defending; their pool is double, so they can overbid.
  await dodge.getByRole("button", { name: "Throw Dodge" }).click();
  await expect(p.getByRole("tab", { name: "Throws" })).toHaveAttribute("aria-selected", "true");
  const challenge = p.getByRole("region", { name: "Challenge" });
  await expect(challenge).toContainText("Throwing Dodge");
  await expect(challenge.getByRole("radio", { name: "You defend" })).toHaveAttribute("aria-checked", "true");
  await challenge.getByLabel("Their pool").fill(String(pool * 2));
  await expect(challenge).toContainText("They can overbid: their pool is at least double yours");
  await expect(challenge).toContainText(`A tie goes to them: their ${pool * 2} is greater than your ${pool}.`);

  const throws = p.getByRole("region", { name: "Throws" });
  const thrown = /^(Rock|Paper|Scissors)$/;
  const beaten: Record<string, string> = { Rock: "Scissors", Paper: "Rock", Scissors: "Paper" };
  const beats: Record<string, string> = { Rock: "Paper", Paper: "Scissors", Scissors: "Rock" };
  /** Throws, then taps what the other side showed: the same, one this throw beats, or one that beats it. */
  const throwAgainst = async (theirs: "same" | "beaten" | "beats") => {
    await throws.getByRole("button", { name: "Throw", exact: true }).click();
    const mine = (await throws.getByRole("img", { name: thrown }).getAttribute("aria-label"))!;
    const shown = theirs === "same" ? mine : theirs === "beaten" ? beaten[mine]! : beats[mine]!;
    await throws.getByRole("button", { name: `They showed ${shown}` }).click();
  };
  const result = throws.getByRole("region", { name: "Tests and retests" }).getByRole("status");

  // A tie goes to the greater pool: theirs.
  await throwAgainst("same");
  await expect(result).toContainText("You lose: their action succeeds");
  await expect(result).toContainText("So far");

  // Willpower for the retest comes off the tracker, and the challenge waits through a look at it.
  await throws.getByRole("button", { name: /^Spend 1 Willpower to retest/ }).click();
  await expect(throws.getByText("Retest with Willpower: throw again.")).toBeVisible();
  await p.getByRole("tab", { name: "Tracker" }).click();
  await expect(p.getByLabel(/^Willpower: \d+ of \d+$/)).toBeVisible();
  const [left, most] = ((await p.getByLabel(/^Willpower: \d+ of \d+$/).getAttribute("aria-label"))!.match(/\d+/g) ?? []).map(Number);
  expect(left).toBe(most! - 1);
  await p.getByRole("tab", { name: "Throws" }).click();
  await expect(throws.getByText("Retest with Willpower: throw again.")).toBeVisible();

  // Won outright on the retest; then their overbid's free retest, which they win: it stands.
  await throwAgainst("beaten");
  await expect(result).toContainText("You win: their action fails");
  await throws.getByRole("button", { name: "Their overbid retest" }).click();
  await throwAgainst("beats");
  await expect(result).toContainText("You lose: their action succeeds");
  await expect(result).not.toContainText("exceptional");
  await expect(result).toContainText("This stands");
  await expect(throws.getByRole("list", { name: "Tests" }).getByRole("listitem")).toHaveCount(3);
  await p.screenshot({ ...shots("throws-pool"), animations: "disabled" });
});

test("a combat maneuver in a challenge: a Dexterity focus's Disarm free once a combat, then Willpower, and a new fight (#1370)", async ({ browser }) => {
  const { page: p } = await person(browser, "maneuverer");
  const id = await builtVampire(p, "Teodora", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    focus_physicals: [["Dexterity", 1]],
    backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]],
    disciplines: [["Potence", 2], ["Celerity", 1], ["Presence", 1]],
  });
  await p.goto(`/play/characters/${id}?tab=pools`);
  const brawl = p.getByRole("main").getByRole("listitem").filter({ hasText: /^Unarmed attack/ }).first();
  await expect(brawl).toBeVisible();
  const pool = Number(await brawl.locator("strong").first().textContent());
  const challenge = p.getByRole("region", { name: "Challenge" });
  const maneuvers = p.getByRole("region", { name: "Combat maneuvers" });
  const declared = maneuvers.getByRole("list", { name: "Maneuvers declared" });
  const throwBrawl = async () => {
    await p.getByRole("tab", { name: "Pools" }).click();
    await brawl.getByRole("button", { name: "Throw Unarmed attack" }).click();
    await expect(challenge).toContainText("Throwing Unarmed attack");
  };

  // Disarm is free once a combat with a Dexterity focus, and takes 2 off the pool.
  await throwBrawl();
  await maneuvers.getByLabel("Maneuver", { exact: true }).selectOption({ label: "Disarm (−2)" });
  await expect(maneuvers.getByLabel("Paid by", { exact: true })).toHaveValue("focus:Dexterity");
  await expect(maneuvers).toContainText("Free once a combat: Dexterity focus ready");
  await maneuvers.getByRole("button", { name: "Use Disarm" }).click();
  await expect(declared).toContainText("Free: Dexterity focus, once a combat");
  await expect(declared).toContainText("They drop one item in their hands you choose");
  await expect(challenge.getByLabel(`Your pool: ${pool - 2}`)).toBeVisible();
  await expect(challenge).toContainText("Counted in your pool: Disarm −2");
  await expect(maneuvers).toContainText("Dexterity focus used");
  // One of the character's own a challenge.
  await expect(maneuvers.getByRole("button", { name: /^Use / })).toHaveCount(0);

  // The next challenge in the same combat: the free one is spent, so Disarm costs Willpower.
  await challenge.getByRole("button", { name: "Clear" }).click();
  await throwBrawl();
  await maneuvers.getByLabel("Maneuver", { exact: true }).selectOption({ label: "Disarm (−2)" });
  await expect(maneuvers.getByLabel("Paid by", { exact: true }).getByRole("option")).toHaveCount(1);
  await expect(maneuvers.getByLabel("Paid by", { exact: true })).toHaveValue("willpower");
  await maneuvers.getByRole("button", { name: "Use Disarm" }).click();
  await expect(declared).toContainText("1 Willpower spent");
  await p.getByRole("tab", { name: "Tracker" }).click();
  const willpower = p.getByLabel(/^Willpower: \d+ of \d+$/);
  await expect(willpower).toBeVisible();
  const [left, most] = ((await willpower.getAttribute("aria-label"))!.match(/\d+/g) ?? []).map(Number);
  expect(left).toBe(most! - 1);
  // The game's first tap gave it its id: the focus's free one is still spent.
  await p.getByRole("tab", { name: "Throws" }).click();
  await expect(maneuvers).toContainText("Dexterity focus used");

  // Taken off before the test, the Willpower comes back.
  await declared.getByRole("button", { name: "Take it off" }).click();
  await expect(challenge.getByLabel(`Your pool: ${pool}`)).toBeVisible();
  await p.getByRole("tab", { name: "Tracker" }).click();
  await expect(p.getByLabel(`Willpower: ${most} of ${most}`)).toBeVisible();

  // A new fight brings the free one back.
  await p.getByRole("tab", { name: "Throws" }).click();
  await maneuvers.getByRole("button", { name: "A new fight: free maneuvers back" }).click();
  await expect(maneuvers).toContainText("Dexterity focus ready");
  await maneuvers.getByLabel("Maneuver", { exact: true }).selectOption({ label: "Quick Draw" });
  await expect(maneuvers.getByLabel("Paid by", { exact: true })).toHaveValue("focus:Dexterity");
});

test("Untrained Combatant in Throws: no combat maneuver to choose, and no ally's free one, but a Stock NPC still helps (#1616)", async ({ browser }) => {
  const custodian = await person(browser, "untrained-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "untrained-lead");
  const headers = { "X-Horatio": "1" };
  const troupe = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Salon of Clumsy Fists ${run}`, lead_handle: lead.handle } });
  expect(troupe.status(), await troupe.text()).toBe(201);
  const troupeId: string = (await troupe.json()).id;
  const p = lead.page;
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Percival", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const npc: string = (await made.json()).id;
  const rate = async (category: string, name: string, rating: number | null) => {
    const rated = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category, name, rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  };
  await rate("clan", "Toreador", null);
  await rate("attributes", "Physical", 4);
  await rate("skills", "Brawl", 2);

  const attack = p.getByRole("main").getByRole("listitem").filter({ hasText: /^Unarmed attack/ }).first();
  const challenge = p.getByRole("region", { name: "Challenge" });
  const maneuvers = p.getByRole("region", { name: "Combat maneuvers" });
  const throwAttack = async () => {
    await p.goto(`/play/characters/${npc}?tab=pools`);
    await attack.getByRole("button", { name: "Throw Unarmed attack" }).click();
    await expect(challenge).toContainText("Throwing Unarmed attack");
  };

  // Without the flaw, a maneuver and an ally's help are there to choose.
  await throwAttack();
  await expect(maneuvers.getByLabel("Maneuver", { exact: true })).toBeVisible();
  await expect(maneuvers.getByText("An ally assists")).toBeVisible();
  await challenge.getByRole("button", { name: "Clear" }).click();

  // With it, neither is, and a line says why, as the Pools tab does.
  await rate("flaws", "Untrained Combatant", 3);
  await throwAttack();
  const why = "Untrained Combatant: no combat maneuvers, nor a free one from an ally's Assist Attacker (p. 405)";
  await expect(maneuvers.getByRole("list", { name: "Maneuver rules" })).toContainText(why);
  await expect(maneuvers.getByLabel("Maneuver", { exact: true })).toHaveCount(0);
  await expect(maneuvers.getByRole("button", { name: /^Use / })).toHaveCount(0);
  await expect(maneuvers.getByText("An ally assists")).toHaveCount(0);
  await maneuvers.getByText("A Stock NPC helps (+1)").click();
  await expect(challenge.getByLabel("Your pool: 7")).toBeVisible();
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(p.getByText(why)).toBeVisible();
});

test("flaws on a scene card and together: Blood Rot and Bestial Instinct with their no-damage buttons, under Weak Stomach's Blood, and a retest limit beside a maneuver rule (#1617)", async ({ browser }) => {
  const custodian = await person(browser, "rotten-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "rotten-lead");
  const headers = { "X-Horatio": "1" };
  const troupe = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Parlour of Spoilt Wine ${run}`, lead_handle: lead.handle } });
  expect(troupe.status(), await troupe.text()).toBe(201);
  const troupeId: string = (await troupe.json()).id;
  const p = lead.page;
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Quenby", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const npc: string = (await made.json()).id;
  for (const [category, name, rating] of [
    ["clan", "Toreador", null],
    ["attributes", "Physical", 4],
    ["skills", "Brawl", 2],
    ["flaws", "Blood Rot", 5],
    ["flaws", "Bestial Instinct", 2],
    ["flaws", "Weak Stomach", 3],
    ["flaws", "Untrained Combatant", 3],
    ["flaws", "Dull", 2],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category, name, rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  }
  const play = async () => {
    const { blood, beast, health } = (await (await p.request.get(`/api/characters/${npc}/play`)).json()) as { blood: { value: number }; beast: { value: number }; health: { marks: string[] } };
    return { blood: blood.value, beast: beast.value, marks: health.marks.join(" ") };
  };

  // Weak Stomach holds a Neonate to 8 Blood; the card says what each flaw does by its tracker.
  await openScene(p, troupeId, "The spoilt cellar");
  await p.getByRole("combobox", { name: "Add to the scene" }).fill("Quenby");
  await p.getByRole("option", { name: /Quenby/ }).click();
  const card = p.getByRole("article", { name: "Quenby" });
  await expect(card.getByLabel("Blood: 8 of 8")).toBeVisible();
  const notes = card.getByRole("list", { name: "From your flaws" });
  await expect(notes.filter({ hasText: "Blood Rot:" })).toBeVisible();
  await expect(notes.filter({ hasText: "Bestial Instinct:" })).toBeVisible();

  // A Blood spent hurts, and one healed with or lost doesn't; so for Beast traits.
  await card.getByRole("button", { name: "Spend Blood", exact: true }).click();
  await expect.poll(play).toEqual({ blood: 7, beast: 0, marks: "normal" });
  await card.getByRole("button", { name: "Take off 1 Blood healed with, lost or corrected: no damage" }).click();
  await expect.poll(play).toEqual({ blood: 6, beast: 0, marks: "normal" });
  await card.getByRole("button", { name: "Gain a Beast traits point" }).click();
  await expect.poll(play).toEqual({ blood: 6, beast: 1, marks: "normal aggravated" });
  await card.getByRole("button", { name: "Add 1 more Beast trait of the same gain, or a correction: no damage" }).click();
  await expect.poll(play).toEqual({ blood: 6, beast: 2, marks: "normal aggravated" });
  await p.screenshot(shots("scene-flaws"));

  // The card's Undo takes the trait of no damage, then the other with its damage.
  await card.getByRole("button", { name: /^Undo/ }).click();
  await expect.poll(play).toEqual({ blood: 6, beast: 1, marks: "normal aggravated" });
  await card.getByRole("button", { name: /^Undo/ }).click();
  await expect.poll(play).toEqual({ blood: 6, beast: 0, marks: "normal" });

  // In Throws, Untrained Combatant's rule and Dull's limit each show in their own place.
  await p.goto(`/play/characters/${npc}?tab=pools`);
  await p.getByRole("button", { name: "Throw Unarmed attack" }).click();
  await expect(p.getByRole("list", { name: "Maneuver rules" })).toContainText("Untrained Combatant:");
  await p.getByRole("region", { name: "Challenge" }).getByLabel("Their pool").fill("40");
  const throws = p.getByRole("region", { name: "Throws" });
  await throws.getByRole("button", { name: "Throw", exact: true }).click();
  const mine = (await throws.getByRole("img", { name: /^(Rock|Paper|Scissors)$/ }).getAttribute("aria-label"))!;
  await throws.getByRole("button", { name: `They showed ${mine}` }).click();
  const retests = throws.getByRole("group", { name: "Retests" });
  await expect(retests.getByRole("list", { name: "From your flaws" })).toContainText("Dull:");
  await expect(retests.getByRole("button", { name: /^Spend 1 Willpower to retest/ })).toBeVisible();
  await expect(p.getByRole("list", { name: "Maneuver rules" })).toContainText("Untrained Combatant:");
  await p.screenshot(shots("throws-flaw-rules"));
});

test("Conspicuous Consumption: the evening starts with a Beast trait and says why, feeding brings another with Bestial Instinct's damage, and one Undo takes all of it back (#1620)", async ({ browser }) => {
  const { page: p } = await person(browser, "flesh-eater");
  const id = await builtVampire(p, "Ambrosine Vael", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Generation", 3], ["Herd", 2], ["Fame", 1]],
    disciplines: [["Potence", 2], ["Celerity", 1], ["Presence", 1]],
    flaws: [["Conspicuous Consumption", 3], ["Bestial Instinct", 2]],
  });
  const play = async () => {
    const { blood, beast, health } = (await (await p.request.get(`/api/characters/${id}/play`)).json()) as { blood: { value: number }; beast: { value: number }; health: { marks: string[] } };
    return { blood: blood.value, beast: beast.value, marks: health.marks.join(" ") };
  };
  const full = (await play()).blood;
  await watchFeeding(p);
  await p.clock.install();
  await p.goto(`/play/characters/${id}`);
  await p.getByLabel("Quick notes").uncheck();

  // The trait is there before the first tap, with its reason, and no damage for it.
  await expect(p.getByLabel("Beast traits: 1 of 5")).toBeVisible();
  const why = p.getByRole("list", { name: "From your flaws" }).filter({ hasText: "Conspicuous Consumption:" });
  await expect(why).toContainText("This evening's first is counted. (MET: VTM p. 261)");
  expect(await play()).toEqual({ blood: full, beast: 1, marks: "" });
  await why.scrollIntoViewIfNeeded();
  await p.screenshot(shots("play-flaw-beast"));

  // The evening begun and the page opened again, it's still the one.
  for (let i = 0; i < 3; i++) await p.getByRole("button", { name: "Spend Blood", exact: true }).last().click();
  await expect.poll(play).toEqual({ blood: full - 3, beast: 1, marks: "" });
  await p.reload();
  await expect(p.getByLabel("Beast traits: 1 of 5")).toBeVisible();

  // Fed: the Blood, another Beast trait, and Bestial Instinct's damage for gaining it.
  const feed = async () => {
    await p.getByRole("button", { name: "Feed", exact: true }).click();
    const sheet = p.getByRole("dialog", { name: "Feed" });
    await expect(sheet).toContainText("Conspicuous Consumption:");
    await sheet.getByRole("button", { name: "Start" }).click();
    await p.clock.fastForward("15:00");
  };
  await feed();
  const fed = p.getByRole("dialog", { name: "You fed" });
  await expect(fed).toContainText("+1 Beast trait from Conspicuous Consumption.");
  await expect.poll(play).toEqual({ blood: full - 1, beast: 2, marks: "aggravated" });
  await p.waitForTimeout(2000);
  await p.screenshot(shots("feed-flaw-beast"));

  // Undo takes back all three, and leaves the evening's own.
  await fed.getByRole("button", { name: "Undo" }).click();
  await expect.poll(play).toEqual({ blood: full - 3, beast: 1, marks: "" });

  // With no signal it's the same, and sent once when the signal is back.
  await p.context().setOffline(true);
  await feed();
  await expect(fed).toContainText("+1 Beast trait from Conspicuous Consumption.");
  await fed.getByRole("button", { name: "Done" }).click();
  await expect(p.getByLabel("Beast traits: 2 of 5")).toBeVisible();
  await p.context().setOffline(false);
  await expect.poll(play).toEqual({ blood: full - 1, beast: 2, marks: "aggravated" });
});

test("Notoriety for 60 days: fleeting status gives no bonus while held on the Status tab and in Throws, and does again once it ends (#1620)", async ({ browser }) => {
  const custodian = await person(browser, "infamous-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "infamous-lead");
  const headers = { "X-Horatio": "1" };
  const troupe = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Gallery of Ill Repute ${run}`, lead_handle: lead.handle } });
  expect(troupe.status(), await troupe.text()).toBe(201);
  const troupeId: string = (await troupe.json()).id;
  const p = lead.page;
  const send = async (method: "POST" | "PUT", url: string, data: object) => {
    const response = await p.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const { id: npc } = await send("POST", `/api/troupes/${troupeId}/npcs`, { name: "Thessaly Crane", wizard: false });
  for (const [category, name, rating] of [
    ["clan", "Toreador", null],
    ["sect", "Camarilla", null],
    ["attributes", "Physical", 4],
    ["skills", "Brawl", 2],
    ["flaws", "Conspicuous Consumption", 3],
  ] as const)
    await send("PUT", `/api/characters/${npc}/npc/ratings`, { category, name, rating, detail: "" });
  await send("POST", `/api/characters/${npc}/status`, { name: "Courageous", patron_text: "Prince Varga" });
  const inSixtyDays = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
  const { conditions } = await send("POST", `/api/characters/${npc}/conditions`, { name: "Notoriety", flaw: "Notoriety", ends: "date", ends_on: inSixtyDays });

  // The Status tab says the bonus is lost and why, still offers to spend it, and says so for one being added.
  await p.goto(`/play/characters/${npc}?tab=status`);
  const lost = "Held: no bonus, with Notoriety (MET: VTM p. 264). Spending it still works.";
  await expect(p.getByText(lost)).toBeVisible();
  await expect(p.getByRole("button", { name: "Spend Courageous" })).toBeVisible();
  await p.getByRole("button", { name: "Add status" }).click();
  const form = p.getByRole("form", { name: "Add status" });
  await form.getByLabel("Status").selectOption("Loyal");
  await expect(form.getByText(lost)).toBeVisible();
  await p.screenshot(shots("status-notoriety"));
  await form.getByRole("button", { name: "Cancel" }).click();

  // In Throws, Courageous is there to spend, not as a free maneuver.
  const throwBrawl = async () => {
    await p.getByRole("tab", { name: "Pools" }).click();
    await p.getByRole("button", { name: "Throw Unarmed attack" }).click();
  };
  const maneuvers = p.getByRole("region", { name: "Combat maneuvers" });
  const paying = maneuvers.getByLabel("Paid by", { exact: true }).getByRole("option");
  await throwBrawl();
  await expect(paying).toHaveText([/^Spend Courageous/, /^Spend 1 Willpower/]);
  await expect(maneuvers).toContainText("Courageous gives no free maneuver while held, with Notoriety (MET: VTM p. 264)");
  await p.screenshot(shots("throws-notoriety"));

  // Staff's card in a scene says why the NPC starts with a Beast trait.
  await openScene(p, troupeId, "The long gallery");
  await p.getByRole("combobox", { name: "Add to the scene" }).fill("Thessaly");
  await p.getByRole("option", { name: /Thessaly Crane/ }).click();
  const card = p.getByRole("article", { name: "Thessaly Crane" });
  await expect(card.getByLabel("Beast traits: 1 of 5")).toBeVisible();
  await expect(card.getByRole("list", { name: "From your flaws" })).toContainText("Conspicuous Consumption:");
  await p.screenshot(shots("scene-flaw-beast"));

  // Once the 60 days end, the bonus is back.
  await send("POST", `/api/characters/${npc}/conditions/${conditions[0].id}/end`, {});
  await p.goto(`/play/characters/${npc}?tab=status`);
  await expect(p.getByRole("button", { name: "Spend Courageous" })).toBeVisible();
  await expect(p.getByText(lost)).toHaveCount(0);
  await throwBrawl();
  await expect(paying).toHaveText([/^Free: Courageous, once a game/, /^Spend Courageous/, /^Spend 1 Willpower/]);
});

test("Shape of the Beast on the Play View: a Huge fight form adds Healthy levels and Brawl, flight form ends it, and the Scene shows it", async ({ browser }) => {
  const custodian = await person(browser, "beast-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "beast-lead");
  const troupeName = `Hollow Hill ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  // An NPC with Shape of the Beast: Physical 5, Brawl 3, Dodge 2, Protean 4, Celerity 2.
  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Ursa", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const npc = (await made.json()).id;
  for (const [category, name, rating] of [
    ["clan", "Gangrel", null],
    ["attributes", "Physical", 5],
    ["attributes", "Mental", 3],
    ["skills", "Brawl", 3],
    ["skills", "Dodge", 2],
    ["disciplines", "Protean", 4],
    ["disciplines", "Celerity", 2],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category, name, rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  }

  // On the sheet, under Protean: the fight form is a bear with the Huge template.
  await p.goto(`/characters/${npc}/sheet`);
  const choices = p.getByLabel("Shape of the Beast choices");
  await expect(choices).toContainText("flight form bat · fight form wolf · fight form template none");
  await choices.getByRole("button", { name: "choose" }).click();
  await choices.getByLabel("Fight form", { exact: true }).fill("bear");
  await choices.getByLabel("Fight form template").selectOption("Huge");
  await choices.getByRole("button", { name: "Save" }).click();
  await expect(choices).toContainText("fight form bear · fight form template Huge");

  // The Pools tab lists the forms and powers, all off.
  await p.goto(`/play/characters/${npc}?tab=pools`);
  await expect(p.getByRole("heading", { name: "Ursa" })).toBeVisible();
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  const fight = p.getByLabel("Shape of the Beast: fight form (bear, Huge) on");
  const flight = p.getByLabel("Shape of the Beast: flight form (bat) on");
  await expect(fight).not.toBeChecked();
  const unarmed = p.getByRole("listitem").filter({ hasText: /^Unarmed attack/ });
  await expect(unarmed.getByText("8", { exact: true })).toBeVisible();
  await expect(unarmed.getByText("Damage 1 (unarmed) · exceptional 2")).toBeVisible();

  // Into the fight form: Brawl +2 with the reason, aggravated, and Feral Claws alongside.
  await fight.check();
  await expect(unarmed.getByText("10", { exact: true })).toBeVisible();
  await expect(unarmed).toContainText("Physical 5 + Brawl 3 + Shape of the Beast 2");
  await expect(unarmed.getByText("Damage 1 (unarmed), aggravated by Shape of the Beast · exceptional 2")).toBeVisible();
  await p.getByLabel("Feral Claws on").check();
  await expect(fight).toBeChecked();
  await expect(p.getByRole("region", { name: "Switched on now" })).toContainText("In Shape of the Beast: fight form (bear, Huge)");
  await expect(p.getByRole("region", { name: "Switched on now" })).toContainText("On: Feral Claws");
  // Celerity goes with a form too.
  await p.getByLabel("Celerity on").check();
  const initiative = p.getByRole("listitem").filter({ hasText: /^Initiative/ });
  await expect(initiative).toContainText("Physical 5 + Alacrity 2");
  await p.screenshot(shots("play-forms"));

  // The health tracker has two more Healthy boxes, marked from the form; five damage reach into them.
  await p.getByRole("tab", { name: "Tracker" }).click();
  await p.getByLabel("Quick notes").uncheck();
  await expect(p.getByText("+2 Healthy from Shape of the Beast: fight form (bear, Huge)")).toBeVisible();
  await expect(p.getByLabel("unmarked, from the form")).toHaveCount(2);
  for (let i = 0; i < 5; i++) await p.getByRole("button", { name: "+ Normal" }).click();
  await expect(p.getByLabel("normal damage")).toHaveCount(5);
  await expect(p.getByLabel("normal damage, from the form")).toHaveCount(2);

  // Flight form ends the fight form: its levels go with the damage in them.
  await p.getByRole("tab", { name: "Pools" }).click();
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await flight.check();
  await expect(fight).not.toBeChecked();
  await expect(p.getByLabel("Feral Claws on")).toBeChecked();
  await expect(unarmed.getByText("6", { exact: true })).toBeVisible();
  await expect(unarmed).toContainText("Physical (flight form) 3 + Brawl 3");
  await p.getByRole("tab", { name: "Tracker" }).click();
  await expect(p.getByLabel("normal damage")).toHaveCount(3);
  await expect(
    p.getByText("Turned into Shape of the Beast: flight form (bat): out of Shape of the Beast: fight form (bear, Huge), 2 damage in its levels gone"),
  ).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");

  // Undo puts the fight form back, with its damage; the Scene view on another page shows it as a badge.
  await (await undoInHeader(p, /Turned into Shape of the Beast: flight form/)).click();
  await expect(p.getByLabel("normal damage")).toHaveCount(5);
  await expect(p.getByRole("status")).toHaveText("Saved");
  const scene = await p.context().newPage();
  await openScene(scene, troupeId, "Ursa's den");
  await scene.getByRole("combobox", { name: "Add to the scene" }).fill("Ursa");
  await scene.getByRole("option", { name: /Ursa/ }).click();
  await expect(scene.getByRole("article", { name: "Ursa" }).getByText("Shape of the Beast: fight form (bear, Huge)")).toBeVisible();
  await expect(scene.getByRole("article", { name: "Ursa" }).getByLabel("Health: 5 of 11 marked")).toBeVisible();
  await scene.close();

  // Reset for the next game turns every form and power off.
  await p.getByRole("button", { name: "Reset for next game…" }).click();
  await p.getByRole("button", { name: "Reset for next game", exact: true }).click();
  await expect(p.getByText("Game 2")).toBeVisible();
  await expect(p.getByRole("region", { name: "Switched on now" })).toHaveCount(0);
  await p.getByRole("tab", { name: "Pools" }).click();
  await p.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await expect(fight).not.toBeChecked();
  await expect(p.getByLabel("Celerity on")).not.toBeChecked();
});

test("Ravenous Conglomeration on the Play View: two forms at once, never two of one power, and a third ends the first (#597)", async ({ browser }) => {
  const custodian = await person(browser, "ravenous-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "ravenous-lead");
  const troupeName = `Gorge Hall ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  // An NPC with Vicissitude 5 (Horrid Form, Blood Form), Protean 4 (Shape of the Beast's two forms) and the luminary power.
  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Zelimir", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const npc = (await made.json()).id;
  for (const [category, name, rating] of [
    ["clan", "Tzimisce", null],
    ["attributes", "Physical", 5],
    ["attributes", "Mental", 3],
    ["skills", "Brawl", 3],
    ["disciplines", "Vicissitude", 5],
    ["disciplines", "Protean", 4],
    ["luminary_disciplines", "Vicissitude: Ravenous Conglomeration", 1],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category, name, rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  }

  await p.goto(`/play/characters/${npc}?tab=pools`);
  await expect(p.getByRole("heading", { name: "Zelimir" })).toBeVisible();
  // Its Use spends the 4 Blood that starts any number of forms at once.
  await expect(p.getByRole("button", { name: "Use Vicissitude: Ravenous Conglomeration, 4 Blood" })).toBeVisible();

  const switches = p.getByRole("button", { name: "Forms, powers and modifiers" });
  await switches.click();
  await expect(p.getByText(/^Forms: two at once with Ravenous Conglomeration \(Vol\. 2 p\. 249\)/)).toBeVisible();
  const horrid = p.getByLabel("Horrid Form on");
  const fight = p.getByLabel("Shape of the Beast: fight form (wolf) on");
  const flight = p.getByLabel("Shape of the Beast: flight form (bat) on");
  const bloodForm = p.getByLabel("Blood Form on");

  // Horrid Form and the wolf together: both forms' Brawl bonuses count.
  await horrid.check();
  await fight.check();
  await expect(horrid).toBeChecked();
  const banner = p.getByRole("region", { name: "Switched on now" });
  await expect(banner).toContainText("In Horrid Form");
  await expect(banner).toContainText("In Shape of the Beast: fight form (wolf)");
  const unarmed = p.getByRole("listitem").filter({ hasText: /^Unarmed attack/ });
  await expect(unarmed).toContainText("Horrid Form 3");
  await expect(unarmed).toContainText("Shape of the Beast 2");

  // The bat is Shape of the Beast too, so it takes the wolf's place; Horrid Form stays.
  await flight.check();
  await expect(fight).not.toBeChecked();
  await expect(horrid).toBeChecked();
  // A third form ends the one on longest: Horrid Form.
  await bloodForm.check();
  await expect(horrid).not.toBeChecked();
  await expect(flight).toBeChecked();
  await expect(p.getByRole("status")).toHaveText("Saved");

  // The server keeps the order: after a reload, Horrid Form ends the bat, on before Blood Form.
  await p.reload();
  await switches.click();
  await expect(bloodForm).toBeChecked();
  await horrid.check();
  await expect(flight).not.toBeChecked();
  await expect(bloodForm).toBeChecked();
  await p.getByRole("tab", { name: "Tracker" }).click();
  await expect(p.getByText("Turned into Horrid Form: out of Shape of the Beast: flight form (bat)")).toBeVisible();
  await expect(p.getByText("Turned into Blood Form: out of Horrid Form")).toBeVisible();
  await expect(p.getByText("Turned into Shape of the Beast: flight form (bat): out of Shape of the Beast: fight form (wolf)")).toBeVisible();
});

/**
 * Stand-ins for what feeding's finish uses, so a test can see it happen: the
 * sound (oscillators made), a vibration and a notification, granted.
 */
async function watchFeeding(page: Page) {
  await page.context().addInitScript(() => {
    const seen = { sounds: 0, buzzes: 0, notes: [] as string[] };
    (window as unknown as { seen: typeof seen }).seen = seen;
    const Audio = window.AudioContext;
    if (Audio) {
      const make = Audio.prototype.createOscillator;
      Audio.prototype.createOscillator = function () {
        seen.sounds++;
        return make.call(this);
      };
    }
    Object.defineProperty(navigator, "vibrate", { value: () => ((seen.buzzes++), true), configurable: true });
    class Note {
      static permission = "granted";
      static requestPermission = async () => "granted";
      constructor(title: string) {
        seen.notes.push(title);
      }
    }
    Object.defineProperty(window, "Notification", { value: Note, configurable: true, writable: true });
  });
}

const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: { sounds: number; buzzes: number; notes: string[] } }).seen);

test("Feed on the Play View: 15 minutes for 2 Blood, kept through a reload, cancelled, and capped at the most", async ({ browser }) => {
  const { page } = await person(browser, "feed-player");
  await watchFeeding(page);
  await page.clock.install();
  await page.getByLabel("Name").fill("Ottilie");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Concept" })).toBeVisible();
  const characterId = new URL(page.url()).pathname.split("/")[2]!;

  // No Herd: 10 Blood, 3 spent.
  await page.goto(`/play/characters/${characterId}`);
  await page.getByLabel("Quick notes").uncheck();
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Spend Blood", exact: true }).last().click();
  await expect(page.getByLabel("Blood: 7 of 10")).toBeVisible();

  // The sheet says what will happen; its Cancel changes nothing.
  await page.getByRole("button", { name: "Feed", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Feed" });
  await expect(sheet).toContainText("Feed — 15 minutes, +2 Blood.");
  await expect(sheet).toContainText("+2 Blood: Blood 7 → 9");
  await expect(sheet).toContainText("Tell a storyteller or narrator you're feeding first.");
  await expect(sheet).toContainText("core p. 294");
  await expect(sheet.getByRole("radio")).toHaveCount(0);
  await page.screenshot(shots("feed-sheet"));
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(sheet).toHaveCount(0);

  // Started, it counts down, and a reload keeps the time.
  await page.getByRole("button", { name: "Feed", exact: true }).click();
  await sheet.getByRole("button", { name: "Start" }).click();
  const timer = page.getByRole("dialog", { name: "Feeding" });
  await expect(timer.getByRole("timer")).toHaveText(/^(15:00|14:5\d)$/);
  await page.clock.fastForward("05:00");
  await expect(timer.getByRole("timer")).toHaveText(/^(10:00|09:5\d)$/);
  await page.reload();
  await expect(timer.getByRole("timer")).toHaveText(/^(10:00|09:5\d)$/);
  await page.screenshot(shots("feed-timer"));

  // Cancel stops it and changes nothing, even after a reload.
  await timer.getByRole("button", { name: "Cancel" }).click();
  await expect(timer).toHaveCount(0);
  await expect(page.getByLabel("Blood: 7 of 10")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Blood: 7 of 10")).toBeVisible();
  await expect(timer).toHaveCount(0);
  await expect(page.getByText("“Fed”")).toHaveCount(0);

  // The whole 15 minutes: blood rises, a sound and a buzz, and +2 Blood.
  await page.getByRole("button", { name: "Feed", exact: true }).click();
  await sheet.getByRole("button", { name: "Start" }).click();
  await page.clock.fastForward("15:00");
  const fed = page.getByRole("dialog", { name: "You fed" });
  await expect(fed).toContainText("You fed.+2 Blood (hunted): Blood 7 → 9.");
  await expect(fed.getByTestId("feed-fill")).toHaveAttribute("data-motion", "fill");
  expect((await seen(page)).sounds).toBeGreaterThan(0);
  expect((await seen(page)).buzzes).toBe(1);
  await page.waitForTimeout(2000);
  await page.screenshot(shots("feed-done"));
  await fed.getByRole("button", { name: "Done" }).click();
  await expect(fed).toHaveCount(0);
  await expect(page.getByLabel("Blood: 9 of 10")).toBeVisible();
  await expect(page.getByText("Blood 7 → 9")).toBeVisible();
  await expect(page.getByText("“Fed (hunted)”")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Saved");

  // Turned off on the timer, the sound stays off. Blood can't go above the most.
  await page.getByRole("button", { name: "Feed", exact: true }).click();
  await sheet.getByRole("button", { name: "Start" }).click();
  await timer.getByLabel("Sound").uncheck();
  await page.reload();
  await expect(timer.getByLabel("Sound")).not.toBeChecked();
  await page.clock.fastForward("15:00");
  await expect(fed).toContainText("+1 Blood (hunted), now full: Blood 9 → 10.");
  expect((await seen(page)).sounds).toBe(0); // a fresh page since the reload, and no sound made
  await fed.getByRole("button", { name: "Done" }).click();
  await expect(page.getByLabel("Blood: 10 of 10")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Saved");
});

/** Hide or show the page, as locking the phone or switching apps does. */
async function setShown(page: Page, shown: boolean) {
  await page.evaluate((shown) => {
    Object.defineProperty(document, "visibilityState", { value: shown ? "visible" : "hidden", configurable: true });
    Object.defineProperty(document, "hidden", { value: !shown, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, shown);
}

test("Feed with Herd: 5 minutes for Blood equal to Herd, waiting while the phone is locked, added once, with Undo", async ({ browser }) => {
  const custodian = await person(browser, "feed-custodian");
  makeCustodian(custodian.email);
  // Reduced motion: the finish fades in rather than filling the screen.
  const lead = await person(browser, "feed-lead", { reducedMotion: "reduce" });
  const troupeName = `Court of Thirst ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  // An NPC with Herd 3, played by the lead: staff start Feed for a character too.
  const p = lead.page;
  await watchFeeding(p);
  await p.clock.install();
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Benedek", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const npc = (await made.json()).id;
  const rated = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category: "backgrounds", name: "Herd", rating: 3, detail: "" } });
  expect(rated.status(), await rated.text()).toBe(200);

  await p.goto(`/play/characters/${npc}`);
  await p.getByLabel("Quick notes").uncheck();
  for (let i = 0; i < 4; i++) await p.getByRole("button", { name: "Spend Blood", exact: true }).last().click();
  await expect(p.getByLabel("Blood: 6 of 10")).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");

  await p.getByRole("button", { name: "Feed", exact: true }).click();
  const sheet = p.getByRole("dialog", { name: "Feed" });
  // Both feeds are offered, the Herd one chosen to start with, each saying what it gives.
  await expect(sheet.getByRole("radio")).toHaveCount(2);
  await expect(sheet.getByRole("radio", { name: /Feed from your Herd: 5 minutes, \+3 Blood \(Herd 3\)/ })).toBeChecked();
  await expect(sheet.getByRole("radio", { name: /Hunt: 15 minutes, \+2 Blood/ })).not.toBeChecked();
  await expect(sheet).toContainText("+3 Blood: Blood 6 → 9");
  await expect(sheet).toContainText("+2 Blood: Blood 6 → 8");
  await expect(sheet).toContainText("Your Herd is quicker and gives more");
  await expect(sheet).toContainText("core pp. 102–103");
  await sheet.getByRole("button", { name: "Start" }).click();
  const timer = p.getByRole("dialog", { name: "Feeding" });
  await expect(timer.getByRole("timer")).toHaveText(/^(05:00|04:5\d)$/);

  // The phone locked for two minutes: the time is still right when it is back.
  await setShown(p, false);
  await p.clock.fastForward("02:00");
  await setShown(p, true);
  await expect(timer.getByRole("timer")).toHaveText(/^(03:00|02:5\d)$/);

  // Locked when the time is up: a notification, and the Blood waits.
  await setShown(p, false);
  await p.clock.fastForward("03:00");
  await expect.poll(async () => (await seen(p)).notes).toEqual(["Feeding is done"]);
  await expect(timer.getByRole("timer")).toHaveText("00:00");
  const fed = p.getByRole("dialog", { name: "You fed" });
  await expect(fed).toHaveCount(0);
  const blood = async () => (await (await p.request.get(`/api/characters/${npc}/play`)).json()).blood.value;
  expect(await blood()).toBe(6);

  // Back to the page: the result, faded in, and the Blood added.
  await setShown(p, true);
  await expect(fed).toContainText("You fed.+3 Blood (Herd 3): Blood 6 → 9.");
  await expect(fed.getByTestId("feed-fill")).toHaveAttribute("data-motion", "fade");
  await p.screenshot(shots("feed-done-reduced-motion"));
  // Never twice: a reload shows the same result, and other devices see it once.
  await expect.poll(blood).toBe(9);
  await p.reload();
  await expect(fed).toContainText("+3 Blood (Herd 3): Blood 6 → 9.");
  await p.waitForTimeout(500);
  expect(await blood()).toBe(9);
  const log = (await (await p.request.get(`/api/characters/${npc}/play`)).json()).log as { note: string }[];
  expect(log.filter((e) => e.note === "Fed (Herd 3)")).toHaveLength(1);

  // Undo takes it back, as any tap.
  await fed.getByRole("button", { name: "Undo" }).click();
  await expect(fed).toHaveCount(0);
  await expect(p.getByLabel("Blood: 6 of 10")).toBeVisible();
  await expect(p.getByText("Undid: Blood 6 → 9")).toBeVisible();
  await expect.poll(blood).toBe(6);

  // With Herd 1 the hunt is chosen to start with, and taking it gives +2 after 15 minutes.
  const lowered = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category: "backgrounds", name: "Herd", rating: 1, detail: "" } });
  expect(lowered.status(), await lowered.text()).toBe(200);
  await p.reload();
  await p.getByRole("button", { name: "Feed", exact: true }).click();
  await expect(sheet.getByRole("radio", { name: /Hunt: 15 minutes, \+2 Blood/ })).toBeChecked();
  await expect(sheet.getByRole("radio", { name: /Feed from your Herd: 5 minutes, \+1 Blood \(Herd 1\)/ })).not.toBeChecked();
  await expect(sheet).toContainText("Your Herd is quicker, but hunting gives more Blood");
  await sheet.getByRole("button", { name: "Start" }).click();
  await expect(timer.getByRole("timer")).toHaveText(/^(15:00|14:5\d)$/);
  await expect(timer).toContainText("Hunting");
  await p.clock.fastForward("15:00");
  await expect(fed).toContainText("You fed.+2 Blood (hunted): Blood 6 → 8.");
  await expect.poll(blood).toBe(8);
  const hunted = (await (await p.request.get(`/api/characters/${npc}/play`)).json()).log as { note: string }[];
  expect(hunted.filter((e) => e.note === "Fed (hunted)")).toHaveLength(1);
});

test("Derangement traits on the Play View: a Malkavian's own, a temporary derangement added, warnings to the edge, kept through Reset, and removed", async ({ browser }) => {
  const custodian = await person(browser, "derange-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "derange-lead");
  const troupeName = `Court of Bedlam ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  // Two NPCs the lead runs, neither with the Derangement flaw: a Malkavian, whose
  // clan weakness is a derangement, and a Toreador.
  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const npc = async (name: string, clan: string, detail = "") => {
    const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name, wizard: false } });
    expect(made.status(), await made.text()).toBe(201);
    const id: string = (await made.json()).id;
    const rated = await p.request.put(`/api/characters/${id}/npc/ratings`, { headers, data: { category: "clan", name: clan, rating: null, detail } });
    expect(rated.status(), await rated.text()).toBe(200);
    return id;
  };
  // Ophelia's clan weakness is a derangement, named with her clan (#1218).
  const ophelia = await npc("Ophelia", "Malkavian", "Phobia: mirrors");
  const lucien = await npc("Lucien", "Toreador");

  // No Derangement flaw on the sheet: no tracker, only a way to add one.
  await p.goto(`/play/characters/${lucien}`);
  await expect(p.getByLabel("Blood: 10 of 10")).toBeVisible();
  await expect(p.getByRole("heading", { name: "Derangement traits" })).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Add a temporary derangement…" })).toBeVisible();

  // The Malkavian's own derangement shows the tracker from the start, as her clan
  // weakness's; another is added by hand, as a temporary one.
  await p.goto(`/play/characters/${ophelia}`);
  await p.getByLabel("Quick notes").uncheck();
  const traits = p.getByRole("region", { name: "Derangement traits" });
  await expect(traits.getByRole("listitem").filter({ hasText: "Phobia: mirrors" })).toContainText("Malkavian weakness");
  await traits.getByRole("button", { name: "+ Add a temporary derangement" }).click();
  const adding = p.getByRole("dialog", { name: "Temporary derangement" });
  await adding.getByLabel("Derangement").fill("Paranoia: the Prince");
  await adding.getByLabel("Where it came from (optional)").fill("Voice of Madness");
  await adding.getByRole("button", { name: "Add" }).click();
  await expect(p.getByText("Temporary derangement added: Paranoia: the Prince, from Voice of Madness")).toBeVisible();

  // A Malkavian always has 1, so it can't be removed.
  await expect(traits.getByLabel("Derangement traits: 1 of 3")).toBeVisible();
  await expect(traits).toContainText("Malkavians always have 1.");
  await expect(traits.getByRole("listitem").filter({ hasText: "Paranoia: the Prince" })).toContainText("Temporary, from Voice of Madness");
  await expect(traits.getByRole("button", { name: "Remove a Derangement trait", exact: true }).last()).toBeDisabled();
  await expect(traits.getByRole("button", { name: "Severe response" })).toBeDisabled();

  // Two triggers resisted: a warning at 2, and at 3 how a psychotic break plays out.
  const mark = traits.getByRole("button", { name: "Mark a Derangement trait", exact: true }).last();
  await mark.click();
  await expect(traits.getByRole("note", { name: "One trait from the edge" })).toContainText("MET: VtM core, p. 267");
  await mark.click();
  await expect(traits.getByLabel("Derangement traits: 3 of 3")).toBeVisible();
  const edge = traits.getByRole("note", { name: "On the edge of a psychotic break" });
  await expect(edge).toContainText("A severe response lasts five minutes.");
  await expect(edge).toContainText("to 1, as a Malkavian always keeps 1");
  // A warning only: the tap goes through, and nothing is blocked.
  await expect(p.getByText("Derangement traits 2 → 3")).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
  await p.screenshot(shots("play-derangements"));
  // Undo takes one back, as any tap.
  await (await undoInHeader(p, "Derangement traits 2 → 3")).click();
  await expect(p.getByText("Undid: Derangement traits 2 → 3")).toBeVisible();
  await expect(traits.getByLabel("Derangement traits: 2 of 3")).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");

  // Another device (the custodian's) sees the same.
  const other = custodian.page;
  await other.goto(`/play/characters/${ophelia}`);
  await expect(other.getByLabel("Derangement traits: 2 of 3")).toBeVisible();
  await expect(other.getByText("Paranoia: the Prince", { exact: true })).toBeVisible();

  // Reset for the next game puts Blood back but leaves Derangement traits and the derangement.
  await p.getByRole("button", { name: "Spend Blood", exact: true }).last().click();
  await expect(p.getByLabel("Blood: 9 of 10")).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
  await p.getByRole("button", { name: "Reset for next game…" }).click();
  await expect(p.getByText("Derangement traits stay at 2.")).toBeVisible();
  await p.getByRole("button", { name: "Reset for next game", exact: true }).click();
  await expect(p.getByText("Game 2")).toBeVisible();
  await expect(p.getByLabel("Blood: 10 of 10")).toBeVisible();
  await expect(traits.getByLabel("Derangement traits: 2 of 3")).toBeVisible();
  await p.reload();
  await expect(traits.getByLabel("Derangement traits: 2 of 3")).toBeVisible();
  await expect(traits.getByText("Paranoia: the Prince", { exact: true })).toBeVisible();

  // A severe response clears them, down to the Malkavian's 1.
  await traits.getByRole("button", { name: "Severe response" }).click();
  await expect(traits.getByLabel("Derangement traits: 1 of 3")).toBeVisible();
  await expect(p.getByText("Derangement traits 2 → 1")).toBeVisible();
  await expect(p.getByText("“Severe response”")).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
  await other.reload();
  await expect(other.getByLabel("Derangement traits: 1 of 3")).toBeVisible();

  // Removed by the player when it's over; her clan weakness's stays, and the tracker with it.
  await traits.getByRole("button", { name: "Remove Paranoia: the Prince" }).click();
  await expect(p.getByText("Temporary derangement removed: Paranoia: the Prince, from Voice of Madness")).toBeVisible();
  await expect(traits.getByText("Paranoia: the Prince", { exact: true })).toHaveCount(0);
  await expect(traits.getByText("Phobia: mirrors", { exact: true })).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
  await other.reload();
  await expect(other.getByRole("heading", { name: "Derangement traits" })).toBeVisible();
  await expect(other.getByText("Paranoia: the Prince", { exact: true })).toHaveCount(0);
});

test("Beast traits on the Play View warn what each one brings, and the Frenzy rules open on request with the player's numbers", async ({ browser }) => {
  const custodian = await person(browser, "frenzy-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "frenzy-lead");
  const troupeName = `Court of Fangs ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  // A Brujah NPC the lead runs at game.
  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Tobias", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const npc = (await made.json()).id;
  const rated = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category: "clan", name: "Brujah", rating: null, detail: "" } });
  expect(rated.status(), await rated.text()).toBe(200);
  const mental = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category: "attributes", name: "Mental", rating: 4, detail: "" } });
  expect(mental.status(), await mental.text()).toBe(200);

  await p.goto(`/play/characters/${npc}`);
  await expect(p.getByLabel("Beast traits: 0 of 5")).toBeVisible();
  await expect(p.getByRole("note")).toHaveCount(0);
  // With no Beast traits, the closed Frenzy panel shows no numbers.
  const frenzyPanel = p.locator("section").filter({ has: p.getByRole("button", { name: /^Frenzy/ }) });
  await expect(frenzyPanel.getByText(/^You: \d+ against \d+$/)).toHaveCount(0);
  const willpower = Number((await p.getByLabel(/^Willpower: \d+ of \d+$/).getAttribute("aria-label"))!.match(/^Willpower: (\d+)/)![1]);

  // Each Beast trait says what now makes a frenzy test, and how to play it.
  const gain = p.getByRole("button", { name: "Gain a Beast traits point" });
  await gain.click();
  const foothold = p.getByRole("note", { name: "The Beast has a foothold" });
  await expect(foothold).toContainText("You can frenzy now.");
  // A Brujah resists 2 harder, by the core book's weakness (p. 45; #1197).
  await expect(foothold).toContainText("against 13");
  // Once there is a Beast trait, the player's own numbers show even with the panel closed (issue #371).
  await expect(frenzyPanel.getByText(/^You: \d+ against \d+$/)).toHaveText(`You: ${4 + willpower} against 13`);
  await expect(frenzyPanel).toContainText(`Mental 4 + Willpower ${willpower}, against 10 + Beast traits 1 + Brujah weakness 2`);
  // They follow Willpower.
  await p.getByRole("button", { name: "Spend Willpower", exact: true }).first().click();
  await expect(frenzyPanel.getByText(/^You: \d+ against \d+$/)).toHaveText(`You: ${3 + willpower} against 13`);
  await p.getByRole("button", { name: "Restore Willpower", exact: true }).first().click();
  await expect(foothold).toContainText("MET: VtM core, pp. 301–302; Vol. II Issue 1 update, pp. 97–98");
  await gain.click();
  await expect(p.getByRole("note", { name: "The Beast is awake" })).toContainText("a single blow of 3 or more damage (rage)");
  await gain.click();
  await gain.click();
  await expect(p.getByLabel("Beast traits: 4 of 5")).toBeVisible();
  await expect(p.getByRole("note", { name: "One trait from losing Humanity" })).toContainText("One more Beast trait costs a dot of permanent Humanity.");
  // A warning only: the fifth goes through.
  await gain.click();
  await expect(p.getByLabel("Beast traits: 5 of 5")).toBeVisible();
  await expect(p.getByRole("note", { name: "A dot of Humanity is lost" })).toBeVisible();
  await expect(p.getByText("Beast traits 4 → 5")).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");

  // The Frenzy rules, closed until asked for.
  const frenzy = p.getByRole("button", { name: /^Frenzy/ });
  await expect(frenzy).toHaveAttribute("aria-expanded", "false");
  await expect(p.getByText("Riding the wave")).toHaveCount(0);
  await frenzy.click();
  await expect(frenzy).toHaveAttribute("aria-expanded", "true");
  await expect(p.getByRole("heading", { name: /Riding the wave/ })).toBeVisible();
  await expect(p.getByText("Fear ends once you've escaped and hidden quietly for 10 minutes.", { exact: false })).toBeVisible();
  // Resisting has them too, at five Beast traits.
  await expect(frenzyPanel.getByText(/^You: \d+ against \d+$/)).toHaveText(`You: ${4 + willpower} against 17`);
  await p.screenshot(shots("play-frenzy"));
  await frenzy.click();
  await expect(frenzy).toHaveAttribute("aria-expanded", "false");
  await expect(p.getByText("Riding the wave")).toHaveCount(0);
});

test("clan weaknesses on the Play View: a Toreador's Willpower to look away, and a Brujah by Volume 2's reading frenzies with no Beast traits (#1197)", async ({ browser }) => {
  const custodian = await person(browser, "weak-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "weak-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Salon of Thorns ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId: string = (await made.json()).id;
  const p = lead.page;
  const npc = async (name: string, clan: string) => {
    const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name, wizard: false } });
    expect(made.status(), await made.text()).toBe(201);
    const id: string = (await made.json()).id;
    for (const [category, trait, rating] of [["clan", clan, null], ["attributes", "Mental", 3], ["willpower_sources", "Willpower", 4]] as const) {
      const rated = await p.request.put(`/api/characters/${id}/npc/ratings`, { headers, data: { category, name: trait, rating, detail: "" } });
      expect(rated.status(), await rated.text()).toBe(200);
    }
    return id;
  };

  // A Toreador: the Pools tab gives the weakness with its page, and its button spends a Willpower.
  const toreador = await npc("Lucienne", "Toreador");
  await p.goto(`/play/characters/${toreador}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  const weakness = p.locator("section").filter({ has: p.getByRole("heading", { name: "Clan weakness", exact: true }) });
  await expect(weakness).toContainText("Toreador weakness");
  await expect(weakness).toContainText("Caught by beauty: something beautiful or new holds them for a scene, unless they spend 1 Willpower. (MET: VTM p. 61)");
  await weakness.getByRole("button", { name: "Toreador weakness: Resist beauty · 1 Willpower" }).click();
  await expect(p.getByText(/^Spent 1 Willpower on Toreador weakness/)).toBeVisible();
  const willpower = async () => ((await (await p.request.get(`/api/characters/${toreador}/play`)).json()) as { willpower: { value: number } }).willpower.value;
  await expect.poll(willpower).toBe(3);

  // The troupe plays Volume 2's reading of the Brujah weakness: 2 more Beast traits, so a
  // Brujah with none can frenzy, and the closed Frenzy panel shows the numbers.
  const set = await p.request.put(`/api/troupes/${troupeId}/clan-weaknesses`, { headers, data: { core: [] } });
  expect(set.status(), await set.text()).toBe(200);
  const brujah = await npc("Tyrell", "Brujah");
  await p.goto(`/play/characters/${brujah}`);
  await expect(p.getByLabel("Beast traits: 0 of 5")).toBeVisible();
  const frenzyPanel = p.locator("section").filter({ has: p.getByRole("button", { name: /^Frenzy/ }) });
  await expect(frenzyPanel.getByText(/^You: \d+ against \d+$/)).toHaveText("You: 7 against 12");
  await expect(frenzyPanel).toContainText("Mental 3 + Willpower 4, against 10 + Beast traits 0 + Brujah weakness 2");
  await expect(frenzyPanel).toContainText("Brujah weakness: 2 more Beast traits for frenzy only, so you test sooner as well as harder; never for losing Morality.");
});

test("clan weaknesses a flaw adds on the Play View: a Vizier's Dual Caste, and a Tzimisce's revenant family (#1218)", async ({ browser }) => {
  const custodian = await person(browser, "caste-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "caste-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Two Castes ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId: string = (await made.json()).id;
  const p = lead.page;
  const npc = async (name: string, clan: string, flaw: string, points: number, detail: string) => {
    const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name, wizard: false } });
    expect(made.status(), await made.text()).toBe(201);
    const id: string = (await made.json()).id;
    for (const [category, trait, rating, more] of [
      ["clan", clan, null, ""],
      ["attributes", "Mental", 3, ""],
      ["willpower_sources", "Willpower", 4, ""],
      ["flaws", flaw, points, detail],
    ] as const) {
      const rated = await p.request.put(`/api/characters/${id}/npc/ratings`, { headers, data: { category, name: trait, rating, detail: more } });
      expect(rated.status(), await rated.text()).toBe(200);
    }
    return id;
  };
  const weaknesses = p.locator("section").filter({ has: p.getByRole("heading", { name: "Clan weaknesses", exact: true }) });

  // A Vizier with Dual Caste carries the Warrior's weakness as well as her own (Vol. 2, p. 269).
  const vizier = await npc("Samira", "Assamite: Vizier", "Assamite: Dual Caste", 1, "");
  await p.goto(`/play/characters/${vizier}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(weaknesses).toContainText("Vizier weakness");
  await expect(weaknesses).toContainText("Banu Haqim weakness from Banu Haqim: Dual Caste");
  await expect(weaknesses).toContainText("Vampire blood is addictive");

  // A Tzimisce from the Bratovitch family counts a Beast trait more for frenzy (Vol. 2, p. 278).
  const bratovitch = await npc("Vasilica", "Tzimisce", "Tzimisce: Revenant Family Weakness", 2, "Bratovitch");
  await p.goto(`/play/characters/${bratovitch}`);
  const frenzyPanel = p.locator("section").filter({ has: p.getByRole("button", { name: /^Frenzy/ }) });
  await expect(frenzyPanel).toContainText("Mental 3 + Willpower 4, against 10 + Beast traits 0 + Bratovitch weakness 1");
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(weaknesses).toContainText("Bratovitch weakness from Tzimisce: Revenant Family Weakness");

  // An Obertus's is a reminder on the card.
  const obertus = await npc("Teodor", "Tzimisce", "Tzimisce: Revenant Family Weakness", 2, "Obertus");
  await p.goto(`/play/characters/${obertus}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(weaknesses).toContainText("Obertus weakness from Tzimisce: Revenant Family Weakness");
  await expect(weaknesses).toContainText("Impatient while kept from your search: spend 1 Willpower to wait");
});

test("a Setite in bright light, and a Sabbat vampire's night with no clan weakness after the Atra Sacramentum (#1218)", async ({ browser }) => {
  const custodian = await person(browser, "serpent-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "serpent-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Temple of the Serpent ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId: string = (await made.json()).id;
  const p = lead.page;
  // A Serpent of the Light: a Follower of Set in the Sabbat.
  const npc = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Hetepheres", wizard: false } });
  expect(npc.status(), await npc.text()).toBe(201);
  const id: string = (await npc.json()).id;
  for (const [category, trait, rating] of [
    ["clan", "Followers of Set", null],
    ["sect", "Sabbat", null],
    ["attributes", "Physical", 3],
    ["attributes", "Mental", 3],
    ["skills", "Brawl", 2],
    ["willpower_sources", "Willpower", 4],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${id}/npc/ratings`, { headers, data: { category, name: trait, rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  }
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  const unarmed = p.getByRole("listitem").filter({ hasText: /^Unarmed attack/ });
  const dodge = p.getByRole("listitem").filter({ hasText: /^Dodge/ });
  await expect(unarmed.getByText("5", { exact: true })).toBeVisible();
  const weakness = p.locator("section").filter({ has: p.getByRole("heading", { name: "Clan weakness", exact: true }) });
  await expect(weakness).toContainText("Sunlight does 1 more damage to you.");

  // In bright light, -2 to every pool but the defences (core p. 48): not Dodge.
  const switches = p.getByRole("button", { name: "Forms, powers and modifiers" });
  await switches.click();
  await p.getByLabel("Followers of Set weakness: in bright light on").check();
  await expect(unarmed.getByText("3", { exact: true })).toBeVisible();
  await expect(unarmed).toContainText("Followers of Set weakness");
  await expect(dodge).not.toContainText("Followers of Set weakness");
  await p.keyboard.press("Escape");

  // The Atra Sacramentum lifts it until sunset (core pp. 438-439): the pools are back,
  // and the weakness's switch is gone from the drawer meanwhile.
  await expect(weakness).toContainText("Took part in the Atra Sacramentum? No clan weakness until sunset (pp. 438-439).");
  await weakness.getByRole("button", { name: "Atra Sacramentum" }).click();
  await expect(weakness).toContainText("No clan weakness until sunset (Atra Sacramentum, pp. 438-439)");
  await expect(weakness).toContainText("It cost you 2 aggravated damage that nothing prevents: mark it on your Health tracker.");
  await expect(weakness).not.toContainText("Sunlight");
  await expect(unarmed.getByText("5", { exact: true })).toBeVisible();
  await expect(unarmed).not.toContainText("Followers of Set weakness");
  await expect(p.getByRole("region", { name: "Switched on now" })).toContainText("Atra Sacramentum");
  await switches.click();
  await expect(p.getByLabel("Atra Sacramentum on")).toBeChecked();
  await expect(p.getByLabel("Followers of Set weakness: in bright light on")).toHaveCount(0);
  await p.keyboard.press("Escape");
  // Nothing marked on the Health tracker: that's left to the player.
  const health = async () => ((await (await p.request.get(`/api/characters/${id}/play`)).json()) as { health: { marks: string[] } }).health.marks;
  expect(await health()).toEqual([]);

  // Healed, it ends, and the bright light counts again.
  await weakness.getByRole("button", { name: "End it" }).click();
  await expect(unarmed.getByText("3", { exact: true })).toBeVisible();
  await expect(weakness).toContainText("Sunlight does 1 more damage to you.");
});

test("a Malkavian names her derangement with the clan: the wizard asks, her sheet and the Play View say it, and staff check her Derangement flaw (#1218)", async ({ browser }) => {
  const custodian = await person(browser, "glass-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "glass-lead");
  const player = await person(browser, "glass-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Court of the Looking Glass ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);

  // Built through the API to its last step, with the Derangement flaw too, and her
  // clan's derangement not yet named.
  const p = player.page;
  const id = await creatingVampire(
    p,
    "Ilinca Moraru",
    "Malkavian",
    [],
    { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Fame", 3], ["Resources", 2], ["Generation", 1]], disciplines: [["Auspex", 2], ["Dementation", 1], ["Obfuscate", 1]] },
    "",
  );
  await send(p, "PUT", `/api/characters/${id}/creation/categories/flaws`, { picks: [{ name: "Derangement", detail: "Phobia: mirrors" }] });

  // Review holds her to naming it, and Concept asks for it under the clan.
  await p.goto(`/characters/${id}/create/review`);
  const settle = p.getByRole("region", { name: "Still to settle" });
  await expect(settle).toContainText("Name your derangement: the Malkavian weakness gives you one for good.");
  await p.goto(`/characters/${id}/create/concept`);
  const named = p.getByLabel("Your derangement");
  await expect(p.getByText("Malkavian weakness (p. 57): Any kind, with what sets it off")).toBeVisible();
  await named.fill("Phobia: mirrors");
  // The button is off while the save is on its way too, so its answer is what to wait for (#1701).
  const answered = p.waitForResponse((r) => r.url().endsWith(`/api/characters/${id}/weakness-detail`) && r.ok());
  await p.getByRole("button", { name: "Save derangement" }).click();
  await answered;
  await p.goto(`/characters/${id}/create/review`);
  await expect(p.getByRole("button", { name: "Finish creation" })).toBeVisible();
  await expect(p.getByText("Name your derangement")).toHaveCount(0);
  await send(p, "POST", `/api/characters/${id}/creation/complete`);
  const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);

  // Her sheet says it, for good: nothing to name.
  await p.goto(`/characters/${id}`);
  const card = p.locator("section").filter({ has: p.getByRole("heading", { name: "Clan weakness", exact: true }) });
  await expect(card).toContainText("Derangement (Malkavian weakness, p. 57)");
  await expect(card).toContainText("Phobia: mirrors");
  await expect(card.getByRole("button", { name: "Name it" })).toHaveCount(0);

  // The Play View lists it with her derangements, and the Clan weakness card names it.
  await p.goto(`/play/characters/${id}`);
  const traits = p.getByRole("region", { name: "Derangement traits" });
  await expect(traits.getByRole("listitem").filter({ hasText: "Malkavian weakness" })).toContainText("Phobia: mirrors");
  await expect(traits.getByRole("listitem").filter({ hasText: "On the sheet" })).toContainText("Phobia: mirrors");
  await p.getByRole("tab", { name: "Pools" }).click();
  const weakness = p.locator("section").filter({ has: p.getByRole("heading", { name: "Clan weakness", exact: true }) });
  await expect(weakness).toContainText("Your derangement: Phobia: mirrors");

  // Her Derangement flaw is named as her clan's: staff are asked to check it, on Approvals.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/approvals`);
  const check = l.locator("section").filter({ has: l.getByRole("heading", { name: "Derangement flaws to check" }) });
  await expect(check.getByRole("listitem").filter({ hasText: "Ilinca Moraru" })).toContainText("Derangement flaw: Phobia: mirrors. Named for the Malkavian weakness: Phobia: mirrors.");
});

test("a flaw held without whom it is about: the sheet asks for it, then the sheet and the Play View name it (#1412)", async ({ browser }) => {
  const player = await person(browser, "grudge-player");
  const p = player.page;
  const id = await builtVampire(p, "Henrike Haldane", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Resources", 3], ["Allies", 2], ["Generation", 1]],
    disciplines: [["Potence", 2], ["Celerity", 1], ["Presence", 1]],
  });
  // Intolerance taken before it asked whom, as an older sheet has it: kept, not refused.
  const response = await p.request.fetch(`/api/characters/${id}/traits`, {
    method: "PUT",
    headers: { "X-Horatio": "1" },
    data: { category: "flaws", name: "Intolerance", detail: "", rating: 1 },
  });
  expect(response.status(), await response.text()).toBeLessThan(300);

  // The Play View says the −2 without whom it is for.
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(p.getByText(/forced to work with someone you're intolerant of/i).first()).toBeVisible();

  // The sheet asks for whom, and the player names it.
  await p.goto(`/characters/${id}`);
  const flaw = p.locator('[data-trait="Intolerance"]');
  await expect(flaw.getByText("Intolerance needs its detail. Intolerant of whom?")).toBeVisible();
  await flaw.getByLabel("Intolerance detail").fill("Tremere");
  await flaw.getByRole("button", { name: "Set" }).click();
  await expect(flaw.getByText("Intolerance needs its detail")).toHaveCount(0);
  await expect(flaw).toContainText("Intolerance: Tremere");

  // The Play View names them.
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Pools" }).click();
  await expect(p.getByText(/forced to work with Tremere/i).first()).toBeVisible();
  await expect(p.getByText(/someone you're intolerant of/i)).toHaveCount(0);
});

test("a Play View stays with its waiting tap through a fault of the server's, and goes once the character is refused, saying the tap is lost (#1717)", async ({ browser }) => {
  const { page: p } = await person(browser, "play-refused");
  await p.getByLabel("Name").fill("Candlewick");
  await p.getByRole("button", { name: "Create" }).click();
  await expect(p.getByRole("heading", { name: "Concept" })).toBeVisible();
  const id = new URL(p.url()).pathname.split("/")[2]!;
  await p.goto(`/play/characters/${id}?tab=tracker`);
  const name = p.getByRole("heading", { name: "Candlewick" });
  await expect(name).toBeVisible();

  // The server is having trouble: what is on the screen stays, and a tap waits.
  let status = 500;
  let asked = 0;
  const refuse = (detail: string) => ({ status, contentType: "application/json", body: JSON.stringify({ detail }) });
  await p.route(`**/api/characters/${id}/play`, (route) => {
    asked += 1;
    return route.fulfill(refuse(status === 500 ? "The server is having a moment." : "This character isn't yours."));
  });
  await p.route(`**/api/characters/${id}/play/taps`, (route) => route.fulfill(refuse(status === 500 ? "The server is having a moment." : "This character isn't yours.")));
  await p.getByRole("button", { name: "Spend Blood", exact: true }).click();
  const header = p.getByRole("status").filter({ hasText: /Saving|Saved|Offline/ });
  await expect(header).toContainText("1 tap waiting");
  // Asked again, as on coming back to it.
  await p.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => asked, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(name).toBeVisible();
  await expect(header).toContainText("1 tap waiting");

  // No longer theirs: it goes, and the header says what became of the tap.
  status = 403;
  await p.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(name).toHaveCount(0, { timeout: 40_000 });
  await expect(p.getByText("This character isn't yours.", { exact: true })).toBeVisible();
  await expect(p.getByText("Some taps could not be saved: This character isn't yours.")).toBeVisible({ timeout: 20_000 });
  await p.screenshot(shots("play-refused"));
});
