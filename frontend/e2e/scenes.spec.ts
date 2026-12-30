import { expect, test, type Page } from "@playwright/test";
import { ATTRIBUTES_AND_FOCUSES, backstoryOptional, builtVampire, closeContextsAfterEach, isPhone, makeCustodian, openNewTroupe, openScene, PASSWORD, person, run, shots, topBar, troupeTab } from "./support";

/** Scenes: storytellers pinning NPCs and tapping for them. */

closeContextsAfterEach();

test("a storyteller pins three NPCs in a Scene view, taps for two, and each full Play View agrees", async ({ browser }) => {
  const custodian = await person(browser, "scene-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "scene-lead");
  const troupeName = `Court of Masks ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  // Three NPCs, made straight through the API.
  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const npcs: Record<string, string> = {};
  // Initiative is the higher of Physical and Mental: Alder 3, Brant 7, Cassia 5.
  for (const [name, attribute, rating] of [
    ["Alder", "Physical", 3],
    ["Brant", "Physical", 7],
    ["Cassia", "Mental", 5],
  ] as const) {
    const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name, wizard: false } });
    expect(made.status(), await made.text()).toBe(201);
    npcs[name] = (await made.json()).id;
    const rated = await p.request.put(`/api/characters/${npcs[name]}/npc/ratings`, { headers, data: { category: "attributes", name: attribute, rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  }
  const state = async (name: string) => (await p.request.get(`/api/characters/${npcs[name]}/play`)).json();

  // From the At game tab, through the troupe's scenes, to a new empty one.
  await troupeTab(p, "At game");
  // Health is counted as the Scene cards count it: the levels marked.
  await expect(p.getByText(/^Health 0\/\d+ marked$/)).toHaveCount(3);
  await p.getByRole("link", { name: "Open the scenes" }).click();
  await expect(p.getByRole("heading", { name: "Scenes", exact: true })).toBeVisible();
  await p.getByLabel("Name of a new scene").fill("Masked ball");
  await p.getByRole("button", { name: "New scene" }).click();
  await expect(p.getByRole("heading", { name: "Masked ball", exact: true })).toBeVisible();
  await expect(p.getByText("Nobody is in the scene yet.")).toBeVisible();
  const sceneUrl = new URL(p.url()).pathname;
  const pinned = async () => (await (await p.request.get(`/api/troupes/${troupeId}/scenes/${sceneUrl.split("/").pop()}`)).json()).characters.length;

  // Pinned by searching: typing narrows the list, and a pinned one is not offered again.
  const search = p.getByRole("combobox", { name: "Add to the scene" });
  await search.fill("al");
  await expect(p.getByRole("option")).toHaveCount(1);
  await p.getByRole("option", { name: /Alder/ }).click();
  await search.fill("bra");
  await p.getByRole("option", { name: /Brant/ }).click();
  await search.click();
  await expect(p.getByRole("option", { name: /Alder/ })).toHaveCount(0);
  await p.getByRole("option", { name: /Cassia/ }).click();
  const card = (name: string) => p.getByRole("article", { name });
  await expect(p.getByRole("article")).toHaveCount(3);
  await expect(card("Cassia").getByLabel("Blood: 10 of 10")).toBeVisible();

  // The scene is kept on the server.
  await expect.poll(pinned).toBe(3);
  await p.reload();
  await expect(p.getByRole("article")).toHaveCount(3);
  await expect(card("Brant")).toBeVisible();

  // Each card's glance has its initiative, and the scene sorts by it, kept on this device (issue #371).
  await expect(card("Brant").getByText("Initiative 7", { exact: true })).toBeVisible();
  await expect(card("Alder").getByText("Initiative 3", { exact: true })).toBeVisible();
  const order = () => p.getByRole("article").evaluateAll((cards) => cards.map((c) => c.getAttribute("aria-label")));
  await expect.poll(order).toEqual(["Alder", "Brant", "Cassia"]);
  const sort = p.getByRole("button", { name: "Sort by initiative" });
  await sort.click();
  await expect(sort).toHaveAttribute("aria-pressed", "true");
  await expect.poll(order).toEqual(["Brant", "Cassia", "Alder"]);
  await p.reload();
  await expect(card("Cassia").getByText("Initiative 5", { exact: true })).toBeVisible();
  await expect.poll(order).toEqual(["Brant", "Cassia", "Alder"]);
  await sort.click();
  await expect(sort).toHaveAttribute("aria-pressed", "false");
  await expect.poll(order).toEqual(["Alder", "Brant", "Cassia"]);

  // Taps for two of them: Blood and Health.
  const alder = card("Alder");
  await alder.getByRole("button", { name: "Spend Blood", exact: true }).click();
  await alder.getByRole("button", { name: "Spend Blood", exact: true }).click();
  await alder.getByRole("button", { name: "+ Normal" }).click();
  await expect(alder.getByLabel("Blood: 8 of 10")).toBeVisible();
  await expect(alder.getByLabel(/^Health: 1 of \d+ marked$/)).toBeVisible();
  const brant = card("Brant");
  await brant.getByRole("button", { name: "Spend Blood", exact: true }).click();
  await brant.getByRole("button", { name: "+ Aggravated" }).click();
  await expect(brant.getByLabel("Blood: 9 of 10")).toBeVisible();
  await expect(alder.getByRole("status")).toHaveText("Saved");
  await expect(brant.getByRole("status")).toHaveText("Saved");
  await expect(card("Cassia").getByLabel("Blood: 10 of 10")).toBeVisible();
  await p.screenshot(shots("scene"));

  // The server has the taps, and the full Play View of each shows the same.
  await expect.poll(async () => (await state("Alder")).blood.value).toBe(8);
  expect((await state("Alder")).health.marks).toEqual(["normal"]);
  expect((await state("Brant")).health.marks).toEqual(["aggravated"]);
  expect((await state("Cassia")).log).toHaveLength(0);
  await alder.getByRole("link", { name: "Open the full Play View of Alder" }).click();
  await expect(p.getByLabel("Blood: 8 of 10")).toBeVisible();
  await expect(p.getByLabel("normal damage")).toHaveCount(1);
  await expect(p.getByText("Blood 10 → 9")).toBeVisible();
  // Opened from the scene, the way back is to the scene, whichever tab is looked up.
  await expect(p.getByRole("link", { name: "← Alder" })).toHaveCount(0);
  await p.getByRole("tab", { name: "Sheet" }).click();
  await p.getByRole("link", { name: "← Back to the scene" }).click();
  await expect(p.getByRole("heading", { name: "Masked ball", exact: true })).toBeVisible();
  await expect(p.getByRole("article")).toHaveCount(3);
  await p.goto(`/play/characters/${npcs.Brant}`);
  await expect(p.getByRole("link", { name: "← Brant" })).toBeVisible();
  await expect(p.getByLabel("Blood: 9 of 10")).toBeVisible();
  await expect(p.getByLabel("aggravated damage")).toHaveCount(1);
  await expect(p.getByLabel("normal damage")).toHaveCount(0);
  // A tap on the full Play View is on the card, and Undo on the card takes back the newest tap.
  const before = (await state("Cassia")).willpower;
  await p.goto(`/play/characters/${npcs.Cassia}`);
  await p.getByLabel("Quick notes").uncheck();
  await p.getByRole("button", { name: "Spend Willpower", exact: true }).last().click();
  await expect(p.getByRole("status")).toHaveText("Saved");
  await p.goto(sceneUrl);
  const cassia = card("Cassia");
  await expect(cassia.getByLabel(`Willpower: ${before.value - 1} of ${before.most}`)).toBeVisible();
  await cassia.getByRole("button", { name: /^Undo Willpower/ }).click();
  await expect(cassia.getByLabel(`Willpower: ${before.value} of ${before.most}`)).toBeVisible();
  await expect(cassia.getByRole("status")).toHaveText("Saved");
  await expect.poll(async () => (await state("Cassia")).willpower.value).toBe(before.value);
  await cassia.getByRole("button", { name: /^Log/ }).click();
  await expect(cassia.getByText(/^Undid: Willpower/)).toBeVisible();

  // Reset on a card puts that character back, and only that one.
  await brant.getByRole("button", { name: /^Reset/ }).click();
  await brant.getByRole("button", { name: "Reset for next game…" }).click();
  await brant.getByRole("button", { name: "Reset for next game", exact: true }).click();
  await expect(brant.getByLabel("Blood: 10 of 10")).toBeVisible();
  await expect(brant.getByLabel(/^Health: 0 of \d+ marked$/)).toBeVisible();
  await expect(alder.getByLabel("Blood: 8 of 10")).toBeVisible();

  // Removing one takes it off the scene, not out of the troupe.
  await cassia.getByRole("button", { name: "Remove Cassia from the scene" }).click();
  await expect(p.getByRole("article")).toHaveCount(2);
  await expect.poll(pinned).toBe(2);
  await p.reload();
  await expect(p.getByRole("article")).toHaveCount(2);
  await expect(card("Cassia")).toHaveCount(0);
  await search.click();
  await expect(p.getByRole("option", { name: /Cassia/ })).toBeVisible();
  await expect.poll(async () => (await state("Alder")).blood.value).toBe(8);
});

test("staff run a fight in a scene: a surprise action, Acted and Holds, attacks past the book's limit, a Celerity round only the fast act in, and the +5 for holding (#1369)", async ({ browser }) => {
  const custodian = await person(browser, "fight-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "fight-lead");
  const troupeName = `Court of Fists ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  // Rook: initiative 6, and Rapidity, so a Celerity round. Wren: initiative 4.
  const npcs: Record<string, string> = {};
  for (const [name, physical, celerity] of [
    ["Rook", 6, 3],
    ["Wren", 4, 0],
  ] as const) {
    const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name, wizard: false } });
    expect(made.status(), await made.text()).toBe(201);
    npcs[name] = (await made.json()).id;
    const rate = async (category: string, trait: string, rating: number) => {
      const rated = await p.request.put(`/api/characters/${npcs[name]}/npc/ratings`, { headers, data: { category, name: trait, rating, detail: "" } });
      expect(rated.status(), await rated.text()).toBe(200);
    };
    await rate("attributes", "Physical", physical);
    if (celerity) await rate("disciplines", "Celerity", celerity);
  }
  const sceneId = await openScene(p, troupeId, "Brawl at the docks");
  for (const name of ["Wren", "Rook"]) {
    const pinned = await p.request.put(`/api/troupes/${troupeId}/scenes/${sceneId}/characters/${npcs[name]}`, { headers });
    expect(pinned.status(), await pinned.text()).toBe(200);
  }
  await p.reload();
  const card = (name: string) => p.getByRole("article", { name });
  const inFight = (name: string) => card(name).getByRole("region", { name: `${name} in the fight` });
  const order = () => p.getByRole("article").evaluateAll((cards) => cards.map((c) => c.getAttribute("aria-label")));
  await expect(card("Rook").getByText("Initiative 6", { exact: true })).toBeVisible();
  await expect.poll(order).toEqual(["Wren", "Rook"]);

  // Rook starts it, with a surprise action; the cards go in initiative order.
  await p.getByRole("button", { name: "Start a fight" }).click();
  await p.getByLabel("Who started it?").selectOption({ label: "Rook" });
  await p.getByRole("button", { name: "Start", exact: true }).click();
  const fight = p.getByRole("region", { name: "Fight", exact: true });
  await expect(fight.getByRole("heading", { name: "Turn 1 · Everyman round" })).toBeVisible();
  await expect.poll(order).toEqual(["Rook", "Wren"]);
  await expect(inFight("Rook").getByText("Surprise action")).toBeVisible();
  await expect(inFight("Rook").getByText("Up next")).toBeVisible();
  await expect(inFight("Rook").getByText("Acts in 1 Celerity round, from the sheet")).toBeVisible();
  await expect(inFight("Wren").getByText("Acts in no Celerity rounds, from the sheet")).toBeVisible();

  // Rook acts; Wren holds both actions, and is attacked three times, one past the limit.
  await inFight("Rook").getByRole("button", { name: "Acted" }).click();
  await expect(inFight("Rook").getByRole("button", { name: "✓ Acted" })).toHaveAttribute("aria-pressed", "true");
  await expect(inFight("Wren").getByText("Up next")).toBeVisible();
  await inFight("Wren").getByRole("button", { name: "Holds" }).click();
  await expect(inFight("Wren").getByText(/Holding both actions: \+5 initiative/)).toBeVisible();
  const attack = inFight("Wren").getByRole("button", { name: "A Physical attack at Wren" });
  for (let i = 0; i < 3; i++) await attack.click();
  await expect(inFight("Wren").getByLabel("Physical attacks: 3 of 2")).toBeVisible();
  await expect(inFight("Wren").getByRole("alert")).toContainText("Over the book's limit");
  await inFight("Wren").getByRole("button", { name: "One fewer Physical attack at Wren" }).click();
  await expect(inFight("Wren").getByLabel("Physical attacks: 2 of 2")).toBeVisible();
  await expect(inFight("Wren").getByRole("alert")).toHaveCount(0);
  // The other storytellers see it: it is kept on the server.
  await p.reload();
  await expect(inFight("Wren").getByRole("button", { name: "✓ Holds" })).toBeVisible();
  await expect(inFight("Wren").getByLabel("Physical attacks: 2 of 2")).toBeVisible();

  // The first Celerity round: only Rook acts, the ticks and counters start again, and Wren keeps the +5.
  await fight.getByRole("button", { name: "Next round" }).click();
  await expect(fight.getByRole("heading", { name: "Turn 1 · First Celerity round" })).toBeVisible();
  await expect(inFight("Rook").getByRole("button", { name: "Acted", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(inFight("Rook").getByText("Surprise action")).toHaveCount(0);
  await expect(inFight("Wren").getByText("Sits out this round. +5 initiative kept for the next round they act in.")).toBeVisible();
  await expect(inFight("Wren").getByLabel("Physical attacks: 0 of 2")).toBeVisible();
  await expect(fight.getByRole("button", { name: "Next round" })).toHaveCount(0);

  // The next turn: Wren's 4 + 5 goes before Rook's 6.
  await fight.getByRole("button", { name: "Next turn" }).click();
  await expect(fight.getByRole("heading", { name: "Turn 2 · Everyman round" })).toBeVisible();
  await expect(inFight("Wren").getByText("+5 initiative this round, from holding")).toBeVisible();
  await expect.poll(order).toEqual(["Wren", "Rook"]);

  // Staff give Wren a Celerity round the sheet doesn't know of, such as from a power.
  await inFight("Wren").getByLabel("Celerity rounds for Wren").selectOption("1");
  await expect(inFight("Wren").getByText("Acts in 1 Celerity round, set by staff")).toBeVisible();
  await p.screenshot(shots("scene-fight"));

  // End fight clears it.
  await fight.getByRole("button", { name: "End fight" }).click();
  await fight.getByRole("button", { name: "End it" }).click();
  await expect(p.getByRole("button", { name: "Start a fight" })).toBeVisible();
  await expect(card("Wren").getByRole("region", { name: "Wren in the fight" })).toHaveCount(0);
  const kept = await (await p.request.get(`/api/troupes/${troupeId}/scenes/${sceneId}`)).json();
  expect(kept.fight).toBeNull();
});

test("taps on a scene's cards outlast a reload made before they are saved: the fight's and the trackers', each counted once (#1597)", async ({ browser }) => {
  const custodian = await person(browser, "unsaved-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "unsaved-lead");
  const troupeName = `Court of Haste ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Merle", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const merle = (await made.json()).id;
  const sceneId = await openScene(p, troupeId, "Ambush in the alley");
  const sceneApi = `/api/troupes/${troupeId}/scenes/${sceneId}`;
  expect((await p.request.put(`${sceneApi}/characters/${merle}`, { headers })).status()).toBe(200);
  expect((await p.request.post(`${sceneApi}/fight`, { headers, data: {} })).status()).toBe(201);
  await p.reload();

  const card = p.getByRole("article", { name: "Merle" });
  const inFight = card.getByRole("region", { name: "Merle in the fight" });
  const attack = inFight.getByRole("button", { name: "A Physical attack at Merle" });
  const attacked = async () => (await (await p.request.get(sceneApi)).json()).fight.cards[0].physical;
  const blood = async () => (await (await p.request.get(`/api/characters/${merle}/play`)).json()).blood.value;
  await expect(inFight.getByLabel("Physical attacks: 0 of 2")).toBeVisible();

  // The server gets the first tap of each kind, but its answer never comes: the rest wait behind it.
  let answers = false;
  for (const url of [`**${sceneApi}/fight/cards/*`, `**/api/characters/${merle}/play/taps`])
    await p.route(url, async (route) => void (await (answers ? route.continue() : route.fetch())));
  for (let i = 0; i < 3; i++) await attack.click();
  await inFight.getByRole("button", { name: "One fewer Physical attack at Merle" }).click();
  await inFight.getByRole("button", { name: "Holds" }).click();
  await card.getByRole("button", { name: "Spend Blood", exact: true }).click();
  await expect(inFight.getByLabel("Physical attacks: 2 of 2")).toBeVisible();
  await expect(card.getByLabel("Blood: 9 of 10")).toBeVisible();
  await expect(card.getByRole("status")).toContainText("Saving, 6 taps waiting");
  await expect.poll(attacked).toBe(1);
  await expect.poll(blood).toBe(9);

  // Reloaded there, the card still shows every tap, and the server gets those it hasn't had.
  answers = true;
  await p.reload();
  await expect(inFight.getByLabel("Physical attacks: 2 of 2")).toBeVisible();
  await expect(inFight.getByRole("button", { name: "✓ Holds" })).toBeVisible();
  await expect(card.getByLabel("Blood: 9 of 10")).toBeVisible();
  await expect(card.getByRole("status")).toHaveText("Saved");
  await expect(inFight.getByLabel("Physical attacks: 2 of 2")).toBeVisible();
  expect(await attacked()).toBe(2);
  expect(await blood()).toBe(9);
});

test("a tick on a fight and a feeding under way stay whoever's made them: someone else signing in on the same phone never finds or sends them (#1789)", async ({ browser }) => {
  const custodian = await person(browser, "sharedphone-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "ticksowner-lead");
  const second = await person(browser, "ticksother-storyteller");
  const troupeName = `Court of Borrowed Hours ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const staffed = await p.request.put(`/api/troupes/${troupeId}/staff`, { headers, data: { handle: second.handle, role: "storyteller" } });
  expect(staffed.status(), await staffed.text()).toBe(200);
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Isolde", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const isolde = (await made.json()).id;
  const sceneId = await openScene(p, troupeId, "Ambush at the ferry");
  const scene = new URL(p.url()).pathname;
  const sceneApi = `/api/troupes/${troupeId}/scenes/${sceneId}`;
  expect((await p.request.put(`${sceneApi}/characters/${isolde}`, { headers })).status()).toBe(200);
  expect((await p.request.post(`${sceneApi}/fight`, { headers, data: {} })).status()).toBe(201);

  // The lead starts a feeding for the NPC, then ticks Holds, which the server has no time for.
  await p.goto(`/play/characters/${isolde}`);
  await p.getByRole("button", { name: "Feed", exact: true }).click();
  await p.getByRole("dialog", { name: "Feed" }).getByRole("button", { name: "Start" }).click();
  const timer = p.getByRole("dialog", { name: "Feeding" });
  await expect(timer).toBeVisible();
  let reaches = false;
  let sent = 0;
  await p.route(`**${sceneApi}/fight/cards/*`, async (route) => {
    if (!reaches) return route.fulfill({ status: 429, json: { detail: "Too many requests at once." } });
    sent += 1;
    await route.continue();
  });
  await p.goto(scene);
  const inFight = p.getByRole("article", { name: "Isolde" }).getByRole("region", { name: "Isolde in the fight" });
  await inFight.getByRole("button", { name: "Holds" }).click();
  await expect(inFight.getByRole("button", { name: "✓ Holds" })).toBeVisible();

  const signIn = async (login: string) => {
    expect((await p.request.post("/api/auth/logout", { headers })).ok()).toBe(true);
    const signed = await p.request.post("/api/auth/login", { headers, data: { login, password: PASSWORD } });
    expect(signed.status(), await signed.text()).toBeLessThan(300);
  };
  const holding = async () => (await (await p.request.get(sceneApi)).json()).fight.cards[0].holding;

  // Another storyteller signs in on the same phone, the page still open: it tries the tick again, and is refused.
  await signIn(second.email);
  const refused = p.waitForResponse((r) => r.url().includes("/fight/cards/") && r.status() === 401);
  reaches = true;
  await refused;
  expect(await holding()).toBe(false);
  await expect(inFight.getByRole("button", { name: "✓ Holds" })).toBeVisible();

  // Opened as theirs, neither is there, and the tick isn't sent.
  await p.goto("/characters");
  sent = 0;
  const fresh = p.waitForResponse((r) => r.url().endsWith(sceneApi) && r.ok());
  await p.goto(scene);
  await fresh;
  await expect(inFight.getByRole("button", { name: "Holds", exact: true })).toBeVisible();
  await p.goto(`/play/characters/${isolde}`);
  await expect(p.getByRole("button", { name: "Feed", exact: true })).toBeVisible();
  await expect(timer).toHaveCount(0);
  expect(sent).toBe(0);
  expect(await holding()).toBe(false);

  // The lead again: the feeding goes on, and the tick is sent.
  await signIn(lead.email);
  await p.goto(`/play/characters/${isolde}`);
  await expect(timer).toBeVisible();
  await p.goto(scene);
  await expect(inFight.getByRole("button", { name: "✓ Holds" })).toBeVisible();
  await expect.poll(holding).toBe(true);
});

test("taps on a scene's cards turned away as too many requests wait, and each is saved once, in order (#1601)", async ({ browser }) => {
  const custodian = await person(browser, "crowded-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "crowded-lead");
  const headers = { "X-Horatio": "1" };
  const court = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Crowds ${run}`, lead_handle: lead.handle } });
  expect(court.status(), await court.text()).toBe(201);
  const troupeId: string = (await court.json()).id;
  const p = lead.page;
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Osric", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const osric = (await made.json()).id;
  const sceneId = await openScene(p, troupeId, "Crush at the door");
  const sceneApi = `/api/troupes/${troupeId}/scenes/${sceneId}`;
  expect((await p.request.put(`${sceneApi}/characters/${osric}`, { headers })).status()).toBe(200);
  expect((await p.request.post(`${sceneApi}/fight`, { headers, data: {} })).status()).toBe(201);
  await p.reload();
  const card = p.getByRole("article", { name: "Osric" });
  const inFight = card.getByRole("region", { name: "Osric in the fight" });
  await expect(inFight.getByLabel("Physical attacks: 0 of 2")).toBeVisible();

  // nginx turns away every tap, as it does past its limit (deploy/nginx-horatio.conf.j2).
  let full = true;
  let turnedAway = 0;
  for (const url of [`**${sceneApi}/fight/cards/*`, `**/api/characters/${osric}/play/taps`])
    await p.route(url, (route) => {
      if (!full) return route.continue();
      turnedAway++;
      return route.fulfill({ status: 429, headers: { "X-Horatio-Too-Many": "1", "Retry-After": "1" }, json: { detail: "Too many requests at once from this device or connection. Wait a few seconds, then try again." } });
    });
  for (let i = 0; i < 2; i++) await inFight.getByRole("button", { name: "A Physical attack at Osric" }).click();
  await inFight.getByRole("button", { name: "Holds" }).click();
  await card.getByRole("button", { name: "Spend Blood", exact: true }).click();
  // Past the few tries a request gets by itself, for both.
  await expect.poll(() => turnedAway, { timeout: 30_000 }).toBeGreaterThan(8);
  await expect(inFight.getByLabel("Physical attacks: 2 of 2")).toBeVisible();
  await expect(card.getByLabel("Blood: 9 of 10")).toBeVisible();
  await expect(card.getByRole("status")).toContainText("waiting");

  full = false;
  await expect(card.getByRole("status")).toHaveText("Saved", { timeout: 30_000 });
  const { fight } = await (await p.request.get(sceneApi)).json();
  expect(fight.cards[0]).toMatchObject({ physical: 2, holding: true });
  expect((await (await p.request.get(`/api/characters/${osric}/play`)).json()).blood.value).toBe(9);
});

test("a Scene card shows an NPC's best attacks and defences, and its Pools and Powers sections follow a form", async ({ browser }) => {
  const custodian = await person(browser, "pools-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "pools-lead");
  const troupeName = `Court of Hounds ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  // An NPC with four attacks and Shape of the Beast: Physical 5, Brawl 3, Melee 2, Firearms 1, Athletics 1, Dodge 2.
  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Vesper", wizard: false } });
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
    ["disciplines", "Protean", 4],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category, name, rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  }
  await p.goto(`/characters/${npc}/sheet`);
  const choices = p.getByLabel("Shape of the Beast choices");
  await choices.getByRole("button", { name: "choose" }).click();
  await choices.getByLabel("Fight form", { exact: true }).fill("bear");
  await choices.getByLabel("Fight form template").selectOption("Huge");
  await choices.getByRole("button", { name: "Save" }).click();
  await expect(choices).toContainText("fight form bear · fight form template Huge");

  // Pinned: the top three attacks (Thrown, the fourth, is left out) and the defences are on the card.
  await openScene(p, troupeId, "Vesper's hunt");
  await p.getByRole("combobox", { name: "Add to the scene" }).fill("Vesper");
  await p.getByRole("option", { name: /Vesper/ }).click();
  const card = p.getByRole("article", { name: "Vesper" });
  await expect(card).toContainText("Attack Unarmed 8 (1 dmg) · Melee 7");
  await expect(card).toContainText("Firearms 6");
  await expect(card).not.toContainText("Thrown");
  await expect(card).toContainText("Defence Dodge 7");

  // A form in Powers raises the attack and shows as a badge; Undo takes it back.
  await card.getByRole("button", { name: /^Powers/ }).click();
  await card.getByLabel("Shape of the Beast: fight form (bear, Huge) on").check();
  await expect(card).toContainText("Attack Unarmed 10");
  await expect(card.getByText("Shape of the Beast: fight form (bear, Huge)", { exact: true }).first()).toBeVisible();
  await expect(card.getByRole("status")).toHaveText("Saved");
  await card.getByRole("button", { name: /^Undo Turned into Shape of the Beast/ }).click();
  await expect(card).toContainText("Attack Unarmed 8 (1 dmg)");
  await expect(card.getByLabel("Shape of the Beast: fight form (bear, Huge) on")).not.toBeChecked();

  // Pools lists every pool, Combat and Defence first, and stays open over a reload.
  await card.getByRole("button", { name: /^Pools/ }).click();
  await expect(card.getByRole("region", { name: "Combat" })).toContainText("Thrown or bow attack");
  await expect(card.getByRole("region", { name: "Defence" })).toContainText("Resisting Social powers");
  await p.reload();
  await expect(card.getByRole("region", { name: "Combat" })).toBeVisible();
  await expect(card.getByRole("button", { name: /^Powers/ })).toHaveAttribute("aria-expanded", "true");
});

test("two storytellers share a troupe's named scenes: each pins, taps and sees the other's, and the maker renames and removes", async ({ browser }) => {
  test.slow();
  const custodian = await person(browser, "named-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "named-lead");
  const second = await person(browser, "named-storyteller");
  const troupeName = `Court of Tapers ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  // A second storyteller and three NPCs, made straight through the API.
  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await expect(p.getByRole("heading", { name: troupeName })).toBeVisible();
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const headers = { "X-Horatio": "1" };
  const staffed = await p.request.put(`/api/troupes/${troupeId}/staff`, { headers, data: { handle: second.handle, role: "storyteller" } });
  expect(staffed.status(), await staffed.text()).toBe(200);
  const npcs: Record<string, string> = {};
  for (const name of ["Kasimir", "Lorcan", "Odile"]) {
    const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name, wizard: false } });
    expect(made.status(), await made.text()).toBe(201);
    npcs[name] = (await made.json()).id;
  }
  const stocked = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Grimsby", npc_form: "stock", stock: { rating: 2 } } });
  expect(stocked.status(), await stocked.text()).toBe(201);

  // The lead's browser still has a scene of its own from before; the old address goes to the list, which offers to save it.
  await p.evaluate(([troupe, odile]) => localStorage.setItem(`horatio.scene.${troupe}`, JSON.stringify([odile])), [troupeId, npcs.Odile!]);
  await p.goto(`/play/troupes/${troupeId}/scene`);
  await expect(p).toHaveURL(new RegExp(`/play/troupes/${troupeId}/scenes$`));
  const offer = p.getByRole("region", { name: "This device's scene" });
  await expect(offer).toContainText("1 character");
  await offer.getByLabel("Name of the scene").fill("Old haunt");
  await offer.getByRole("button", { name: "Save this device's scene" }).click();
  await expect(offer).toHaveCount(0);
  await expect(p.getByRole("listitem", { name: "Old haunt" })).toContainText("Yours · 1 character");
  expect(await p.evaluate((troupe) => localStorage.getItem(`horatio.scene.${troupe}`), troupeId)).toBeNull();
  await p.reload();
  await expect(p.getByRole("listitem", { name: "Old haunt" })).toBeVisible();
  await expect(offer).toHaveCount(0);

  // Two named scenes, with a different NPC in each.
  const search = (page: Page) => page.getByRole("combobox", { name: "Add to the scene" });
  const scenes: Record<string, string> = {};
  for (const [name, npc] of [
    ["Elysium, ballroom", "Lorcan"],
    ["Warehouse ambush", "Kasimir"],
  ] as const) {
    await p.goto(`/play/troupes/${troupeId}/scenes`);
    await p.getByLabel("Name of a new scene").fill(name);
    await p.getByRole("button", { name: "New scene" }).click();
    await expect(p.getByRole("heading", { name, exact: true })).toBeVisible();
    scenes[name] = new URL(p.url()).pathname;
    await search(p).fill(npc);
    await p.getByRole("option", { name: new RegExp(npc) }).click();
    await expect(p.getByRole("article", { name: npc })).toBeVisible();
  }
  await expect(p.getByRole("article")).toHaveCount(1);
  // A Stock NPC's card is the Stock one: its kind, rating and Blood.
  await p.goto(scenes["Elysium, ballroom"]!);
  await search(p).fill("Grimsby");
  await p.getByRole("option", { name: /Grimsby/ }).click();
  await expect(p.getByRole("article", { name: "Grimsby" })).toContainText("Stock NPC · Vampire · rating 2");
  await expect(p.getByRole("article", { name: "Grimsby" }).getByLabel("Blood: 10 of 10")).toBeVisible();
  await p.goto(scenes["Warehouse ambush"]!);

  // The second storyteller has none of their own, and sees all three under All, with who made them.
  const s = second.page;
  await s.goto(`/play/troupes/${troupeId}/scenes`);
  await expect(s.getByText("You have no scenes in this troupe yet.")).toBeVisible();
  await s.getByRole("radiogroup", { name: "Whose scenes" }).getByRole("radio", { name: "All" }).click();
  await expect(s.getByRole("main").getByRole("listitem")).toHaveCount(3);
  const ambush = s.getByRole("listitem", { name: "Warehouse ambush" });
  await expect(ambush).toContainText("By named-lead · 1 character");
  // Not theirs to change.
  await expect(ambush.getByRole("button", { name: "Rename Warehouse ambush" })).toHaveCount(0);

  // They open the ambush, tap for Kasimir and pin Odile there too.
  await ambush.getByRole("link", { name: "Warehouse ambush" }).click();
  await expect(s.getByRole("heading", { name: "Warehouse ambush", exact: true })).toBeVisible();
  await expect(s.getByText("named-lead's scene")).toBeVisible();
  await expect(s.getByRole("button", { name: "Rename" })).toHaveCount(0);
  const kasimir = s.getByRole("article", { name: "Kasimir" });
  await kasimir.getByRole("button", { name: "Spend Blood", exact: true }).click();
  await expect(kasimir.getByLabel("Blood: 9 of 10")).toBeVisible();
  await expect(kasimir.getByRole("status")).toHaveText("Saved");
  await search(s).fill("Odile");
  await s.getByRole("option", { name: /Odile/ }).click();
  await expect(s.getByRole("article")).toHaveCount(2);

  // The lead, with the ambush open, sees the tap and the pin on the next refresh.
  await expect(p.getByRole("article", { name: "Kasimir" }).getByLabel("Blood: 9 of 10")).toBeVisible({ timeout: 25_000 });
  await expect(p.getByRole("article", { name: "Odile" })).toBeVisible({ timeout: 25_000 });
  await p.screenshot(shots("named-scene"));

  // Full view from a card goes back to that scene.
  await p.getByRole("link", { name: "Open the full Play View of Kasimir" }).click();
  await expect(p.getByLabel("Blood: 9 of 10")).toBeVisible();
  await p.getByRole("link", { name: "← Back to the scene" }).click();
  await expect(p).toHaveURL(new RegExp(`${scenes["Warehouse ambush"]}$`));
  await expect(p.getByRole("heading", { name: "Warehouse ambush", exact: true })).toBeVisible();

  // The maker renames one in its heading and removes the other from the list, after asking.
  await p.goto(scenes["Elysium, ballroom"]!);
  await p.getByRole("button", { name: "Rename" }).click();
  await p.getByLabel("Name of the scene").fill("Elysium, gallery");
  await p.getByRole("button", { name: "Save", exact: true }).click();
  await expect(p.getByRole("heading", { name: "Elysium, gallery", exact: true })).toBeVisible();
  // A breadcrumb leads back up: the troupe, its At game tab, then its scenes (#777). On a
  // phone, only the page just above, as a chip (#1325).
  const crumbs = p.getByRole("navigation", { name: "Breadcrumb" });
  if (isPhone(p)) {
    await expect(crumbs.getByRole("link")).toHaveText(["← Scenes"]);
    await crumbs.getByRole("link", { name: "← Scenes" }).click();
    await expect(p.getByRole("heading", { name: "Scenes", exact: true })).toBeVisible();
    await expect(crumbs.getByRole("link")).toHaveText(["← At game"]);
    await expect(crumbs.getByRole("link", { name: "← At game" })).toHaveAttribute("href", `/troupes/${troupeId}/at-game`);
  } else {
    await expect(crumbs.getByRole("link")).toHaveText([troupeName, "At game", "Scenes"]);
    await expect(crumbs.getByRole("link", { name: "At game" })).toHaveAttribute("href", `/troupes/${troupeId}/at-game`);
    await crumbs.getByRole("link", { name: "Scenes" }).click();
    await expect(p.getByRole("heading", { name: "Scenes", exact: true })).toBeVisible();
    await expect(crumbs.getByRole("link")).toHaveText([troupeName, "At game"]);
    await expect(crumbs.getByRole("link", { name: troupeName })).toHaveAttribute("href", `/troupes/${troupeId}`);
  }
  const doomed = p.getByRole("listitem", { name: "Warehouse ambush" });
  await doomed.getByRole("button", { name: "Remove Warehouse ambush" }).click();
  await doomed.getByRole("button", { name: "Remove the scene" }).click();
  await expect(doomed).toHaveCount(0);
  await expect(p.getByRole("listitem", { name: "Elysium, gallery" })).toContainText("2 characters");

  // The second storyteller's list follows; removing the scene left Kasimir as he was.
  await s.goto(`/play/troupes/${troupeId}/scenes`);
  await s.getByRole("radiogroup", { name: "Whose scenes" }).getByRole("radio", { name: "All" }).click();
  await expect(s.getByRole("listitem", { name: "Elysium, gallery" })).toBeVisible();
  await expect(s.getByRole("listitem", { name: "Warehouse ambush" })).toHaveCount(0);
  expect((await (await s.request.get(`/api/characters/${npcs.Kasimir}/play`)).json()).blood.value).toBe(9);
  const log = (await (await p.request.get(`/api/troupes/${troupeId}/log`)).json()) as { message: string }[];
  expect(log.map((e) => e.message)).toEqual(
    expect.arrayContaining(["named-lead removed the scene Warehouse ambush.", "named-lead renamed the scene Elysium, ballroom to Elysium, gallery."]),
  );
});

test("a scene goes from the screen of a storyteller who leaves the staff, and stays through a fault of the server's (#1736)", async ({ browser }) => {
  const custodian = await person(browser, "shut-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "shut-lead");
  const leaver = await person(browser, "shut-leaver");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Closed Doors ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId: string = (await made.json()).id;
  const staffed = await lead.page.request.put(`/api/troupes/${troupeId}/staff`, { headers, data: { handle: leaver.handle, role: "storyteller" } });
  expect(staffed.status(), await staffed.text()).toBe(200);
  const npc = await lead.page.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Tallow", wizard: false } });
  expect(npc.status(), await npc.text()).toBe(201);
  const scene = await lead.page.request.post(`/api/troupes/${troupeId}/scenes`, { headers, data: { name: "Vestry", characters: [(await npc.json()).id] } });
  expect(scene.status(), await scene.text()).toBe(201);
  const sceneId: string = (await scene.json()).id;

  const p = leaver.page;
  await p.goto(`/play/troupes/${troupeId}/scenes/${sceneId}`);
  const card = p.getByRole("article", { name: "Tallow" });
  await expect(card.getByRole("status")).toHaveText("Saved");
  // Asked again, as on coming back to it.
  const again = () => p.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));

  // The server is having trouble: the scene stays, and a tap waits.
  let asked = 0;
  const trouble = { status: 500, json: { detail: "The server is having a moment." } };
  await p.route(`**/scenes/${sceneId}`, (route) => {
    asked += 1;
    return route.fulfill(trouble);
  });
  await p.route("**/play/taps", (route) => route.fulfill(trouble));
  await card.getByRole("button", { name: "Spend Blood", exact: true }).click();
  await again();
  await expect.poll(() => asked, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(p.getByRole("heading", { name: "Vestry" })).toBeVisible();
  await expect(card.getByRole("status")).toContainText("1 tap waiting");

  // No longer staff: the scene goes, and what became of the tap is said.
  const { id: leaverId } = await (await p.request.get("/api/auth/me")).json();
  const left = await lead.page.request.delete(`/api/troupes/${troupeId}/staff/${leaverId}`, { headers });
  expect(left.status(), await left.text()).toBe(204);
  await p.unrouteAll();
  await again();
  await expect(p.getByRole("heading", { name: "Vestry" })).toHaveCount(0, { timeout: 40_000 });
  await expect(p.getByText("Tallow")).toHaveCount(0);
  await expect(p.getByText(/^Some taps could not be saved: /)).toBeVisible({ timeout: 20_000 });
  await expect(p.getByRole("link", { name: "Back to the troupe's scenes" })).toBeVisible();
  await p.screenshot(shots("scene-refused"));
});

test("staff tag a scene with the setting's themes and moods, The setting tab counts what each touches, and a player sees none of it (#880)", async ({ browser }) => {
  const custodian = await person(browser, "scenetag-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "scenetag-lead");
  const player = await person(browser, "scenetag-player");
  await custodian.page.reload();
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const troupeId: string = (await send(custodian.page, "POST", "/api/troupes", { name: `Court of Tags ${run}`, lead_handle: lead.handle })).id;
  const l = lead.page;
  for (const [kind, name] of [
    ["theme", "Betrayal"],
    ["theme", "Rebirth"],
    ["mood", "Brooding"],
  ]) {
    await send(l, "POST", `/api/troupes/${troupeId}/setting/entries`, { kind, name, description: "" });
  }
  const scene = await send(l, "POST", `/api/troupes/${troupeId}/scenes`, { name: "Elysium, rooftop" });

  // On the scene, the lead tags it with a theme and a mood.
  await l.goto(`/play/troupes/${troupeId}/scenes/${scene.id}`);
  const tags = l.getByRole("group", { name: "Themes and moods" });
  await expect(tags).toContainText("none tagged");
  await tags.getByRole("button", { name: "Tag it" }).click();
  await tags.getByRole("list", { name: "Themes" }).getByRole("button", { name: "Betrayal" }).click();
  await tags.getByRole("list", { name: "Moods" }).getByRole("button", { name: "Brooding" }).click();
  await expect(tags.getByRole("button", { name: "Betrayal" })).toHaveAttribute("aria-pressed", "true");
  await tags.getByRole("button", { name: "Save tags" }).click();
  await expect(tags.getByRole("button", { name: "Edit tags" })).toBeVisible();
  await expect(tags).toContainText("Betrayal");
  await expect(tags).toContainText("Brooding");
  await l.reload();
  await expect(l.getByRole("group", { name: "Themes and moods" })).toContainText("Betrayal");

  // The setting tab shows the staff what each touches, Rebirth nothing yet, and leads to the scene.
  await l.goto(`/troupes/${troupeId}/setting`);
  const touched = l.getByRole("list", { name: "Themes and moods touched" });
  await expect(touched.getByRole("listitem", { name: "Betrayal" })).toContainText("1 scene");
  await expect(touched.getByRole("listitem", { name: "Rebirth" })).toContainText("Not touched yet");
  await expect(touched.getByRole("listitem", { name: "Brooding" })).toContainText("1 scene");
  await touched.getByRole("listitem", { name: "Betrayal" }).getByRole("link", { name: "Elysium, rooftop" }).click();
  await expect(l).toHaveURL(new RegExp(`/play/troupes/${troupeId}/scenes/${scene.id}$`));

  // A player reads the setting but sees no tags, and can't ask for them.
  const p = player.page;
  await p.goto(`/troupes/${troupeId}/setting`);
  await expect(p.getByRole("article", { name: "Setting Style Document" })).toContainText("Betrayal");
  await expect(p.getByText("Themes and moods touched")).toHaveCount(0);
  expect((await p.request.get(`/api/troupes/${troupeId}/setting/tags`)).status()).toBe(403);
  const tagging = await p.request.put(`/api/troupes/${troupeId}/scenes/${scene.id}/tags`, { headers, data: { ids: [] } });
  expect(tagging.status()).toBe(403);
});

test("staff keep a troupe's scenes on their phones: with no signal both tap the same NPC, and both taps count, in order, once they reconnect (#503)", async ({ browser }) => {
  test.slow();
  // Two storytellers' own phones, with the service worker, each keeping their characters there.
  const own = { serviceWorkers: "allow" as const, storageState: { cookies: [], origins: [] } };
  const custodian = await person(browser, "kept-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "kept-lead", own);
  const second = await person(browser, "kept-storyteller", own);
  const player = await person(browser, "kept-player");
  for (const s of [lead, second]) await s.page.getByRole("dialog", { name: "Your own phone?" }).getByRole("button", { name: "Yes, keep them here" }).click();
  const headers = { "X-Horatio": "1" };
  await custodian.page.reload();
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Dead Spots ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId: string = (await made.json()).id;
  const l = lead.page;
  const staffed = await l.request.put(`/api/troupes/${troupeId}/staff`, { headers, data: { handle: second.handle, role: "storyteller" } });
  expect(staffed.status(), await staffed.text()).toBe(200);
  await backstoryOptional(l, troupeId);

  // An NPC and a player's PC, in one scene.
  const npc = await l.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Morrow", wizard: false } });
  expect(npc.status(), await npc.text()).toBe(201);
  const morrow: string = (await npc.json()).id;
  const wren = await builtVampire(player.page, "Wren", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  const asked = await player.page.request.post(`/api/characters/${wren}/home-troupe`, { headers, data: { troupe_id: troupeId } });
  expect(asked.status(), await asked.text()).toBeLessThan(300);
  const [request] = await (await l.request.get(`/api/troupes/${troupeId}/approvals`)).json();
  const approved = await l.request.post(`/api/approvals/${request.id}/approve`, { headers, data: {} });
  expect(approved.status(), await approved.text()).toBeLessThan(300);
  const crypt = await l.request.post(`/api/troupes/${troupeId}/scenes`, { headers, data: { name: "Crypt", characters: [morrow, wren] } });
  expect(crypt.status(), await crypt.text()).toBe(201);
  const cryptUrl = `/play/troupes/${troupeId}/scenes/${(await crypt.json()).id}`;

  // Each keeps tonight's scenes on their phone, from the Scenes page.
  for (const s of [lead, second]) {
    await s.page.goto(`/play/troupes/${troupeId}/scenes`);
    const keep = s.page.getByRole("region", { name: "Kept on this phone" });
    await keep.getByRole("button", { name: "Keep tonight's scenes on this phone" }).click();
    await expect(keep).toContainText(/^Kept .* · 1 scene, 1 NPC, 1 PC/);
    await s.page.evaluate(async () => void (await navigator.serviceWorker.ready));
  }
  await l.screenshot(shots("scenes-kept"));
  // A scene made afterwards isn't kept.
  const later = await l.request.post(`/api/troupes/${troupeId}/scenes`, { headers, data: { name: "Rooftop" } });
  const laterUrl = `/play/troupes/${troupeId}/scenes/${(await later.json()).id}`;

  // No signal on either phone: the Scenes page and the kept scene open.
  for (const s of [lead, second]) await s.page.context().setOffline(true);
  await l.reload();
  await expect(l.getByRole("listitem", { name: "Crypt" })).toBeVisible();
  await expect(l.getByLabel("Connection")).toContainText(/^Offline · scenes as of /);
  await expect(l.getByRole("button", { name: "New scene" })).toBeDisabled();
  await l.goto(laterUrl);
  await expect(l.getByText("This scene isn't kept on this phone, so it needs a connection.")).toBeVisible();
  await l.getByRole("link", { name: "Back to the kept scenes" }).click();
  await l.getByRole("link", { name: "Crypt" }).click();
  await second.page.goto(cryptUrl);
  const card = (p: Page, name: string) => p.getByRole("article", { name });
  for (const p of [l, second.page]) await expect(card(p, "Morrow").getByLabel(/^Blood: \d+ of \d+$/)).toBeVisible();
  // Changing the line-up needs a connection.
  await expect(l.getByText("Needs a connection", { exact: true })).toBeVisible();
  await expect(l.getByRole("combobox", { name: "Add to the scene" })).toHaveCount(0);
  await expect(card(l, "Morrow").getByRole("button", { name: "Remove Morrow from the scene" })).toBeDisabled();

  // The lead taps Morrow, then the second storyteller does, and taps Wren too.
  const before = (await (await custodian.page.request.get(`/api/characters/${morrow}/play`)).json()).blood.value;
  await card(l, "Morrow").getByRole("button", { name: "Spend Blood", exact: true }).click();
  await expect(card(l, "Morrow").getByRole("status")).toContainText("Offline, 1 tap waiting");
  await card(second.page, "Morrow").getByRole("button", { name: "Spend Blood", exact: true }).click();
  await card(second.page, "Wren").getByRole("button", { name: "Spend Willpower", exact: true }).click();
  await expect(second.page.getByLabel("Connection")).toContainText("2 taps waiting to send");
  await second.page.screenshot(shots("scenes-offline"));

  // Back online, both phones send, and both taps on Morrow count, in the order they happened.
  for (const s of [second, lead]) await s.page.context().setOffline(false);
  for (const p of [l, second.page]) for (const name of ["Morrow", "Wren"]) await expect(card(p, name).getByRole("status")).toHaveText("Saved");
  const after = await (await custodian.page.request.get(`/api/characters/${morrow}/play`)).json();
  expect(after.blood.value).toBe(before - 2);
  const spends = after.log.filter((e: { tracker: string; kind: string }) => e.kind === "change" && e.tracker === "blood");
  expect(spends.map((e: { actor_name: string }) => e.actor_name).reverse()).toEqual(["kept-lead", "kept-storyteller"]);
  const wrenAfter = await (await player.page.request.get(`/api/characters/${wren}/play`)).json();
  expect(wrenAfter.willpower.value).toBe(wrenAfter.willpower.most - 1);

  // Signing out clears what the phone kept.
  await l.goto("/characters");
  await (await topBar(l)).getByRole("button", { name: "Sign out" }).click();
  await expect(l.getByRole("heading", { name: "Welcome to Horatio", level: 1 })).toBeVisible();
  expect(await l.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("horatio.offline.scenes.")))).toEqual([]);
});

test("scenes kept on the phone of someone who leaves the staff go the next time it has signal, and stay until then (#1737)", async ({ browser }) => {
  const custodian = await person(browser, "unkept-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "unkept-lead");
  const leaver = await person(browser, "unkept-leaver", { serviceWorkers: "allow", storageState: { cookies: [], origins: [] } });
  const p = leaver.page;
  await p.getByRole("dialog", { name: "Your own phone?" }).getByRole("button", { name: "Yes, keep them here" }).click();
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Borrowed Keys ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId: string = (await made.json()).id;
  const l = lead.page;
  const staffed = await l.request.put(`/api/troupes/${troupeId}/staff`, { headers, data: { handle: leaver.handle, role: "storyteller" } });
  expect(staffed.status(), await staffed.text()).toBe(200);
  const npc = await l.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Oxblood", wizard: false } });
  expect(npc.status(), await npc.text()).toBe(201);
  const scene = await l.request.post(`/api/troupes/${troupeId}/scenes`, { headers, data: { name: "Boathouse", characters: [(await npc.json()).id] } });
  expect(scene.status(), await scene.text()).toBe(201);
  const sceneUrl = `/play/troupes/${troupeId}/scenes/${(await scene.json()).id}`;
  await p.goto(`/play/troupes/${troupeId}/scenes`);
  const keep = p.getByRole("region", { name: "Kept on this phone" });
  await keep.getByRole("button", { name: "Keep tonight's scenes on this phone" }).click();
  await expect(keep).toContainText(/^Kept .* · 1 scene, 1 NPC/);
  await p.evaluate(async () => void (await navigator.serviceWorker.ready));
  const { id: leaverId } = await (await p.request.get("/api/auth/me")).json();

  // Off the staff while the phone has no signal: it can't know, so the scene still opens.
  await p.context().setOffline(true);
  const left = await l.request.delete(`/api/troupes/${troupeId}/staff/${leaverId}`, { headers });
  expect(left.status(), await left.text()).toBe(204);
  await p.goto(sceneUrl);
  await expect(p.getByRole("article", { name: "Oxblood" })).toBeVisible();

  // Signal, on another page: the phone hears, and the scenes are gone from it.
  await p.context().setOffline(false);
  await p.goto("/characters");
  await expect.poll(() => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("horatio.offline.scenes.")))).toEqual([]);
  await p.context().setOffline(true);
  await p.goto(sceneUrl);
  await expect(p.getByText("This scene isn't kept on this phone, so it needs a connection.")).toBeVisible();
  await expect(p.getByText("Oxblood")).toHaveCount(0);
  await p.context().setOffline(false);
});

test("a Stock werewolf in a scene: Rage and health tapped on its card and undone, and its Stock Play View from Full view", async ({ browser }) => {
  const custodian = await person(browser, "stockplay-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "stockplay-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Howls ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;
  const wolf = await p.request.post(`/api/troupes/${troupeId}/npcs`, {
    headers,
    data: { name: "Snarls-at-Dusk", npc_kind: "werewolf", npc_form: "stock", stock: { rating: 3, specializations: [{ type: "skill", name: "Brawl" }] } },
  });
  expect(wolf.status(), await wolf.text()).toBe(201);

  // A named scene with the werewolf pinned: its card has the stat block at a glance, Rage in Blood's place, and twice its rating in health.
  await p.goto(`/play/troupes/${troupeId}/scenes`);
  await p.getByLabel("Name of a new scene").fill("Pit fight");
  await p.getByRole("button", { name: "New scene" }).click();
  await expect(p.getByRole("heading", { name: "Pit fight", exact: true })).toBeVisible();
  const scene = new URL(p.url()).pathname;
  await p.getByRole("combobox", { name: "Add to the scene" }).fill("Snarls");
  await p.getByRole("option", { name: /Snarls-at-Dusk/ }).click();
  const card = p.getByRole("article", { name: "Snarls-at-Dusk" });
  await expect(card).toContainText("Stock NPC · Werewolf · rating 3");
  await expect(card).toContainText("Test pool 6 in most challenges");
  await expect(card).toContainText("Brawl 11");
  await expect(card.getByLabel("Rage: 10 of 10")).toBeVisible();
  await expect(card.getByLabel("Health: 0 of 6 marked")).toBeVisible();

  // Rage spent and a wound marked, then the wound undone; the log has them all.
  await card.getByRole("button", { name: "Spend Rage", exact: true }).click();
  await card.getByRole("button", { name: "Spend Rage", exact: true }).click();
  await expect(card.getByLabel("Rage: 8 of 10")).toBeVisible();
  await card.getByRole("button", { name: "+ Aggravated" }).click();
  await expect(card.getByLabel("Health: 1 of 6 marked")).toBeVisible();
  await expect(card.getByRole("status")).toHaveText("Saved");
  await card.getByRole("button", { name: /^Undo Health/ }).click();
  await expect(card.getByLabel("Health: 0 of 6 marked")).toBeVisible();
  await card.getByRole("button", { name: "+ Normal" }).click();
  await expect(card.getByLabel("Health: 1 of 6 marked")).toBeVisible();
  await expect(card.getByRole("status")).toHaveText("Saved");
  await card.getByRole("button", { name: /^Log/ }).click();
  await expect(card).toContainText("Undid: Health: took 1 aggravated");
  await expect(card).toContainText("Rage 9 → 8");
  await p.screenshot(shots("stock-scene-card"));

  // Full view is the Stock Play View: the same Rage and health, the stat block and the werewolf's rules card, and no Willpower.
  await card.getByRole("link", { name: "Open the full Play View of Snarls-at-Dusk" }).click();
  await expect(p.getByRole("heading", { name: "Snarls-at-Dusk" })).toBeVisible();
  await expect(p.getByText("Stock NPC · Werewolf · rating 3")).toBeVisible();
  await expect(p.getByLabel("Rage: 8 of 10")).toBeVisible();
  await expect(p.getByLabel("normal damage")).toHaveCount(1);
  await expect(p.getByLabel("unmarked")).toHaveCount(5);
  const block = p.getByRole("list", { name: "Stat block" });
  await expect(block.getByText("Test pool 6 in most challenges")).toBeVisible();
  await expect(block.getByText("Brawl 11")).toBeVisible();
  await expect(block.getByText("Rage 10, up to 3 a turn, regains 1 every five turns")).toBeVisible();
  await expect(block.getByText("No Willpower: no retests unless it overbids")).toBeVisible();
  await expect(p.getByRole("heading", { name: "Werewolf rules card" })).toBeVisible();
  await expect(p.getByRole("tab", { name: "Tracker" })).toHaveCount(0);
  await expect(p.getByLabel(/^Willpower/)).toHaveCount(0);
  // Spent here, it is spent on the card too.
  await p.getByRole("button", { name: "Spend Rage", exact: true }).last().click();
  await expect(p.getByLabel("Rage: 7 of 10")).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
  await expect(p.getByText("Rage 8 → 7")).toBeVisible();
  await p.screenshot(shots("stock-play"));

  await p.getByRole("link", { name: "← Back to the scene" }).click();
  await expect(p).toHaveURL(new RegExp(`${scene}$`));
  await expect(p.getByRole("article", { name: "Snarls-at-Dusk" }).getByLabel("Rage: 7 of 10")).toBeVisible();
});

test("staff give a Stock NPC its own health and armour on its page, and tap them in a scene and its Play View (#1691)", async ({ browser }) => {
  const custodian = await person(browser, "ownnumbers-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "ownnumbers-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Bracken ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;
  const wolf = await p.request.post(`/api/troupes/${troupeId}/npcs`, {
    headers,
    data: { name: "Old Bracken", npc_kind: "werewolf", npc_form: "stock", stock: { rating: 4 } },
  });
  expect(wolf.status(), await wolf.text()).toBe(201);
  const npcId = (await wolf.json()).id;

  // On its page: 12 health in place of the book's 8, armour, and what it heals.
  await p.goto(`/troupes/${troupeId}/npcs/${npcId}`);
  const form = p.getByRole("form", { name: "Its own numbers" });
  await expect(form.getByLabel("Health levels")).toHaveAccessibleDescription("8 by the book");
  await form.getByLabel("Health levels").fill("12");
  await form.getByRole("button", { name: "Add a track" }).click();
  await form.getByLabel("Track", { exact: true }).fill("Armour");
  await form.getByLabel("Boxes", { exact: true }).fill("2");
  await form.getByLabel("Heals").fill("1 normal a round");
  // What is typed while the page is read again after the save stays, and saves in its turn (#1704).
  let readAgain = () => {};
  const held = new Promise<void>((go) => (readAgain = go));
  await p.route(`**/api/characters/${npcId}/npc/numbers`, async (route) => {
    if (route.request().method() === "GET") await held;
    await route.continue();
  });
  const reading = p.waitForRequest((r) => r.url().endsWith(`/api/characters/${npcId}/npc/numbers`) && r.method() === "GET");
  await form.getByRole("button", { name: "Save its numbers" }).click();
  await reading;
  await form.getByLabel("Resists").fill("ignores 1 damage");
  const block = p.getByRole("list", { name: "Stat block" });
  await expect(block.getByText("12 health (8 by the book)")).toBeVisible();
  await expect(block.getByText("Armour 2")).toBeVisible();
  readAgain();
  await expect(form.getByRole("button", { name: "Save its numbers" })).toBeEnabled();
  await expect(form.getByLabel("Resists")).toHaveValue("ignores 1 damage");
  await expect(form.getByLabel("Heals")).toHaveValue("1 normal a round");
  await form.getByRole("button", { name: "Save its numbers" }).click();
  await expect(block.getByText(/ignores 1 damage/)).toBeVisible();
  await expect(form.getByRole("button", { name: "Save its numbers" })).toBeDisabled();
  await form.scrollIntoViewIfNeeded();
  await p.screenshot(shots("npc-own-numbers"));

  // In a scene, its card has them to tap, with Undo and the log.
  await p.goto(`/play/troupes/${troupeId}/scenes`);
  await p.getByLabel("Name of a new scene").fill("The old wood");
  await p.getByRole("button", { name: "New scene" }).click();
  await expect(p.getByRole("heading", { name: "The old wood", exact: true })).toBeVisible();
  await p.getByRole("combobox", { name: "Add to the scene" }).fill("Bracken");
  await p.getByRole("option", { name: /Old Bracken/ }).click();
  const card = p.getByRole("article", { name: "Old Bracken" });
  await expect(card.getByLabel("Health: 0 of 12 marked")).toBeVisible();
  await expect(card).toContainText("Heals 1 normal a round");
  await expect(card).toContainText("Health 12 (8 by the book)");
  await card.getByRole("button", { name: "Spend Armour", exact: true }).click();
  await card.getByRole("button", { name: "Spend Armour", exact: true }).click();
  await expect(card.getByLabel("Armour: 0 of 2")).toBeVisible();
  await expect(card.getByRole("status")).toHaveText("Saved");
  await card.getByRole("button", { name: "Undo Armour 1 → 0" }).click();
  await expect(card.getByLabel("Armour: 1 of 2")).toBeVisible();
  await card.getByRole("button", { name: "+ Normal" }).click();
  await expect(card.getByLabel("Health: 1 of 12 marked")).toBeVisible();
  await expect(card.getByRole("status")).toHaveText("Saved");

  // With no signal its taps wait, as any others do, and are saved after.
  await p.context().setOffline(true);
  await card.getByRole("button", { name: "Spend Armour", exact: true }).click();
  await expect(card.getByLabel("Armour: 0 of 2")).toBeVisible();
  await p.context().setOffline(false);
  await expect(card.getByRole("status")).toHaveText("Saved");
  await card.getByRole("button", { name: /^Log/ }).click();
  await expect(card).toContainText("Armour 1 → 0");
  await p.screenshot(shots("own-numbers-scene-card"));

  // Its Play View agrees.
  await card.getByRole("link", { name: "Open the full Play View of Old Bracken" }).click();
  await expect(p.getByRole("heading", { name: "Old Bracken" })).toBeVisible();
  await expect(p.getByLabel("Armour: 0 of 2")).toBeVisible();
  await expect(p.getByLabel("unmarked")).toHaveCount(11);
  await p.getByRole("button", { name: "Restore Armour", exact: true }).click();
  await expect(p.getByLabel("Armour: 1 of 2")).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
});

test("a Quick NPC made by typing its name in a scene: its card at once, kept off the roster's NPCs but under Quick NPCs, Keep moves it, and removing the scene retires the rest (#1299)", async ({ browser }) => {
  const custodian = await person(browser, "quickstock-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "quickstock-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Quick Court ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;
  const barkeep = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Barkeep", npc_kind: "mortal", npc_form: "stock" } });
  expect(barkeep.status(), await barkeep.text()).toBe(201);
  const alley = await p.request.post(`/api/troupes/${troupeId}/scenes`, { headers, data: { name: "Back alley" } });
  expect(alley.status(), await alley.text()).toBe(201);

  // A name no one has offers a Stock NPC by it: a group of three thugs, rated 2, on one card at once.
  await p.goto(`/play/troupes/${troupeId}/scenes/${(await alley.json()).id}`);
  await expect(p.getByRole("heading", { name: "Back alley", exact: true })).toBeVisible();
  const search = p.getByRole("combobox", { name: "Add to the scene" });
  await search.fill("Thug");
  await p.getByRole("option", { name: "Make a Stock NPC called “Thug”…" }).click();
  const form = p.getByRole("form", { name: "Make a Quick NPC" });
  await expect(form.getByLabel("Name")).toHaveValue("Thug");
  await expect(form.getByLabel("Kind")).toHaveValue("mortal");
  await form.getByLabel("Rating").selectOption("2");
  await form.getByLabel("How many").selectOption("3");
  await form.getByRole("button", { name: "Add to the scene" }).click();
  await expect(form).toHaveCount(0);
  const thugs = p.getByRole("article", { name: "Thug" });
  await expect(thugs).toContainText("Quick NPC · Mortal · rating 2 · a group of 3");

  // By keyboard alone: Enter on a name nothing matches opens the form, and Enter again adds it.
  await search.fill("Bouncer");
  await search.press("Enter");
  await expect(form.getByLabel("Name")).toBeFocused();
  await form.getByLabel("Name").press("Enter");
  await expect(p.getByRole("article", { name: "Bouncer" })).toContainText("Quick NPC · Mortal · rating 1");
  await expect(search).toHaveValue("");
  await p.screenshot(shots("quick-npc-scene"));

  // The NPCs list Barkeep alone; the two wait folded under Quick NPCs, with their scene.
  await p.goto(`/troupes/${troupeId}/npcs`);
  const main = p.locator("main");
  await expect(main.getByText("1 of 1 NPCs")).toBeVisible();
  await expect(main.getByRole("link", { name: "Barkeep" })).toBeVisible();
  await expect(main.getByRole("link", { name: "Thug" })).toHaveCount(0);
  await main.getByText("Quick NPCs", { exact: true }).click();
  const quick = main.getByRole("list", { name: "Quick NPCs" });
  await expect(quick.getByRole("listitem")).toHaveCount(2);
  await expect(quick.getByRole("listitem").filter({ hasText: "Thug" })).toContainText("Mortal · rating 2 · a group of 3 · in Back alley");

  // Keep makes the Bouncer one of the troupe's NPCs.
  await quick.getByRole("button", { name: "Keep Bouncer" }).click();
  await expect(main.getByText("2 of 2 NPCs")).toBeVisible();
  await expect(quick.getByRole("listitem")).toHaveCount(1);
  await expect(quick.getByRole("link", { name: "Bouncer" })).toHaveCount(0);

  // Removing the scene retires the thugs, still under Quick NPCs; the Bouncer, kept, stays as he was.
  await p.goto(`/play/troupes/${troupeId}/scenes`);
  const doomed = p.getByRole("listitem", { name: "Back alley" });
  await doomed.getByRole("button", { name: "Remove Back alley" }).click();
  await doomed.getByRole("button", { name: "Remove the scene" }).click();
  await expect(doomed).toHaveCount(0);
  await p.goto(`/troupes/${troupeId}/npcs`);
  await expect(main.getByText("2 of 2 NPCs")).toBeVisible();
  await main.getByText("Quick NPCs", { exact: true }).click();
  await expect(quick.getByRole("listitem").filter({ hasText: "Thug" })).toContainText("Retired with its scene");
  await p.screenshot(shots("quick-npcs-roster"));
});

test("a group of four Stock NPCs made from New NPC is one Scene card: two damaged apart, one struck off, one struck off by hand and brought back, and Reset restores them (#1056, #1075)", async ({ browser }) => {
  const custodian = await person(browser, "stockgrp-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "stockgrp-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Shovels ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;

  // Four shovelheads, rating 2, from New NPC: they open on their own page as a group.
  await p.goto(`/troupes/${troupeId}/npcs`);
  await p.getByRole("button", { name: "New NPC" }).click();
  await p.getByLabel("Name").fill("Shovelheads");
  await p.getByRole("radio", { name: "Stock" }).click();
  await p.getByLabel("Rating").selectOption("2");
  await p.getByLabel("How many").selectOption("4");
  await p.getByRole("button", { name: "Make Stock NPC" }).click();
  await expect(p.getByRole("heading", { name: "Shovelheads", level: 1 })).toBeVisible();
  await expect(p.getByLabel("How many")).toHaveValue("4");
  await expect(p.getByText("A group can't become one sheet.")).toBeVisible();
  const npc = new URL(p.url()).pathname.split("/").pop()!;

  // A shovel for the second of them, and a lantern left with the group.
  for (const name of ["Shovel", "Lantern"]) {
    const item = await p.request.post(`/api/troupes/${troupeId}/equipment`, { headers, data: { character_id: npc, name, kind: name === "Shovel" ? "melee" : "miscellaneous", grade: "cheap", qualities: [] } });
    expect(item.status(), await item.text()).toBe(201);
  }
  await p.reload();
  const carries = p.getByRole("region", { name: "Who carries what" });
  await expect(carries.getByLabel("Who carries Lantern")).toHaveValue("");
  await carries.getByLabel("Who carries Shovel").selectOption({ label: "Member 2" });
  await expect(carries.getByLabel("Who carries Shovel")).toHaveValue("2");
  await expect(carries.getByLabel("Who carries Shovel")).toBeEnabled();

  // In a scene they are one card: a row a member, the stat block once.
  const scene = await p.request.post(`/api/troupes/${troupeId}/scenes`, { headers, data: { name: "Dig site", characters: [npc] } });
  expect(scene.status(), await scene.text()).toBe(201);
  await p.goto(`/play/troupes/${troupeId}/scenes/${(await scene.json()).id}`);
  const card = p.getByRole("article", { name: "Shovelheads" });
  await expect(card).toContainText("Stock NPC · Vampire · rating 2 · a group of 4");
  await expect(card).toContainText("4 of 4 standing");
  await expect(card).toContainText("Test pool 4 in most challenges");
  const member = (n: number) => card.getByRole("listitem", { name: `Member ${n}`, exact: true });
  await expect(member(2).getByRole("list", { name: "Carries" })).toContainText("Shovel");
  await expect(card.getByRole("list", { name: "The group carries" })).toContainText("Lantern");

  // Member 1 takes a wound, member 3 two aggravated: struck off, out of the fight.
  await member(1).getByRole("button", { name: "+ Normal" }).click();
  await member(3).getByRole("button", { name: "+ Aggravated" }).click();
  await member(3).getByRole("button", { name: "+ Aggravated" }).click();
  await member(4).getByRole("button", { name: "Spend Blood" }).click();
  await expect(member(1).getByLabel("Health: 1 of 2 marked")).toBeVisible();
  await expect(member(2).getByLabel("Health: 0 of 2 marked")).toBeVisible();
  await expect(member(3).getByLabel("Health: 2 of 2 marked")).toBeVisible();
  await expect(member(3)).toContainText("Out of the fight");
  await expect(member(3).getByRole("button", { name: "+ Normal" })).toBeDisabled();
  await expect(member(4).getByLabel("Blood: 9 of 10")).toBeVisible();
  await expect(card).toContainText("3 of 4 standing");

  // Member 2 flees with every level left: staff strike it off by hand.
  await member(2).getByRole("button", { name: "Strike off Member 2" }).click();
  await expect(member(2)).toContainText("Out of the fight");
  await expect(member(2).getByLabel("Health: 0 of 2 marked")).toBeVisible();
  await expect(card).toContainText("2 of 4 standing");
  await expect(card.getByRole("status")).toHaveText("Saved");
  await card.getByRole("button", { name: /^Log/ }).click();
  await expect(card).toContainText("Member 2: struck off");
  await expect(card).toContainText("Member 3: took 1 aggravated (1 → 2 marked)");
  await expect(card).toContainText("Member 1: took 1 normal (0 → 1 marked)");
  await p.screenshot(shots("stock-group-scene-card"));

  // Its full Play View has the same members.
  await card.getByRole("link", { name: "Open the full Play View of Shovelheads" }).click();
  await expect(p.getByText("Stock NPC · Vampire · rating 2 · a group of 4")).toBeVisible();
  await expect(p.getByRole("listitem", { name: "Member 3", exact: true })).toContainText("Out of the fight");
  await expect(p.getByRole("listitem", { name: "Member 2", exact: true })).toContainText("Out of the fight");
  await expect(p.getByRole("listitem", { name: "Member 1", exact: true }).getByLabel("Health: 1 of 2 marked")).toBeVisible();
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await p.getByRole("link", { name: "← Back to the scene" }).click();

  // Back in the fight, it stands again.
  await member(2).getByRole("button", { name: "Bring back Member 2" }).click();
  await expect(member(2)).not.toContainText("Out of the fight");
  await expect(card).toContainText("3 of 4 standing");

  // Reset on the card brings every member back.
  await card.getByRole("button", { name: /^Reset/ }).click();
  await card.getByRole("button", { name: "Reset for next game…" }).click();
  await card.getByRole("button", { name: "Reset for next game", exact: true }).click();
  for (const n of [1, 2, 3, 4]) await expect(member(n).getByLabel("Health: 0 of 2 marked")).toBeVisible();
  await expect(member(4).getByLabel("Blood: 10 of 10")).toBeVisible();
  await expect(card).toContainText("4 of 4 standing");
});

test("staff write a scene's encounter sheet: its turn order, an NPC's line changed for the scene and another for good, copied formatted and plain, and printed (#1692)", async ({ browser }) => {
  const custodian = await person(browser, "encounter-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "encounter-lead", { permissions: ["clipboard-read", "clipboard-write"] });
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Low Tide ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;

  // A sheeted vampire with Celerity, two Stock vampires, and a scene with a Quick NPC.
  const npc = async (data: object) => {
    const response = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).id as string;
  };
  const odile = await npc({ name: "Odile Marchetti", wizard: false });
  for (const [category, name, rating] of [
    ["clan", "Toreador", null],
    ["attributes", "Physical", 7],
    ["attributes", "Mental", 4],
    ["focus_physicals", "Dexterity", 1],
    ["skills", "Brawl", 4],
    ["skills", "Dodge", 3],
    ["disciplines", "Celerity", 3],
    ["disciplines", "Potence", 2],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${odile}/npc/ratings`, { headers, data: { category, name, rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  }
  const rats = await npc({
    name: "Pier Rats",
    npc_form: "stock",
    stock: { rating: 4, count: 2, notes: "Paid by the harbourmaster.", specializations: [{ type: "power", name: "Potence" }, { type: "skill", name: "Brawl" }, { type: "skill", name: "Dodge" }] },
  });
  // More than the book gives them: a member's name, health, a track of armour and reminders beside it; and Odile's Willpower.
  for (const [id, numbers] of [
    [rats, { health: { "Health levels": 6 }, tracks: [{ name: "Tarred coat", boxes: 3 }], heals: "1 normal a round", resists: "ignores 2 damage", members: { 1: "Rusty" } }],
    [odile, { willpower: 9 }],
  ] as const) {
    const set = await p.request.put(`/api/characters/${id}/npc/numbers`, { headers, data: numbers });
    expect(set.status(), await set.text()).toBe(200);
  }
  const sceneId = await openScene(p, troupeId, "Pier Nine");
  for (const id of [odile, rats]) expect((await p.request.put(`/api/troupes/${troupeId}/scenes/${sceneId}/characters/${id}`, { headers })).status()).toBe(200);
  const quick = await p.request.post(`/api/troupes/${troupeId}/scenes/${sceneId}/quick-npcs`, { headers, data: { name: "Night watchman", rating: 1 } });
  expect(quick.status(), await quick.text()).toBe(201);
  await p.reload();
  await p.getByRole("link", { name: /^Encounter sheet/ }).click();
  await expect(p.getByRole("heading", { name: "Encounter sheet: Pier Nine" })).toBeVisible();

  // Highest first, with Celerity beside it.
  const order = p.getByRole("region", { name: "Turn order" }).getByRole("listitem");
  await expect(order).toHaveCount(3);
  await expect(order.nth(0)).toContainText("Pier Rats × 2Initiative 8Brawl 13. Dodge 13");
  await expect(order.nth(1)).toContainText("Odile MarchettiInitiative 7 (10 with Celerity, 1 Celerity round)Brawl 11.");
  await expect(order.nth(2)).toContainText("Night watchmanInitiative 2");

  await p.getByLabel("Tactics").fill("Hit the lights first.\nOdile runs if she is hurt.");
  await p.getByRole("button", { name: "Save tactics" }).click();
  await expect(p.getByRole("button", { name: "Save tactics" })).toBeDisabled();

  // A member's own words for good, its name being one of its numbers; the damage Horatio can't work out for this scene only.
  const block = p.getByRole("article", { name: "Pier Rats × 2" });
  await block.getByRole("button", { name: "Change Rusty for Pier Rats × 2" }).click();
  let form = block.getByRole("form", { name: "Rusty for Pier Rats × 2" });
  await expect(form.getByLabel("Heading")).toHaveCount(0);
  await form.getByLabel("Words after the boxes").fill("limps");
  await form.getByRole("radio", { name: "For good, with the NPC" }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(block.getByText("Changed for good")).toBeVisible();
  await block.getByRole("button", { name: /^Damage, which Horatio/ }).click();
  form = block.getByRole("form", { name: /^Damage/ });
  await form.getByLabel("Words", { exact: true }).fill("2 (3 exceptional), <b>claws</b>");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(block.getByText("Changed for this scene")).toBeVisible();
  // What Might does, in Horatio's words with its page.
  await block.getByText(/^Explain or note its powers/).click();
  await block.getByRole("checkbox", { name: "Might" }).click();
  await expect(block.getByRole("checkbox", { name: "Might" })).toBeChecked();
  await p.screenshot(shots("encounter-sheet"));
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "nothing wider than the screen").toBe(true);

  // Both copies are on the clipboard, saying the same.
  await p.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(p.getByText("Copied. Paste it into a document, or anywhere as plain text.")).toBeVisible();
  const read = (type: string) => p.evaluate(async (t) => (await (await navigator.clipboard.read())[0]!.getType(t)).text(), type);
  const plain = await read("text/plain");
  expect(plain).toContain("Pier Nine\n\nTactics\nHit the lights first.\nOdile runs if she is hurt.\n\nTurn order\n1. Pier Rats × 2: Initiative 8. Brawl 13. Dodge 13\n");
  expect(plain).toContain(
    [
      "Pier Rats × 2 (Stock 4 Vampire)",
      "Rusty   Health 🟥🟥🟥🟥🟥/🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴   Tarred coat ⬜⬜⬜   limps",
      "Member 2   Health 🟥🟥🟥🟥🟥/🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴   Tarred coat ⬜⬜⬜",
      "Heals: 1 normal a round",
      "Resists: ignores 2 damage",
      "Specialisations: Potence, Brawl, Dodge",
      "Powers: Potence 4",
      "Pools: 8, specialised 13",
      "Initiative 8. Brawl 13. Dodge 13.",
      "Damage: 2 (3 exceptional), <b>claws</b>",
      "Might: Brawl and Melee hits do 2 damage (3 on an exceptional success). (p. 150)",
    ].join("\n"),
  );
  expect(plain).toContain("Odile Marchetti (Toreador)\nHealth   Healthy 🟩");
  expect(plain).toContain("Willpower 🔵🔵🔵🔵🔵/🔵🔵🔵🔵\n");
  expect(plain).toContain("Defences: Mental 13,");
  expect(plain).toContain("Night watchman (Stock 1 Mortal)");
  expect(plain).not.toContain("harbourmaster");
  const formatted = await read("text/html");
  expect(formatted).toContain("Rusty");
  expect(formatted).toContain("&lt;b&gt;claws&lt;/b&gt;");

  // Printed as the page shows it, two blocks across.
  const [printed] = await Promise.all([lead.page.context().waitForEvent("page"), p.getByRole("link", { name: "Print", exact: true }).click()]);
  const paper = printed.getByRole("region", { name: "Pier Rats × 2" });
  await expect(paper).toContainText("Rusty");
  await expect(paper.getByRole("img", { name: "Health: 6 boxes" })).toHaveCount(2);
  await expect(paper.getByRole("img", { name: "Tarred coat: 3 boxes" })).toHaveCount(2);
  await expect(printed.getByRole("table", { name: "Turn order" }).getByRole("row")).toHaveCount(4);
  await expect(printed.getByRole("region", { name: "Odile Marchetti" }).getByRole("img", { name: /^Healthy: / })).toBeVisible();
  await printed.screenshot(shots("encounter-sheet-print"));
  await printed.close();

  // From the Roster, those ticked: the words kept for good, and not the scene's damage.
  await p.goto(`/troupes/${troupeId}/npcs`);
  await p.getByLabel("Select Pier Rats").check();
  await p.getByLabel("Select Odile Marchetti").check();
  await p.getByRole("button", { name: /^Print…/ }).click();
  const [several] = await Promise.all([p.context().waitForEvent("page"), p.getByRole("button", { name: "Stat blocks for selected NPCs (2)" }).click()]);
  await expect(several.getByRole("region", { name: "Pier Rats × 2" })).toContainText("limps");
  await expect(several.getByRole("region", { name: "Odile Marchetti" })).toBeVisible();
  await expect(several.getByText("claws")).toHaveCount(0);
  await several.close();

  // On its own page too; put back there, it is Horatio's again.
  await p.goto(`/characters/${rats}`);
  await p.getByRole("button", { name: "Copy stat block…" }).click();
  const dialog = p.getByRole("dialog", { name: "Pier Rats's stat block" });
  await dialog.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(dialog.getByText(/^Copied\./)).toBeVisible();
  expect(await read("text/plain")).toMatch(/^Pier Rats × 2 \(Stock 4 Vampire\)\nRusty {3}Health/);
  await dialog.getByRole("button", { name: "Put back Rusty for Pier Rats × 2" }).click();
  await expect(dialog.getByText("Changed for good")).toHaveCount(0);
  await expect(dialog.getByRole("list", { name: "Pier Rats × 2's stat block" })).not.toContainText("limps");
});

test("staff paste two stat blocks, put one right and make both; a copy reads back as the same NPC, and in a scene they are Quick NPCs (#1693)", async ({ browser }) => {
  const custodian = await person(browser, "pasteblock-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "pasteblock-lead", { permissions: ["clipboard-read", "clipboard-write"] });
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Tideline Court ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;

  // One as Horatio copies it, and one typed by hand, with a slip in it.
  await p.goto(`/troupes/${troupeId}/npcs`);
  await p.getByRole("link", { name: "Paste stat blocks" }).click();
  await expect(p.getByRole("heading", { name: "Paste stat blocks", level: 1 })).toBeVisible();
  const rats = [
    "Pier Rats × 2 (Stock 4 Vampire)",
    "Rusty   Health 🟥🟥🟥🟥🟥/🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴   Tarred coat ⬜⬜⬜   limps",
    "Member 2   Health 🟥🟥🟥🟥🟥/🟥   Blood (1/round) 🔴🔴🔴🔴🔴/🔴🔴🔴🔴🔴   Tarred coat ⬜⬜⬜",
    "Heals: 1 normal a round",
    "Specialisations: Potence, Brawl, Dodge",
    "Powers: Potence 4",
    "Pools: 8, specialised 13",
    "Initiative 8. Brawl 13. Dodge 13.",
    "Damage: 2 (3 exceptional)",
  ].join("\n");
  await p.getByLabel("Stat blocks").fill(`${rats}\n\nMarlow the Lampman, Stock 2 mortal\n☐☐☐ health\nSkills: Stelth\nKeeps the keys to the lighthouse.`);
  await p.getByRole("button", { name: "Read it" }).click();
  const list = p.getByRole("list", { name: "NPCs to make" });
  const group = list.getByRole("listitem", { name: "Pier Rats" });
  await expect(group.getByText("Ready", { exact: true })).toBeVisible();
  await expect(group.getByLabel("How many")).toHaveValue("2");
  await expect(group.getByLabel("Health, each")).toHaveValue("6");
  await expect(group.getByText("4 by the book")).toBeVisible();
  const marlow = list.getByRole("listitem", { name: "Marlow the Lampman" });
  await expect(marlow.getByText("“Stelth” read as Stealth")).toBeVisible();
  await expect(marlow.getByLabel("Health", { exact: true })).toHaveValue("3");
  await expect(marlow.getByRole("list", { name: "What else it says" })).toContainText("Keeps the keys to the lighthouse.");
  await p.screenshot(shots("paste-stat-blocks"));
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "nothing wider than the screen").toBe(true);

  // Put right: his name and rating, and the book's health.
  await marlow.getByLabel("Name", { exact: true }).fill("Marlow");
  const put = list.getByRole("listitem", { name: "Marlow", exact: true });
  await put.getByLabel("Rating").selectOption("3");
  await put.getByRole("button", { name: "Leave this one out" }).click();
  await expect(p.getByRole("button", { name: "Make 1 NPC", exact: true })).toBeEnabled();
  await put.getByRole("button", { name: "Put it back" }).click();
  await p.getByRole("button", { name: "Make 2 NPCs" }).click();
  await expect(p.getByText("Made 2 NPCs.")).toBeVisible();
  await p.screenshot(shots("paste-stat-blocks-made"));
  await p.getByRole("link", { name: "Marlow" }).click();
  await expect(p.getByRole("heading", { name: "Marlow", level: 1 })).toBeVisible();
  await expect(p.getByLabel("Rating")).toHaveValue("3");
  await expect(p.getByLabel("Notes", { exact: true })).toHaveValue("Keeps the keys to the lighthouse.");

  // The rats' own copy is what was pasted, and pasted again it is the same NPC, already here.
  await p.goto(`/troupes/${troupeId}/npcs`);
  const there = await p.locator("main").getByRole("link", { name: "Pier Rats" }).getAttribute("href");
  await p.goto(`/characters/${there!.split("/").pop()}`);
  await p.getByRole("button", { name: "Copy stat block…" }).click();
  const dialog = p.getByRole("dialog", { name: "Pier Rats's stat block" });
  await dialog.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(dialog.getByText(/^Copied\./)).toBeVisible();
  const copy = () => p.evaluate(async () => (await (await navigator.clipboard.read())[0]!.getType("text/plain")).text());
  expect((await copy()).trim()).toBe(rats);

  // In a scene, it asks about the name, then puts another there as a Quick NPC.
  const sceneId = await openScene(p, troupeId, "Lamp room");
  await p.getByRole("link", { name: "Paste stat blocks to make Quick NPCs" }).click();
  await p.getByLabel("Stat blocks").fill(await copy());
  await p.getByRole("button", { name: "Read it" }).click();
  await expect(group.getByText(/^The troupe has Pier Rats already/)).toBeVisible();
  await expect(p.getByRole("button", { name: "Make 1 Quick NPC", exact: true })).toBeDisabled();
  await group.getByRole("radio", { name: "Make another with the same name" }).click();
  await p.screenshot(shots("paste-stat-block-scene"));
  await p.getByRole("button", { name: "Make 1 Quick NPC", exact: true }).click();
  await expect(p.getByText("Made 1 NPC.")).toBeVisible();
  await p.getByRole("link", { name: "Back to the scene" }).click();
  const card = p.getByRole("article", { name: "Pier Rats" });
  await expect(card).toContainText("Quick NPC · Vampire · rating 4 · a group of 2");
  await expect(card.getByRole("listitem", { name: "Rusty", exact: true })).toBeVisible();
  await p.goto(`/play/troupes/${troupeId}/scenes/${sceneId}/encounter-sheet`);
  await p.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(p.getByText("Copied. Paste it into a document, or anywhere as plain text.")).toBeVisible();
  expect(await copy()).toContain(rats);
});

test("staff paste a sheeted NPC typed by hand and put it right; its copy reads back as the same NPC, and in a scene it is one of the troupe's (#1693)", async ({ browser }) => {
  const custodian = await person(browser, "pastesheet-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "pastesheet-lead", { permissions: ["clipboard-read", "clipboard-write"] });
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Low Water ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;

  await p.goto(`/troupes/${troupeId}/npcs/paste`);
  await p.getByLabel("Stat blocks").fill(
    [
      "Odile Marchetti - Toreador, Camarilla, 11th gen",
      "Physical 7 (Dex), Social 5 (Charisma), Mental 3 (Wits)",
      "Health 5/3/3, Willpower 8, Tarred coat □□□",
      "Skills: Brwal 4, Dodge 3, Crafts: Boats 2, Lore 2 (Harbour)",
      "Celerity 2, Presence 1, Humanity 4",
      "Merits: Ambidextrous",
      "Keeps a tame heron.",
    ].join("\n"),
  );
  await p.getByRole("button", { name: "Read it" }).click();
  const list = p.getByRole("list", { name: "NPCs to make" });
  const odile = list.getByRole("listitem", { name: "Odile Marchetti", exact: true });
  await expect(odile.getByText("Ready", { exact: true })).toBeVisible();
  await expect(odile.getByLabel("Clan", { exact: true })).toHaveValue("Toreador");
  await expect(odile.getByLabel("Physical focus")).toHaveValue("Dexterity");
  await expect(odile.getByLabel("Healthy")).toHaveValue("5");
  await expect(odile.getByText(/“Brwal 4” read as Brawl/)).toBeVisible();
  await expect(odile.getByRole("list", { name: "What else it says" })).toContainText("Keeps a tame heron.");
  // A trait put right, and one added.
  await odile.getByLabel("Brawl rating").fill("5");
  await odile.getByLabel("Trait to add").selectOption("Stealth");
  await expect(odile.getByLabel("Stealth rating")).toHaveValue("1");
  await expect(odile.getByText("3 by its sheet").first()).toBeVisible();
  await p.screenshot(shots("paste-sheeted"));
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "nothing wider than the screen").toBe(true);
  await p.getByRole("button", { name: "Make 1 NPC", exact: true }).click();
  await expect(p.getByText("Made 1 NPC.")).toBeVisible();
  await p.getByRole("link", { name: "Odile Marchetti" }).click();
  await expect(p.getByRole("heading", { name: "Odile Marchetti", level: 1 })).toBeVisible();

  // What Horatio copies out, with the staff notes, reads back as the same NPC.
  const copyOf = async () => {
    await p.getByRole("button", { name: "Copy stat block…" }).click();
    const dialog = p.getByRole("dialog", { name: "Odile Marchetti's stat block" });
    await dialog.getByLabel("Include staff notes").check();
    await dialog.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(dialog.getByText(/^Copied\./)).toBeVisible();
    return (await p.evaluate(async () => (await (await navigator.clipboard.read())[0]!.getType("text/plain")).text())).trim();
  };
  const first = await copyOf();
  for (const said of ["Odile Marchetti (Toreador, 11th generation)", "Physical 7 (Dexterity)", "Brawl 5", "Lore 2 (Harbour)", "Celerity 2 (", "Morality: Humanity 4", "Staff notes: Keeps a tame heron."]) expect(first).toContain(said);
  const sceneId = await openScene(p, troupeId, "Boathouse");
  await p.getByRole("link", { name: "Paste stat blocks to make Quick NPCs" }).click();
  await p.getByLabel("Stat blocks").fill(first);
  await p.getByRole("button", { name: "Read it" }).click();
  await expect(odile.getByText(/^The troupe has Odile Marchetti already/)).toBeVisible();
  await expect(odile.getByRole("radio", { name: /^Update/ })).toHaveCount(0);
  await odile.getByRole("radio", { name: "Make another with the same name" }).click();
  await p.screenshot(shots("paste-sheeted-scene"));
  await p.getByRole("button", { name: "Make 1 NPC", exact: true }).click();
  await expect(p.getByText("Made 1 NPC.")).toBeVisible();
  await p.getByRole("link", { name: "Odile Marchetti" }).click();
  await expect(p.getByRole("heading", { name: "Odile Marchetti", level: 1 })).toBeVisible();
  expect(await copyOf()).toBe(first);
  await p.goto(`/play/troupes/${troupeId}/scenes/${sceneId}`);
  const inScene = p.getByRole("article", { name: "Odile Marchetti" });
  await expect(inScene).toBeVisible();
  await expect(inScene).not.toContainText("Quick NPC");
});

test("a group of Stock NPCs with Celerity shows its initiative, pools, powers and a member's weapon with its attack, its members apart on a phone, and Sort by initiative places it among sheeted NPCs (#1326)", async ({ browser }) => {
  const custodian = await person(browser, "stockturn-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "stockturn-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Swift Hands ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;

  // Two sheeted NPCs, initiative 7 and 3, and three runners rated 2, with Celerity and Brawl.
  const ids: string[] = [];
  for (const [name, rating] of [["Hale", 7], ["Moss", 3]] as const) {
    const npc = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name, wizard: false } });
    expect(npc.status(), await npc.text()).toBe(201);
    ids.push((await npc.json()).id);
    const rated = await p.request.put(`/api/characters/${ids.at(-1)}/npc/ratings`, { headers, data: { category: "attributes", name: "Physical", rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  }
  const runners = await p.request.post(`/api/troupes/${troupeId}/npcs`, {
    headers,
    data: { name: "Runners", npc_form: "stock", stock: { rating: 2, count: 3, specializations: [{ type: "power", name: "Celerity" }, { type: "skill", name: "Brawl" }] } },
  });
  expect(runners.status(), await runners.text()).toBe(201);
  const runnersId = (await runners.json()).id;
  // A cleaver for the second runner, and a knife for Hale, who has no Melee.
  const give = async (to: string, name: string, qualities: string[]) => {
    const item = await p.request.post(`/api/troupes/${troupeId}/equipment`, { headers, data: { character_id: to, name, kind: "melee", grade: "standard", qualities: qualities.map((q) => ({ name: q })) } });
    expect(item.status(), await item.text()).toBe(201);
    return (await item.json()).id as string;
  };
  const cleaver = await give(runnersId, "Cleaver", ["Accurate", "Deadly"]);
  const carried = await p.request.put(`/api/characters/${runnersId}/npc/stock/items/${cleaver}`, { headers, data: { member: 2 } });
  expect(carried.status(), await carried.text()).toBe(200);
  await give(ids[0]!, "Kitchen knife", ["Accurate"]);
  const scene = await p.request.post(`/api/troupes/${troupeId}/scenes`, { headers, data: { name: "Rooftop chase", characters: [ids[1], runnersId, ids[0]] } });
  expect(scene.status(), await scene.text()).toBe(201);
  const sceneUrl = `/play/troupes/${troupeId}/scenes/${(await scene.json()).id}`;
  await p.goto(sceneUrl);

  // Its glance: initiative is its test pool, by the troupe's ruling, and its Brawl pool; Celerity isn't among them.
  const card = p.getByRole("article", { name: "Runners" });
  await expect(card).toContainText("Stock NPC · Vampire · rating 2 · a group of 3");
  await expect(card).toContainText("Initiative 4 · its test pool, the troupe's ruling for Stock NPCs");
  await expect(card).toContainText("Test pool 4 in most challenges");
  await expect(card).toContainText("Specialised Brawl 9");
  await expect(card).not.toContainText("Celerity up to");

  // The second runner's cleaver, with its attack: the test pool, as it has no Melee specialisation, and Accurate's +2;
  // Deadly's +5 counts only for an exceptional success. Hale's knife is his Physical and Accurate's +2.
  const member = (n: number) => card.getByRole("listitem", { name: `Member ${n}`, exact: true });
  await expect(member(2).getByRole("listitem", { name: "Cleaver" })).toContainText("Attack Melee 6 (11 for an exceptional success with it)");
  await expect(member(1).getByRole("listitem", { name: "Cleaver" })).toHaveCount(0);
  await expect(p.getByRole("article", { name: "Hale" }).getByRole("listitem", { name: "Kitchen knife" })).toContainText("Attack Melee 9");

  // Its powers open to read: Celerity's two dots and what each gives, and how it acts in Celerity rounds.
  await card.getByRole("button", { name: /^Powers/ }).click();
  const celerity = card.getByRole("listitem", { name: "Celerity", exact: true });
  await expect(celerity).toContainText("Dots 1 to 2 give:");
  await expect(celerity.getByRole("listitem")).toHaveCount(2);
  await expect(celerity).toContainText("Acts in Celerity rounds as usual");
  await expect(card).toContainText("No attribute focuses, so none of its powers' focus effects");

  // Sorted by initiative, it goes between Hale's 7 and Moss's 3.
  const order = () => p.getByRole("article").evaluateAll((cards) => cards.map((c) => c.getAttribute("aria-label")));
  await expect.poll(order).toEqual(["Moss", "Runners", "Hale"]);
  await p.getByRole("button", { name: "Sort by initiative" }).click();
  await expect.poll(order).toEqual(["Hale", "Runners", "Moss"]);
  await p.screenshot(shots("stock-initiative-scene"));

  // On a phone each member is a block headed by its name, and nothing is wider than the narrowest phone, at Normal and Large text.
  if (test.info().project.name !== "phone") return;
  await expect(member(1).getByRole("heading", { name: "Member 1" })).toBeVisible();
  const [one, two] = [await member(1).boundingBox(), await member(2).boundingBox()];
  expect(two!.y).toBeGreaterThan(one!.y + one!.height);
  for (const size of ["normal", "large"]) {
    const set = await p.request.patch("/api/preferences", { headers, data: { text_size: size } });
    expect(set.status(), await set.text()).toBe(200);
    for (const width of [320, 375]) {
      await p.setViewportSize({ width, height: 800 });
      await p.goto(sceneUrl);
      await expect(member(3).getByLabel("Health: 0 of 2 marked")).toBeVisible();
      expect(await p.evaluate((w) => document.documentElement.scrollWidth <= w, width), `${size} text at ${width}px`).toBe(true);
    }
  }
  await p.screenshot(shots("stock-group-members-phone"));
});
