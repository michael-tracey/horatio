import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ATTRIBUTES_AND_FOCUSES, backstoryOptional, builtVampire, closeContextsAfterEach, creatingVampire, makeCustodian, person, run, shots } from "./support";

/**
 * No screen is wider than a phone (#923). A player, a narrator and a storyteller who is
 * the custodian too walk every screen they can reach through its tabs, on a 375px
 * screen, and each screen must fit it with nothing to scroll sideways: once as it
 * opens, and again with everything folded away opened. A table or a row of tabs may
 * scroll inside itself; the page may not.
 */
closeContextsAfterEach();

// The narrowest phone in common use, narrower than the phone project's own.
const viewport = { width: 375, height: 800 };
const headers = { "X-Horatio": "1" };

// Screens known to be too wide, each waiting on its own ticket: the address, with "ID" for each id.
const KNOWN: string[] = [];

async function send(page: Page, method: "GET" | "POST" | "PUT" | "PATCH", url: string, data?: object) {
  const response = await page.request.fetch(url, { method, headers, data });
  expect(response.status(), `${method} ${url}: ${await response.text()}`).toBeLessThan(300);
  return response.json().catch(() => ({}));
}

/**
 * How far the page reaches past the screen's right edge, and the widest thing that takes it there.
 * Against the screen's own width: an emulated phone's layout viewport can widen to fit what is
 * too wide, taking `innerWidth` and the like with it (#914).
 */
function overflow(page: Page) {
  return page.evaluate((width) => {
    const over = document.documentElement.scrollWidth - width;
    if (over <= 0) return null;
    // Inside something that scrolls or clips sideways, it doesn't widen the page.
    const contained = (el: Element) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) return true;
      return false;
    };
    let widest: { el: Element; right: number } | null = null;
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.right <= width + 1 || contained(el)) continue;
      // The outermost of the widest: its own children reach no further.
      if (!widest || r.right > widest.right + 1 || (Math.abs(r.right - widest.right) <= 1 && el.contains(widest.el))) widest = { el, right: r.right };
    }
    const el = widest?.el;
    const what = el ? `<${el.tagName.toLowerCase()} class="${(el.getAttribute("class") ?? "").slice(0, 80)}"> "${(el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}"` : "nothing found";
    return `${over}px too wide; widest: ${what}, right edge at ${Math.round(widest?.right ?? 0)}px`;
  }, page.viewportSize()!.width);
}

/** The address with each id as "ID", to name a screen the same on every run. */
const screen = (url: string) => url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID");

/**
 * Opens a screen and checks it fits, as it opens and with every fold opened. Gives
 * the addresses its tabs lead to: the rows, and on a phone the section pickers'
 * sheets (#904), which hold their links only while open.
 */
async function visit(page: Page, who: string, url: string, wide: string[]): Promise<string[]> {
  await page.goto(url);
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);
  const name = `${who} ${screen(url)}`;
  if (KNOWN.includes(screen(url))) return links(page);
  const closed = await overflow(page);
  if (closed) wide.push(`${name}: ${closed}`);
  const folds = await page.evaluate(() => {
    const shut = Array.from(document.querySelectorAll("main details:not([open])"));
    shut.forEach((d) => ((d as HTMLDetailsElement).open = true));
    return shut.length;
  });
  if (folds && !closed) {
    await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(200);
    const open = await overflow(page);
    if (open) wide.push(`${name}, its folds open: ${open}`);
  }
  return links(page);
}

async function links(page: Page): Promise<string[]> {
  const found = new Set(await page.locator("main nav a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href")!)));
  for (const picker of await page.locator('main nav button[aria-haspopup="dialog"]').all()) {
    if (!(await picker.isVisible())) continue;
    await picker.click();
    // A picker's sheet, or the troupe menu that a staff member's bottom bar opens (#1517).
    const sheet = page.locator("main dialog[open]");
    await expect(sheet).toBeVisible();
    for (const href of await sheet.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href")!))) found.add(href);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  }
  return [...found];
}

/** Visits each of `seeds`, and every address their tabs lead to that starts with one of `follow`. */
async function crawl(page: Page, who: string, seeds: string[], follow: string[], wide: string[], seen: string[]) {
  const done = new Set<string>();
  const queue = [...seeds];
  while (queue.length) {
    const url = queue.shift()!;
    if (done.has(url)) continue;
    done.add(url);
    seen.push(`${who} ${screen(url)}`);
    for (const l of await visit(page, who, url, wide)) if (!done.has(l) && !l.includes("#") && follow.some((f) => l.startsWith(f))) queue.push(l);
  }
}

test("no screen is wider than a phone", async ({ browser }) => {
  test.skip(test.info().project.name !== "phone", "phone only");
  // Some 170 screens, about five minutes on its own and more beside the rest of the suite.
  test.setTimeout(5 * 60_000);
  test.slow();
  const wide: string[] = [];
  const seen: string[] = [];

  const lead = await person(browser, "LayoutLead", { viewport });
  makeCustodian(lead.email);
  await lead.page.reload();
  const narrator = await person(browser, "LayoutNarrator", { viewport });
  const player = await person(browser, "LayoutPlayer", { viewport });
  const l = lead.page;
  const p = player.page;

  // A troupe with all its optional features on, so all its tabs show, and a long name, as a
  // select of troupes is as wide as its longest.
  const { id: troupeId } = await send(l, "POST", "/api/troupes", { name: `Layout Court of the Drowned Crown ${run}`, lead_handle: lead.handle });
  const base = `/troupes/${troupeId}`;
  await backstoryOptional(l, troupeId);
  await send(l, "PATCH", `/api${base}`, { description: "A Camarilla chronicle in a rain-soaked port city, where the old Prince's grip is slipping and every clan is counting favours." });
  await send(l, "PUT", `/api${base}/profile`, {
    schedule: "Second Saturday of the month, 7 pm to midnight",
    // Long enough to wrap on the troupe directory's row (#1192).
    content_notes: "Violence, body horror, and the slow loss of humanity; players set their own lines and veils with staff before play.",
    min_age: 18,
    links: {},
    setting: { chronicle: "The Drowned Crown", city: "Port Halden", era: "Modern nights" },
    venue: { name: "The Lantern Rooms", region: "Port Halden", address: "", access: "Step-free access" },
    new_players: "welcoming",
  });
  await send(l, "PUT", `/api${base}/staff`, { handle: narrator.handle, role: "narrator" });
  await send(l, "PUT", `/api${base}/boon-ledger`, { on: true });
  await send(l, "PUT", `/api${base}/blood-bonds`, { setting: "staff" });
  await send(l, "PUT", `/api${base}/player-nominations`, { on: true });
  await send(l, "PUT", `/api${base}/remembrances`, { on: true });
  await send(l, "PATCH", `/api${base}`, { court_history_players: true, chronicle_players: true });
  await send(l, "PUT", `/api${base}/quest-settings`, { enabled: true, requests_per_cycle: 1 });
  await send(l, "PUT", `/api${base}/golconda`, { on: true });
  await send(l, "PUT", `/api${base}/item-expiry`, { on: true });

  // A player with a character in the troupe, one asking to join it, and one in creation.
  const build = { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Fame", 3], ["Resources", 2], ["Generation", 1]] as [string, number][], disciplines: [["Auspex", 2], ["Celerity", 1], ["Presence", 1]] as [string, number][] };
  const pc = await builtVampire(p, "Celestine Marrow", "Toreador", build);
  const asked = await send(p, "POST", `/api/characters/${pc}/home-troupe`, { troupe_id: troupeId });
  await send(l, "POST", `/api/approvals/${asked.id}/approve`, {});
  // A boon whose debtor is 600 characters of story, not a name (#990), owed to the player's character, who sees it.
  const story = "The debt was written in silver on the night the river froze, and sealed. ".repeat(9).slice(0, 600).trim();
  await send(l, "POST", `/api${base}/boons`, { boons: [{ debtor: { name: story }, creditor: { character_id: pc }, kind: "major", made_on: "2026-10-03", reason: "Passage" }], note: "" });
  await send(l, "PUT", `/api${base}/boon-players`, { see: "owed", settle: false });
  const pc2 = await builtVampire(p, "Ezra Vale", "Brujah", { ...ATTRIBUTES_AND_FOCUSES, backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]], disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]] });
  await send(p, "POST", `/api/characters/${pc2}/home-troupe`, { troupe_id: troupeId });
  const making = await creatingVampire(p, "Wren Halloway", "Brujah", []);

  // The court: two NPCs with titles.
  const npcs: string[] = [];
  for (const [name, clan, title] of [["Aurelia Vance", "Ventrue", "Prince"], ["Dane Kessler", "Brujah", "Sheriff"]] as const) {
    const npc = await send(l, "POST", `/api${base}/npcs`, { name, wizard: false });
    npcs.push(npc.id);
    await send(l, "PUT", `/api/characters/${npc.id}/npc/ratings`, { category: "sect", name: "Camarilla", rating: null, detail: "" });
    await send(l, "PUT", `/api/characters/${npc.id}/npc/ratings`, { category: "clan", name: clan, rating: null, detail: "" });
    await send(l, "PUT", `/api${base}/characters/${npc.id}/titles`, { titles: [title] });
  }

  // A game on now, a downtime cycle open with an action in, and a scene.
  const start = new Date(Date.now() - 30 * 60_000);
  start.setMinutes(0, 0, 0);
  const game = await send(l, "POST", `/api${base}/games`, { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 5 * 3600_000).toISOString() });
  const now = Date.now();
  const cycle = await send(l, "POST", `/api${base}/cycles`, { name: "Harvest Moon", closes_at: new Date(now + 7 * 86_400_000).toISOString(), grace_ends_at: new Date(now + 9 * 86_400_000).toISOString(), completion_xp: 2 });
  await send(l, "POST", `/api/cycles/${cycle.id}/open`);
  const form = await send(p, "GET", `/api/characters/${pc}/downtime`);
  const question = (form.questions as { id: string; prompt: string }[]).find((q) => q.prompt === "Downtime action")!;
  await send(p, "PUT", `/api/characters/${pc}/downtime/answers`, { answers: [{ question_id: question.id, slot: 1, body: "Host a salon for the Harpies and listen for talk of the Prince's health." }] });
  await send(p, "POST", `/api/characters/${pc}/downtime/submit`);
  // In the scene, a group of Stock NPCs with a power: its members a block each (#1326).
  const watch = await send(l, "POST", `/api${base}/npcs`, { name: "Harbour Watch", npc_form: "stock", stock: { rating: 3, count: 3, specializations: [{ type: "power", name: "Celerity" }, { type: "skill", name: "Brawl" }] } });
  // Its first member armed, the weapon's attack under it.
  const pike = await send(l, "POST", `/api${base}/equipment`, { character_id: watch.id, name: "Boarding pike with a long name", kind: "melee", grade: "standard", qualities: [{ name: "Accurate" }, { name: "Deadly" }] });
  await send(l, "PUT", `/api/characters/${watch.id}/npc/stock/items/${pike.id}`, { member: 1 });
  const scene = await send(l, "POST", `/api${base}/scenes`, { name: "Elysium", characters: [watch.id] });

  // A blog article with a long title and every tag, which the lead, the custodian too, publishes (#1158).
  const tagIds = ((await send(l, "GET", "/api/blog/tags")) as { id: string }[]).map((t) => t.id);
  const article = await send(l, "POST", "/api/blog/articles", { title: `Keeping a long-running chronicle of court intrigue fresh ${run}`, summary: story.slice(0, 300), body: `## Why\n\n${story}`, troupe_id: troupeId });
  await send(l, "PUT", `/api/blog/articles/${article.id}/tags`, { tag_ids: tagIds });
  await send(l, "POST", `/api/blog/articles/${article.id}/submit`);
  await send(l, "POST", `/api/blog/articles/${article.id}/publish`);
  await send(l, "PUT", `/api/blog/articles/${article.id}/featured`, { featured: true });

  // Signed out.
  const anon = await (await browser.newContext({ viewport })).newPage();
  // The troupe shows its profile to anyone, so the landing page (#1164) and the directory have
  // a troupe to list with a long name, and its public profile is all there.
  await send(l, "PUT", `/api${base}/profile/public`, { public: true });
  // The troupe directory (#1192), and a search that is sure to find it among other runs' troupes.
  const directory = `/find-a-troupe?name=${encodeURIComponent(`Drowned Crown ${run}`)}&new=1`;
  for (const url of ["/", "/find-a-troupe", directory, "/sign-in", "/sign-up", "/forgot-password", "/about", "/help", "/help/getting-started", `/t/${troupeId}`, "/blog", `/blog/${article.slug}`, "/blog/tags/storytelling"]) {
    seen.push(`anon ${screen(url)}`);
    await visit(anon, "anon", url, wide);
  }

  // The player: a character in creation opens on Create (#915).
  const mine = [`/characters/${pc}`, `/characters/${making}`, base, "/account", "/help"];
  await crawl(p, "player", ["/characters", ...mine, "/troupes", "/rules", "/check-in", "/characters/import", `/characters/${pc2}`], mine, wide, seen);
  for (const url of [`/play/characters/${pc}`, `/play/characters/${pc}?tab=boons`, `/play/characters/${pc}/ledger`, `/print/characters/${pc}`]) {
    seen.push(`player ${screen(url)}`);
    await visit(p, "player", url, wide);
  }

  // The narrator.
  await crawl(narrator.page, "narrator", [base], [base], wide, seen);

  // The storyteller, who is the custodian too.
  // Setup's settings with a page of their own open from "Open ›" in their cards, not from a tab or picker, so the walk starts at each (#1515).
  const setupPages = ["troupe/connectors", "troupe/export-and-import", "world/setting", "world/specialisations", "joining/starting-points", "advancement/costs", "rules/checks", "rules/house-traits", "rules/book-traits", "rules/languages", "rules/written-rules", "between-games/downtime-actions", "between-games/keywords"];
  const staffSeeds = [base, "/custodian", `/characters/${pc}`, `${base}/games/${game.id}`, `${base}/downtimes/${cycle.id}`, `${base}/npcs/${npcs[0]}`, `/characters/${npcs[0]}`, ...setupPages.map((page) => `${base}/setup/${page}`)];
  await crawl(l, "staff", staffSeeds, [base, "/custodian", `/characters/${pc}`, `/characters/${npcs[0]}`], wide, seen);
  for (const url of [`/play/troupes/${troupeId}/scenes`, `/play/troupes/${troupeId}/scenes/${scene.id}`, "/charts"]) {
    seen.push(`staff ${screen(url)}`);
    await visit(l, "staff", url, wide);
  }

  // The walk reached the troupe's tabs at the back of its picker, not only the first few, and Setup's last section from its list.
  expect(seen).toContain(`staff ${screen(`${base}/setup/community`)}`);
  // And the parts of Setup's Specialisation lists, from its picker.
  expect(seen).toContain(`staff ${screen(`${base}/setup/world/specialisations/influence-elite`)}`);
  expect(seen).toContain(`player ${screen(`/characters/${pc}/results`)}`);
  // And an NPC's, now in a picker too (#1220).
  expect(seen).toContain(`staff ${screen(`/characters/${npcs[0]}/ic-chat`)}`);
  // The boons screen's own tabs (#982): To review, Boonbreakers and Audits each at an address of its own.
  for (const part of ["review", "boonbreakers", "audits"]) expect(seen).toContain(`staff ${screen(`${base}/boons/${part}`)}`);
  expect(wide, `Wider than a ${viewport.width}px phone, of ${seen.length} screens`).toEqual([]);
});

type Insets = { top: number; right: number; bottom: number; left: number };

/**
 * The room an iPhone leaves for its notch or Dynamic Island, its rounded corners and its
 * home indicator, as `env(safe-area-inset-*)` (#1535). Chromium draws none of them, but
 * can be told the insets; the page only gets them with viewport-fit=cover.
 */
async function iPhone(browser: Browser, storageState: Awaited<ReturnType<BrowserContext["storageState"]>>, sideways: boolean, insets: Insets): Promise<Page> {
  const viewport = sideways ? { width: 844, height: 390 } : { width: 390, height: 844 };
  const page = await (await browser.newContext({ storageState, viewport, isMobile: true, hasTouch: true })).newPage();
  await (await page.context().newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
  return page;
}

/** A screenshot with the screen's unsafe edges in red, to see what is under them. */
async function shotWithInsets(page: Page, name: string, insets: Insets) {
  await page.evaluate((i) => {
    for (const [edge, size] of Object.entries(i)) {
      if (!size) continue;
      const bar = document.createElement("div");
      bar.className = "e2e-inset";
      const across = edge === "top" || edge === "bottom";
      bar.style.cssText = `position:fixed;${edge}:0;${across ? "left:0;right:0" : "top:0;bottom:0"};${across ? "height" : "width"}:${size}px;background:rgb(255 0 0 / 0.35);z-index:2147483647;pointer-events:none`;
      document.body.append(bar);
    }
  }, insets);
  await page.screenshot({ ...shots(name), fullPage: false });
  await page.evaluate(() => document.querySelectorAll(".e2e-inset").forEach((bar) => bar.remove()));
}

/**
 * On an iPhone with a notch and a home indicator, installed to the home screen (#1535): the
 * header's ground goes under the status bar and its buttons below it; a troupe's bottom bar
 * reaches the foot of the screen with its shortcuts above the home indicator; its top bar,
 * its menu and a full-screen dialog keep below the status bar; Back to top stays above the
 * home indicator. Sideways, the page, the sidebar and a dialog keep clear of the notch.
 */
test("on an iPhone with a notch and a home indicator, the header, a troupe's bars and menu, dialogs and Back to top keep clear of them, upright and sideways (#1535)", async ({ browser }) => {
  test.skip(test.info().project.name !== "phone", "phone only: it sets its own screens");
  const custodian = await person(browser, "notch-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "notch-lead");
  const troupeName = `Court of Notches ${run}`;
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: troupeName, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const base = `/troupes/${(await made.json()).id}`;
  const state = await lead.page.context().storageState();

  // Upright: the status bar's 47 px at the top, the home indicator's 34 px at the foot.
  const upright = { top: 47, right: 0, bottom: 34, left: 0 };
  const phone = await iPhone(browser, state, false, upright);
  await phone.goto(`${base}/at-game`);
  const shortcuts = phone.getByRole("navigation", { name: "Shortcuts" });
  await expect(shortcuts.getByRole("link", { name: "Home" })).toBeVisible();
  expect((await phone.getByRole("banner").boundingBox())!.y).toBe(0);
  expect((await phone.getByRole("button", { name: "Search everything" }).boundingBox())!.y).toBeGreaterThanOrEqual(47);
  const bar = (await shortcuts.boundingBox())!;
  expect(Math.round(bar.y + bar.height)).toBe(844);
  for (const target of [...(await shortcuts.getByRole("link").all()), shortcuts.getByRole("button", { name: "Menu" })]) {
    const box = (await target.boundingBox())!;
    expect(box.y + box.height, (await target.textContent()) ?? "").toBeLessThanOrEqual(844 - 34);
  }
  // The page's foot scrolls clear of the bar, and the bar's top stays below the status bar,
  // whose ground is solid, as the page scrolls under it.
  expect(await phone.evaluate(() => getComputedStyle(document.body).paddingBottom)).toBe(`${64 + 34}px`);
  const menuButton = phone.getByRole("button", { name: "Open the troupe menu" });
  const topBar = menuButton.locator("xpath=ancestor::div[contains(concat(' ', @class, ' '), ' sticky ')][1]");
  expect(await topBar.evaluate((el) => getComputedStyle(el).top)).toBe("47px");
  expect(await phone.evaluate(() => getComputedStyle(document.body, "::after").height)).toBe("47px");
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await shotWithInsets(phone, "notch-troupe-bars", upright);

  // The troupe menu fills the screen, its × below the status bar and its last link above the home indicator.
  await menuButton.click();
  const menu = phone.getByRole("dialog", { name: "Troupe menu" });
  await expect(menu).toBeVisible();
  expect((await menu.boundingBox())!.y).toBe(0);
  expect((await menu.getByRole("button", { name: "Close the menu" }).boundingBox())!.y).toBeGreaterThanOrEqual(47);
  const links = menu.getByRole("navigation", { name: "Troupe", exact: true });
  await links.evaluate((nav) => (nav.scrollTop = nav.scrollHeight));
  const last = (await links.getByRole("link").last().boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(844 - 34);
  await shotWithInsets(phone, "notch-troupe-menu", upright);
  await phone.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // A full-screen dialog on a phone: its title below the status bar, Close above the home indicator.
  await phone.getByRole("button", { name: "Search everything" }).click();
  const search = phone.getByRole("dialog", { name: "Search" });
  await expect(search).toBeVisible();
  expect((await search.getByRole("heading", { name: "Search", exact: true }).boundingBox())!.y).toBeGreaterThanOrEqual(47);
  const close = (await search.getByRole("button", { name: "Close", exact: true }).boundingBox())!;
  expect(close.y + close.height).toBeLessThanOrEqual(844 - 34);
  await shotWithInsets(phone, "notch-search", upright);
  await phone.keyboard.press("Escape");

  // Back to top, on the manual, scrolled down: above the home indicator.
  await phone.goto("/help/players");
  await expect(phone.getByRole("heading", { name: "Players", level: 1 })).toBeVisible();
  await phone.evaluate(() => window.scrollTo(0, window.innerHeight * 3));
  const top = phone.getByRole("button", { name: "Back to the top" });
  await expect(top).toBeVisible();
  const topBox = (await top.boundingBox())!;
  expect(topBox.y + topBox.height).toBeLessThanOrEqual(844 - 34 - 16);

  // Sideways: the notch on the left, as much room kept on the right, the home indicator's 21 px at the foot.
  const sideways = { top: 0, right: 47, bottom: 21, left: 47 };
  const wide = await iPhone(browser, state, true, sideways);
  await wide.goto(base);
  const aside = wide.getByRole("complementary");
  await expect(aside).toContainText(troupeName);
  expect((await aside.boundingBox())!.x).toBeGreaterThanOrEqual(47);
  const main = (await wide.locator("main").boundingBox())!;
  expect(main.x).toBeGreaterThanOrEqual(47);
  expect(main.x + main.width).toBeLessThanOrEqual(844 - 47);
  const bell = (await wide.getByRole("button", { name: "Search everything" }).boundingBox())!;
  expect(bell.x + bell.width).toBeLessThanOrEqual(844 - 47);
  expect(await wide.evaluate(() => document.documentElement.scrollWidth)).toBe(844);
  await shotWithInsets(wide, "notch-sideways", sideways);
  // A dialog in the middle keeps clear of the notch and the home indicator.
  await wide.getByRole("button", { name: "Search everything" }).click();
  const dialog = (await wide.getByRole("dialog", { name: "Search" }).boundingBox())!;
  expect(dialog.x).toBeGreaterThanOrEqual(47);
  expect(dialog.x + dialog.width).toBeLessThanOrEqual(844 - 47);
  expect(dialog.y + dialog.height).toBeLessThanOrEqual(390 - 21);
  await shotWithInsets(wide, "notch-sideways-search", sideways);
});

/** Each choice row (Segmented) that hides some of itself: an option past the row's edge, or its words cut. */
function clipped(page: Page) {
  return page.evaluate(() => {
    const found: string[] = [];
    for (const row of Array.from(document.querySelectorAll<HTMLElement>("[role=radiogroup]"))) {
      const r = row.getBoundingClientRect();
      if (!r.width) continue;
      const name = row.getAttribute("aria-label");
      for (const option of Array.from(row.querySelectorAll<HTMLElement>("[role=radio]"))) {
        const o = option.getBoundingClientRect();
        if (o.right > r.right + 1 || o.bottom > r.bottom + 1) found.push(`${name}: "${option.innerText}" runs past the row`);
        if (option.scrollWidth > option.clientWidth + 1) found.push(`${name}: "${option.innerText}" is cut`);
      }
    }
    return found;
  });
}

/**
 * The narrowest phones, 320px and 360px wide (#1297): the signed-out top bar, the Play View's
 * notes (a Stock NPC's too), and choice rows with Large text all fit, nothing cut or sideways.
 */
test("at 320px and 360px the signed-out top bar, the Play View's notes and choice rows at Large text fit (#1297)", async ({ browser }) => {
  test.skip(test.info().project.name !== "phone", "phone only");
  test.slow();
  const wide: string[] = [];
  const small = { width: 320, height: 640 };

  // Signed out, the top bar's "Create account" says "Sign up" where it wouldn't fit.
  const anon = await (await browser.newContext({ viewport: small })).newPage();
  const bar = anon.getByRole("navigation", { name: "Main" });
  for (const width of [320, 360]) {
    await anon.setViewportSize({ width, height: 640 });
    for (const url of ["/", "/sign-in", "/help", "/find-a-troupe"]) {
      await anon.goto(url);
      await expect(bar.getByRole("link", { name: "Sign in" })).toBeVisible();
      await expect(bar.getByRole("link", { name: width === 320 ? "Sign up" : "Create account" })).toBeVisible();
      const over = await overflow(anon);
      if (over) wide.push(`signed out, ${width}px, ${url}: ${over}`);
    }
  }

  const custodian = await person(browser, "narrowphone-cu", { viewport: small });
  makeCustodian(custodian.email);
  const lead = await person(browser, "narrowphone-le", { viewport: small });
  const l = lead.page;
  const { id: troupeId } = await send(custodian.page, "POST", "/api/troupes", { name: `Court of Narrow Screens ${run}`, lead_handle: lead.handle });
  const npc = await send(l, "POST", `/api/troupes/${troupeId}/npcs`, { name: "Ottaviano Montefeltro della Rovere", wizard: false });
  const stock = await send(l, "POST", `/api/troupes/${troupeId}/npcs`, { name: "Doorman of the Narrow Gate", npc_form: "stock" });
  const screens = [`/troupes/${troupeId}/roster`, `/troupes/${troupeId}/npcs`, `/troupes/${troupeId}/setup/rules/checks`, `/play/characters/${npc.id}`, `/play/characters/${stock.id}`];
  for (const size of ["normal", "large"]) {
    await send(l, "PATCH", "/api/preferences", { text_size: size });
    for (const width of [320, 360]) {
      await l.setViewportSize({ width, height: 640 });
      for (const url of screens) {
        await l.goto(url);
        if (url.startsWith("/play/")) await expect(l.getByRole("button", { name: "Add note" })).toBeVisible();
        else if (url.includes("/roster")) await expect(l.getByLabel("Show NPCs too")).toBeVisible();
        else if (url.endsWith("/npcs")) await expect(l.getByLabel("Show archived")).toBeVisible();
        else await expect(l.getByRole("radiogroup").first()).toBeVisible();
        await l.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
        const at = `${size} text, ${width}px, ${screen(url)}`;
        const over = await overflow(l);
        if (over) wide.push(`${at}: ${over}`);
        for (const cut of await clipped(l)) wide.push(`${at}: ${cut}`);
        if (url.startsWith("/play/")) {
          const right = (await l.getByRole("button", { name: "Add note" }).boundingBox())!;
          if (right.x + right.width > width + 1) wide.push(`${at}: "Add note" ends at ${Math.round(right.x + right.width)}px`);
        }
      }
    }
  }
  await l.setViewportSize(small);
  await l.goto(`/troupes/${troupeId}/roster`);
  await expect(l.getByLabel("Show NPCs too")).toBeVisible();
  await l.screenshot(shots("roster-show-large-text-320"));
  expect(wide, "Wider than a narrow phone, or cut").toEqual([]);
});

/**
 * The way back at the top of a page is a chip on a phone (#1325): a seen edge, a fill,
 * parchment at full size, naming the page it goes to. On a scene and a game night, only the
 * page just above, not the whole trail. At 320px and 375px, Normal and Large text, it is one
 * line, a long troupe name cut with an ellipsis, and nothing is wider than the screen. From
 * sm up the breadcrumb is the whole quiet trail it was, and BackLink the grey words.
 */
test("on a phone the way back is a chip naming the page above, one line at 320px with Large text; from sm up the trail is as it was (#1325)", async ({ browser }) => {
  test.skip(test.info().project.name !== "phone", "phone only");
  test.slow();
  const small = { width: 320, height: 640 };
  const custodian = await person(browser, "backchip-cu", { viewport: small });
  makeCustodian(custodian.email);
  const lead = await person(browser, "backchip-le", { viewport: small });
  const player = await person(browser, "backchip-pl", { viewport: small });
  const l = lead.page;
  // Longer than any phone is wide, in words short enough for the troupe's own heading at 320px.
  const troupeName = `The Most Serene Court of the Lantern Gate by the Old River Wall ${run}`;
  const { id: troupeId } = await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  const base = `/troupes/${troupeId}`;
  const scene = await send(l, "POST", `/api/troupes/${troupeId}/scenes`, { name: "Warehouse ambush" });
  const start = new Date(Date.now() + 2 * 86400e3);
  const game = await send(l, "POST", `/api/troupes/${troupeId}/games`, { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 5 * 3600e3).toISOString() });
  const location = await send(l, "POST", `/api/troupes/${troupeId}/locations`, { name: "Grove Arcade", rating: 3 });
  const npc = await send(l, "POST", `/api/troupes/${troupeId}/npcs`, { name: "Ottaviano", wizard: false });
  const stock = await send(l, "POST", `/api/troupes/${troupeId}/npcs`, { name: "Doorman", npc_form: "stock" });
  // A downtime cycle with a long name, for a trail three levels deep (#1344).
  const cycleName = "The Long Night of the Lantern Gate Before the Feast of Saint Elmo";
  const cycle = await send(l, "POST", `/api/troupes/${troupeId}/cycles`, {
    name: cycleName,
    closes_at: new Date(Date.now() + 14 * 86400e3).toISOString(),
    grace_ends_at: new Date(Date.now() + 16 * 86400e3).toISOString(),
  });
  // An NPC and a player's character at home in the troupe, each with a long name, under NPCs and the Roster (#1345, #1516).
  const longName = "Ottaviano Benedetto Castellucci della Rovere di Montefeltro";
  const longNpc = await send(l, "POST", `/api/troupes/${troupeId}/npcs`, { name: longName, wizard: false });
  await backstoryOptional(l, troupeId);
  const home = await builtVampire(player.page, "Bartholomew Aldous Fenwick-Carrington", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  const joining = await send(player.page, "POST", `/api/characters/${home}/home-troupe`, { troupe_id: troupeId });
  await send(l, "POST", `/api/approvals/${joining.id}/approve`, {});
  // A player's character asking to join: the lead sees it with the way back to the troupe.
  const pc = await send(player.page, "POST", "/api/characters", { splat: "vampire", name: "Hollis" });
  await send(player.page, "POST", `/api/characters/${pc.id}/troupes`, { troupe_id: troupeId });
  const article = await send(custodian.page, "POST", "/api/blog/articles", { title: `Minding the chip at Elysium ${run}`, summary: "Mind the way back.", body: "Tap it.", troupe_id: null });
  await send(custodian.page, "POST", `/api/blog/articles/${article.id}/submit`);
  const { slug } = await send(custodian.page, "POST", `/api/blog/articles/${article.id}/publish`);

  // Each page, its way back's words and where it goes; those with `crumb` a breadcrumb.
  const pages = [
    { name: "scene", url: `/play/troupes/${troupeId}/scenes/${scene.id}`, back: "← Scenes", to: `/play/troupes/${troupeId}/scenes`, crumb: true },
    { name: "scenes", url: `/play/troupes/${troupeId}/scenes`, back: "← At game", to: `${base}/at-game`, crumb: true },
    { name: "game-night", url: `${base}/games/${game.id}`, back: "← At game", to: `${base}/at-game`, crumb: true },
    // A page under the NPCs (#1342, #1516).
    { name: "stock-npc", url: `${base}/npcs/${stock.id}`, back: "← NPCs", to: `${base}/npcs`, crumb: true },
    // A tab's sub-page, a level of the Who's Who, and a cycle's part three levels down (#1344).
    { name: "influence-effects", url: `${base}/influence-log/effects`, back: "← Influence log", to: `${base}/influence-log`, crumb: true },
    { name: "whos-who-characters", url: `${base}/whos-who/characters`, back: "← Who's Who", to: `${base}/whos-who`, crumb: true },
    { name: "cycle-part", url: `${base}/downtimes/${cycle.id}/form`, back: `← ${cycleName}`, to: `${base}/downtimes/${cycle.id}`, crumb: true },
    // A character, under the NPCs or the Roster where it lives, and its Jyhad card a level deeper, under it (#1345).
    { name: "npc", url: `/characters/${longNpc.id}`, back: "← NPCs", to: `${base}/npcs`, crumb: true },
    { name: "pc-home", url: `/characters/${home}`, back: "← Roster", to: `${base}/roster`, crumb: true },
    { name: "jyhad-npc", url: `/print/characters/${longNpc.id}/jyhad`, back: `← ${longName}`, to: `/characters/${longNpc.id}`, crumb: true },
    // Named by `?troupe=`, as the log links it: back to Approvals while it asks to join, or the roster.
    { name: "character", url: `/characters/${pc.id}?troupe=${troupeId}`, back: `← ${troupeName}`, to: new RegExp(`^${base}/(approvals|characters)$`) },
    { name: "location", url: `${base}/locations/${location.id}`, back: "← All locations", to: `${base}/locations` },
    { name: "play-view", url: `/play/characters/${npc.id}`, back: "← Ottaviano", to: `/characters/${npc.id}` },
    { name: "article", url: `/blog/${slug}`, back: "← Blog", to: "/blog" },
  ];
  const wrong: string[] = [];
  for (const size of ["normal", "large"]) {
    await send(l, "PATCH", "/api/preferences", { text_size: size });
    for (const width of [320, 375]) {
      await l.setViewportSize({ width, height: 640 });
      for (const page of pages) {
        await l.goto(page.url);
        const chip = l.getByRole("link", { name: page.back, exact: true });
        await expect(chip).toBeVisible();
        await expect(chip).toHaveAttribute("href", page.to);
        await l.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
        const at = `${size} text, ${width}px, ${page.name}`;
        if (page.crumb) {
          const crumbs = l.getByRole("navigation", { name: "Breadcrumb" });
          await expect(crumbs.getByRole("link")).toHaveText([page.back]);
        }
        const look = await chip.evaluate((a) => {
          const style = getComputedStyle(a);
          const words = a.querySelector("span")!;
          const r = a.getBoundingClientRect();
          return {
            edge: style.borderTopWidth !== "0px" && style.borderTopStyle !== "none",
            fill: style.backgroundColor !== "rgba(0, 0, 0, 0)" && style.backgroundColor !== "transparent",
            full: style.fontSize === getComputedStyle(document.documentElement).fontSize,
            parchment: style.color === "rgb(237, 228, 211)",
            tall: r.height >= 40,
            oneLine: words.getBoundingClientRect().height < parseFloat(getComputedStyle(words).lineHeight) * 1.5,
            cut: words.scrollWidth > words.clientWidth + 1,
            ellipsis: getComputedStyle(words).textOverflow === "ellipsis",
            right: r.right,
          };
        });
        if (!look.edge || !look.fill) wrong.push(`${at}: no chip's edge and fill`);
        if (!look.full) wrong.push(`${at}: not full-size type`);
        if (!look.parchment) wrong.push(`${at}: not parchment`);
        if (!look.tall) wrong.push(`${at}: under 40px tall`);
        if (!look.oneLine) wrong.push(`${at}: more than one line`);
        if (!look.ellipsis) wrong.push(`${at}: not cut with an ellipsis`);
        if (look.right > width + 1) wrong.push(`${at}: ends at ${Math.round(look.right)}px`);
        // The troupe's name is longer than any phone is wide.
        if (["character", "cycle-part", "jyhad-npc"].includes(page.name) && !look.cut) wrong.push(`${at}: the long name isn't cut short`);
        const over = await overflow(l);
        if (over) wrong.push(`${at}: ${over}`);
        if (width === 320 || page.crumb) await l.screenshot({ ...shots(`back-chip-${page.name}-${size}-${width}`), fullPage: false });
      }
    }
  }
  expect(wrong, "The way back on a phone").toEqual([]);

  // From sm up, the breadcrumb is the whole trail of quiet links, and BackLink grey words with no edge.
  await send(l, "PATCH", "/api/preferences", { text_size: "normal" });
  const desk = await (await browser.newContext({ storageState: await l.context().storageState(), viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false })).newPage();
  await desk.goto(pages[0]!.url);
  const crumbs = desk.getByRole("navigation", { name: "Breadcrumb" });
  await expect(crumbs.getByRole("link")).toHaveText([troupeName, "At game", "Scenes"]);
  await desk.goto(pages.find((p) => p.name === "location")!.url);
  const back = desk.getByRole("link", { name: "← All locations", exact: true });
  await expect(back).toBeVisible();
  expect(await back.evaluate((a) => [getComputedStyle(a).borderTopWidth, getComputedStyle(a).fontSize, getComputedStyle(a).backgroundColor])).toEqual(["0px", "14px", "rgba(0, 0, 0, 0)"]);
  await desk.goto(pages[0]!.url);
  await expect(crumbs.getByRole("link")).toHaveText([troupeName, "At game", "Scenes"]);
  await desk.screenshot({ ...shots("back-chip-scene-desktop"), fullPage: false });
  // The NPCs' trail, a level deeper (#1342, #1516): at sm with Large text, the long
  // troupe name wraps onto lines of its own, nothing wider than the window.
  await desk.goto(`${base}/npcs/${stock.id}`);
  await expect(crumbs.getByRole("link")).toHaveText([troupeName, "NPCs"]);
  await send(l, "PATCH", "/api/preferences", { text_size: "large" });
  await desk.setViewportSize({ width: 640, height: 900 });
  await desk.reload();
  await expect(crumbs.getByRole("link")).toHaveText([troupeName, "NPCs"]);
  await desk.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  expect(await overflow(desk), "The NPCs' trail at sm with Large text").toBeFalsy();
  await desk.screenshot({ ...shots("roster-trail-sm-large"), fullPage: false });
  // A cycle's part, three levels down (#1344): the long troupe and cycle names wrap, at sm with Large text.
  await desk.goto(`${base}/downtimes/${cycle.id}/form`);
  await expect(crumbs.getByRole("link")).toHaveText([troupeName, "Downtimes", cycleName]);
  await desk.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  expect(await overflow(desk), "A cycle's trail at sm with Large text").toBeFalsy();
  await desk.screenshot({ ...shots("cycle-trail-sm-large"), fullPage: false });
  // A character's sub-page, four levels down (#1345): the long troupe and character names wrap, at sm with Large text.
  await desk.goto(`/print/characters/${longNpc.id}/jyhad`);
  await expect(crumbs.getByRole("link")).toHaveText([troupeName, "NPCs", longName]);
  await desk.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  expect(await overflow(desk), "A character's sub-page trail at sm with Large text").toBeFalsy();
  await desk.screenshot({ ...shots("character-trail-sm-large"), fullPage: false });
});

/**
 * A troupe's heading on a narrow phone (#1335). Where a word of its name is wider than the
 * screen, as "Featherstonehaughcholmondeley" is at 320px with Large text, the heading shows the
 * abbreviation the troupe goes by; its full name is still the heading's name and in the
 * page's title. Where what it goes by is its full name (a made abbreviation another troupe
 * makes too), the name breaks inside the word rather than widen the page. On a desktop, the
 * full name.
 */
test("a troupe's heading shows its abbreviation where a word of its name won't fit a 320px phone with Large text, and never widens the page (#1335)", async ({ browser }) => {
  test.skip(test.info().project.name !== "phone", "phone only");
  test.slow();
  const small = { width: 320, height: 640 };
  const custodian = await person(browser, "longtroupe-cu", { viewport: small });
  makeCustodian(custodian.email);
  const lead = await person(browser, "longtroupe-le", { viewport: small });
  const l = lead.page;
  // Its first word is too long for the screen in Google's fonts and in the narrower fallback ones (#1777).
  const troupeName = `Featherstonehaughcholmondeley Court ${run}`;
  const { id: troupeId } = await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  // Both make "FC" and the first digit of `run`, so each goes by its full name.
  await send(custodian.page, "POST", "/api/troupes", { name: `Fortescue Court ${run}`, lead_handle: custodian.handle });
  expect((await send(l, "GET", `/api/troupes/${troupeId}`)).abbreviation).toBe(troupeName);
  const urls = [`/troupes/${troupeId}`, `/troupes/${troupeId}/setup/rules/checks`, `/t/${troupeId}`];
  await send(l, "PATCH", "/api/preferences", { text_size: "large" });

  const wrong: string[] = [];
  // Each of the troupe's pages at 320px with Large text: its heading shows `shown`, and nothing is wider than the screen.
  const check = async (state: string, shown: string) => {
    for (const url of urls) {
      await l.goto(url);
      const heading = l.getByRole("heading", { level: 1, name: troupeName, exact: true });
      await expect(heading).toBeVisible();
      if (shown === troupeName) await expect(heading.getByText(troupeName, { exact: true })).not.toHaveClass(/sr-only/);
      else await expect(heading.getByText(shown, { exact: true })).toHaveAttribute("aria-hidden", "true");
      await expect(l).toHaveTitle(new RegExp(troupeName));
      await l.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
      const at = `${state}, ${screen(url)}`;
      // On a troupe's own pages a phone's top bar names the troupe for its staff, the heading kept for screen readers (#1517).
      // In a Setup section its menu button is a back arrow to Setup's list (#1515).
      const menu = l.getByRole("button", { name: "Open the troupe menu" }).or(l.getByRole("link", { name: "Back to Setup", exact: true }));
      const named = (await menu.isVisible()) ? menu.locator("..").getByText(troupeName, { exact: true }) : heading;
      const box = (await named.boundingBox())!;
      if (box.x + box.width > small.width + 1) wrong.push(`${at}: the heading ends at ${Math.round(box.x + box.width)}px`);
      const over = await overflow(l);
      if (over) wrong.push(`${at}: ${over}`);
    }
  };

  // Going by its full name, the name breaks to fit.
  await check("full name", troupeName);
  await l.goto(urls[0]!);
  await expect(l.getByRole("heading", { level: 1, name: troupeName, exact: true })).toBeVisible();
  await l.screenshot({ ...shots("long-troupe-name-large-320"), fullPage: false });
  // With an abbreviation of its own, the heading shows that.
  const abbreviation = `FC${run.slice(-8)}`;
  await send(l, "PATCH", `/api/troupes/${troupeId}`, { abbreviation });
  await check("abbreviation", abbreviation);
  await l.goto(urls[0]!);
  await expect(l.getByRole("heading", { level: 1, name: troupeName, exact: true })).toBeVisible();
  await l.screenshot({ ...shots("troupe-abbreviation-large-320"), fullPage: false });
  expect(wrong, "A long troupe name on a narrow phone").toEqual([]);

  // On a desktop, the full name, not the abbreviation.
  await send(l, "PATCH", "/api/preferences", { text_size: "normal" });
  const desk = await (await browser.newContext({ storageState: await l.context().storageState(), viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false })).newPage();
  await desk.goto(urls[0]!);
  const heading = desk.getByRole("heading", { level: 1, name: troupeName, exact: true });
  await expect(heading.getByText(troupeName, { exact: true })).not.toHaveClass(/sr-only/);
  await expect(heading.getByText(abbreviation, { exact: true })).toHaveCount(0);
});

/**
 * The desktop top bar is one line and fits the window at its narrowest, 1024px, with Large
 * text too (#1190), and at 1280px: for the widest bar there is, a custodian with a long name
 * (#746). Large text cuts the name shorter, and "(custodian)" is dropped where the name would
 * have less than ten letters beside it (#1198); the account link still has both whole. How much
 * room there is depends on the font, Google's or the fallback, so it is measured (#1777).
 */
test("the desktop top bar fits a 1024px window, with Large text too", async ({ browser }) => {
  test.skip(test.info().project.name !== "desktop", "desktop only");
  const { page, email } = await person(browser, "LayoutBarLarge-custodian-with-a-long-name", { viewport: { width: 1024, height: 800 } });
  const name = "LayoutBarLarge-custodian-with-a-long-name";
  makeCustodian(email);
  const wide: string[] = [];
  const labels: string[] = [];
  const fontSize = () => page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
  const account = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: new RegExp(`^Your account: ${name} \\(custodian\\)$`) });
  for (const [size, px] of [["normal", "16px"], ["large", "18.4px"]] as const) {
    await send(page, "PATCH", "/api/preferences", { text_size: size });
    for (const width of [1024, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const url of ["/characters", "/custodian", "/account"]) {
        await page.goto(url);
        await expect(account).toBeVisible();
        await expect.poll(fontSize).toBe(px);
        await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
        const at = `${size} text, ${width}px, ${url}`;
        const over = await overflow(page);
        if (over) wide.push(`${at}: ${over}`);
        const height = (await page.getByRole("banner").boundingBox())!.height;
        if (height > 80) wide.push(`${at}: the top bar is ${Math.round(height)}px tall, more than one line`);
        // "(custodian)" shows where there's room for it; where not, it wraps out of sight.
        const bar = await account.evaluate((a, name) => {
          const spans = [...a.querySelectorAll("span")];
          const label = spans.find((s) => s.textContent === " (custodian)")!;
          const box = label.parentElement!;
          const isShown = () => label.getBoundingClientRect().top < box.getBoundingClientRect().bottom;
          const shown = isShown();
          const text = spans.find((s) => s.textContent === name && s.childElementCount === 0)!;
          const ruler = document.createElement("canvas").getContext("2d")!;
          ruler.font = getComputedStyle(text).font;
          const width = text.clientWidth;
          // What the label needs: itself, the gap and 10ch of the name.
          const needs = ruler.measureText("0".repeat(10)).width + parseFloat(getComputedStyle(box).columnGap) + label.getBoundingClientRect().width;
          const room = box.getBoundingClientRect().width;
          // With a little less room than that it goes, and with a little more it shows, in any font.
          box.style.flex = "none";
          box.style.width = `${needs - 3}px`;
          const less = isShown();
          box.style.width = `${needs + 3}px`;
          const more = isShown();
          box.style.flex = box.style.width = "";
          return { shown, room, needs, less, more, width, tenLetters: ruler.measureText(`${name.slice(0, 10)}…`).width };
        }, name);
        // Always shown at Normal text; at Large text, where there's room.
        const wanted = size === "normal" || bar.room >= bar.needs;
        if (bar.shown !== wanted) labels.push(`${at}: "(custodian)" is ${bar.shown ? "shown" : "hidden"}, with ${Math.round(bar.room)}px for the ${Math.round(bar.needs)}px it needs`);
        if (bar.less || !bar.more) labels.push(`${at}: "(custodian)" is ${bar.less ? "shown" : "hidden"} with 3px ${bar.less ? "too little" : "to spare"}`);
        if (bar.width < bar.tenLetters) labels.push(`${at}: the name is ${bar.width}px, less than ten letters (${Math.round(bar.tenLetters)}px)`);
      }
    }
  }
  expect(wide, "The top bar is wider than the window or more than one line").toEqual([]);
  expect(labels, "The name or its label in the top bar").toEqual([]);
  // Cut short, the name and its label are whole in the link's name and its tooltip.
  await expect(account).toHaveAttribute("title", `${name} (custodian)`);
  await page.screenshot(shots("top-bar-large-text"));
});
