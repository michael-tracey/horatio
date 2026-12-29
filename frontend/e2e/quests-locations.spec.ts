import { expect, test, type Page } from "@playwright/test";
import { expectTrail, closeContextsAfterEach, run, shots, person, makeCustodian, builtVampire, ATTRIBUTES_AND_FOCUSES, backstoryOptional, characterTab, troupeTab, expectTabCount, tabSettings, closeTabSettings, setupSection, isPhone, onceAnswered, openSections, shutSections } from "./support";

/** Quests, the troupe's locations, and shared backgrounds. */

closeContextsAfterEach();

test("quests: a player asks for one, staff build it Complex 2 and send it, it is shared and joined, Elite 6 is spent, and it is completed with its tale", async ({ browser }) => {
  // Four people, two characters, and the whole of a quest from request to tale.
  test.slow();
  const custodian = await person(browser, "quest-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "quest-lead");
  const player = await person(browser, "quest-player");
  const second = await person(browser, "quest-second");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Quests ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  await backstoryOptional(custodian.page, (await made.json()).id);
  const troupeId = (await made.json()).id;
  const home = async (p: Page, id: string) => {
    const asked = await p.request.post(`/api/characters/${id}/home-troupe`, { headers, data: { troupe_id: troupeId } });
    expect(asked.status(), await asked.text()).toBe(201);
    const approved = await lead.page.request.post(`/api/approvals/${(await asked.json()).id}/approve`, { headers, data: {} });
    expect(approved.status(), await approved.text()).toBe(200);
  };
  const disciplines: [string, number][] = [["Celerity", 2], ["Potence", 1], ["Presence", 1]];
  // Agnes has Medicine 3; Bram has Elite 5 with High Society, enough for an Elite 6 action.
  const agnes = await builtVampire(player.page, "Agnes", "Brujah", { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]], disciplines }, [
    ["skills", "Medicine", 3],
  ]);
  const bram = await builtVampire(second.page, "Bram", "Brujah", { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Influences: The Elite", 3], ["Herd", 2], ["Generation", 1]], disciplines }, [
    ["backgrounds", "Influences: The Elite", 5],
    ["influence_elite_specializations", "High Society", 1],
  ]);
  await home(player.page, agnes);
  await home(second.page, bram);

  // Quests are off: Agnes's player sees no Quests tab. The lead turns them on, one request a cycle.
  const p = player.page;
  await onceAnswered(p, `/api/characters/${agnes}/quests`, () => p.goto(`/characters/${agnes}`));
  await characterTab(p, "Results");
  const tabs = isPhone(p) ? await openSections(p, "Character tabs") : p.locator("main");
  await expect(tabs.getByRole("link", { name: "Results", exact: true }).last()).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Quests", exact: true })).toHaveCount(0);
  await shutSections(p, "Character tabs");
  const l = lead.page;
  // Quests are switched on in their card in Setup › Between games, which holds their requests a cycle too (#785, #1515).
  const between = await setupSection(l, troupeId, "between-games");
  const requests = between.getByRole("region", { name: "Quests", exact: true });
  await requests.getByRole("switch", { name: "Quests", exact: true }).click();
  await expect(requests.getByRole("switch", { name: "Quests", exact: true })).toHaveAttribute("aria-checked", "true");
  // One a cycle, as a troupe starts: nothing to save until it changes.
  await expect(requests.getByLabel("Requests per character per cycle")).toHaveValue("1");
  await expect(requests.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  // The Quests tab's Settings › link lands on the card.
  await l.goto(`/troupes/${troupeId}/quests`);
  const settings = await tabSettings(l, "Between games");
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupeId}/setup/between-games#setting-quests$`));
  await expect(settings.getByRole("region", { name: "Quests", exact: true }).getByLabel("Requests per character per cycle")).toHaveValue("1");
  await closeTabSettings(settings);

  // The player asks for a quest, from behind a button below their quests; a second is refused with the reason.
  await p.reload();
  await characterTab(p, "Quests");
  await expect(p.getByRole("button", { name: "Ask for a quest (1 of 1 left)" })).toBeVisible();
  await expect(p.getByLabel("What do you want to achieve?")).toBeHidden();
  await p.getByRole("button", { name: "Ask for a quest (1 of 1 left)" }).click();
  await p.getByLabel("What do you want to achieve?").fill("Find Miles' journal");
  await p.getByLabel("Why (optional)").fill("It names his sire");
  await p.getByRole("button", { name: "Ask for this quest" }).click();
  const request = p.getByRole("listitem", { name: "Quest request" });
  await expect(request.getByText("Waiting")).toBeVisible();
  await expect(p.getByText("Agnes has made 1 of 1 quest request until the next downtime cycle.")).toBeVisible();
  await expect(p.getByRole("button", { name: "Ask for this quest" })).toHaveCount(0);
  // The character's quests come first, then its requests (below the Next card, #1051).
  await expect(p.locator("main").getByRole("heading", { level: 2 }).filter({ hasNotText: "Next for this character" })).toHaveText(["Quests", "Your requests"]);

  // The lead's bell has it as a task; the queue shows it as new, and the lead takes it on.
  await l.reload();
  await l.getByRole("button", { name: "Notifications, 1 waiting" }).click();
  await l.getByRole("button", { name: /Agnes asks for a quest: Find Miles' journal/ }).click();
  const card = l.getByRole("listitem", { name: "Request from Agnes" });
  await expect(card.getByText("New")).toBeVisible();
  await expectTabCount(l, "Quests", "1 waiting");
  await card.getByLabel("Assign Agnes's request to").selectOption({ label: "quest-lead" });
  await expect(card.getByText("Assigned to quest-lead")).toBeVisible();
  await p.reload();
  await expect(request.getByText("Being worked on")).toBeVisible();

  // Built from the request as Complex 2, with the book's numbers as a guide.
  await card.getByRole("button", { name: "Build a quest" }).click();
  await l.getByLabel("Quest name").fill("The Lost Journal");
  await l.getByLabel("Category").selectOption("complex");
  await l.getByLabel("Difficulty").selectOption("2");
  await expect(l.getByText("The book gives this 4 requirements and 2 scenarios.", { exact: false })).toBeVisible();
  // Four requirements: "Medicine 3 or Science (Biology)" as it is built; then, on its page,
  // "Expend Elite 6 (High Society)", an aspect with an alternative, and words.
  const adding = l.getByRole("group", { name: "New requirement" });
  const first = (n: number) => adding.getByRole("group", { name: `Alternative ${n}` });
  await first(1).getByLabel("Name").fill("Medicine");
  await first(1).getByLabel("Rating").fill("3");
  await adding.getByRole("button", { name: "Add an alternative" }).click();
  await first(2).getByLabel("Name").fill("Science");
  await first(2).getByLabel("Specialisation").fill("Biology");
  await adding.getByRole("button", { name: "Add requirement" }).click();
  await expect(l.getByText("It has 1 requirement so far.", { exact: false })).toBeVisible();
  await l.getByRole("button", { name: "Build the quest" }).click();
  await expect(l.getByRole("heading", { name: "The Lost Journal" })).toBeVisible();
  await expect(l.getByText("Complex 2 · Leader: Agnes", { exact: false })).toBeVisible();
  const builder = l.getByRole("form", { name: "New requirement" });
  const alternative = (n: number) => builder.getByRole("group", { name: `Alternative ${n}` });
  const requirement = (n: number) => l.getByRole("listitem", { name: `Requirement ${n}` });
  await expect(requirement(1).getByText("Medicine 3 or Science (Biology)", { exact: true })).toBeVisible();
  await alternative(1).getByLabel("Kind").selectOption({ label: "Expend influence" });
  await alternative(1).getByLabel("Level").fill("6");
  await alternative(1).getByLabel("Area").fill("High Society");
  await builder.getByRole("button", { name: "Add requirement" }).click();
  await expect(requirement(2).getByText("Expend Elite 6 (High Society)", { exact: true })).toBeVisible();
  await alternative(1).getByLabel("Kind").selectOption({ label: "A clan, bloodline or sect" });
  await alternative(1).getByLabel("Name").fill("Brujah");
  await builder.getByRole("button", { name: "Add an alternative" }).click();
  await alternative(2).getByLabel("Name").fill("Politics");
  await builder.getByRole("button", { name: "Add requirement" }).click();
  await expect(requirement(3).getByText("Brujah (clan) or Politics 1", { exact: true })).toBeVisible();
  await alternative(1).getByLabel("Kind").selectOption({ label: "Something else, in words" });
  await alternative(1).getByLabel("Text").fill("Access to Miles' journal");
  await builder.getByRole("button", { name: "Add requirement" }).click();
  await expect(requirement(4).getByText("Access to Miles' journal", { exact: true })).toBeVisible();
  // Checked against the party's sheets: Agnes has Medicine 3, but no Elite.
  await expect(requirement(1).getByText("Medicine 3: Agnes meets it now")).toBeVisible();
  await expect(requirement(2).getByText("Expend Elite 6 (High Society): no one in the party meets it now")).toBeVisible();

  // Its two scenarios' text, written ahead; then the requirements are sent.
  await l.getByRole("button", { name: "Edit scenarios" }).click();
  await l.getByRole("group", { name: "Scenario 1" }).getByLabel("Success text").fill("You find the cellar beneath the chantry.");
  await l.getByRole("group", { name: "Scenario 2" }).getByLabel("Success text").fill("The journal is yours.");
  await l.getByRole("button", { name: "Save scenarios" }).click();
  // Until they are, the player is shown neither the quest nor its requirements.
  await p.reload();
  await expect(request).toBeVisible();
  await expect(p.getByText("The Lost Journal")).toHaveCount(0);
  await expect(p.getByText("Medicine 3 or Science (Biology)")).toHaveCount(0);
  await l.getByRole("button", { name: "Send requirements" }).click();
  await expect(l.getByText("Under way")).toBeVisible();
  await l.screenshot(shots("quest-staff"));

  // The player is told, sees the requirements, and shares the quest with Bram.
  await p.reload();
  await p.getByRole("button", { name: /^Notifications, \d+ waiting$/ }).click();
  await p.getByRole("button", { name: /The quest The Lost Journal for Agnes: its requirements are here/ }).click();
  await expect(p.getByRole("heading", { name: "The Lost Journal" })).toBeVisible();
  await expect(p.getByText("Expend Elite 6 (High Society)")).toBeVisible();
  await p.getByLabel("Share with").selectOption({ label: "Bram" });
  await p.getByRole("button", { name: "Share", exact: true }).click();

  // Bram's player sees it shared, and joins.
  const s = second.page;
  await s.goto(`/characters/${bram}`);
  await characterTab(s, "Quests");
  await s.getByRole("link", { name: "The Lost Journal" }).click();
  await expect(s.getByText("Shared with you", { exact: false })).toBeVisible();
  await s.getByRole("button", { name: "Join this quest" }).click();
  await expect(s.getByText("The party: Agnes, Bram")).toBeVisible();

  // The lead marks Expend Elite 6 met by Bram: it goes in the influence log.
  await l.reload();
  await expect(requirement(2).getByText("Expend Elite 6 (High Society): Bram meets it now")).toBeVisible();
  await requirement(2).getByLabel("Met by").selectOption({ label: "Bram" });
  await requirement(2).getByRole("button", { name: "Mark met" }).click();
  await expect(requirement(2).getByText("Met by Bram (logged as E1).", { exact: false })).toBeVisible();
  await l.goto(`/troupes/${troupeId}/influence-log`);
  await expect(l.getByRole("listitem", { name: "Entry E1" }).getByText("For the quest The Lost Journal")).toBeVisible();

  // Scenario 1's result, then scenario 2's: the quest is completed.
  await l.goBack();
  await l.getByRole("button", { name: "Send scenario 1's result" }).click();
  await expect(l.getByRole("listitem", { name: "Scenario 1" }).getByText("Scenario 1: passed")).toBeVisible();
  await l.getByRole("button", { name: "Send scenario 2's result" }).click();
  await expect(l.getByText("Completed", { exact: true })).toBeVisible();

  // The leader's player reads the results and tells the tale; the lead approves it.
  await p.reload();
  await expect(p.getByText("The journal is yours.")).toBeVisible();
  await expect(p.getByText(/Completed on .*, by Agnes, Bram\./)).toBeVisible();
  await p.getByLabel("The tale").fill("We went by night, and Bram called in a favour from the gala.");
  await p.locator("section", { has: p.getByRole("heading", { name: "Telling the Tale" }) }).getByRole("button", { name: "Save", exact: true }).click();
  await expect(p.getByText("Waiting for approval")).toBeVisible();
  await l.reload();
  await expect(l.getByLabel("The tale")).toHaveValue("We went by night, and Bram called in a favour from the gala.");
  await l.getByRole("button", { name: "Approve the tale" }).click();
  await expect(l.getByText("Approved", { exact: true })).toBeVisible();
  await s.reload();
  await expect(s.getByText("We went by night, and Bram called in a favour from the gala.")).toBeVisible();
  await expect(s.getByText("Approved", { exact: true })).toBeVisible();
  await s.screenshot(shots("quest-player"));
});

test("running a scenario: staff record a win, a tie and a loss for a Complex quest's party, it passes by the half rule, and the tie's Notoriety shows on Tobin's sheet with its end (#1378)", async ({ browser }) => {
  test.slow();
  const custodian = await person(browser, "qrun-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "qrun-lead");
  const players = [await person(browser, "qrun-ysolde"), await person(browser, "qrun-tobin"), await person(browser, "qrun-wren")];
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Trials ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  await backstoryOptional(custodian.page, troupeId);
  const l = lead.page;
  const send = async (url: string, data: object, status = 200) => {
    const response = await l.request.post(url, { headers, data });
    expect(response.status(), await response.text()).toBe(status);
    return response.json();
  };
  const disciplines: [string, number][] = [["Celerity", 2], ["Potence", 1], ["Presence", 1]];
  const ids: string[] = [];
  for (const [i, name] of ["Ysolde", "Tobin", "Wren"].entries()) {
    const p = players[i].page;
    const id = await builtVampire(p, name, "Brujah", { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]], disciplines });
    const asked = await p.request.post(`/api/characters/${id}/home-troupe`, { headers, data: { troupe_id: troupeId } });
    expect(asked.status(), await asked.text()).toBe(201);
    await send(`/api/approvals/${(await asked.json()).id}/approve`, {});
    ids.push(id);
  }
  const [ysolde, tobin, wren] = ids;
  // A Complex 1 quest led by Ysolde, sent, with Tobin and Wren in its party.
  const settings = await l.request.put(`/api/troupes/${troupeId}/quest-settings`, { headers, data: { enabled: true, requests_per_cycle: 1 } });
  expect(settings.status(), await settings.text()).toBe(200);
  const quest = await send(`/api/troupes/${troupeId}/quests`, { name: "The Drowned Chapel", category: "complex", difficulty: 1, leader_id: ysolde }, 201);
  await send(`/api/quests/${quest.id}/requirements`, { options: [{ kind: "text", text: "A boat by night" }] }, 201);
  await send(`/api/quests/${quest.id}/send`, {});
  await send(`/api/quests/${quest.id}/members`, { character_ids: [tobin, wren], joined: true });

  // Each member's test: Ysolde wins, Tobin ties and gains Notoriety; Wren loses, and Notoriety waits until every other has been.
  await l.goto(`/troupes/${troupeId}/quests/${quest.id}`);
  const form = l.getByRole("form", { name: "Run scenario 1" });
  const test1 = (name: string) => form.getByRole("group", { name: `${name}'s test` });
  // The leader, then the party in the order it was added (#1426): Wren's choices count Tobin's,
  // as he is listed above her, whatever order the database returns the members in.
  await expect(form.getByRole("group", { name: /'s test$/ }).locator(":scope > legend")).toHaveText(["Ysolde", "Tobin", "Wren"]);
  await test1("Ysolde").getByLabel("Test").selectOption("win");
  await test1("Tobin").getByLabel("Test").selectOption("tie");
  await test1("Tobin").getByLabel("Consequence").selectOption("notoriety");
  await test1("Wren").getByLabel("Test").selectOption("loss");
  await expect(test1("Wren").getByLabel("Consequence").locator('option[value="notoriety"]')).toBeDisabled();
  await test1("Wren").getByLabel("Consequence").selectOption("trouble_magnet");
  await expect(form.getByLabel("By the tests")).toHaveText("By the tests: 2 of 3 succeed: it passes.");
  await form.getByRole("button", { name: "Record scenario 1's tests" }).click();

  // It passes, the quest's only scenario, so it is completed; each test and its cost is listed.
  await expect(l.getByText("Completed", { exact: true })).toBeVisible();
  const tests = l.getByRole("listitem", { name: "Scenario 1" }).getByRole("list", { name: "Tests, run 1" });
  await expect(tests.getByRole("listitem")).toHaveText([
    "Ysolde won",
    /^Tobin tied · Gaining the flaw Notoriety for 60 days \(Notoriety until \d+ \w+ \d{4}\)$/,
    /^Wren lost · Gaining the flaw Trouble Magnet for 60 days \(Trouble Magnet until \d+ \w+ \d{4}\)$/,
  ]);

  // Tobin's player sees Notoriety on his sheet, ending in 60 days, and his own test on the quest.
  const t = players[1].page;
  await t.goto(`/characters/${tobin}`);
  const notoriety = t.getByRole("region", { name: "Conditions on Tobin" }).locator('li[data-condition="Notoriety"]');
  await expect(notoriety).toContainText(/Ends \d+ \w+ \d{4}/);
  await expect(notoriety).toContainText("Has the flaw Notoriety while it lasts");
  await t.goto(`/characters/${tobin}/quests/${quest.id}`);
  await expect(t.getByText(/^You tied: Gaining the flaw Notoriety for 60 days\. Notoriety until \d+ \w+ \d{4}\.$/)).toBeVisible();
});

test("a character's quests for staff: the lead storyteller opens Morgan, sees the quest she leads with its requirements, and follows it to the troupe's Quests", async ({ browser }) => {
  // #614: staff saw only a Projects tab on the character, not its quest.
  const custodian = await person(browser, "staffq-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "staffq-lead");
  const player = await person(browser, "staffq-player");
  const headers = { "X-Horatio": "1" };
  const send = async (p: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await p.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const sky = `Land of the Sky ${run}`;
  const troupeId = (await send(custodian.page, "POST", "/api/troupes", { name: sky, lead_handle: lead.handle })).id;
  await backstoryOptional(custodian.page, troupeId);
  const disciplines: [string, number][] = [["Animalism", 2], ["Fortitude", 1], ["Protean", 1]];
  const morgan = await builtVampire(player.page, "Morgan", "Gangrel", { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]], disciplines });
  const asked = await send(player.page, "POST", `/api/characters/${morgan}/home-troupe`, { troupe_id: troupeId });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
  await send(lead.page, "PUT", `/api/troupes/${troupeId}/quest-settings`, { enabled: true, requests_per_cycle: 1 });

  // The player asks; the lead answers with an Epic 2 quest, two requirements, one met, and sends it.
  const request = await send(player.page, "POST", `/api/characters/${morgan}/quest-requests`, { objective: "Locate Karsh" });
  const quest = await send(lead.page, "POST", `/api/troupes/${troupeId}/quests`, {
    name: "Dude, Where's My Warlord?",
    category: "epic",
    difficulty: 2,
    request_id: request.id,
  });
  await send(lead.page, "POST", `/api/quests/${quest.id}/requirements`, { options: [{ kind: "aspect", aspect: "clan", name: "Gangrel" }] });
  const built = await send(lead.page, "POST", `/api/quests/${quest.id}/requirements`, { options: [{ kind: "text", text: "Expend an Elder Games action" }] });
  const words = built.requirements.find((r: { label: string }) => r.label === "Expend an Elder Games action");
  await send(lead.page, "POST", `/api/quests/${quest.id}/requirements/${words.id}/met`, { character_id: morgan });
  await send(lead.page, "POST", `/api/quests/${quest.id}/send`);

  // On Morgan's page the lead has a Quests tab beside Projects.
  const l = lead.page;
  await l.goto(`/characters/${morgan}`);
  await characterTab(l, "Quests");
  const row = l.getByRole("listitem").filter({ has: l.getByRole("link", { name: "Dude, Where's My Warlord?" }) });
  await expect(row.getByText("Epic 2 · Under way · Leader · 1 of 2 requirements met", { exact: false })).toBeVisible();
  await expect(l.getByRole("button", { name: /Ask for a quest/ })).toHaveCount(0);
  const asking = l.getByRole("listitem", { name: "Quest request" });
  await expect(asking.getByText("Locate Karsh")).toBeVisible();
  await expect(asking.getByRole("link", { name: "Open the quest in the troupe's Quests" })).toBeVisible();

  // The quest, with each requirement met or not, and the way to where staff manage it.
  await row.getByRole("link", { name: "Dude, Where's My Warlord?" }).click();
  await expect(l.getByRole("heading", { name: "Dude, Where's My Warlord?" })).toBeVisible();
  await expect(l.getByText("○ Gangrel (clan)")).toBeVisible();
  await expect(l.getByText("✓ Expend an Elder Games action")).toBeVisible();
  await expect(l.getByText("(met by Morgan)")).toBeVisible();
  await expect(l.getByRole("button", { name: "Join this quest" })).toHaveCount(0);
  await l.getByRole("link", { name: "Manage it in the troupe's Quests" }).click();
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupeId}/quests/${quest.id}$`));
  await expect(l.getByRole("button", { name: "Send scenario 1's result" })).toBeVisible();

  // Under the troupe's Quests, the trail back to them (#1344): above a quest and the list of
  // quests, but not the requests, where the tab opens. Back returns to the page before.
  await expectTrail(l, [sky, "Quests"]);
  const parts = l.locator("main").getByRole("navigation", { name: "Quests", exact: true });
  await parts.getByRole("link", { name: "Quests", exact: true }).click();
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupeId}/quests/all$`));
  await expect(l.getByRole("link", { name: "Dude, Where's My Warlord?" })).toBeVisible();
  await expectTrail(l, [sky, "Quests"]);
  await parts.getByRole("link", { name: "Requests" }).click();
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupeId}/quests$`));
  await expectTrail(l, []);
  await l.goBack();
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupeId}/quests/all$`));
  await expectTrail(l, [sky, "Quests"]);
});

test("staff tag a quest with the setting's themes and moods, The setting tab lists it under each, and removing a theme takes its tag off (#880)", async ({ browser }) => {
  const custodian = await person(browser, "questtag-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "questtag-lead");
  await custodian.page.reload();
  const headers = { "X-Horatio": "1" };
  const send = async (p: Page, method: "POST" | "PUT" | "DELETE", url: string, data: object = {}) => {
    const response = await p.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const troupeId = (await send(custodian.page, "POST", "/api/troupes", { name: `Tagged Quests Court ${run}`, lead_handle: lead.handle })).id;
  const l = lead.page;
  await send(l, "PUT", `/api/troupes/${troupeId}/quest-settings`, { enabled: true, requests_per_cycle: 1 });
  const setting = await send(l, "POST", `/api/troupes/${troupeId}/setting/entries`, { kind: "theme", name: "Revenge", description: "" });
  await send(l, "POST", `/api/troupes/${troupeId}/setting/entries`, { kind: "mood", name: "Desperate", description: "" });
  const revenge: string = setting.themes[0].id;
  const quest = await send(l, "POST", `/api/troupes/${troupeId}/quests`, { name: "The Burned Chantry" });

  // In the quest's overview, the lead tags it with both.
  await l.goto(`/troupes/${troupeId}/quests/${quest.id}`);
  const tags = l.getByRole("group", { name: "Themes and moods" });
  await tags.getByRole("button", { name: "Tag it" }).click();
  await tags.getByRole("button", { name: "Revenge" }).click();
  await tags.getByRole("button", { name: "Desperate" }).click();
  await tags.getByRole("button", { name: "Save tags" }).click();
  await expect(tags.getByRole("button", { name: "Edit tags" })).toBeVisible();
  await expect(tags).toContainText("Revenge");
  await expect(tags).toContainText("Desperate");
  await expect(l.getByText("questtag-lead tagged it: Revenge, Desperate")).toBeVisible();

  // The setting tab lists it under each, as a link back to it.
  await l.goto(`/troupes/${troupeId}/setting`);
  const touched = l.getByRole("list", { name: "Themes and moods touched" });
  await expect(touched.getByRole("listitem", { name: "Revenge" })).toContainText("1 quest");
  await expect(touched.getByRole("listitem", { name: "Desperate" }).getByRole("link", { name: "The Burned Chantry" })).toHaveAttribute("href", `/troupes/${troupeId}/quests/${quest.id}`);

  // Removing the theme from the setting takes its tag off the quest.
  await send(l, "DELETE", `/api/troupes/${troupeId}/setting/entries/${revenge}`);
  await l.goto(`/troupes/${troupeId}/quests/${quest.id}`);
  await expect(l.getByRole("group", { name: "Themes and moods" })).toContainText("Desperate");
  await expect(l.getByRole("group", { name: "Themes and moods" })).not.toContainText("Revenge");
});

test("quests in downtime: a Quest action joins a Downtime Only quest, one result answers both members, and it goes out with the delivery", async ({ browser }) => {
  test.slow();
  const custodian = await person(browser, "qdt-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "qdt-lead");
  const leader = await person(browser, "qdt-leader");
  const joiner = await person(browser, "qdt-joiner");
  const idler = await person(browser, "qdt-idler");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Downtime Questers ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const build = async (page: Page, name: string) => {
    const { id } = await send(page, "POST", "/api/characters", { splat: "vampire", name });
    await send(page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
    const picks: Record<string, [string, number][]> = {
      attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
      focus_physicals: [["Strength", 1]],
      focus_mentals: [["Wits", 1]],
      focus_socials: [["Charisma", 1]],
      skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
      backgrounds: [["Fame", 3], ["Resources", 2], ["Generation", 1]],
      disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
    };
    for (const [category, list] of Object.entries(picks))
      await send(page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
    await send(page, "POST", `/api/characters/${id}/creation/complete`);
    const asked = await send(page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
    await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
    return id as string;
  };
  const agnes = await build(leader.page, "Agnes");
  const bram = await build(joiner.page, "Bram");
  const cara = await build(idler.page, "Cara");

  // Quests on; a Complex 2 quest for Agnes, Downtime Only, sent and shared with Bram.
  await send(lead.page, "PUT", `/api/troupes/${troupe.id}/quest-settings`, { enabled: true, requests_per_cycle: 1 });
  const quest = await send(lead.page, "POST", `/api/troupes/${troupe.id}/quests`, {
    name: "The Drowned Archive",
    category: "complex",
    difficulty: 2,
    downtime_only: true,
    leader_id: agnes,
    scenarios: [{ success_text: "You find the cellar beneath the chantry." }, { success_text: "The archive is yours." }],
  });
  await send(lead.page, "POST", `/api/quests/${quest.id}/requirements`, { options: [{ kind: "text", text: "A boat at night" }] });
  await send(lead.page, "POST", `/api/quests/${quest.id}/send`);
  await send(leader.page, "POST", `/api/characters/${agnes}/quests/${quest.id}/share`, { character_ids: [bram] });
  // Cara is in the party too, but will put in no Quest action.
  await send(lead.page, "POST", `/api/quests/${quest.id}/members`, { character_ids: [cara], joined: true });

  // A new cycle's form has the Quest action, spending a general action.
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Flood month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/form`);
  const form = l.locator("section").filter({ has: l.getByRole("heading", { name: "Quest action" }) });
  await expect(form.getByLabel("Spends")).toHaveValue("general");

  // Bram's player picks the quest shared with him, says what he does, and submits: he joins it.
  const b = joiner.page;
  await b.goto(`/characters/${bram}/downtime`);
  const card = b.locator("section").filter({ has: b.getByRole("heading", { name: "Quest", exact: true }) });
  await card.getByRole("button", { name: /Add an action/ }).click();
  await expect(card.getByLabel("Which quest").locator("option", { hasText: "The Drowned Archive: Complex 2 · Downtime only · scenario 1 of 2 · choosing it joins the party" })).toHaveCount(1);
  await card.getByLabel("Which quest").selectOption(quest.id);
  await card.getByLabel("Quest", { exact: true }).fill("Bram rows out to the flooded chantry.");
  await b.getByRole("button", { name: "Submit downtime" }).click();
  await expect(b.getByText("Submitted", { exact: true })).toBeVisible();
  await expect(b.getByText("1 / 3")).toBeVisible();
  await b.goto(`/characters/${bram}/quests/${quest.id}`);
  await expect(b.getByText("The party: Agnes, Bram")).toBeVisible();
  await expect(b.getByText("Complex 2 · Downtime only", { exact: false })).toBeVisible();

  // Agnes puts in hers too; the cycle closes.
  const agnesForm = await (await leader.page.request.get(`/api/characters/${agnes}/downtime`)).json();
  const question = agnesForm.questions.find((q: { kind: string }) => q.kind === "quest");
  await send(leader.page, "PUT", `/api/characters/${agnes}/downtime/answers`, {
    answers: [{ question_id: question.id, body: "Agnes bribes the ferryman.", structured: { quest_id: quest.id } }],
  });
  await send(leader.page, "POST", `/api/characters/${agnes}/downtime/submit`);
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/close`, { add_to_ceiling: false });

  // The lead answers beside the quest: one success, and both responses show it.
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/responses`);
  const forAgnes = l.getByRole("region", { name: "Quest: The Drowned Archive" }).first();
  await expect(forAgnes.getByText("Complex 2 · Downtime only · Scenario 1 of 2")).toBeVisible();
  await expect(forAgnes.getByText("Still to meet: A boat at night")).toBeVisible();
  await expect(forAgnes.getByText("Also put in a Quest action: Bram.")).toBeVisible();
  // Nothing's Simple: Cara, in the party with no Quest action, shows as not having spent one.
  await expect(forAgnes.getByText("Not spent the action this scenario needs: Cara.", { exact: false })).toBeVisible();
  await expect(forAgnes.getByLabel("What the party is told")).toHaveValue("You find the cellar beneath the chantry.");
  await forAgnes.getByRole("button", { name: "Record scenario 1's result" }).click();
  await expect(l.getByText("Scenario 1: passed, recorded here; it goes out with this cycle's delivery.")).toHaveCount(2);
  await expect(l.getByLabel("Response to Agnes")).toHaveValue(/You find the cellar beneath the chantry\./);
  await expect(l.getByLabel("Response to Bram")).toHaveValue(/You find the cellar beneath the chantry\./);
  await l.screenshot(shots("quest-downtime-responses"));

  // Nothing reaches the party before the delivery.
  await b.reload();
  await expect(b.getByText(/^The party: Agnes, Bram/)).toBeVisible();
  await expect(b.getByText("Scenario 1: passed")).toHaveCount(0);

  // The delivery sends it, and the quest moves on to scenario 2, still for downtime only.
  // Their feeding is still to answer, so both are partly written; the lead sends them anyway.
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/delivery`);
  await l.getByLabel("Also deliver the 2 partly written, with what's written so far").check();
  await l.getByRole("button", { name: "Deliver 2 downtimes" }).click();
  await expect(l.getByText("Delivered 2 downtimes.", { exact: false })).toBeVisible();
  await b.reload();
  await expect(b.getByText("Scenario 1: passed")).toBeVisible();
  await b.goto(`/characters/${bram}/results`);
  await expect(b.getByText("The Drowned Archive, scenario 1: passed.", { exact: false })).toBeVisible();
  await b.screenshot(shots("quest-downtime-results"));
  // Cara, who put in no action, hears the result as the quest's news at the same delivery.
  await idler.page.goto(`/characters/${cara}/quests/${quest.id}`);
  await expect(idler.page.getByText("Scenario 1: passed")).toBeVisible();
  await l.goto(`/troupes/${troupe.id}/quests/${quest.id}`);
  await expect(l.getByText("In Flood month: Quest actions from Agnes, Bram.")).toBeVisible();
  await expect(l.getByRole("listitem", { name: "Scenario 2" }).getByText("Downtime only: its result is recorded from a Quest action", { exact: false })).toBeVisible();
  await expect(l.getByRole("button", { name: "Send scenario 2's result" })).toHaveCount(0);
});

test("a coterie's shared Haven: staff set it up, a player logs a use, and the other sharer reads it in the log", async ({ browser }) => {
  const custodian = await person(browser, "share-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "share-lead");
  const first = await person(browser, "share-first");
  const second = await person(browser, "share-second");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Shared Roof ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);

  // Agnes and Bram, both at home in the troupe.
  const build = async (page: Page, name: string) => {
    const { id } = await send(page, "POST", "/api/characters", { splat: "vampire", name });
    await send(page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
    const picks: Record<string, [string, number][]> = {
      attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
      focus_physicals: [["Strength", 1]],
      focus_mentals: [["Wits", 1]],
      focus_socials: [["Charisma", 1]],
      skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
      backgrounds: [["Fame", 3], ["Haven", 2], ["Generation", 1]],
      disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
    };
    for (const [category, list] of Object.entries(picks))
      await send(page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
    await send(page, "POST", `/api/characters/${id}/creation/complete`);
    const asked = await send(page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
    await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
    return id as string;
  };
  const agnes = await build(first.page, "Agnes");
  const bram = await build(second.page, "Bram");

  // The lead sets up the coterie's Haven: Agnes puts in 2 dots, Bram 1.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}`);
  await troupeTab(l, "Shared backgrounds");
  await l.getByRole("button", { name: "Set up a shared background" }).click();
  const setUp = l.getByRole("form", { name: "Set up a shared background" });
  await setUp.getByLabel("Name").fill("The coterie's Haven");
  await expect(setUp.getByLabel("Background")).toHaveValue("Haven");
  await setUp.getByLabel("What it gives (optional)").fill("Security, Guards");
  await setUp.getByLabel("Character 1", { exact: true }).selectOption({ label: "Agnes" });
  await setUp.getByLabel("Dots 1", { exact: true }).fill("2");
  await setUp.getByRole("button", { name: "Add a character" }).click();
  await setUp.getByLabel("Character 2", { exact: true }).selectOption({ label: "Bram" });
  await setUp.getByRole("button", { name: "Set up" }).click();
  await expect(l.getByRole("heading", { name: "The coterie's Haven" })).toBeVisible();
  await expect(l.getByText("3 of 5 dots")).toBeVisible();
  await expect(l.getByLabel("Sharing it")).toHaveText("Sharing it: Agnes 2 dots, Bram 1 dot.");
  await expect(l.getByText(/A record only: nothing logged here changes a rating/)).toBeVisible();

  // Agnes's player finds it on her page, and logs drawing on it.
  const a = first.page;
  await a.goto(`/characters/${agnes}`);
  await characterTab(a, "Shared backgrounds");
  await expect(a.getByRole("heading", { name: "The coterie's Haven" })).toBeVisible();
  await expect(a.getByRole("button", { name: "Log dots" })).toHaveCount(0);
  await a.getByRole("button", { name: "Log a use" }).click();
  const use = a.getByRole("form", { name: "Log a use" });
  await expect(use.getByLabel("Who drew on it")).toHaveValue(agnes);
  await use.getByLabel("What for").fill("Hiding from the hunters for the day");
  await use.getByRole("button", { name: "Log use" }).click();
  const log = a.getByRole("list", { name: "The coterie's Haven log" });
  await expect(log.getByRole("listitem").first()).toContainText("Agnes drew on it");
  await expect(log.getByRole("listitem").first()).toContainText("Hiding from the hunters for the day");
  await a.screenshot(shots("shared-background"));

  // Bram's player reads it in the same log, but cannot take Agnes's use off it.
  const b = second.page;
  await b.goto(`/characters/${bram}/shared`);
  const his = b.getByRole("list", { name: "The coterie's Haven log" });
  await expect(his.getByRole("listitem").first()).toContainText("Hiding from the hunters for the day");
  await expect(his.getByRole("listitem").first()).toContainText("logged by share-first");
  await expect(his.getByRole("listitem").first().getByRole("button", { name: "Delete" })).toHaveCount(0);

  // The lead logs Bram taking his dot out; the total follows the log.
  await l.reload();
  await expect(l.getByRole("list", { name: "The coterie's Haven log" }).getByRole("listitem").first()).toContainText("Agnes drew on it");
  await l.getByRole("button", { name: "Log dots" }).click();
  const dots = l.getByRole("form", { name: "Log dots" });
  await dots.getByLabel("Dots", { exact: true }).selectOption("Taken out");
  await dots.getByLabel("Who").selectOption({ label: "Bram (1 dot)" });
  await dots.getByLabel("Note (optional)").fill("Left the coterie");
  await dots.getByRole("button", { name: "Log dots" }).click();
  await expect(l.getByText("2 of 5 dots")).toBeVisible();
  await expect(l.getByLabel("Sharing it")).toHaveText("Sharing it: Agnes 2 dots. Took their dots out: Bram.");
});

test("the troupe's locations: a storyteller adds the Grove Arcade, is refused an eleventh quality, adds a secret negative, and a narrator never sees them", async ({ browser }) => {
  const custodian = await person(browser, "loc-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "loc-lead");
  const owner = await person(browser, "loc-owner");
  const narrator = await person(browser, "loc-narrator");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Grove Court ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  await send(lead.page, "PUT", `/api/troupes/${troupe.id}/staff`, { handle: narrator.handle, role: "narrator" });

  // Agnes, at home in the troupe, will control it.
  const { id: agnes } = await send(owner.page, "POST", "/api/characters", { splat: "vampire", name: "Agnes Grove" });
  await send(owner.page, "PUT", `/api/characters/${agnes}/traits`, { category: "clan", name: "Brujah", rating: null });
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
    await send(owner.page, "PUT", `/api/characters/${agnes}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
  await send(owner.page, "POST", `/api/characters/${agnes}/creation/complete`);
  const asked = await send(owner.page, "POST", `/api/characters/${agnes}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);

  // The lead adds the Grove Arcade: prestige 5, with ten qualities.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}`);
  await troupeTab(l, "Locations");
  // Nothing to filter yet: what goes here and how to start, and no filters.
  await expect(l.getByText("No locations yet.")).toBeVisible();
  await expect(l.getByText(/Start with Add a location/)).toBeVisible();
  await expect(l.getByLabel("Search locations")).toHaveCount(0);
  await expect(l.getByLabel("Quality")).toHaveCount(0);
  await l.getByRole("button", { name: "Add a location" }).click();
  const add = l.getByRole("form", { name: "Add a location" });
  await add.getByLabel("Name", { exact: true }).fill("Grove Arcade");
  await add.getByLabel("Type").selectOption("prestige");
  await add.getByLabel("Rating").selectOption("5");
  for (const quality of ["Size", "Guards", "Location", "Staff", "Profitable", "Profitable", "Historic", "Fancy", "Luxury", "Haunt"])
    await add.getByLabel("Add a quality").selectOption(quality);
  await expect(add.getByText("Qualities · 10 of 10")).toBeVisible();
  await add.getByLabel("Address", { exact: true }).fill("1 Page Ave, Asheville");
  await add.getByLabel("Feeding block").fill("The Rack");
  await add.getByLabel("Influence", { exact: true }).selectOption("elite");
  await add.getByLabel("Influence area").fill("Commercial Industry");
  await add.getByLabel("Control", { exact: true }).selectOption("controlled");
  await add.getByRole("combobox", { name: "Controller" }).fill("Agnes");
  await add.getByRole("listbox", { name: "Characters" }).getByRole("option", { name: /Agnes Grove/ }).click();
  await add.getByRole("button", { name: "Add location" }).click();
  await expect(l.getByRole("heading", { name: "Grove Arcade" })).toBeVisible();
  await expect(l.getByText("Prestige 5 · 10 of 10 qualities")).toBeVisible();
  await expect(l.getByText("Commercial Industry (Elite)")).toBeVisible();

  // An eleventh quality is refused, with the reason.
  await l.getByRole("button", { name: "Edit" }).click();
  const edit = l.getByRole("form", { name: "Edit Grove Arcade" });
  await edit.getByLabel("Add a quality").selectOption("Isolated");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit.getByRole("alert")).toHaveText(/A prestige 5 location has at most 10 qualities .*p\. 121.*this one would have 11\./);

  // Hunters watch it, kept secret from Agnes's player.
  await edit.getByRole("button", { name: "Remove Isolated" }).click();
  await edit.getByRole("button", { name: "Add a negative quality" }).click();
  await edit.getByLabel("Negative quality").selectOption("Compromised");
  await edit.getByLabel("Secret from the controller").check();
  await edit.getByLabel("Who is behind Compromised").fill("hunters");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(l.getByText("Compromised ×1", { exact: true })).toBeVisible();
  await expect(l.getByText("Secret", { exact: true })).toBeVisible();
  await expect(l.getByText(/changed Grove Arcade: negatives \+Compromised ×1, secret \(hunters\)/)).toBeVisible();
  await l.screenshot(shots("location"));

  // Back on the list, now with filters, it's found by its quality.
  await l.getByRole("link", { name: "← All locations" }).click();
  await expect(l.getByLabel("Search locations")).toBeVisible();
  await l.getByLabel("Quality").selectOption("Haunt");
  const row = l.getByRole("table", { name: "Locations" }).getByRole("row").filter({ has: l.getByRole("link", { name: "Grove Arcade" }) });
  await expect(row).toContainText("Prestige 5");
  await expect(row).toContainText("Compromised ×1 (secret)");

  // Its ⋯ changes it in a dialog, without leaving the list: the lead locks it.
  const actions = row.getByRole("button", { name: "Actions for Grove Arcade" });
  await actions.click();
  await l.getByRole("menuitem", { name: "Edit…" }).click();
  const dialog = l.getByRole("dialog", { name: "Edit Grove Arcade" });
  await dialog.getByLabel("Locked").check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(l.getByText("Grove Arcade saved.")).toBeVisible();
  await expect(actions).toBeFocused();
  await expect(row.getByText("Locked", { exact: true }).filter({ visible: true })).toBeVisible();
  await l.getByLabel("Locked", { exact: true }).selectOption("locked");
  await expect(row).toBeVisible();
  const wide = await l.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wide).toBeLessThanOrEqual(0);
  await expect(l.getByText("Grove Arcade saved.")).toBeHidden();
  await l.screenshot(shots("locations"));
  await l.getByLabel("Quality").selectOption("Workshop");
  await expect(l.getByText("No locations match.")).toBeVisible();

  // Agnes's Haven: with the Security skill, Security doesn't use one of her two dots (#681).
  await l.getByRole("button", { name: "Add a location" }).click();
  const haven = l.getByRole("form", { name: "Add a location" });
  await haven.getByLabel("Name", { exact: true }).fill("Grove Loft");
  await haven.getByLabel("Type").selectOption("haven");
  await haven.getByLabel("A Haven of").selectOption({ label: "Agnes Grove (Haven 2)" });
  for (const advantage of ["Library", "Luxury", "Security"]) await haven.getByRole("checkbox", { name: new RegExp(`^${advantage}`) }).check();
  await expect(haven.getByText("Free with Security")).toBeVisible();
  await expect(haven.getByText("one for each dot of Haven · 2 of 2, plus Security free")).toBeVisible();
  await haven.getByRole("button", { name: "Add location" }).click();
  await expect(l.getByRole("heading", { name: "Grove Loft" })).toBeVisible();
  await expect(l.getByText("(free with Security)")).toBeVisible();

  // The sheet shows staff how many Agnes controls, of how many she may: her Haven isn't counted.
  await l.goto(`/characters/${agnes}`);
  await expect(l.getByText(/Controls 1 of 5 locations/)).toBeVisible();

  // Neither the narrator nor Agnes's player sees the list.
  const n = narrator.page;
  await n.goto(`/troupes/${troupe.id}`);
  // On a phone the tabs are in the troupe's menu, not on the page until it is opened.
  const tabs = isPhone(n) ? await openSections(n) : n.locator("main").getByRole("navigation", { name: "Troupe", exact: true });
  await expect(tabs.getByRole("link", { name: "My work", exact: true })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Locations", exact: true })).toHaveCount(0);
  expect((await n.request.get(`/api/troupes/${troupe.id}/locations`)).status()).toBe(403);
  expect((await owner.page.request.get(`/api/troupes/${troupe.id}/locations`)).status()).toBe(403);
  await owner.page.goto(`/characters/${agnes}`);
  await expect(owner.page.getByRole("heading", { name: "Attributes", exact: true })).toBeVisible();
  await expect(owner.page.getByText(/Controls 1 of 5 locations/)).toHaveCount(0);
});

test("a breach of Elysium: the lead records one at the Opera House, its violator is Disgraced for a year and a day, it is never an Elysium again, and 30 days unpunished disgrace the residents (#1381)", async ({ browser }) => {
  test.slow();
  const custodian = await person(browser, "breach-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "breach-lead");
  const owner = await person(browser, "breach-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Opera Court ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);

  // Two Camarilla Brujah at home in the troupe: Hopper, who will frenzy, and Mireille.
  const build = async (name: string) => {
    const { id } = await send(owner.page, "POST", "/api/characters", { splat: "vampire", name });
    await send(owner.page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
    await send(owner.page, "PUT", `/api/characters/${id}/traits`, { category: "sect", name: "Camarilla", rating: null });
    const picks: Record<string, [string, number][]> = {
      attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
      focus_physicals: [["Strength", 1]],
      focus_mentals: [["Wits", 1]],
      focus_socials: [["Charisma", 1]],
      skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
      backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
      disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
    };
    for (const [category, list] of Object.entries(picks))
      await send(owner.page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
    await send(owner.page, "POST", `/api/characters/${id}/creation/complete`);
    const asked = await send(owner.page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
    await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
    return id as string;
  };
  const hopper = await build("Hopper Vane");
  const mireille = await build("Mireille Dost");
  const opera = await send(lead.page, "POST", `/api/troupes/${troupe.id}/locations`, { name: "The Fox Opera House", rating: 3, elysium_since: 2026, qualities: [{ name: "Soothing", detail: "" }] });

  // The lead records the breach, 40 days ago and in public.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/locations/${opera.id}`);
  const breaches = l.locator("section").filter({ has: l.getByRole("heading", { name: "Breaches of Elysium" }) });
  await expect(breaches.getByText(/^None\. A breach ends its Elysium for good/)).toBeVisible();
  await breaches.getByRole("button", { name: "Record a breach" }).click();
  const form = l.getByRole("form", { name: "Record a breach" });
  await form.getByRole("combobox", { name: "Who breached it" }).fill("Hopper");
  await l.getByRole("listbox", { name: "Characters" }).getByRole("option", { name: /Hopper Vane/ }).click();
  await form.getByLabel("When").fill(new Date(Date.now() - 40 * 24 * 60 * 60_000).toISOString().slice(0, 10));
  await form.getByRole("checkbox", { name: "The Kindred public knows of it" }).check();
  await form.getByLabel("What happened (optional)").fill("Frenzied at the interval");
  await l.screenshot(shots("breach-record"));
  await form.getByRole("button", { name: "Record the breach" }).click();
  await l.getByRole("dialog").getByRole("button", { name: "Record the breach" }).click();

  // The site is no Elysium now, and never will be again.
  const breach = breaches.getByRole("listitem");
  await expect(breach).toContainText(/Breached on .* by Hopper Vane, in public\./);
  await expect(l.getByText("Breached: never an Elysium again (MET: VTM p. 386)")).toBeVisible();
  await expect(breaches.getByRole("button", { name: "Record a breach" })).toHaveCount(0);
  const again = await l.request.patch(`/api/locations/${opera.id}`, { headers, data: { elysium_since: 2026 } });
  expect(again.status()).toBe(422);
  expect((await again.json()).detail).toMatch(/can never be an Elysium again/);

  // Hopper holds Disgraced for a year and a day.
  await l.goto(`/characters/${hopper}/status`);
  const status = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status", exact: true }) });
  await expect(status.getByRole("listitem", { name: "Disgraced" })).toContainText("from Breach of Elysium at The Fox Opera House");

  // 30 days have passed unpunished: the lead disgraces the domain's residents for three months.
  await l.goto(`/troupes/${troupe.id}/locations/${opera.id}`);
  await expect(breach).toContainText("30 days have passed with no punishment.");
  await l.screenshot(shots("breach-unpunished"));
  await breach.getByRole("button", { name: "Disgrace the residents: 3 months" }).click();
  await l.getByRole("dialog").getByRole("button", { name: "Disgrace them for 3 months" }).click();
  await expect(breach).toContainText(/Unpunished: the residents gained Disgraced for 3 months/);
  await l.goto(`/characters/${mireille}/status`);
  await expect(status.getByRole("listitem", { name: "Disgraced" })).toContainText("from Breach of Elysium at The Fox Opera House");
});

test("on a phone the Locations tab folds into blocks, nothing sideways with 20 long names; from lg up it is a table (#914)", async ({ browser }) => {
  const custodian = await person(browser, "lfold914-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "lfold914-lead");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Map of Long Names ${run}`, lead_handle: lead.handle });
  const l = lead.page;
  // Twenty long names, one a single word longer than a phone is wide.
  const names = Array.from({ length: 20 }, (_, i) =>
    i === 0 ? "Wolfeschlegelsteinhausenbergerdorffvoralternwarengewissenhaft" : `Bartholomew Featherstonehaugh-Cholmondeley of Wolverhampton ${i + 1}`,
  );
  // Twenty locations, each with a long controller, influence area and address: the first is the long word.
  for (const name of names)
    await send(l, "POST", `/api/troupes/${troupe.id}/locations`, {
      name,
      rating: 3,
      control: "named",
      controller_name: `The Most Honourable Marchioness of ${name}`,
      influence_type: "elite",
      influence_area: "High Society and the Featherstonehaugh-Cholmondeley Charitable Foundations",
      address: `${name}, Upper Wolverhampton Embankment, behind the disused Victorian waterworks`,
      locked: true,
    });
  const phone = test.info().project.name === "phone";
  // The narrowest phone the review measured.
  if (phone) await l.setViewportSize({ width: 375, height: 800 });
  // Against the viewport, not innerWidth: a phone widens its layout to fit what is too wide.
  const sideways = async () => (await l.evaluate(() => document.documentElement.scrollWidth)) - l.viewportSize()!.width;

  await l.goto(`/troupes/${troupe.id}/locations`);
  const list = l.getByRole("table", { name: "Locations" });
  await expect(list.locator("tbody tr")).toHaveCount(20);
  const first = list.getByRole("row", { name: names[0], exact: true });
  await expect(first.getByRole("link", { name: names[0] })).toBeVisible();
  expect(await sideways()).toBe(0);
  // From lg up a table, its headings showing; on a phone what the columns show folds under the name, each with what it is.
  if (phone) await expect(first.getByText("Controller:", { exact: true })).toBeVisible();
  else await expect(list.getByRole("columnheader", { name: "Controller" })).toBeVisible();
  await expect(first.getByText("Locked", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(first.getByRole("button", { name: `Actions for ${names[0]}` })).toBeVisible();
  await l.screenshot(shots("locations-long-names"));
});

test("a player's own Haven: Nell names it from her sheet, Security comes free with the skill, and the lead sees it on the troupe's list", async ({ browser }) => {
  const custodian = await person(browser, "hav-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "hav-lead");
  const owner = await person(browser, "hav-owner");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Haven Court ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);

  // Nell, at home in the troupe, with Haven 2 and the Security skill.
  const { id: nell } = await send(owner.page, "POST", "/api/characters", { splat: "vampire", name: "Nell Bellhouse" });
  await send(owner.page, "PUT", `/api/characters/${nell}/traits`, { category: "clan", name: "Brujah", rating: null });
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
    await send(owner.page, "PUT", `/api/characters/${nell}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
  await send(owner.page, "POST", `/api/characters/${nell}/creation/complete`);
  const asked = await send(owner.page, "POST", `/api/characters/${nell}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);

  // Under the Haven row of her sheet, Nell puts her Haven on the list.
  const o = owner.page;
  await o.goto(`/characters/${nell}`);
  const panel = o.getByRole("region", { name: "Your Haven" });
  await panel.getByRole("button", { name: "Name your Haven and choose its advantages" }).click();
  const dialog = o.getByRole("dialog", { name: "Your Haven" });
  await dialog.getByLabel("Name", { exact: true }).fill("The Bell Tower");
  await dialog.getByLabel("Description").fill("A disused bell tower over the river.");
  await dialog.getByLabel("Address", { exact: true }).fill("1 Church St");
  await dialog.getByRole("checkbox", { name: /^Library/ }).check();
  await dialog.getByRole("checkbox", { name: /^Security/ }).check();
  await expect(dialog.getByText("1 of 2 dots used, plus Security free")).toBeVisible();
  await dialog.getByRole("checkbox", { name: /^Luxury/ }).check();
  await expect(dialog.getByText("2 of 2 dots used, plus Security free")).toBeVisible();
  // Her two dots are used: another that needs one can't be ticked.
  await expect(dialog.getByRole("checkbox", { name: /^Size/ })).toBeDisabled();
  await dialog.getByRole("button", { name: "Put it on the list" }).click();
  await expect(dialog).toBeHidden();
  await expect(panel).toContainText("The Bell Tower · 1 Church St");
  await expect(panel).toContainText("Advantages: Library, Security (free), Luxury");

  // She drops Luxury.
  await panel.getByRole("button", { name: "Edit your Haven" }).click();
  await dialog.getByRole("checkbox", { name: /^Luxury/ }).uncheck();
  // And gives it a picture (#1608), saved on its own, with Undo; the rest of the form waits for Save.
  const pictured = dialog.getByRole("img", { name: "The picture of The Bell Tower" });
  await dialog.getByLabel("Choose a picture for The Bell Tower").setInputFiles("e2e/portrait.jpg");
  await expect(pictured).toBeVisible();
  await o.getByRole("button", { name: "Undo" }).click();
  await expect(pictured).toHaveCount(0);
  await dialog.getByLabel("Choose a picture for The Bell Tower").setInputFiles("e2e/portrait.jpg");
  await expect(pictured).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: /^Luxury/ })).not.toBeChecked();
  await o.screenshot(shots("haven-picture"));
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(panel).toContainText("Advantages: Library, Security (free)");
  await expect(panel.getByRole("img", { name: "The picture of The Bell Tower" })).toBeVisible();

  // The lead finds it on the troupe's list, as Nell's Haven, with what she changed in its log.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/locations`);
  await l.getByRole("link", { name: "The Bell Tower" }).first().click();
  await expect(l.getByRole("heading", { name: "The Bell Tower" })).toBeVisible();
  await expect(l.getByText("A disused bell tower over the river.")).toBeVisible();
  await expect(l.getByRole("img", { name: "The picture of The Bell Tower" })).toBeVisible();
  await expect(l.getByText("Nell Bellhouse", { exact: true })).toBeVisible();
  await expect(l.getByText(/changed The Bell Tower: advantages −Luxury/)).toBeVisible();
});

test("a Haven named in creation: Wynne names it on the Backgrounds step, and the troupe that accepts her has it on its list", async ({ browser }) => {
  const custodian = await person(browser, "hwz-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "hwz-lead");
  const owner = await person(browser, "hwz-owner");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Rookery Court ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);

  // Wynne, still in creation, with Haven 2 and the Security skill placed.
  const { id: wynne } = await send(owner.page, "POST", "/api/characters", { splat: "vampire", name: "Wynne Ashgrove" });
  await send(owner.page, "PUT", `/api/characters/${wynne}/traits`, { category: "clan", name: "Brujah", rating: null });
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
    await send(owner.page, "PUT", `/api/characters/${wynne}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });

  // On the Backgrounds step, under her picks, she names her Haven: optional, and kept until a troupe accepts her.
  const o = owner.page;
  await o.goto(`/characters/${wynne}/create/backgrounds`);
  const panel = o.getByRole("region", { name: "Your Haven" }).last();
  await panel.getByRole("button", { name: "Name your Haven and choose its advantages" }).click();
  const dialog = o.getByRole("dialog", { name: "Your Haven" });
  await dialog.getByLabel("Name", { exact: true }).fill("The Old Mill");
  await dialog.getByLabel("Address", { exact: true }).fill("4 Weir Lane");
  await dialog.getByRole("checkbox", { name: /^Library/ }).check();
  await dialog.getByRole("checkbox", { name: /^Luxury/ }).check();
  await dialog.getByRole("checkbox", { name: /^Security/ }).check();
  await expect(dialog.getByText("2 of 2 dots used, plus Security free")).toBeVisible();
  await expect(dialog.getByText(/Kept with Wynne Ashgrove until a troupe accepts them/)).toBeVisible();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(panel).toContainText("The Old Mill · 4 Weir Lane");
  await expect(panel).toContainText("Advantages: Library, Luxury, Security (free)");

  // She finishes, and the lead accepts her: the Haven goes on the troupe's list.
  await send(owner.page, "POST", `/api/characters/${wynne}/creation/complete`);
  const asked = await send(owner.page, "POST", `/api/characters/${wynne}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
  await o.goto(`/characters/${wynne}`);
  const sheet = o.getByRole("region", { name: "Your Haven" });
  await expect(sheet).toContainText("The Old Mill · 4 Weir Lane");
  await expect(sheet.getByRole("button", { name: "Edit your Haven" })).toBeVisible();

  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/locations`);
  await l.getByRole("link", { name: "The Old Mill" }).first().click();
  await expect(l.getByRole("heading", { name: "The Old Mill" })).toBeVisible();
  await expect(l.getByText("Wynne Ashgrove", { exact: true })).toBeVisible();
});

test("quests: a new quest is built with its requirements, and one filled in isn't lost (#1663)", async ({ browser }) => {
  const custodian = await person(browser, "nqr-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "nqr-lead");
  const l = lead.page;
  const headers = { "X-Horatio": "1" };
  await custodian.page.reload();
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `New Quest Court ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const on = await l.request.put(`/api/troupes/${troupeId}/quest-settings`, { headers, data: { enabled: true, requests_per_cycle: 1 } });
  expect(on.status(), await on.text()).toBe(200);

  await l.goto(`/troupes/${troupeId}/quests`);
  await l.getByRole("button", { name: "New quest" }).click();
  const builder = l.getByRole("form", { name: "Build a quest" });
  await builder.getByLabel("Quest name").fill("The Bell Tower");
  await expect(builder.getByText("It has no requirements yet.", { exact: false })).toBeVisible();
  const adding = builder.getByRole("group", { name: "New requirement" });
  const added = builder.getByRole("list", { name: "Requirements you added" });

  // Enter adds it, and doesn't build the quest; the next starts from Kind.
  await adding.getByLabel("Name").fill("Subterfuge");
  await adding.getByLabel("Name").press("Enter");
  await expect(added.getByText("Subterfuge 1")).toBeVisible();
  await expect(adding.getByLabel("Kind")).toBeFocused();
  await adding.getByLabel("Name").fill("Athletics");
  await adding.getByLabel("Name").press("Enter");
  await expect(added.getByRole("listitem")).toHaveCount(2);
  await added.getByRole("button", { name: "Remove Subterfuge 1" }).click();
  await expect(builder.getByText("It has 1 requirement so far.", { exact: false })).toBeVisible();

  // One filled in and not added: the quest isn't built without it.
  await adding.getByLabel("Kind").selectOption({ label: "Something else, in words" });
  await adding.getByLabel("Text").fill("A way up the tower");
  await builder.getByRole("button", { name: "Build the quest" }).click();
  await expect(adding.getByRole("alert")).toHaveText("This requirement isn't on the quest yet. Add it, or clear it, then build the quest.");
  await expect(adding.getByRole("button", { name: "Add requirement" })).toBeFocused();
  const wide = (await l.evaluate(() => document.documentElement.scrollWidth)) - l.viewportSize()!.width;
  expect(wide).toBeLessThanOrEqual(0);
  await l.screenshot(shots("new-quest-requirements"));
  await adding.getByRole("button", { name: "Add requirement" }).press("Enter");
  await expect(added.getByRole("listitem")).toHaveCount(2);

  await builder.getByRole("button", { name: "Build the quest" }).click();
  await expect(l.getByRole("heading", { name: "The Bell Tower" })).toBeVisible();
  const requirement = (n: number) => l.getByRole("listitem", { name: `Requirement ${n}` });
  await expect(requirement(1).getByText("Athletics 1", { exact: true })).toBeVisible();
  await expect(requirement(2).getByText("A way up the tower", { exact: true })).toBeVisible();
  await expect(requirement(3)).toHaveCount(0);
});

test("location quests: staff add their own requirements beside the suggested ones, by keyboard, and one filled in isn't lost (#1654)", async ({ browser }) => {
  const custodian = await person(browser, "lqr-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "lqr-lead");
  const l = lead.page;
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object) => {
    const response = await page.request.fetch(url, { method, headers: { "X-Horatio": "1" }, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Requirement Court ${run}`, lead_handle: lead.handle });
  await send(l, "PUT", `/api/troupes/${troupe.id}/quest-settings`, { enabled: true, requests_per_cycle: 5 });
  const bar = await send(l, "POST", `/api/troupes/${troupe.id}/locations`, { name: "The Tallow Rooms", rating: 2, qualities: [{ name: "Hangout" }] });

  await l.goto(`/troupes/${troupe.id}/quests/new?location=${bar.id}`);
  const builder = l.getByRole("form", { name: "Build a location quest" });
  await expect(builder.getByLabel(/Empathy 2 \(Hangout\)/)).toBeChecked();
  await expect(builder.getByText("It has 2 requirements so far.", { exact: false })).toBeVisible();
  const adding = builder.getByRole("group", { name: "New requirement" });
  const alternative = (n: number) => adding.getByRole("group", { name: `Alternative ${n}` });

  // Enter adds it, and doesn't build the quest; the next starts from Kind.
  await alternative(1).getByLabel("Kind").selectOption({ label: "Something else, in words" });
  await alternative(1).getByLabel("Text").fill("A key to the cellar");
  await alternative(1).getByLabel("Text").press("Enter");
  const added = builder.getByRole("list", { name: "Requirements you added" });
  await expect(added.getByText("A key to the cellar")).toBeVisible();
  await expect(alternative(1).getByLabel("Kind")).toBeFocused();
  await alternative(1).getByLabel("Name").fill("Subterfuge");
  await alternative(1).getByLabel("Name").press("Enter");
  await expect(added.getByRole("listitem")).toHaveCount(2);

  // The suggestions are worked out again for another change; what was added stays.
  await builder.getByLabel("What the quest does").selectOption({ label: "Infiltrate it" });
  await expect(builder.getByLabel("Quest name")).toHaveValue("Infiltrate The Tallow Rooms");
  await expect(added.getByRole("listitem")).toHaveCount(2);
  await builder.getByLabel("What the quest does").selectOption({ label: "Take control of it" });
  await expect(builder.getByLabel(/Empathy 2 \(Hangout\)/)).toBeChecked();
  await added.getByRole("button", { name: "Remove Subterfuge 1" }).press("Enter");
  await expect(builder.getByText("It has 3 requirements so far.", { exact: false })).toBeVisible();

  // One with an alternative, filled in and not added: the quest isn't built without it.
  await alternative(1).getByLabel("Name").fill("Medicine");
  await alternative(1).getByLabel("Rating").fill("3");
  await adding.getByRole("button", { name: "Add an alternative" }).click();
  await alternative(2).getByLabel("Name").fill("Science");
  await alternative(2).getByLabel("Specialisation").fill("Biology");
  await builder.getByRole("button", { name: "Build the quest" }).click();
  await expect(adding.getByRole("alert")).toHaveText("This requirement isn't on the quest yet. Add it, or clear it, then build the quest.");
  await expect(adding.getByRole("button", { name: "Add requirement" })).toBeFocused();
  await adding.getByRole("button", { name: "Add requirement" }).press("Enter");
  await expect(added.getByText("Medicine 3 or Science (Biology)")).toBeVisible();
  await expect(builder.getByText("It has 4 requirements so far.", { exact: false })).toBeVisible();
  const wide = (await l.evaluate(() => document.documentElement.scrollWidth)) - l.viewportSize()!.width;
  expect(wide).toBeLessThanOrEqual(0);
  await l.screenshot(shots("location-quest-requirements"));

  await builder.getByRole("button", { name: "Build the quest" }).click();
  await expect(l.getByRole("heading", { name: "Acquire The Tallow Rooms" })).toBeVisible();
  const requirement = (n: number) => l.getByRole("listitem", { name: `Requirement ${n}` });
  await expect(requirement(1).getByText("Empathy 2", { exact: true })).toBeVisible();
  await expect(requirement(3).getByText("A key to the cellar", { exact: true })).toBeVisible();
  await expect(requirement(4).getByText("Medicine 3 or Science (Biology)", { exact: true })).toBeVisible();
  await expect(l.getByText("Subterfuge", { exact: false })).toHaveCount(0);
});

test("location quests: a player acquires Ruby's Bar, adds Profitable, a rival makes it Insolvent, and a repair brings the Resources back", async ({ browser }) => {
  // Three requests and their quests, from the Quests tab to the sheet.
  test.slow();
  const custodian = await person(browser, "lq-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "lq-lead");
  const owner = await person(browser, "lq-owner");
  const rival = await person(browser, "lq-rival");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Ruby Court ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  await send(lead.page, "PUT", `/api/troupes/${troupe.id}/quest-settings`, { enabled: true, requests_per_cycle: 5 });

  // Agnes has Elite 3, for the repair; Bram is her rival. Both are at home in the troupe.
  const vampire = async (p: Page, name: string, backgrounds: [string, number][]) => {
    const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name });
    await send(p, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
    const picks: Record<string, [string, number][]> = {
      attributes: [["Physical", 3], ["Social", 7], ["Mental", 5]],
      focus_physicals: [["Dexterity", 1]],
      focus_mentals: [["Intelligence", 1]],
      focus_socials: [["Manipulation", 1]],
      skills: [["Leadership", 4], ["Subterfuge", 3], ["Academics", 3], ["Awareness", 2], ["Empathy", 2], ["Investigation", 2], ["Dodge", 1], ["Drive", 1], ["Medicine", 1], ["Melee", 1]],
      backgrounds,
      disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
    };
    for (const [category, list] of Object.entries(picks))
      await send(p, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
    await send(p, "POST", `/api/characters/${id}/creation/complete`);
    const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
    await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
    return id as string;
  };
  const agnes = await vampire(owner.page, "Agnes Ruby", [["Influences: The Elite", 3], ["Haven", 2], ["Generation", 1]]);
  const bram = await vampire(rival.page, "Bram Rival", [["Resources", 3], ["Haven", 2], ["Generation", 1]]);

  const o = owner.page;
  const l = lead.page;
  const ask = async (p: Page, characterId: string, kind: string, fill: () => Promise<void>) => {
    await p.goto(`/characters/${characterId}/quests`);
    await p.getByRole("button", { name: /^Ask for a quest/ }).click();
    await p.getByLabel("What kind of request").selectOption({ label: kind });
    await fill();
    await p.getByRole("button", { name: "Ask for this quest" }).click();
  };
  // Staff build the quest from a request, send it, and pass its one scenario.
  const buildAndComplete = async (from: string) => {
    await l.goto(`/troupes/${troupe.id}/quests`);
    await l.getByRole("listitem", { name: `Request from ${from}` }).getByRole("button", { name: "Build a location quest" }).click();
    const builder = l.getByRole("form", { name: "Build a location quest" });
    await expect(builder.getByLabel("Category")).toHaveValue("simple");
    await builder.getByRole("button", { name: "Build the quest" }).click();
    await l.getByRole("button", { name: "Send requirements" }).click();
    await expect(l.getByText("Under way")).toBeVisible();
    await l.getByRole("button", { name: "Send scenario 1's result" }).click();
    await expect(l.getByText("Completed", { exact: true })).toBeVisible();
  };

  // Acquire: Agnes's player asks for Ruby's Bar, 12 Main St. A map link that isn't a web address is refused.
  const mapLink = "https://maps.example.com/?q=12+Main+St";
  await ask(o, agnes, "Acquire a location", async () => {
    await o.getByLabel("Name of the place").fill("Ruby's Bar");
    await o.getByLabel("Address").fill("12 Main St");
    await o.getByLabel("Map link (optional)").fill("javascript:alert(1)");
  });
  await expect(o.getByText("javascript:alert(1) is not a web address: start it with https://.")).toBeVisible();
  await o.getByLabel("Map link (optional)").fill(mapLink);
  await o.getByRole("button", { name: "Ask for this quest" }).click();
  await expect(o.getByText("Acquire Ruby's Bar, 12 Main St")).toBeVisible();

  // The lead sees the map link in the queue, makes it a new standard 2 with a Hangout, and builds a Simple 2 from it.
  await l.goto(`/troupes/${troupe.id}/quests`);
  const request = l.getByRole("listitem", { name: "Request from Agnes Ruby" });
  await expect(request.getByRole("link", { name: "Open the map" })).toHaveAttribute("href", mapLink);
  const match = request.getByRole("group", { name: "Match to a location" });
  await match.getByLabel("Or a new standard location, rated").selectOption("2");
  await match.getByLabel("With the quality").selectOption("Hangout");
  await match.getByRole("button", { name: "Make Ruby's Bar a new location" }).click();
  await expect(request.getByRole("link", { name: "Ruby's Bar" })).toBeVisible();
  await request.getByRole("button", { name: "Build a location quest" }).click();
  const builder = l.getByRole("form", { name: "Build a location quest" });
  await expect(builder.getByLabel("Difficulty")).toHaveValue("2");
  await expect(builder.getByText("From Ruby's Bar: Rating 2.")).toBeVisible();
  await expect(builder.getByText("On success, control passes to its leader.")).toBeVisible();
  await expect(builder.getByLabel(/Empathy 2 \(Hangout\)/)).toBeChecked();
  await builder.getByRole("button", { name: "Build the quest" }).click();
  await expect(l.getByRole("heading", { name: "Acquire Ruby's Bar" })).toBeVisible();
  await expect(l.getByText("Simple 2 · Leader: Agnes Ruby", { exact: false })).toBeVisible();
  await expect(l.getByText("changes: control passes to its leader.", { exact: false })).toBeVisible();
  await l.getByRole("button", { name: "Send requirements" }).click();
  await l.getByRole("button", { name: "Send scenario 1's result" }).click();
  await expect(l.getByText("Completed", { exact: true })).toBeVisible();

  // Agnes controls it now: her player sees its name on the sheet, and its Hangout's Contacts.
  await o.goto(`/characters/${agnes}`);
  const held = o.getByRole("list", { name: "Locations held" });
  await expect(held.getByText("Ruby's Bar", { exact: true })).toBeVisible();
  await expect(held.getByText("Contacts 1, from Ruby's Bar (Hangout)")).toBeVisible();

  // Add a quality: Profitable, by a Simple quest; the bar is rated 3, and gives Resources 1.
  await ask(o, agnes, "Add a quality to one of your locations", async () => {
    await o.getByLabel("Which of your locations").selectOption({ label: "Ruby's Bar" });
    await o.getByLabel("The quality you want").selectOption("Profitable");
  });
  await expect(o.getByText("Add Profitable to Ruby's Bar")).toBeVisible();
  await buildAndComplete("Agnes Ruby");
  await l.getByRole("link", { name: "Ruby's Bar" }).click();
  await expect(l.getByText(/^Standard 3/)).toBeVisible();
  await o.goto(`/characters/${agnes}`);
  await expect(held.getByText("Resources 1, from Ruby's Bar (Profitable)", { exact: true })).toBeVisible();

  // Undermine: Bram's player wants it Insolvent; the lead matches it to the record.
  const r = rival.page;
  await ask(r, bram, "Undermine a location", async () => {
    await r.getByLabel("Name of the place").fill("Ruby's Bar");
    await r.getByLabel("Address").fill("12 Main St");
    await r.getByLabel("What you want to do to it").selectOption({ label: "Make it Insolvent" });
  });
  await expect(r.getByText("Undermine Ruby's Bar, 12 Main St: Insolvent")).toBeVisible();
  await l.goto(`/troupes/${troupe.id}/quests`);
  const undermine = l.getByRole("listitem", { name: "Request from Bram Rival" });
  await undermine.getByLabel("The troupe's record of it").selectOption({ label: "Ruby's Bar" });
  await undermine.getByRole("button", { name: "Match", exact: true }).click();
  await expect(undermine.getByRole("link", { name: "Ruby's Bar" })).toBeVisible();
  await buildAndComplete("Bram Rival");

  // Agnes's Resources from it are switched off, without saying why.
  await o.goto(`/characters/${agnes}`);
  await expect(held.getByText("Resources 1, from Ruby's Bar (Profitable): not available this cycle", { exact: true })).toBeVisible();
  await expect(held.getByText(/Insolvent/)).toHaveCount(0);
  await o.screenshot(shots("location-effects"));

  // Repair: her player asks, and the lead removes Insolvent for an Elite 3 action of hers.
  await ask(o, agnes, "Repair one of your locations", async () => {
    await o.getByLabel("Which of your locations").selectOption({ label: "Ruby's Bar" });
  });
  await l.goto(`/troupes/${troupe.id}/quests`);
  const repair = l.getByRole("listitem", { name: "Request from Agnes Ruby" });
  await expect(repair.getByText("Repair Ruby's Bar")).toBeVisible();
  await expect(repair.getByText("It takes Elite 3, at Ruby's Bar's rating.")).toBeVisible();
  await repair.getByRole("button", { name: "Remove one level" }).click();
  await expect(l.getByText("No quest requests here.")).toBeVisible();
  await o.goto(`/characters/${agnes}`);
  await expect(held.getByText("Resources 1, from Ruby's Bar (Profitable)", { exact: true })).toBeVisible();
  const wide = await o.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wide).toBeLessThanOrEqual(0);
});
