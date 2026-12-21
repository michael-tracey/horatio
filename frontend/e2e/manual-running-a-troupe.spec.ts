import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { ATTRIBUTES_AND_FOCUSES, PASSWORD, backstoryOptional, builtVampire, closeContextsAfterEach, makeCustodian, setupPage, setupSection } from "./support";

/**
 * The screenshots for the manual's Running a troupe part (docs/manual/running-a-troupe.md,
 * issue #483). Never run by CI or a normal e2e run: only with MANUAL_SHOTS=1, on the
 * desktop project, against the fresh database ./e2e-local.sh makes, since its people
 * and troupe have plain names a second run in the same database would clash with:
 *
 *   MANUAL_SHOTS=1 COMPOSE_PROJECT_NAME=horatio flock /home/michael/git/horatio-work/.e2e.lock \
 *     ./e2e-local.sh -- e2e/manual-running-a-troupe.spec.ts --project=desktop
 *
 * Everyone and everything in them is made up.
 */

test.skip(!process.env.MANUAL_SHOTS, "manual screenshots: run with MANUAL_SHOTS=1");

closeContextsAfterEach();

const OUT = "../docs/manual/images/running-a-troupe";
const headers = { "X-Horatio": "1" };

/** Someone signed up with a plain name and handle, for the pictures: not `run`'s. */
async function member(browser: Browser, name: string, handle: string): Promise<{ page: Page; email: string; handle: string }> {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const email = `${handle}@example.com`;
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Handle").fill(handle);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Your characters" })).toBeVisible();
  return { page, email, handle };
}

async function send(page: Page, method: "GET" | "POST" | "PUT" | "PATCH", url: string, data?: object) {
  const response = await page.request.fetch(url, { method, headers, data });
  expect(response.status(), `${method} ${url}: ${await response.text()}`).toBeLessThan(300);
  return response.json();
}

/** The e2e server's address, where a picture shows it, as a site's would read. */
async function plainHost(page: Page) {
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeValue?.includes(location.host)) node.nodeValue = node.nodeValue.replaceAll(location.host, "horatio.example.org");
    }
  });
}

/** A picture of `area` (the page's main part by default), cut off below `most` pixels. */
async function shot(page: Page, name: string, area?: Locator, most = 1000) {
  await page.waitForLoadState("networkidle");
  // Toasts and the like settle before the picture.
  await page.waitForTimeout(300);
  const target = area ?? page.locator("main");
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error(`Nothing to picture for ${name}`);
  const scroll = await page.evaluate(() => window.scrollY);
  await page.screenshot({
    path: `${OUT}/${name}.png`,
    fullPage: true,
    clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y + scroll - 8), width: Math.min(1280, box.width + 16), height: Math.min(most, box.height + 16) },
  });
}

/** A card on the page, by its heading. */
const card = (page: Page, heading: string) => page.locator("section").filter({ has: page.getByRole("heading", { name: heading, exact: true }) }).first();

test("screenshots for Running a troupe", async ({ browser }) => {
  test.skip(test.info().project.name !== "desktop", "desktop only");
  test.setTimeout(600_000);

  // The people: the custodian, the troupe's staff, and four players.
  const custodian = await member(browser, "Site Custodian", "custodian");
  makeCustodian(custodian.email);
  await custodian.page.reload();
  const lead = await member(browser, "Mira Castellane", "mira");
  const storyteller = await member(browser, "Tomas Reyes", "tomas");
  const assistant = await member(browser, "Ines Calder", "ines");
  const narrator = await member(browser, "Oren Pike", "oren");
  const lucia = await member(browser, "Lucia Bram", "lucia");
  const dev = await member(browser, "Dev Okafor", "dev");
  const sasha = await member(browser, "Sasha Lind", "sasha");
  const noor = await member(browser, "Noor Haddad", "noor");
  const l = lead.page;

  // The troupe, its staff and its profile.
  const { id: troupeId } = await send(custodian.page, "POST", "/api/troupes", { name: "Court of Ashes", lead_handle: lead.handle });
  const base = `/troupes/${troupeId}`;
  await backstoryOptional(l, troupeId);
  await send(l, "PATCH", `/api/troupes/${troupeId}`, {
    description: "A Camarilla chronicle in a rain-soaked port city, where the old Prince's grip is slipping and every clan is counting favours.",
  });
  await send(l, "PUT", `/api/troupes/${troupeId}/profile`, {
    schedule: "Second Saturday of the month, 7 pm to midnight",
    content_notes: "",
    links: {},
    setting: { chronicle: "The Drowned Crown", city: "Port Halden", era: "Modern nights" },
    venue: { name: "The Lantern Rooms", region: "Port Halden", address: "", access: "Step-free access" },
    new_players: "welcoming",
  });
  await send(l, "PUT", `/api/troupes/${troupeId}/staff`, { handle: storyteller.handle, role: "storyteller" });
  await send(l, "PUT", `/api/troupes/${troupeId}/staff`, { handle: assistant.handle, role: "assistant_storyteller" });
  await send(l, "PUT", `/api/troupes/${troupeId}/staff`, { handle: narrator.handle, role: "narrator" });

  // Three characters call the troupe home; a fourth asks to.
  const build = (backgrounds: [string, number][], disciplines: [string, number][]) => ({ ...ATTRIBUTES_AND_FOCUSES, backgrounds, disciplines });
  const celestine = await builtVampire(lucia.page, "Celestine Marrow", "Toreador", build([["Fame", 3], ["Resources", 2], ["Generation", 1]], [["Auspex", 2], ["Celerity", 1], ["Presence", 1]]));
  const ezra = await builtVampire(dev.page, "Ezra Vale", "Brujah", build([["Fame", 3], ["Herd", 2], ["Generation", 1]], [["Celerity", 2], ["Potence", 1], ["Presence", 1]]));
  const wren = await builtVampire(sasha.page, "Wren Halloway", "Brujah", build([["Allies", 3], ["Haven", 2], ["Generation", 1]], [["Celerity", 2], ["Potence", 1], ["Presence", 1]]));
  const hollis = await builtVampire(noor.page, "Hollis Crane", "Nosferatu", build([["Contacts", 3], ["Haven", 2], ["Generation", 1]], [["Animalism", 2], ["Obfuscate", 1], ["Potence", 1]]));
  for (const [page, id] of [
    [lucia.page, celestine],
    [dev.page, ezra],
    [sasha.page, wren],
  ] as const) {
    const asked = await send(page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupeId });
    await send(l, "POST", `/api/approvals/${asked.id}/approve`, {});
  }
  await send(noor.page, "POST", `/api/characters/${hollis}/home-troupe`, { troupe_id: troupeId });

  // NPCs: the Prince and her Sheriff, sheeted, and a Stock informant.
  for (const [name, clan, title] of [
    ["Aurelia Vance", "Ventrue", "Prince"],
    ["Dane Kessler", "Brujah", "Sheriff"],
  ] as const) {
    const npc = await send(l, "POST", `/api/troupes/${troupeId}/npcs`, { name, wizard: false });
    await send(l, "PUT", `/api/characters/${npc.id}/npc/ratings`, { category: "sect", name: "Camarilla", rating: null, detail: "" });
    await send(l, "PUT", `/api/characters/${npc.id}/npc/ratings`, { category: "clan", name: clan, rating: null, detail: "" });
    await send(l, "PUT", `/api/troupes/${troupeId}/characters/${npc.id}/titles`, { titles: [title] });
  }
  const informant = await send(l, "POST", `/api/troupes/${troupeId}/npcs`, {
    name: "Dockside Informant",
    npc_kind: "mortal",
    npc_form: "stock",
    stock: { rating: 2, specializations: [{ type: "skill", name: "Streetwise" }], notes: "Sells what he hears on the wharf." },
  });

  // Two checks played differently.
  const checks: { key: string; message: string; about: string }[] = await send(l, "GET", `/api/troupes/${troupeId}/checks`);
  const played = checks.filter((c) => c.message && c.about !== "any").slice(0, 2);
  for (const [i, c] of played.entries()) await send(l, "PUT", `/api/troupes/${troupeId}/checks/${c.key}`, { strength: i === 0 ? "review" : "note" });

  // Games: one under way, one next month.
  // On the hour, as games are: this one began between half an hour and an hour and a half ago.
  const start = new Date(Date.now() - 30 * 60_000);
  start.setMinutes(0, 0, 0);
  const { id: gameId } = await send(l, "POST", `/api${base}/games`, { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 5 * 60 * 60_000).toISOString() });
  const next = new Date(Date.now() + 30 * 86_400_000);
  next.setHours(19, 0, 0, 0);
  await send(l, "POST", `/api${base}/games`, { starts_at: next.toISOString(), ends_at: new Date(next.getTime() + 5 * 60 * 60_000).toISOString() });

  // A downtime cycle, open, with two downtimes in.
  const now = Date.now();
  const cycle = await send(l, "POST", `/api${base}/cycles`, {
    name: "Harvest Moon",
    closes_at: new Date(now + 7 * 86_400_000).toISOString(),
    grace_ends_at: new Date(now + 9 * 86_400_000).toISOString(),
    completion_xp: 2,
  });
  await send(l, "POST", `/api/cycles/${cycle.id}/open`);
  const errands: [Page, string, string[]][] = [
    [lucia.page, celestine, ["Host a salon for the Harpies and listen for talk of the Prince's health.", "Commission a portrait of the Sheriff, to learn who sits for him."]],
    [dev.page, ezra, ["Walk the docks with my herd and find out who is buying up the warehouses.", "Train with the anarch crew at the boxing gym."]],
  ];
  for (const [page, id, bodies] of errands) {
    const form = await send(page, "GET", `/api/characters/${id}/downtime`);
    const question = form.questions.find((q: { prompt: string }) => q.prompt === "Downtime action");
    await send(page, "PUT", `/api/characters/${id}/downtime/answers`, { answers: bodies.map((body, i) => ({ question_id: question.id, slot: i + 1, body })) });
    await send(page, "POST", `/api/characters/${id}/downtime/submit`);
  }
  const responses: { id: string; character_name: string }[] = await send(l, "GET", `/api/cycles/${cycle.id}/responses`);
  const staffList: { user_id: string; handle: string }[] = await send(l, "GET", `/api${base}/staff`);
  const oren = staffList.find((s) => s.handle === narrator.handle)!.user_id;
  const ezras = responses.filter((r) => r.character_name === "Ezra Vale").map((r) => r.id);
  await send(l, "PUT", `/api/cycles/${cycle.id}/responses/assignment`, { response_ids: ezras, any_narrator: false, user_id: oren });
  const celestines = responses.filter((r) => r.character_name === "Celestine Marrow").map((r) => r.id);
  await send(l, "PUT", `/api/cycles/${cycle.id}/responses/assignment`, { response_ids: celestines.slice(0, 1), any_narrator: true });
  await send(l, "PUT", `/api/responses/${celestines[0]}`, { body: "The Harpies whisper that the Prince has not fed in public for a month." });

  // The Overview, for the lead: what waits on them, the games, and the profile (#781).
  await l.goto(base);
  await expect(l.getByRole("list", { name: "Waiting on you" })).toBeVisible();
  await expect(l.getByRole("list", { name: "Games to come" })).toBeVisible();
  await expect(l.getByRole("region", { name: "Profile" })).toBeVisible();
  await shot(l, "overview", undefined, 1100);

  // Staff.
  await l.goto(`${base}/staff`);
  await expect(l.getByRole("link", { name: "Oren Pike" })).toBeVisible();
  await shot(l, "staff", undefined, 900);

  // Setup › At a glance, with Getting your troupe ready.
  await setupSection(l, troupeId);
  await expect(l.getByRole("list", { name: "Getting your troupe ready" })).toBeVisible();
  await shot(l, "getting-ready", undefined, 1750);

  // Characters › Roster, with the print choices open.
  await l.goto(`${base}/roster`);
  await expect(l.getByRole("link", { name: "Celestine Marrow" })).toBeVisible();
  await l.getByLabel("Select Celestine Marrow").check();
  await l.getByLabel("Select Ezra Vale").check();
  await l.getByRole("button", { name: /^Print…/ }).click();
  await shot(l, "characters", undefined, 900);

  // The NPCs, with the New NPC form open.
  await l.goto(`${base}/npcs`);
  await expect(l.getByRole("row", { name: "Aurelia Vance" })).toBeVisible();
  await l.getByRole("button", { name: "New NPC" }).click();
  await expect(l.getByRole("heading", { name: "New NPC" })).toBeVisible();
  await shot(l, "npcs", undefined, 1100);

  // Setup › Rules played differently › Checks.
  await setupPage(l, troupeId, "rules/checks", "Checks");
  await expect(l.getByRole("radio", { name: /^House rules \(2\)/ })).toBeVisible();
  await shot(l, "rules-checks", undefined, 1200);

  // A check of the troupe's own being built.
  await l.getByRole("button", { name: "Add a check" }).click();
  const form = l.getByRole("region", { name: "A new check" });
  await form.getByLabel("Kind of trait", { exact: true }).selectOption({ label: "Merits" });
  await form.getByLabel("Trait", { exact: true }).selectOption("Iron Will");
  await form.getByLabel("It", { exact: true }).selectOption({ label: "Is allowed only when…" });
  await form.getByLabel("Condition: add a block").selectOption({ label: "Clan or its bloodlines…" });
  await form.getByLabel("Condition 1: add a trait").selectOption("Ventrue");
  await form.getByLabel("Message the player sees").fill("Iron Will is for the Ventrue here.");
  await expect(form.getByRole("region", { name: "Preview" })).toContainText("Iron Will: refused unless the clan is Ventrue");
  await shot(l, "own-check", form, 1200);

  // Setup › Rules played differently › Book trait changes: a merit banned, with the troupe's wording.
  await setupPage(l, troupeId, "rules/book-traits", "Book trait changes");
  await l.getByRole("searchbox", { name: "Search book traits" }).fill("lucky");
  await l.getByRole("list", { name: "Book traits found" }).getByRole("button", { name: /^Lucky/ }).click();
  await l.getByLabel("Banned in this troupe").check();
  await l.getByLabel("Reason (optional)").fill("Too swingy at our table.");
  await l.getByLabel("House wording").fill("Here, Lucky's retest can't be used on a test to resist a Discipline.");
  // The panel opens under the trait found, inside the list's card.
  const panel = l.getByRole("region", { name: "Lucky", exact: true });
  await shot(l, "book-trait", panel, 1200);

  // Approvals: Hollis asks to make the troupe home.
  await l.goto(`${base}/approvals`);
  const asking = l.locator("section").filter({ hasText: "Hollis Crane" }).first();
  await expect(asking).toContainText("Asking to make this home");
  await shot(l, "approvals", undefined, 1100);

  // The cycle's Overview, and its Responses: the cycle itself, under the troupe's tabs (#776).
  const harvest = l.getByRole("region", { name: "Harvest Moon" });
  await l.goto(`/troupes/${troupeId}/downtimes/${cycle.id}`);
  await expect(l.getByText("2 of 3 submitted")).toBeVisible();
  await shot(l, "cycle", harvest, 900);
  await l.goto(`/troupes/${troupeId}/downtimes/${cycle.id}/responses`);
  await expect(l.getByRole("region", { name: "Ezra Vale", exact: true })).toBeVisible();
  await shot(l, "responses", harvest, 1100);

  // Game night: check-in open, two characters in.
  await send(l, "PUT", `/api${base}/games/${gameId}/checkin`);
  for (const id of [celestine, ezra]) await send(l, "POST", `/api${base}/games/${gameId}/attendance`, { character_id: id });
  await l.goto(`${base}/games/${gameId}`);
  await expect(l.getByRole("table", { name: "Checked in" })).toBeVisible();
  await plainHost(l);
  await shot(l, "game-night", undefined, 1000);

  // A scene at the game, sorted by initiative: Celestine, a group of three Stock NPCs with
  // Celerity, its powers open, and the informant (#1326). Made after the NPCs picture, which
  // doesn't list the group.
  const runners = await send(l, "POST", `/api/troupes/${troupeId}/npcs`, {
    name: "Wharf Runners",
    npc_form: "stock",
    stock: { rating: 3, count: 3, specializations: [{ type: "power", name: "Celerity" }, { type: "skill", name: "Brawl" }, { type: "skill", name: "Athletics" }] },
  });
  // The first runner carries a cleaver, which its card shows with its attack.
  const cleaver = await send(l, "POST", `/api${base}/equipment`, { character_id: runners.id, name: "Cleaver", kind: "melee", grade: "standard", qualities: [{ name: "Accurate" }, { name: "Deadly" }] });
  await send(l, "PUT", `/api/characters/${runners.id}/npc/stock/items/${cleaver.id}`, { member: 1 });
  const docks = await send(l, "POST", `/api${base}/scenes`, { name: "Chase on the docks", characters: [informant.id, runners.id, celestine] });
  await l.goto(`/play/troupes/${troupeId}/scenes/${docks.id}`);
  await l.getByRole("button", { name: "Sort by initiative" }).click();
  const group = l.getByRole("article", { name: "Wharf Runners" });
  await group.getByRole("button", { name: /^Powers/ }).click();
  await expect(group.getByRole("listitem", { name: "Celerity", exact: true })).toContainText("Dots 1 to 3 give:");
  // The scene's sticky header stays at the top of the page, not over the picture.
  await l.addStyleTag({ content: ".play-header { position: static !important; }" });
  await expect(group.getByRole("listitem", { name: "Cleaver" })).toContainText("Attack Melee");
  await shot(l, "scene", undefined, 2000);

  // Game night › Award XP, ready to award.
  await l.goto(`${base}/award-xp`);
  await l.getByLabel("Note everyone gets").fill("Game, the Harvest Ball");
  await l.getByRole("button", { name: "Less XP for Wren Halloway" }).click();
  await shot(l, "award-xp", undefined, 900);

  // What the troupe uses (#783), on Setup › At a glance, as a new troupe has them.
  await setupSection(l, troupeId);
  await shot(l, "troupe-features", card(l, "What the troupe uses"), 1600);

  // Setup › Advancement › Game XP chart, being changed to a taper.
  await setupSection(l, troupeId, "advancement");
  const chart = card(l, "Game XP chart");
  await chart.getByRole("group", { name: "Start from a preset" }).getByRole("button").nth(1).click();
  await shot(l, "game-xp-chart", chart, 1300);

  // Setup › Troupe › Connectors with Discord connected. This server has no Discord, so the
  // page is shown a connected one: Celestine has her channel, and Ezra's and Wren's
  // names suggest theirs.
  const discordSettings = { guild_id: "111", guild_name: "Court of Ashes", channels: { [celestine]: "201" }, test_channel: "205" };
  await l.route(`**/api/troupes/${troupeId}/connectors`, async (route) => {
    const real: { kind: string }[] = await (await route.fetch()).json();
    const on = (c: { kind: string }) => (c.kind === "discord" ? { ...c, unavailable: null, needs: [], enabled: true, mode: "alert", test_mode: true, settings: discordSettings } : c);
    await route.fulfill({ json: real.map(on) });
  });
  await l.route(`**/api/troupes/${troupeId}/discord`, (route) =>
    route.fulfill({
      json: {
        guild_id: "111",
        guild_name: "Court of Ashes",
        channels: [
          { id: "201", name: "celestine-marrow", category: "Downtimes", private: true },
          { id: "202", name: "ezra-vale", category: "Downtimes", private: true },
          { id: "203", name: "wren", category: "Downtimes", private: true },
          { id: "204", name: "general", category: null, private: false },
          { id: "205", name: "st-test", category: "Staff", private: true },
        ],
        characters: [
          { id: celestine, name: "Celestine Marrow" },
          { id: ezra, name: "Ezra Vale" },
          { id: wren, name: "Wren Halloway" },
        ],
        suggestions: { [celestine]: "201", [ezra]: "202", [wren]: "203" },
      },
    }),
  );
  // The troupe's own channels (#882): news and announcements chosen, and an agency of its own.
  await l.route(`**/api/troupes/${troupeId}/post-channels`, (route) =>
    route.fulfill({
      json: {
        server: "Court of Ashes",
        unavailable: null,
        channels: [
          { id: "204", name: "general", category: null, private: false, missing: [] },
          { id: "206", name: "court-news", category: "In character", private: false, missing: [] },
          { id: "207", name: "announcements", category: null, private: false, missing: [] },
          { id: "208", name: "ashen-courier", category: "In character", private: false, missing: [] },
        ],
        news: "206",
        announcements: "207",
        can_change: true,
      },
    }),
  );
  await l.route(`**/api/troupes/${troupeId}/agencies`, (route) =>
    route.fulfill({
      json: [
        { id: "a1", name: "The Ashen Courier", description: "", colour: "#8b1e1e", picture: null, discord_channel: "208", retired: false },
        { id: "a2", name: "WKBN Nightly", description: "", colour: "#204080", picture: null, discord_channel: null, retired: false },
      ],
    }),
  );
  await setupPage(l, troupeId, "troupe/connectors", "Connectors");
  await expect(l.getByText("Suggested: #ezra-vale")).toBeVisible();
  await expect(l.getByLabel("The Ashen Courier's channel")).toHaveValue("208");
  await shot(l, "connectors-discord", card(l, "Discord"), 1900);
  await l.unroute(`**/api/troupes/${troupeId}/post-channels`);
  await l.unroute(`**/api/troupes/${troupeId}/agencies`);

  // Delivering with Discord on: Ezra has no channel yet.
  for (const r of responses) await send(l, "PUT", `/api/responses/${r.id}`, { body: "The night passes quietly." });
  await send(l, "POST", `/api/cycles/${cycle.id}/close`, { add_to_ceiling: false });
  await l.route(`**/api/cycles/${cycle.id}/deliveries`, async (route) => {
    const real = await (await route.fetch()).json();
    real.channels = ["horatio", "discord"];
    real.participants = real.participants.map((p: { character_id: string }) => ({ ...p, unreachable: p.character_id === celestine ? [] : ["discord"] }));
    await route.fulfill({ json: real });
  });
  await l.goto(`/troupes/${troupeId}/downtimes/${cycle.id}/delivery`);
  const deliverCard = card(l, "Deliver results");
  await expect(deliverCard.getByText(/ of 2 downtimes have every response written\.$/)).toBeVisible();
  const partly = deliverCard.getByLabel(/^Also deliver the \d partly written/);
  if (await partly.isVisible()) await partly.check();
  await deliverCard.getByRole("button", { name: /^Deliver \d downtimes?$/ }).click();
  await expect(l.getByRole("region", { name: "Deliver anyway?" })).toBeVisible();
  await shot(l, "deliver-warning", deliverCard, 900);
});
