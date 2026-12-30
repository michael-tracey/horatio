import { execFileSync } from "node:child_process";
import { expect, test, type Browser, type BrowserContextOptions, type Locator, type Page } from "@playwright/test";

/**
 * What the e2e specs share: signing people up, and building characters through the
 * API. Every test in a worker shares one `run`, whatever its file, so a person or
 * troupe name used by two tests clashes (src/e2eNames.test.ts guards it).
 */

export const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
export const PASSWORD = "a long enough password";

/**
 * What writes a day so many from now, or before it with a negative number, as the API does:
 * "2026-12-21". It counts from the moment it was made, so a test that spans midnight goes on
 * with the days it began with (#1746). Days are UTC's, as for a troupe with no time zone.
 */
export function daysFromNow(): (n: number) => string {
  const began = Date.now();
  return (n) => new Date(began + n * 86_400_000).toISOString().slice(0, 10);
}

export const shots = (name: string) => ({ path: `test-results/screens/${test.info().project.name}-${name}.png`, fullPage: true });

/**
 * The Play View's Undo, in its header on every tab, once it says it takes back
 * `tap` (the log's line for it, or a pattern for the start of it).
 */
export async function undoInHeader(page: Page, tap: string | RegExp) {
  const undo = page.getByRole("banner").getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toHaveAccessibleDescription(typeof tap === "string" ? `Undo ${tap}` : new RegExp(`^Undo ${tap.source}`));
  return undo;
}

/** Which section of Setup each optional feature's card is in (#1515), by the card's title. */
const FEATURE_SECTIONS: Record<string, SetupSection> = {
  Boons: "court",
  "Blood bonds": "court",
  "Court over time, for players": "court",
  "Player Nominations": "community",
  Remembrances: "community",
  "Chronicle, for players": "community",
  Quests: "between-games",
  Feeding: "between-games",
  "Characters produce items": "between-games",
  "Items that expire": "between-games",
  "Golconda and Enlightened": "rules",
};

/**
 * Switches one of a troupe's optional features on or off, by the switch in its card's header
 * in Setup (#1515), the one place each is switched. Waits for the toast.
 */
export async function switchFeature(page: Page, troupeId: string, name: string, on: boolean) {
  await setupSection(page, troupeId, FEATURE_SECTIONS[name]!);
  const toggle = page.locator("main").getByRole("switch", { name, exact: true });
  await expect(toggle).toHaveAttribute("aria-checked", String(!on));
  await toggle.click();
  await expect(page.getByText(`${name}: switched ${on ? "on" : "off"}.`)).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

/**
 * A working tab's settings (#1515): its "Settings ›" link opens the card that holds them in
 * Setup. Gives the section of Setup it opened, `section` naming it ("Court", "Game nights").
 */
export async function tabSettings(page: Page, section: string): Promise<Locator> {
  await page.locator("main").getByRole("link", { name: "Settings ›", exact: true }).click();
  const opened = page.locator("main").getByRole("group", { name: section, exact: true });
  await expect(opened).toBeVisible();
  return opened;
}

/** Back from a tab's settings in Setup (`tabSettings`) to the tab. */
export async function closeTabSettings(opened: Locator) {
  await opened.page().goBack();
  await expect(opened).toBeHidden();
}

/**
 * The site's main navigation in the top bar (#746): the bar itself on a wide screen;
 * below 1024px, behind the Menu button, which this opens if it isn't open already.
 * Characters, Troupes, Rulebook, Help, Custodian, the account link and Sign
 * out are all in it; Blog only in the menu (#1181).
 */
export async function topBar(page: Page): Promise<Locator> {
  const nav = page.getByRole("navigation", { name: "Main" });
  if ((page.viewportSize()?.width ?? 1280) >= 1024) return nav;
  // In the site's header: a troupe's bottom bar has a Menu of its own for staff (#1517).
  const menu = page.getByRole("banner").getByRole("button", { name: "Menu", exact: true });
  if ((await menu.getAttribute("aria-expanded")) !== "true") await menu.click();
  return nav;
}

/**
 * Opens or reloads a page with `go`, and waits until the answer to its GET of `path`, whatever
 * it says, has come and been drawn. For checking that what the answer would bring isn't there,
 * where nothing on the page says it has come (#1707): where something does, wait for that.
 */
export async function onceAnswered(page: Page, path: string, go: () => Promise<unknown>) {
  const answer = page.waitForResponse((r) => new URL(r.url()).pathname === path && r.request().method() === "GET" && r.status() < 500);
  await go();
  await (await answer).finished();
  await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(drawn)))));
}

/**
 * Opens the custodian's New troupe form, under Custodian › Troupe management
 * (#759), from wherever the page is.
 */
export async function openNewTroupe(page: Page): Promise<void> {
  await page.goto("/custodian/troupe-management");
  await expect(page.getByRole("heading", { name: "New troupe" })).toBeVisible();
}

/** A tab's name, with or without a count after it ("Results 2 new", "Being built 1 being built"). */
const tabName = (name: string) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\d+\\+? [\\w ]+)?$`);

/** Below `sm`, where a page's tabs are one section picker (#904). */
export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) < 640;

/**
 * The troupe's pages for its staff (#1517): from md up the sidebar, below it the top bar's
 * menu button, which opens the troupe menu. A player's troupe pages keep "Troupe sections".
 */
const sidebar = (page: Page) => page.locator("main").getByRole("navigation", { name: "Troupe", exact: true });
// In a Setup section the top bar's button is a back arrow (#1515): the bottom bar's Menu opens the menu too.
const menuButton = (page: Page) =>
  page
    .getByRole("button", { name: "Open the troupe menu" })
    .or(page.getByRole("navigation", { name: "Shortcuts", exact: true }).getByRole("button", { name: "Menu", exact: true }))
    .first();
const troupeMenu = (page: Page) => page.getByRole("dialog", { name: "Troupe menu" });

/** Which way a troupe's page shows its tabs, once it has drawn: the staff's sidebar, their phone menu, or the players' tabs. */
async function troupeNav(page: Page): Promise<"sidebar" | "menu" | "tabs"> {
  const tabs = page.locator("main").getByRole("navigation", { name: "Troupe sections", exact: true });
  await sidebar(page).or(menuButton(page)).or(tabs).first().waitFor();
  if (await sidebar(page).isVisible()) return "sidebar";
  if (await menuButton(page).isVisible()) return "menu";
  return "tabs";
}

/**
 * On a phone, opens the section picker named `nav` ("Troupe sections",
 * "Character tabs") and gives its sheet, where every tab is; Escape shuts it. For a
 * troupe's staff, "Troupe sections" is the troupe menu (#1517).
 */
export async function openSections(page: Page, nav = "Troupe sections"): Promise<Locator> {
  if (nav === "Troupe sections" && (await troupeNav(page)) === "menu") {
    await menuButton(page).click();
    await expect(troupeMenu(page)).toBeVisible();
    return troupeMenu(page);
  }
  await page.locator("main").getByRole("navigation", { name: nav, exact: true }).getByRole("button").click();
  const sheet = page.getByRole("dialog", { name: nav });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** Shuts the section picker's sheet, or the troupe menu, on a phone; nothing on a wide screen. */
export async function shutSections(page: Page, nav = "Troupe sections") {
  if (nav === "Troupe sections" && (await troupeMenu(page).isVisible())) {
    await page.keyboard.press("Escape");
    return expect(troupeMenu(page)).toBeHidden();
  }
  if (!isPhone(page)) return;
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: nav })).toBeHidden();
}

/**
 * A group's tabs: for staff its list in the sidebar, or in the troupe menu on a phone
 * (#1517); for a player its own row on a wide screen, while the group is open, and on a
 * phone its list in the section picker's sheet. A sheet or menu this opens, `shutSections` shuts.
 */
export async function groupTabs(page: Page, group: string, nav = "Troupe sections"): Promise<Locator> {
  if (nav === "Troupe sections") {
    const way = await troupeNav(page);
    if (way === "sidebar") return sidebar(page).getByRole("list", { name: group, exact: true });
    if (way === "menu") return (await openSections(page)).getByRole("list", { name: group, exact: true });
  }
  if (!isPhone(page)) return page.locator("main").getByRole("navigation", { name: group, exact: true });
  return (await openSections(page, nav)).getByRole("list", { name: group, exact: true });
}

/** On a phone, opens a tab through the section picker named `nav`, or the troupe menu: in its group, below any Recent at the top (#1048). */
async function pickSection(page: Page, nav: string, name: string) {
  const sheet = await openSections(page, nav);
  await sheet.getByRole("link", { name: tabName(name) }).last().click();
  await expect(sheet).toBeHidden();
}

/**
 * Opens a tab of a character's page, a PC's or an NPC's (#1220): in its one
 * row on a wide screen; on a phone, through the section picker.
 */
export async function characterTab(page: Page, name: string) {
  if (isPhone(page)) return pickSection(page, "Character tabs", name);
  return page.locator("main").getByRole("link", { name: tabName(name) }).click();
}

/**
 * The trail above a page under a troupe's tab (#1342, #1344): from sm up, its links in order,
 * `crumbs` (the troupe's name first); on a phone, only the chip back to the last of them.
 * With no `crumbs`, that there is none, as on a tab's landing page.
 */
export async function expectTrail(page: Page, crumbs: string[]) {
  const trail = page.getByRole("navigation", { name: "Breadcrumb" });
  if (crumbs.length === 0) return expect(trail).toHaveCount(0);
  if (isPhone(page)) return expect(trail.getByRole("link", { name: `← ${crumbs.at(-1)}` })).toBeVisible();
  await expect(trail.getByRole("list").getByRole("link")).toHaveText(crumbs);
}

/**
 * That `tab` of `group` is the one open: marked in the group's own row on a wide
 * screen; on a phone, named on the section picker ("Court, Bonds").
 */
export async function expectTabOpen(page: Page, group: string, tab: string, nav = "Troupe sections") {
  const main = page.locator("main");
  // For staff, marked in its group's list in the sidebar, or in the troupe menu on a phone (#1517).
  const way = nav === "Troupe sections" ? await troupeNav(page) : "tabs";
  if (way !== "tabs") {
    const list = await groupTabs(page, group);
    await expect(list.getByRole("link", { name: tabName(tab) })).toHaveAttribute("aria-current", "page");
    return shutSections(page);
  }
  if (isPhone(page)) {
    const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Just the tab for someone who sees one group (#1048).
    const named = group === tab ? escape(tab) : `(${escape(group)}\\W+)?${escape(tab)}`;
    return expect(main.getByRole("navigation", { name: nav, exact: true }).getByRole("button")).toHaveAccessibleName(new RegExp(`^${named}\\b`));
  }
  // In the group's own row, or the only row for someone who sees one group (#1048).
  const row = main.getByRole("navigation", { name: group, exact: true }).or(main.getByRole("navigation", { name: nav, exact: true }));
  await expect(row.getByRole("link", { name: tabName(tab) })).toHaveAttribute("aria-current", "page");
}

/**
 * That a tab in sight shows a count, such as "1 waiting", or none (`null`): in the
 * open group's row on a wide screen; on a phone, in the section picker's sheet, shut again after.
 */
export async function expectTabCount(page: Page, tab: string, count: string | null, nav = "Troupe sections") {
  // The last: in its group, below any Recent at the top of a phone's sheet (#1048).
  const shown = (within: Locator) =>
    count === null ? within.getByRole("link", { name: tab, exact: true }).last() : within.getByRole("link", { name: tabName(tab) }).getByLabel(count).last();
  const way = nav === "Troupe sections" ? await troupeNav(page) : "tabs";
  if (way === "sidebar") return expect(shown(sidebar(page))).toBeVisible();
  if (way === "tabs" && !isPhone(page)) return expect(shown(page.locator("main"))).toBeVisible();
  const sheet = await openSections(page, nav);
  await expect(shown(sheet)).toBeVisible();
  await shutSections(page, nav);
}

/** The group(s) each of a troupe's tabs is in (troupeTabs.ts). */
const TROUPE_GROUPS: Record<string, string[]> = {
  Overview: ["Troupe"],
  "The setting": ["Troupe"],
  "Who's Who": ["Troupe"],
  News: ["Troupe"],
  Announcements: ["Troupe"],
  Nominations: ["Troupe"],
  Remembrances: ["Troupe"],
  Chronicle: ["Troupe"],
  "House rules": ["Troupe"],
  Staff: ["Troupe"],
  Approvals: ["Characters"],
  Roster: ["Characters"],
  Players: ["Characters"],
  "Lines and veils": ["Characters"],
  Equipment: ["Characters"],
  "Shared backgrounds": ["Characters"],
  "All NPCs": ["NPCs"],
  "My NPCs": ["NPCs"],
  "At game": ["Game night"],
  Scenes: ["Game night"],
  "Award XP": ["Game night"],
  Titles: ["Court"],
  "Court over time": ["Court"],
  Boons: ["Court"],
  Bonds: ["Court"],
  "Web of obligation": ["Court"],
  // Staff find Map and Feeding territories under City; a player beside The setting (#1524, #1623).
  Map: ["City", "Troupe"],
  Locations: ["City"],
  "Feeding territories": ["City", "Troupe"],
  Downtimes: ["Between games"],
  "My work": ["Between games"],
  "Fill tables": ["Between games"],
  "Influence log": ["Between games"],
  Quests: ["Between games"],
  Setup: ["Setup"],
};

/**
 * Opens a tab of a troupe's page from wherever on it: on a wide screen through
 * its group in the row, unless that group is open; on a phone through the
 * section picker (#904).
 */
export async function troupeTab(page: Page, name: string) {
  // Staff's sidebar, or their phone's troupe menu (#1517).
  const way = await troupeNav(page);
  if (way === "sidebar") return sidebar(page).getByRole("link", { name: tabName(name) }).click();
  if (way === "menu" || isPhone(page)) return pickSection(page, "Troupe sections", name);
  const main = page.locator("main");
  const sections = main.getByRole("navigation", { name: "Troupe sections" });
  await sections.waitFor();
  const groups = TROUPE_GROUPS[name];
  if (!groups) throw new Error(`No troupe tab named ${name}`);
  // Someone who sees one group has its tabs as the only row (#1048).
  const only = sections.getByRole("link", { name: tabName(name) });
  if (await only.count()) return only.click();
  let group = groups[0]!;
  for (const g of groups) {
    if (await sections.getByRole("link", { name: tabName(g) }).count()) {
      group = g;
      break;
    }
  }
  const tab = main.getByRole("navigation", { name: group, exact: true }).getByRole("link", { name: tabName(name) });
  if (await tab.isVisible()) return tab.click();
  const groupLink = sections.getByRole("link", { name: tabName(group) });
  await groupLink.click();
  await expect(groupLink).toHaveAttribute("aria-current", "true");
  // A group of one is its tab; a group of more opens its first, or the one it names.
  if (await tab.count()) await tab.click();
}

/**
 * Opens a troupe's log from wherever on its page: it has no tab of its own, and opens
 * from the Overview's Latest in the log, for running staff (#1048).
 */
export async function troupeLog(page: Page) {
  await troupeTab(page, "Overview");
  await page.locator("main").getByRole("link", { name: "See the whole log" }).click();
  await expect(page).toHaveURL(/\/troupes\/[^/]+\/log$/);
}

/** Below `lg`, where a page's parts are one part picker's button (#906). */
export const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 1280) < 1024;

/**
 * Brings out the Sheet tab's −, +, Add and × for its player. Below `lg` the sheet opens
 * for reading, with them behind Make changes (#1055); a wide screen shows them already,
 * and so does a phone while the cart holds changes (its bar at the foot says so), or
 * when Make changes was left on for the character on this device (#1115).
 *
 * After Spend XP, wait for it to land ("Spent 4 XP.") first: until then the cart's bar
 * is still out, so this does nothing, and the spend then puts the sheet back to
 * reading, its Add buttons hidden again (#1459).
 */
export async function makeChanges(page: Page) {
  if (!isNarrow(page)) return;
  const main = page.locator("main");
  const make = main.getByRole("button", { name: "Make changes", exact: true });
  const out = main.getByRole("button", { name: "Done", exact: true }).or(main.getByRole("button", { name: / · Review$/ }));
  await expect(make.or(out).first()).toBeVisible();
  if (await make.isVisible()) await make.click();
  await expect(out.first()).toBeVisible();
}

/**
 * Opens a part of a page with a part picker (#906), such as House rules › Costs:
 * in its list down the side on a wide screen; below `lg`, through its button and
 * sheet. `nav` names the picker: "House rules", "Specialisations".
 */
export async function pagePart(page: Page, name: string, nav = "House rules") {
  const picker = page.locator("main").getByRole("navigation", { name: nav, exact: true });
  if (!isNarrow(page)) return picker.getByRole("link", { name, exact: true }).click();
  await picker.getByRole("button").click();
  const sheet = page.getByRole("dialog", { name: nav });
  await sheet.getByRole("link", { name, exact: true }).click();
  await expect(sheet).toBeHidden();
}

/** That `name` is the open part of the part picker `nav`: marked in its list on a wide screen, named on its button below `lg`. */
export async function expectPartOpen(page: Page, name: string, nav = "House rules") {
  const picker = page.locator("main").getByRole("navigation", { name: nav, exact: true });
  if (!isNarrow(page)) return expect(picker.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // After its group's name, if it has one: "Backgrounds, Influence: Elite".
  await expect(picker.getByRole("button")).toHaveAccessibleName(new RegExp(`(^|\\W)${escaped}$`));
}

/**
 * The names of the part picker `nav`'s parts, in order (#1219): from its list on a wide
 * screen; below `lg`, from its sheet, which it shuts again.
 */
export async function partNames(page: Page, nav: string): Promise<string[]> {
  const picker = page.locator("main").getByRole("navigation", { name: nav, exact: true });
  if (!isNarrow(page)) {
    await expect(picker.getByRole("link").first()).toBeVisible();
    return picker.getByRole("link").allTextContents();
  }
  await picker.getByRole("button").click();
  const sheet = page.getByRole("dialog", { name: nav });
  await expect(sheet.getByRole("link").first()).toBeVisible();
  const names = await sheet.getByRole("link").allTextContents();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  return names;
}

/** Setup's sections (#1515), by their address under `setup/`, with At a glance first. */
export const SETUP_SECTIONS = {
  "at-a-glance": "At a glance",
  troupe: "Troupe",
  world: "The world",
  joining: "Joining & creation",
  advancement: "Advancement",
  rules: "Rules played differently",
  "game-nights": "Game nights",
  "between-games": "Between games",
  court: "Court",
  community: "Community",
} as const;

export type SetupSection = keyof typeof SETUP_SECTIONS;

/**
 * Goes to a section of a troupe's Setup (#1515) at its own address, `setup/court` say, or
 * At a glance, and waits for it. Gives the section, to find its cards in.
 */
export async function setupSection(page: Page, troupeId: string, section: SetupSection = "at-a-glance"): Promise<Locator> {
  await page.goto(`/troupes/${troupeId}/setup/${section}`);
  const opened = page.locator("main").getByRole("group", { name: SETUP_SECTIONS[section], exact: true });
  await expect(opened).toBeVisible();
  return opened;
}

/**
 * Goes to a setting of Setup with a page of its own (#1515), `setup/rules/checks` say, and
 * waits for it: `title` names it ("Checks", "Costs", "Setting document").
 */
export async function setupPage(page: Page, troupeId: string, path: string, title: string): Promise<Locator> {
  await page.goto(`/troupes/${troupeId}/setup/${path}`);
  const opened = page.locator("main").getByRole("group", { name: title, exact: true });
  await expect(opened).toBeVisible();
  return opened;
}

export async function person(browser: Browser, name: string, options: BrowserContextOptions = {}): Promise<{ page: Page; email: string; handle: string }> {
  const page = await (await browser.newContext(options)).newPage();
  const email = `${name}-${run}@example.com`;
  // Unique to the run, and within a handle's 30 characters.
  const handle = `${name.slice(0, 14)}_${run.slice(-10)}`;
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Handle").fill(handle);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  // Wait on the sign-up itself, as the page moves on only once it answers: while the
  // other worker loads a heavy page, the one API server has taken over 5 s (#878).
  const [signedUp] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/auth/signup") && r.request().method() === "POST"),
    page.getByRole("button", { name: "Create account" }).click(),
  ]);
  expect(signedUp.status(), await signedUp.text()).toBe(201);
  await expect(page.getByRole("heading", { name: "Your characters" })).toBeVisible();
  return { page, email, handle };
}

// Playwright leaves contexts made from `browser` open after the test. Each page in
// them goes on polling the API, so by the end of a worker's run hundreds of them
// load the one server the later tests wait on. Screenshots and traces of a failure
// are taken before this, and as each context closes. A hook written here would
// only reach the first spec a worker loads, so each spec calls this at its top.
//
// Whatever a page loads, it is also held to the Content-Security-Policy the app sends
// (#1563, horatio.content_security): anything the browser refused fails the test.
export function closeContextsAfterEach() {
  test.beforeEach(({ browser }) => watchForRefusals(browser));
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map((context) => context.close()));
    expect(takeRefusals(), "what the browser refused under the Content-Security-Policy").toEqual([]);
  });
}

const refusals: string[] = [];
const watched = new WeakSet<Browser>();

/** What the browser has said it refused under the page's policy since this was last asked, and forgets it. */
export const takeRefusals = () => refusals.splice(0);

/** Listens to the console of every context made from `browser`, once for each browser. */
function watchForRefusals(browser: Browser) {
  if (watched.has(browser)) return;
  watched.add(browser);
  const make = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await make(options);
    context.on("console", (message) => {
      if (/Content Security Policy/i.test(message.text())) refusals.push(message.text());
    });
    return context;
  };
}

/** Make the account the custodian, from the server, as the real one is made. Custodian
 * access is switched on for its sign-ins now, as a test of the custodian's work needs
 * (#1213), unless `switchedOn` is false; `lastsSeconds` makes it end sooner after its
 * last use than the hour it lasts, for a test of that. */
export function makeCustodian(email: string, { switchedOn = true, lastsSeconds }: { switchedOn?: boolean; lastsSeconds?: number } = {}) {
  const on = switchedOn ? ["--switch-on", ...(lastsSeconds ? ["--for", String(lastsSeconds)] : [])] : [];
  execFileSync("uv", ["run", "python", "-m", "horatio.custodian", ...on, email], { cwd: "../backend", stdio: "ignore" });
}

/** Lets a troupe accept characters without an approved backstory, as a troupe needs
 * one by default: for tests about something else. `p` is the custodian or one of
 * the troupe's storytellers; `troupe` is its id or its name. */
export async function backstoryOptional(p: Page, troupe: string) {
  let id = troupe;
  if (!/^[0-9a-f-]{36}$/.test(troupe)) {
    const troupes: { id: string; name: string }[] = await (await p.request.get("/api/troupes")).json();
    id = troupes.find((t) => t.name === troupe)!.id;
  }
  const response = await p.request.put(`/api/troupes/${id}/backstory-settings`, { headers: { "X-Horatio": "1" }, data: { mode: "free", required: false } });
  expect(response.status(), await response.text()).toBeLessThan(300);
}

/**
 * What a clan's weakness has its player name with the clan (#1218), for a character
 * built through the API: a Malkavian's derangement, a Ravnos's Compulsion, a Ventrue's
 * prey. Creation isn't finished without it. "" for a clan that asks for nothing.
 */
export function weaknessDetail(clan: string): string {
  const named: Record<string, string> = { Malkavian: "Phobia: mirrors", Ravnos: "Compulsion: theft", Ventrue: "night-shift nurses" };
  return named[clan.split(":")[0]!] ?? "";
}

/** A vampire in character creation built through the API: its clan, with what its
 * weakness asks named (unless `detail` says otherwise), the in-clan disciplines it
 * chooses, and the creation picks of `build`. */
export async function creatingVampire(p: Page, name: string, clan: string, inClan: string[], build: Record<string, [string, number][]> = {}, detail = weaknessDetail(clan)) {
  const send = async (method: "POST" | "PUT", url: string, data: object) => {
    const response = await p.request.fetch(url, { method, headers: { "X-Horatio": "1" }, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const { id } = await send("POST", "/api/characters", { splat: "vampire", name });
  await send("PUT", `/api/characters/${id}/traits`, { category: "clan", name: clan, detail, rating: null });
  for (const discipline of inClan) await send("PUT", `/api/characters/${id}/traits`, { category: "extra_in_clan_disciplines", name: discipline, rating: 1 });
  for (const [category, picks] of Object.entries(build))
    await send("PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: picks.map(([trait, rating]) => ({ name: trait, rating })) });
  return id as string;
}

/** Below `lg` the creation steps are one line, "Step 3 of 7 · Skills", that opens their list in a dialog (#916). */
const stepsInDialog = (p: Page) => (p.viewportSize()?.width ?? 1280) < 1024;

/**
 * Looks at the creation wizard's list of steps: down the side on a wide screen; on a
 * phone, in the dialog its step line opens, closed again after `look`.
 */
export async function inSteps(p: Page, look: (steps: Locator) => Promise<void>) {
  const nav = p.getByRole("navigation", { name: "Creation steps" });
  if (!stepsInDialog(p)) return look(nav);
  await nav.getByRole("button", { name: /^Step \d+ of \d+/ }).click();
  const dialog = nav.getByRole("dialog", { name: "Creation steps" });
  await look(dialog);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
}

/** Goes to a creation step through the list of steps (on a phone, the list the step line opens). */
export async function goToStep(p: Page, name: RegExp) {
  const nav = p.getByRole("navigation", { name: "Creation steps" });
  if (stepsInDialog(p)) await nav.getByRole("button", { name: /^Step \d+ of \d+/ }).click();
  const list = stepsInDialog(p) ? nav.getByRole("dialog", { name: "Creation steps" }) : nav;
  await list.getByRole("link", { name }).click();
  await expect(nav.getByRole("dialog")).toBeHidden();
}

/** The creation wizard's slots for the picks at one rating of a category ("Skills", "Physical Focus"). */
export function slotsAt(p: Page, section: string, rating: number) {
  return p.getByRole("group", { name: `${section} at ${rating}`, exact: true });
}

/** What the slots at one rating hold, for `expect.poll`: each slot's trait, or "" while empty.
 * For "Attributes", the attribute ranked there, as if in a slot of its own (#1422). */
export function pickedAt(p: Page, section: string, rating: number) {
  if (section === "Attributes") return async () => [(await rankedAt(p, rating)) ?? ""];
  return () =>
    slotsAt(p, section, rating)
      .getByRole("combobox")
      .evaluateAll((boxes) => boxes.map((box) => (box as HTMLInputElement).value));
}

/** An attribute's block on the creation wizard's Attributes & focuses step: its rank, its focuses, and what the rules say of them (#1422). */
export function attributeBlock(p: Page, attribute: string) {
  return p.getByRole("region", { name: attribute, exact: true });
}

/** Ranks an attribute at `rating` on Attributes & focuses: a rank another holds swaps the two. */
export async function rankAttribute(p: Page, attribute: string, rating: number) {
  const choice = rankOf(p, attribute, rating);
  await choice.scrollIntoViewIfNeeded();
  await choice.click();
  await expect(choice).toHaveAttribute("aria-checked", "true");
}

/** An attribute's choice of one rank on Attributes & focuses, to check or tap. */
export function rankOf(p: Page, attribute: string, rating: number) {
  return p.getByRole("radiogroup", { name: `${attribute} rank`, exact: true }).getByRole("radio", { name: String(rating), exact: true });
}

/** The attribute ranked at `rating`, or null while none is. */
async function rankedAt(p: Page, rating: number) {
  const ranks = p.getByRole("radiogroup", { name: / rank$/ });
  const names = await ranks.evaluateAll(
    (groups, rating) =>
      groups.filter((g) => [...g.querySelectorAll('[role="radio"]')].some((r) => r.getAttribute("aria-checked") === "true" && r.textContent === rating)).map((g) => g.getAttribute("aria-label")!),
    String(rating),
  );
  return names[0]?.replace(/ rank$/, "") ?? null;
}

/** Opens a slot's list of traits (the `nth` at that rating), returning the list. */
export async function openSlot(p: Page, section: string, rating: number, nth = 0) {
  const slot = slotsAt(p, section, rating).getByRole("combobox").nth(nth);
  await slot.scrollIntoViewIfNeeded();
  await slot.click();
  const list = p.locator(`[id="${await slot.getAttribute("aria-controls")}"]`);
  await expect(list).toBeVisible();
  return list;
}

/** One trait in an open slot's list, with why it can't be chosen (and links to where) beside it. */
export function choiceIn(list: Locator, trait: string) {
  return list.locator(`[data-choice="${trait}"]`);
}

/** The detail under an open list (ChoiceBox): what the highlighted choice does. */
export function aboutChoice(p: Page) {
  return p.getByRole("region", { name: "About the highlighted choice" });
}

/**
 * Chooses `option` in a drop-down that explains its choices (ChoiceBox) named `label`,
 * such as Concept's "Clan" in the creation wizard. Typing narrows the list, as a player
 * would on a long one. The choice may still be refused once saved: the caller checks it.
 */
export async function chooseIn(p: Page, label: string, option: string) {
  const box = p.getByRole("combobox", { name: label, exact: true });
  await box.scrollIntoViewIfNeeded();
  await box.fill(option);
  const list = p.locator(`[id="${await box.getAttribute("aria-controls")}"]`);
  await list.getByRole("option", { name: option, exact: true }).click();
  await expect(list).toBeHidden();
}

/**
 * Opens the sheet's Add panel's list of a category ("Merits", "Elder Disciplines"),
 * returning it once the panel has finished checking what the character can take: with
 * `search`, by typing that in its search box; without, by a tap on the box, which a
 * choice made outside it (a chip, the Show filter) has closed.
 *
 * Until it has checked, the panel lists nothing (#1032), so a look for a trait can give up
 * too soon on a busy server, and a look for none passes whatever it would list (#1657). The
 * box says when it has: "Search Merits…" becomes "Search 96 Merits you can take…". That is
 * read, not the server's answers waited for: a panel that has them already asks for none.
 */
export async function addList(p: Page, category: string, search?: string) {
  const box = p.getByRole("combobox", { name: `Search ${category}`, exact: true });
  await box.scrollIntoViewIfNeeded();
  if (search === undefined) await box.click();
  else await box.fill(search);
  await expect(box).toHaveAttribute("placeholder", /^Search \d+ /, { timeout: 30_000 });
  const list = p.locator(`[id="${await box.getAttribute("aria-controls")}"]`);
  await expect(list).toBeVisible();
  return list;
}

/** Each slot's trait ("" while empty) and the id of its list, read in one go. */
function slotStates(slots: Locator) {
  return slots.evaluateAll((boxes) => boxes.map((box) => ({ value: (box as HTMLInputElement).value, list: box.getAttribute("aria-controls") ?? "" })));
}

/** Chooses `trait` in a slot at `rating`: the first empty one, or the `nth`, swapping or
 * replacing what is there. A trait picked at another rating is offered as "Brawl (at 3)",
 * and moves. Typing narrows the list, as a player would on a long one. "Attributes" are
 * ranked by their buttons instead (`rankAttribute`). */
export async function choosePick(p: Page, section: string, rating: number, trait: string, nth?: number) {
  if (section === "Attributes") return rankAttribute(p, trait, rating);
  const slots = slotsAt(p, section, rating).getByRole("combobox");
  await expect(slots.first()).toBeVisible();
  const states = await slotStates(slots);
  const at = nth ?? states.findIndex((s) => !s.value);
  if (at === -1) throw new Error(`No empty slot at ${rating} in ${section}`);
  const slot = slots.nth(at);
  await slot.fill(trait);
  const escaped = trait.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  const name = new RegExp(`^${escaped}( \\(at \\d+\\))?$`);
  await p.locator(`[id="${states[at]!.list}"]`).getByRole("option", { name }).click();
  await expect(slot).toHaveValue(trait);
}

/** Chooses each trait at its rating, as `choosePick` does. */
export async function choosePicks(p: Page, section: string, picks: [string, number][]) {
  for (const [trait, rating] of picks) await choosePick(p, section, rating, trait);
}

/** Chooses each "Trait N" (such as "Brawl 4") in an empty slot at N, in whichever of the
 * step's categories offers it: a quick way through a whole step (Attributes & focuses has
 * four). An attribute ("Physical 7") is ranked by its button. */
export async function chooseDots(p: Page, ...dots: string[]) {
  for (const dot of dots) {
    const [, trait, rating] = dot.match(/^(.*) (\d+)$/)!;
    if (await p.getByRole("radiogroup", { name: `${trait} rank`, exact: true }).count()) {
      await rankAttribute(p, trait!, Number(rating));
      continue;
    }
    const groups = p.getByRole("group", { name: new RegExp(` at ${rating}$`) });
    await expect(groups.first()).toBeVisible();
    let chosen = false;
    for (const group of await groups.all()) {
      const slots = group.getByRole("combobox");
      const states = await slotStates(slots);
      const at = states.findIndex((s) => !s.value);
      if (at === -1) continue;
      const slot = slots.nth(at);
      await slot.fill(trait!);
      const option = p.locator(`[id="${states[at]!.list}"]`).getByRole("option", { name: trait, exact: true });
      // Another category's slots (the focuses: Physical, Social, Mental) may not offer it.
      if (!(await option.count())) {
        await p.keyboard.press("Escape");
        continue;
      }
      await option.click();
      await expect(slot).toHaveValue(trait!);
      chosen = true;
      break;
    }
    if (!chosen) throw new Error(`No empty slot offers ${dot}`);
  }
}

/** Taps a button after bringing it to the middle of the screen, clear of the sticky counters on a phone. */
export async function tapMid(p: Page, name: string) {
  const button = p.getByRole("button", { name });
  await button.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await button.click();
}

export const CAITIFF_THREE = ["Auspex", "Celerity", "Potence"];

/** A new scene in the troupe, made through the API, opened on the page. */
export async function openScene(page: Page, troupeId: string, name: string): Promise<string> {
  const made = await page.request.post(`/api/troupes/${troupeId}/scenes`, { headers: { "X-Horatio": "1" }, data: { name } });
  expect(made.status(), await made.text()).toBe(201);
  const sceneId: string = (await made.json()).id;
  await page.goto(`/play/troupes/${troupeId}/scenes/${sceneId}`);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  return sceneId;
}

/** A finished vampire built through the API, with self-entered XP to spend. */
export async function builtVampire(p: Page, name: string, clan: string, build: Record<string, [string, number][]>, raises: [string, string, number][] = [], sect?: string) {
  const send = async (method: "POST" | "PUT", url: string, data: object) => {
    const response = await p.request.fetch(url, { method, headers: { "X-Horatio": "1" }, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const { id } = await send("POST", "/api/characters", { splat: "vampire", name });
  await send("PUT", `/api/characters/${id}/traits`, { category: "clan", name: clan, detail: weaknessDetail(clan), rating: null });
  if (sect) await send("PUT", `/api/characters/${id}/traits`, { category: "sect", name: sect, rating: null });
  for (const [category, picks] of Object.entries(build))
    await send("PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: picks.map(([name, rating]) => ({ name, rating })) });
  await send("POST", `/api/characters/${id}/creation/complete`, {});
  await send("POST", `/api/characters/${id}/xp/self-entered`, { amount: 200, reason: "Played elsewhere" });
  for (const [category, trait, rating] of raises) await send("PUT", `/api/characters/${id}/traits`, { category, name: trait, rating });
  return id as string;
}

export const ATTRIBUTES_AND_FOCUSES: Record<string, [string, number][]> = {
  attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
  focus_physicals: [["Strength", 1]],
  focus_mentals: [["Wits", 1]],
  focus_socials: [["Charisma", 1]],
  skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
};
