import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { ATTRIBUTES_AND_FOCUSES, backstoryOptional, builtVampire, closeContextsAfterEach, makeCustodian, person, run, takeRefusals } from "./support";

/**
 * What a page may load and run (#1563, horatio.content_security): the main kinds of page open
 * under the policy the app sends with the built frontend, with nothing refused, and what isn't
 * Horatio's own doesn't run. Every other spec is held to the policy too (closeContextsAfterEach).
 */

closeContextsAfterEach();

// The real-world map is drawn without a GPU, as in maps.spec.ts.
test.use({ launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } });

const HEADERS = { "X-Horatio": "1" };

async function send(page: Page, method: "GET" | "POST", url: string, data?: object) {
  const response = await page.request.fetch(url, { method, headers: HEADERS, data: method === "GET" ? undefined : (data ?? {}) });
  expect(response.status(), await response.text()).toBeLessThan(300);
  return response.json();
}

async function upload(page: Page, url: string) {
  const response = await page.request.post(url, {
    headers: HEADERS,
    multipart: { file: { name: "portrait.jpg", mimeType: "image/jpeg", buffer: readFileSync("e2e/portrait.jpg") } },
  });
  expect(response.status(), await response.text()).toBeLessThan(300);
}

/** Every `securitypolicyviolation` on the pages of `page`'s context from now on, frames included. */
async function violations(page: Page): Promise<string[]> {
  const found: string[] = [];
  await page.context().exposeBinding("refusedByPolicy", (_, what: string) => void found.push(what));
  await page.context().addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { refusedByPolicy: (what: string) => void }).refusedByPolicy(`${location.pathname}: ${e.effectiveDirective} refused ${e.blockedURI} ${e.sample}`);
    });
  });
  return found;
}

/** Opens a page, and waits for it to have drawn something and gone quiet, its pictures and fonts asked for. */
async function open(page: Page, path: string) {
  const response = await page.goto(path);
  const policy = response!.headers()["content-security-policy"] ?? "";
  expect(policy, path).toContain("default-src 'none'");
  const scripts = policy.split("; ").find((d) => d.startsWith("script-src "))!;
  // The three scripts built into index.html, by their hashes, and nothing looser.
  expect(scripts.match(/'sha256-[^']+'/g), path).toHaveLength(3);
  expect(scripts, path).not.toContain("unsafe");
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".splash"), path).toHaveCount(0);
  await expect(page.locator("#root"), path).toContainText(/\w/);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

test("pages for anyone load nothing the policy refuses, and the scripts built into the page run (#1563)", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  const refused = await violations(page);
  // The theme's script and the loading screen's run before the app's own.
  await page.addInitScript(() => localStorage.setItem("horatio.theme", "raven"));
  await page.route("**/assets/index-*.js", (route) => route.abort());
  await page.goto("/sign-in");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "raven");
  await expect(page.locator("#root > .splash")).toHaveAttribute("data-motif", "drip");
  await page.unroute("**/assets/index-*.js");

  for (const path of ["/sign-in", "/sign-up", "/about", "/find-a-troupe", "/blog", "/help", "/no-such-page"]) await open(page, path);
  expect(refused).toEqual([]);
});

test("a player's and staff's pages load nothing the policy refuses: sheets, play, printing, pictures and Setup (#1563)", async ({ browser }) => {
  test.setTimeout(120_000);
  const custodian = await person(browser, "policy-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "policy-lead");
  const player = await person(browser, "policy-player");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Court of Policy ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const [c, l, p] = [custodian.page, lead.page, player.page];
  const id = await builtVampire(p, "Honora", "Toreador", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Auspex", 2], ["Celerity", 1], ["Presence", 1]],
  });
  await upload(p, `/api/characters/${id}/picture`);

  const ofPlayer = await violations(p);
  for (const path of [
    "/characters",
    `/characters/${id}`,
    `/play/characters/${id}`,
    `/print/characters/${id}`,
    `/print/characters/${id}/badge`,
    `/print/characters/${id}/item-cards`,
    "/troupes",
    "/rules",
    "/charts",
    "/account",
    "/account/device",
  ])
    await open(p, path);
  // A Jyhad card: its frame is a data: picture.
  await p.goto(`/print/characters/${id}/jyhad`);
  await expect(p.getByRole("article", { name: "Jyhad card of Honora" })).toBeVisible();
  // A picture just chosen, shown before it is uploaded.
  await p.goto(`/characters/${id}`);
  await expect(p.getByRole("heading", { name: "Honora" }).first()).toBeVisible();
  const shown = await p.evaluate(async () => {
    const drawn = (src: string) => new Promise<boolean>((done) => Object.assign(new Image(), { onload: () => done(true), onerror: () => done(false), src }));
    const blob = await (await fetch("/icon-192.png")).blob();
    return drawn(URL.createObjectURL(blob));
  });
  expect(shown).toBe(true);
  expect(ofPlayer).toEqual([]);

  const ofLead = await violations(l);
  for (const path of [`/troupes/${troupe.id}`, `/troupes/${troupe.id}/setup`, `/troupes/${troupe.id}/characters`, `/print/setting/${troupe.id}`, `/print/troupes/${troupe.id}/staff-badges`]) await open(l, path);
  // The face of someone on Discord, whom a storyteller confirms (ManagedChannels.tsx).
  await l.route("https://cdn.discordapp.com/**", (route) => route.fulfill({ contentType: "image/png", body: readFileSync("e2e/clan-logo.png") }));
  const face = await l.evaluate(() => new Promise<boolean>((done) => Object.assign(new Image(), { onload: () => done(true), onerror: () => done(false), src: "https://cdn.discordapp.com/avatars/1/a.png?size=64" })));
  expect(face).toBe(true);
  expect(ofLead).toEqual([]);

  // The email design's preview: a srcdoc frame, under the page's policy, with styles and pictures in it.
  const ofCustodian = await violations(c);
  await open(c, "/custodian/site");
  const card = c.locator("section").filter({ has: c.getByRole("heading", { name: "Email design", exact: true }) });
  await card.getByText("Preview a sample email", { exact: true }).click();
  const preview = card.frameLocator("iframe[title='Preview of an email in the design']");
  await expect(preview.getByText("This is how Horatio's emails look", { exact: false })).toBeVisible();
  expect(ofCustodian).toEqual([]);
});

test("a picture map and a real-world map load nothing the policy refuses (#1563)", async ({ browser }) => {
  test.setTimeout(120_000);
  const custodian = await person(browser, "polmap-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "polmap-lead");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Mapped Policy ${run}`, lead_handle: lead.handle });
  const l = lead.page;
  const picture = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Drawn city", kind: "image" });
  await upload(l, `/api/maps/${picture.id}/image`);
  const area = await send(l, "POST", `/api/troupes/${troupe.id}/world-maps/areas`, { west: -79.5, south: 43.6, east: -79.25, north: 43.72 });
  await expect.poll(async () => (await send(l, "GET", `/api/world-maps/areas/${area.id}`)).state).toBe("ready");
  const world = await send(l, "POST", `/api/troupes/${troupe.id}/maps`, { name: "Policed Toronto", kind: "world", view: { lat: 43.655, lon: -79.38, zoom: 13 }, tile_area_id: area.id });

  const refused = await violations(l);
  await open(l, `/troupes/${troupe.id}/map?map=${picture.id}`);
  await expect(l.getByRole("group", { name: "Map: Drawn city" })).toBeVisible();

  // The style, tiles, fonts and icons, and MapLibre's worker, all from Horatio.
  const worker = l.waitForEvent("worker", (w) => /\/assets\/maplibre-gl-worker-.*\.mjs$/.test(w.url()));
  const parts = [/\/map-files\/tiles\//, /\/map-files\/fonts\//, /\/map-files\/sprites\//].map((part) => l.waitForResponse((r) => part.test(r.url()) && r.ok()));
  await open(l, `/troupes/${troupe.id}/map?map=${world.id}`);
  await Promise.all([worker, ...parts]);
  const canvas = l.getByRole("region", { name: "Map: Policed Toronto" }).locator("canvas");
  // Streets and names, not a blank canvas (maps.spec.ts).
  await expect.poll(async () => (await canvas.screenshot()).length, { timeout: 15_000 }).toBeGreaterThan(30_000);
  expect(refused).toEqual([]);
});

test("the service worker keeps the app and its fonts under the policy (#1563)", async ({ browser }) => {
  const { page: p } = await person(browser, "policy-worker", { serviceWorkers: "allow" });
  await p.evaluate(async () => void (await navigator.serviceWorker.ready));
  const worker = p.context().serviceWorkers()[0] ?? (await p.context().waitForEvent("serviceworker"));
  // The fonts are fetched by the worker, whose own policy counts that as a connection. Whether
  // Google can be reached from here doesn't matter, only that the policy lets it be asked.
  const refused = await worker.evaluate(async () => {
    const found: string[] = [];
    self.addEventListener("securitypolicyviolation", (e) => found.push((e as SecurityPolicyViolationEvent).blockedURI));
    const ask = (url: string) => fetch(url, { mode: "no-cors" }).catch(() => undefined);
    await ask("https://fonts.googleapis.com/css2?family=Inter&display=swap");
    await ask("https://fonts.gstatic.com/");
    const allowed = found.length;
    await ask("https://example.com/");
    await new Promise((done) => setTimeout(done, 100));
    return { allowed, others: found.length - allowed };
  });
  expect(refused).toEqual({ allowed: 0, others: 1 });
  takeRefusals();

  // The page as the worker keeps it has its policy, with no signal too.
  await p.reload();
  await p.context().setOffline(true);
  const kept = await p.goto("/characters");
  expect(kept!.fromServiceWorker()).toBe(true);
  expect(kept!.headers()["content-security-policy"]).toContain("default-src 'none'");
  await expect(p.locator("#root > .splash")).toHaveCount(0);
});

test("someone's words put on a page as HTML run no script, and reach no other site (#1563)", async ({ browser }) => {
  const { page: p } = await person(browser, "policy-attack");
  const refused = await violations(p);
  await open(p, "/characters");
  await p.route("https://example.com/**", (route) => route.fulfill({ contentType: "text/javascript", body: "window.ran = 'another site'" }));
  await p.evaluate(async () => {
    const inline = document.createElement("script");
    inline.textContent = "window.ran = 'inline'";
    document.body.append(inline);
    const foreign = document.createElement("script");
    foreign.src = "https://example.com/x.js";
    document.body.append(foreign);
    const holder = document.createElement("div");
    holder.innerHTML = `<img src="/no-such-picture.png" onerror="window.ran = 'a handler'">`;
    document.body.append(holder);
    await fetch("https://example.com/taken", { mode: "no-cors" }).catch(() => undefined);
  });
  await expect.poll(() => refused.map((r) => r.replace(/^.*?: (\S+) refused.*$/, "$1")).sort()).toEqual(["connect-src", "script-src-attr", "script-src-elem", "script-src-elem"]);
  expect(await p.evaluate(() => (window as unknown as { ran?: string }).ran)).toBeUndefined();
  // A file of someone's isn't run as one of Horatio's own scripts.
  const words = await p.request.get("/api/health");
  expect(words.headers()["x-content-type-options"]).toBe("nosniff");
  takeRefusals();
});
