import { createHmac } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { closeContextsAfterEach, run, PASSWORD, shots, person, characterTab, makeCustodian, builtVampire, ATTRIBUTES_AND_FOCUSES, topBar } from "./support";

/** A person's account and settings: handle, password, dates, text size, notifications and the Play View. */

closeContextsAfterEach();

test("settings are kept on the account, and each change says it is saved", async ({ browser }) => {
  const { page } = await person(browser, "settings-player");
  await (await topBar(page)).getByRole("link", { name: "settings-player" }).click();
  await page.locator("main").getByRole("link", { name: "Preferences", exact: true }).click();
  await expect(page).toHaveURL(/\/account\/preferences$/);
  await page.getByRole("radiogroup", { name: "Show ratings as" }).getByRole("radio", { name: "Pips" }).click();
  await expect(page.getByRole("radiogroup", { name: "Show ratings as" }).getByRole("radio", { name: "Pips" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("Show ratings as: Pips. Saved.")).toBeVisible();
  // While a change is saving, the other settings wait for it, so none is lost.
  await page.route("**/api/preferences", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  await page.getByRole("radiogroup", { name: "Paper" }).getByRole("radio", { name: "A4" }).click();
  const clock24 = page.getByRole("radiogroup", { name: "Clock" }).getByRole("radio", { name: "21:30" });
  await expect(clock24).toBeDisabled();
  await expect(page.getByText("Saving…")).toBeVisible();
  await expect(clock24).toBeEnabled();
  await page.unroute("**/api/preferences");
  const saved = page.waitForResponse("**/api/preferences");
  await clock24.click();
  await saved;
  // Saved on the account: all three are still set after a reload.
  await page.reload();
  await expect(page.getByRole("radiogroup", { name: "Show ratings as" }).getByRole("radio", { name: "Pips" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radiogroup", { name: "Paper" }).getByRole("radio", { name: "A4" })).toHaveAttribute("aria-checked", "true");
  await expect(clock24).toHaveAttribute("aria-checked", "true");
  // The time zone box fits its words, and the hint names this device's zone.
  await expect(page.getByLabel("Time zone")).toHaveAttribute("placeholder", "Follow this device");
  await expect(page.getByText(/This device is on .+ time\./)).toBeVisible();
  await page.screenshot(shots("settings"));
});

test("account settings are in two tabs, Preferences and Sign-in and email, each one column (#910)", async ({ browser }) => {
  const { page } = await person(browser, "account-tabs", { viewport: { width: 375, height: 800 } });
  const cards = () => page.locator("main section > header h2").allTextContents();
  const tall = () => page.evaluate(() => document.documentElement.scrollHeight);
  // The old address lands on Preferences, and its #notifications on the notifications.
  await page.goto("/account/settings");
  await expect(page).toHaveURL(/\/account\/preferences$/);
  await expect(page.getByRole("radiogroup", { name: "Theme" })).toBeVisible();
  expect(await cards()).toEqual(["Appearance", "Sheets", "Dates and times", "At game", "Troupes"]);
  // On a phone, a choice sits under its label, unless it is short enough to sit beside it.
  const under = async (name: string) => {
    const label = await page.getByText(name, { exact: true }).boundingBox();
    const choice = await page.getByRole("radiogroup", { name }).boundingBox();
    return choice!.y >= label!.y + label!.height;
  };
  expect(await under("Badge size")).toBe(true);
  expect(await under("Paper")).toBe(false);
  await page.screenshot(shots("account-preferences-phone"));

  // The old addresses of the notification settings land on Account › Notifications (#1053).
  for (const old of ["/account/settings#notifications", "/account/sign-in#notifications"]) {
    await page.goto(old);
    await expect(page).toHaveURL(/\/account\/notifications$/);
    await expect(page.getByRole("region", { name: "Your account" })).toBeVisible();
  }
  await page.goto("/account/sign-in");
  await expect(page.getByLabel("Your handle")).toBeVisible();
  expect(await cards()).toEqual(["Email", "Handle", "Password", "Your second steps", "Where you're signed in", "Recent sign-ins"]);
  // Under 2600 px on a phone, on a server that can't send email, as this suite's can't:
  // 2000 before where you're signed in and recent sign-ins joined it (#1193).
  expect(await tall()).toBeLessThan(2600);
  await page.screenshot(shots("account-sign-in-phone"));

  // The profile is what others see, and nothing about signing in.
  await page.locator("main").getByRole("link", { name: "Profile", exact: true }).click();
  await expect(page.getByLabel("Bio")).toBeVisible();
  await expect(page.getByLabel("Your handle")).toHaveCount(0);

  // On a desktop, a choice sits beside its label, in one column no wider than max-w-2xl.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/account/preferences");
  const wide = await page.getByText("Badge size", { exact: true }).boundingBox();
  const beside = await page.getByRole("radiogroup", { name: "Badge size" }).boundingBox();
  expect(beside!.x).toBeGreaterThan(wide!.x + wide!.width);
  const sheets = await page.locator("section", { has: page.getByRole("heading", { name: "Sheets", exact: true }) }).boundingBox();
  expect(sheets!.width).toBeLessThanOrEqual(672);
  await page.screenshot(shots("account-preferences-desktop"));
});

test("Show ratings as is kept through signing out and in, a reload and another device, and the NPC builder follows it", async ({ browser }) => {
  test.slow();
  const custodian = await person(browser, "ratingset-cust");
  makeCustodian(custodian.email);
  // The storyteller's own phone, which keeps what it last had for them (#502).
  const lead = await person(browser, "ratingset-lead", { storageState: { cookies: [], origins: [] } });
  const p = lead.page;
  await p.getByRole("dialog", { name: "Your own phone?" }).getByRole("button", { name: "Yes, keep them here" }).click();
  const headers = { "X-Horatio": "1" };
  const troupe = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Kept Ratings ${run}`, lead_handle: lead.handle } });
  expect(troupe.status(), await troupe.text()).toBe(201);
  const made = await p.request.post(`/api/troupes/${(await troupe.json()).id}/npcs`, { headers, data: { name: "Vespertine", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const npc = (await made.json()).id;
  const rated = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category: "attributes", name: "Physical", rating: 7, detail: "" } });
  expect(rated.status(), await rated.text()).toBe(200);

  const choose = async (page: Page, ratings: "Numbers" | "Pips") => {
    await page.goto("/account/preferences");
    const radio = page.getByRole("radiogroup", { name: "Show ratings as" }).getByRole("radio", { name: ratings });
    await expect(radio).toBeVisible();
    if ((await radio.getAttribute("aria-checked")) === "true") return;
    await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/preferences") && r.ok()), radio.click()]);
  };
  // The NPC builder's buttons and the Play View's sheet show ratings as the setting says.
  const shows = async (page: Page, ratings: "Numbers" | "Pips") => {
    await page.goto(`/characters/${npc}`);
    await expect(page.getByRole("button", { name: "Physical 7" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Physical 7" })).toHaveText(ratings === "Numbers" ? "7" : "●");
    await expect(page.getByRole("button", { name: "Physical 8" })).toHaveText(ratings === "Numbers" ? "8" : "○");
    await page.goto(`/play/characters/${npc}`);
    await page.getByRole("tab", { name: "Sheet" }).click();
    await expect(page.getByLabel("7 dots").first()).toBeVisible();
    await expect(page.getByRole("img", { name: "7 dots" })).toHaveCount(ratings === "Pips" ? 1 : 0);
  };

  await choose(p, "Pips");
  await shows(p, "Pips");
  await choose(p, "Numbers");
  await shows(p, "Numbers");
  await p.goto(`/characters/${npc}`);
  await expect(p.getByRole("button", { name: "Physical 7" })).toBeVisible();
  await p.screenshot(shots("npc-builder-numbers"));

  // Signed out and in again: numbers straight away, and after a reload. Signing out
  // goes to the landing page (#1180), which has Sign in at the top.
  await p.goto("/characters");
  await (await topBar(p)).getByRole("button", { name: "Sign out" }).click();
  await expect(p).toHaveURL((url) => url.pathname === "/" && url.search === "");
  await expect(p.getByRole("heading", { name: "Welcome to Horatio", level: 1 })).toBeVisible();
  await p.getByRole("banner").getByRole("link", { name: "Sign in", exact: true }).click();
  await p.getByLabel("Email or handle").fill(lead.email);
  await p.getByLabel("Password").fill(PASSWORD);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(p.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await shows(p, "Numbers");
  await p.reload();
  await shows(p, "Numbers");

  // Changed on another device: this one shows it as it opens again, however
  // recently it kept its own copy.
  const other = await (await browser.newContext()).newPage();
  await other.goto("/sign-in");
  await other.getByLabel("Email or handle").fill(lead.email);
  await other.getByLabel("Password").fill(PASSWORD);
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await choose(other, "Pips");
  await p.reload();
  await shows(p, "Pips");
  await p.goto(`/characters/${npc}`);
  await expect(p.getByRole("button", { name: "Physical 7" })).toBeVisible();
  await p.screenshot(shots("npc-builder-pips"));
});

test("Account › Notifications: where each kind comes, the ones that always come, and email once the server can send it (#1053)", async ({ browser }) => {
  const { page } = await person(browser, "email-player");
  await (await topBar(page)).getByRole("link", { name: "email-player" }).click();
  await page.locator("main").getByRole("link", { name: "Notifications", exact: true }).click();
  await expect(page).toHaveURL(/\/account\/notifications$/);
  // This suite's server has no email set up, and the page says so: only the bell.
  await expect(page.getByText("Email isn't set up on this server, so notifications don't come by email.")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Downtime results: email" })).toHaveCount(0);
  // Every group a player gets; staff work only for staff.
  const groups = page.locator("main section > header h2");
  await expect(groups).toHaveText(["Your account", "Your characters", "Downtimes", "Boons", "Troupe news", "The blog"]);
  // Word about your account always comes, with nothing to turn off.
  const account = page.getByRole("region", { name: "Your account" });
  await expect(account.getByText("Bell, always").first()).toBeVisible();
  await expect(account.getByRole("checkbox")).toHaveCount(0);

  // A kind turned off in the bell is kept on the account.
  const renames = page.getByRole("checkbox", { name: "Character renames: bell" });
  await expect(renames).toBeChecked();
  await renames.uncheck();
  await expect(page.getByText("Character renames, bell: off. Saved.")).toBeVisible();
  await page.reload();
  await expect(renames).not.toBeChecked();

  // Where email is set up, each kind but announcements is off by email until ticked.
  await page.route("**/api/notification-settings", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), email: true } });
  });
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Troupe announcements: email" })).toBeChecked();
  const downtime = page.getByRole("checkbox", { name: "Downtime results: email" });
  await expect(downtime).not.toBeChecked();
  await downtime.check();
  await expect(page.getByText("Downtime results, email: on. Saved.")).toBeVisible();
  await expect(page.getByText("Email, always")).toBeVisible();
  // A digest a week (#1196), on the day and at the hour chosen.
  const saved = () => page.waitForResponse((r) => r.url().endsWith("/api/preferences") && r.ok());
  await Promise.all([saved(), page.getByRole("radiogroup", { name: "Send emails" }).getByRole("radio", { name: "Weekly" }).click()]);
  await Promise.all([saved(), page.getByRole("combobox", { name: "Digest day" }).selectOption("Friday")]);
  await Promise.all([saved(), page.getByRole("combobox", { name: "Digest hour" }).selectOption("6 pm")]);
  await expect(page.getByText(/One email a week, on Friday at 6 pm .+ Word about your account's safety, and announcements marked important, still come at once\./)).toBeVisible();
  await page.reload();
  await expect(downtime).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: "Send emails" }).getByRole("radio", { name: "Weekly" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("combobox", { name: "Digest day" })).toHaveValue("friday");
  await expect(page.getByRole("combobox", { name: "Digest hour" })).toHaveValue("18");
  await page.screenshot(shots("settings-notifications"), { fullPage: true });
  await page.setViewportSize({ width: 375, height: 800 });
  await page.screenshot(shots("settings-notifications-phone"), { fullPage: true });

  // An unsubscribe link that isn't real says so, and where to choose instead.
  await page.goto("/unsubscribe/not-a-real-link");
  await expect(page.getByText(/This unsubscribe link doesn't work/)).toBeVisible();
  await expect(page.getByText(/Account › Notifications/)).toBeVisible();
});

/**
 * Phone notifications (#1054). This suite's server has no push key and no push service
 * can reach a test browser, so: the page says push isn't set up; then it is shown as set
 * up, the browser's push manager answers with a made-up subscription, and the devices are
 * kept by the test, while the kinds chosen for the phone are saved for real. The service
 * worker is the app's own, with the push handlers imported. Headless Chrome shows no
 * notifications, so a push handed to it can't be seen here. Sending real pushes is
 * covered by tests/test_web_push.py.
 */
test("phone notifications: turned on on this device, which kinds come, and turned off (#1054)", async ({ browser }) => {
  const { page } = await person(browser, "phone-pusher", { serviceWorkers: "allow", permissions: ["notifications"] });
  await page.goto("/account/notifications");
  await expect(page.getByText("Phone notifications aren't set up on this server, so none come to your phone.")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Downtime results: phone" })).toHaveCount(0);

  const endpoint = "https://fcm.googleapis.com/fcm/send/e2e-phone-pusher";
  await page.addInitScript((at) => {
    const subscription = {
      endpoint: at,
      options: { applicationServerKey: null },
      toJSON: () => ({ endpoint: at, keys: { p256dh: "BPhone", auth: "secret" } }),
      unsubscribe: async () => (localStorage.removeItem("e2e.push"), true),
    };
    PushManager.prototype.getSubscription = async () => (localStorage.getItem("e2e.push") ? (subscription as unknown as PushSubscription) : null);
    PushManager.prototype.subscribe = async () => (localStorage.setItem("e2e.push", "1"), subscription as unknown as PushSubscription);
  }, endpoint);
  let devices: { id: string; name: string; endpoint: string; created_at: string }[] = [];
  const turnedOn: unknown[] = [];
  const key = "B" + "A".repeat(86);
  await page.route("**/api/notification-settings", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), push: true, push_key: key, devices } });
  });
  await page.route("**/api/notification-settings/devices**", async (route) => {
    const request = route.request();
    if (request.method() === "PUT") {
      turnedOn.push(request.postDataJSON());
      devices = [{ id: "d1", name: "Chrome on Android", endpoint, created_at: new Date().toISOString() }];
    } else devices = [];
    const response = await route.fetch({ url: route.request().url().replace(/\/devices.*$/, ""), method: "GET" });
    await route.fulfill({ response, json: { ...(await response.json()), push: true, push_key: key, devices } });
  });
  await page.reload();

  const phone = page.getByRole("region", { name: "Phone notifications" });
  const here = phone.getByRole("switch", { name: "On this device" });
  await expect(here).not.toBeChecked();
  await expect(here).toBeEnabled();
  // Pushed until turned off: downtime results, boons and the like; not the rest until ticked.
  await expect(page.getByRole("checkbox", { name: "Downtime results: phone" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Your boons: phone" })).toBeChecked();
  const renames = page.getByRole("checkbox", { name: "Character renames: phone" });
  await expect(renames).not.toBeChecked();
  // Teaching asked of your character: always in the bell, and by phone once ticked (#1097).
  await expect(page.getByRole("checkbox", { name: "Teaching to confirm: phone" })).not.toBeChecked();

  await here.click();
  await expect(page.getByText("Phone notifications are on for this device.")).toBeVisible();
  await expect(here).toBeChecked();
  expect(turnedOn).toEqual([{ endpoint, p256dh: "BPhone", auth: "secret" }]);
  await renames.check();
  await expect(page.getByText("Character renames, phone: on. Saved.")).toBeVisible();

  // Quiet hours (#1196): phone notifications wait, but for the kinds that matter at a game.
  const quiet = page.getByRole("region", { name: "Quiet hours" });
  await expect(quiet.getByText(/Powers used in play, Teaching to confirm and Content warnings still come at once/)).toBeVisible();
  await quiet.getByRole("switch", { name: "Quiet hours" }).click();
  await expect(page.getByText("Quiet hours: on. Saved.")).toBeVisible();
  const start = quiet.getByLabel("Quiet hours start");
  await expect(start).toHaveValue("22:00");
  await start.fill("23:30");
  await start.blur();
  await expect(page.getByText("Quiet hours from 23:30. Saved.")).toBeVisible();
  await page.screenshot(shots("settings-quiet-hours"), { fullPage: true });

  await page.reload();
  await expect(here).toBeChecked();
  await expect(renames).toBeChecked();
  await expect(quiet.getByRole("switch", { name: "Quiet hours" })).toBeChecked();
  await expect(start).toHaveValue("23:30");
  await expect(quiet.getByLabel("Quiet hours end")).toHaveValue("08:00");

  // The app's one service worker, the one keeping it offline, shows the pushes too.
  const worker = await page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL ?? "");
  expect(await (await page.request.get(worker)).text()).toContain('importScripts("push-sw.js")');
  const shows = await (await page.request.get("/push-sw.js")).text();
  for (const handled of ['"push"', '"notificationclick"', '"pushsubscriptionchange"']) expect(shows).toContain(`self.addEventListener(${handled}`);

  // Turned off here: the device goes, and the browser's subscription with it.
  await here.click();
  await expect(page.getByText("Phone notifications are off for this device.")).toBeVisible();
  await expect(here).not.toBeChecked();
  expect(devices).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("e2e.push"))).toBeNull();
});

/**
 * Discord messages (#1484). This suite's server has no Discord bot, and nobody here has a
 * linked Discord account, so the page is shown with the bot set up and the account linked,
 * and turning Discord on is kept by the test; the kinds ticked for Discord, and whether a
 * letter's message carries it, are saved for real. Sending to Discord is covered by
 * tests/test_discord_dms.py, with a fake Discord.
 */
test("Discord messages: turned on with a linked account, kinds ticked, and a letter's words on Discord (#1484)", async ({ browser }) => {
  const { page } = await person(browser, "discord-dmer");
  let on = false;
  const shown = (json: Record<string, unknown>) => ({ ...json, discord: { available: true, linked: true, on, refused: null } });
  await page.route("**/api/notification-settings", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: shown(await response.json()) });
  });
  await page.route("**/api/notification-settings/discord-content", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: shown(await response.json()) });
  });
  await page.route("**/api/notification-settings/discord", async (route) => {
    on = (route.request().postDataJSON() as { on: boolean }).on;
    const response = await route.fetch({ url: route.request().url().replace(/\/discord$/, ""), method: "GET" });
    await route.fulfill({ response, json: shown(await response.json()) });
  });
  await page.goto("/account/notifications");

  const card = page.getByRole("region", { name: "Discord messages" });
  const discord = card.getByRole("switch", { name: "Send me notifications on Discord" });
  await expect(discord).not.toBeChecked();
  const letters = page.getByRole("checkbox", { name: "Letters: discord" });
  await expect(letters).toHaveCount(0);

  await discord.click();
  await expect(page.getByText("Discord messages are on. Tick the kinds you want under Discord.")).toBeVisible();
  await expect(discord).toBeChecked();
  // Off until ticked, every kind.
  await expect(letters).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Downtime results: discord" })).not.toBeChecked();
  await letters.check();
  await expect(page.getByText("Letters, discord: on. Saved.")).toBeVisible();
  // A letter can carry what it says; staff work never does.
  const words = page.getByRole("switch", { name: "On Discord, include what it says" });
  await expect(words).toHaveCount(1);
  await words.click();
  await expect(page.getByText("Letters on Discord: with what they say. Saved.")).toBeVisible();
  await page.screenshot(shots("settings-discord-messages"), { fullPage: true });

  await page.reload();
  await expect(discord).toBeChecked();
  await expect(letters).toBeChecked();
  await expect(words).toBeChecked();
});

test("a handle to be found by, and to sign in with", async ({ browser }) => {
  const { page } = await person(browser, "handle-player");
  // On Sign-in and email, with the email it signs in beside.
  await (await topBar(page)).getByRole("link", { name: "handle-player" }).click();
  await page.locator("main").getByRole("link", { name: "Sign-in and email", exact: true }).click();
  await expect(page.getByLabel("Your handle")).toHaveValue(`handle-player_${run.slice(-10)}`);
  const handle = `Owl_${run.slice(-10)}`;
  await page.getByLabel("Your handle").fill(handle);
  await page.getByRole("button", { name: "Save handle" }).click();
  await expect(page.getByText(`Your handle is now @${handle}.`)).toBeVisible();
  await expect(page.getByText(/^You can change it again on /)).toBeVisible();
  await page.screenshot(shots("settings-handle"));

  // Signing in with it, in any case, from another browser.
  const other = await (await browser.newContext()).newPage();
  await other.goto("/sign-in");
  await other.getByLabel("Email or handle").fill(handle.toLowerCase());
  await other.getByLabel("Password").fill(PASSWORD);
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.getByRole("heading", { name: "Your characters" })).toBeVisible();
});

test("the profile asks before going to another page with changes not saved: Cancel keeps them, Leave drops them (#622)", async ({ browser }) => {
  const { page } = await person(browser, "unsaved-profile");
  await (await topBar(page)).getByRole("link", { name: "unsaved-profile" }).click();
  const bio = page.getByLabel("Bio");
  await bio.fill("Half a thought about a Brujah.");
  const troupes = async () => (await topBar(page)).getByRole("link", { name: "Troupes", exact: true });
  const leaving = page.getByRole("dialog", { name: "Leave this page?" });

  // Cancel stays on the profile, with the change still there to save.
  await (await troupes()).click();
  await expect(leaving).toBeVisible();
  await expect(leaving.getByText("Your changes here aren't saved. Leave anyway? They'll be lost.")).toBeVisible();
  await page.screenshot(shots("leave-unsaved"));
  await leaving.getByRole("button", { name: "Cancel" }).click();
  await expect(leaving).toBeHidden();
  await expect(page).toHaveURL(/\/account$/);
  await expect(bio).toHaveValue("Half a thought about a Brujah.");
  await expect(page.getByText("Not saved yet")).toBeVisible();

  // Leave goes on, and the change is gone.
  await (await troupes()).click();
  await leaving.getByRole("button", { name: "Leave" }).click();
  await expect(page).toHaveURL(/\/troupes$/);
  await (await topBar(page)).getByRole("link", { name: "unsaved-profile" }).click();
  await expect(bio).toHaveValue("");
});

test("a blog author profile: set up in Account with a live preview and a picture, shown to anyone signed out, and cleared by the custodian (#1159)", async ({ browser }) => {
  const custodian = await person(browser, "blogpen-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "blogpen-lead");
  // On a troupe's staff, so the page is public: the blog is written by staff.
  const made = await custodian.page.request.post("/api/troupes", { headers: { "X-Horatio": "1" }, data: { name: `Blog Pen Court ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);

  const l = lead.page;
  await l.goto("/account");
  await l.locator("main").getByRole("link", { name: "Blog author", exact: true }).click();
  await expect(l).toHaveURL(/\/account\/blog$/);
  // It starts from their name and handle alone, and the preview follows what is typed.
  await expect(l.getByLabel("Display name")).toHaveValue("blogpen-lead");
  await expect(l.getByLabel("Author handle")).toHaveValue(lead.handle);
  await expect(l.getByLabel("Bio")).toHaveValue("");
  const handle = `pen_${run.slice(-10)}`;
  await l.getByLabel("Display name").fill("Penelope Quill");
  await l.getByLabel("Author handle").fill(handle);
  await l.getByLabel("Bio").fill("Tips on **running** a court.");
  await l.getByRole("button", { name: "Add a link" }).click();
  await l.getByLabel("Label").fill("Bluesky");
  await l.getByLabel("Address").fill("https://bsky.app/profile/penquill");
  const preview = l.getByRole("region", { name: "About Penelope Quill" });
  await expect(preview.getByText(`@${handle}`)).toBeVisible();
  await expect(preview.locator("strong", { hasText: "running" })).toBeVisible();
  await expect(preview.getByRole("link", { name: "Bluesky" })).toHaveAttribute("rel", /nofollow/);
  await l.getByRole("button", { name: "Save", exact: true }).click();
  await expect(l.getByText("Author profile saved.")).toBeVisible();

  // A picture, once it is saved.
  const picture = l.locator("section", { has: l.getByRole("heading", { name: "Picture", exact: true }) });
  await picture.getByLabel("Choose a picture").setInputFiles("e2e/portrait.jpg");
  await expect(picture.getByRole("slider", { name: /Where the portrait is/ })).toBeVisible();
  await picture.getByRole("button", { name: "Save", exact: true }).click();
  await expect(picture.getByRole("button", { name: "Move the crop" })).toBeVisible();
  await expect(preview.locator("img")).toHaveAttribute("src", /\/api\/blog\/author-pictures\/.+\/96\.webp$/);

  await l.getByRole("link", { name: "See your author page" }).click();
  await expect(l).toHaveURL(new RegExp(`/blog/authors/${handle}$`));
  await expect(l.getByRole("link", { name: "Edit your author profile" })).toBeVisible();

  // Anyone signed out sees the page, picture and all, and nothing of their account.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`/blog/authors/${handle}`);
  await expect(visitor.getByRole("heading", { name: "Penelope Quill" })).toBeVisible();
  const card = visitor.getByRole("region", { name: "About Penelope Quill" });
  await expect(card.getByText("Tips on running a court.")).toBeVisible();
  await expect(card.locator("img")).toHaveJSProperty("complete", true);
  await expect(card.locator("img")).not.toHaveJSProperty("naturalWidth", 0);
  await expect(visitor.getByText(lead.handle)).toHaveCount(0);
  await expect(visitor.getByRole("link", { name: "Edit your author profile" })).toHaveCount(0);

  // The custodian clears the bio, with a reason, and the rest stays.
  const c = custodian.page;
  await c.goto(`/blog/authors/${handle}`);
  await c.getByRole("checkbox", { name: "Bio" }).check();
  await c.getByLabel("Reason").fill("An advert");
  await c.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(c.getByText("Cleared, and noted in the audit log.")).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: "Penelope Quill" })).toBeVisible();
  await expect(visitor.getByText("Tips on running a court.")).toHaveCount(0);
  await expect(visitor.getByRole("link", { name: "Bluesky" })).toBeVisible();
});

test("a signed-in person changes their password, and signs in with the new one", async ({ browser }) => {
  const { page, email } = await person(browser, "pwchange-player");
  // Signed in on another device too, which the change signs out.
  const other = await (await browser.newContext()).newPage();
  await other.goto("/sign-in");
  await other.getByLabel("Email or handle").fill(email);
  await other.getByLabel("Password").fill(PASSWORD);
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.getByRole("heading", { name: "Your characters" })).toBeVisible();

  await (await topBar(page)).getByRole("link", { name: "Your account" }).click();
  await page.locator("main").getByRole("link", { name: "Sign-in and email", exact: true }).click();
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Password", exact: true }) });
  const newPassword = "a much longer passphrase";
  // The wrong current password is refused.
  await card.getByLabel("Current password").fill("not my password");
  await card.getByLabel("New password").fill(newPassword);
  await card.getByRole("button", { name: "Save new password" }).click();
  await expect(card.getByText("That's not your current password.")).toBeVisible();
  await card.getByLabel("Current password").fill(PASSWORD);
  await card.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("Password changed. You're signed out everywhere else.")).toBeVisible();
  await expect(card.getByLabel("New password")).toHaveValue("");
  await page.screenshot(shots("settings-password"));

  // Still signed in here; the other device is signed out.
  await page.reload();
  await expect(card.getByLabel("Current password")).toBeVisible();
  await other.reload();
  await expect(other.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();

  // The old password no longer signs in; the new one does.
  await other.getByLabel("Email or handle").fill(email);
  await other.getByLabel("Password").fill(PASSWORD);
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.getByText("Wrong email, handle or password.")).toBeVisible();
  await other.getByLabel("Password").fill(newPassword);
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.getByRole("heading", { name: "Your characters" })).toBeVisible();
});

test("where you're signed in: both devices listed, the other signed out from here, and a passkey offered there once (#1193)", async ({ browser }) => {
  const { page, email } = await person(browser, "where-signed-in");
  // A phone that can keep a passkey of its own, signing in with the password.
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
  const other = await (await browser.newContext({ userAgent: iphone })).newPage();
  await passkeyDevice(other);
  await other.goto("/sign-in");
  await other.getByLabel("Email or handle").fill(email);
  await other.getByLabel("Password").fill(PASSWORD);
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.getByRole("heading", { name: "Your characters" })).toBeVisible();
  // Offered a passkey after the password, once: Not now, and it's gone for good here.
  const offer = other.getByRole("region", { name: "Add a passkey" });
  await expect(offer.getByRole("link", { name: "Add a passkey" })).toHaveAttribute("href", "/account/sign-in#passkeys");
  await offer.getByRole("button", { name: "Not now" }).click();
  await expect(offer).toHaveCount(0);
  await other.reload();
  await expect(other.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await expect(offer).toHaveCount(0);

  // Both sign-ins are listed on Account › Sign-in, this one marked.
  await page.goto("/account/sign-in");
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Where you're signed in", exact: true }) });
  const rows = card.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "This device" })).toHaveCount(1);
  const phone = rows.filter({ hasText: "Safari on iPhone" });
  await expect(phone).toContainText(/Signed in .*, active in the last few minutes/);
  // Every sign-in is kept, debug events or not, so the phone's is among the recent ones (#1205).
  const recent = page.locator("section", { has: page.getByRole("heading", { name: "Recent sign-ins", exact: true }) });
  await expect(recent.getByRole("listitem").filter({ hasText: "Password" }).filter({ hasText: "Signed in" }).first()).toBeVisible();
  await expect(recent.getByText(/only while the custodian/)).toHaveCount(0);
  await page.screenshot(shots("settings-where-signed-in"));

  // Signing the phone out needs no password, and it's signed out at once.
  await phone.getByRole("button", { name: /^Sign out on Safari on iPhone/ }).click();
  await expect(page.getByText("Signed out on Safari on iPhone.")).toBeVisible();
  await expect(rows).toHaveCount(1);
  await expect(card.getByText("You're signed in only here.")).toBeVisible();
  await other.reload();
  await expect(other.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  // Still signed in here.
  await page.reload();
  await expect(rows.filter({ hasText: "This device" })).toHaveCount(1);
});

/** An authenticator app's code (RFC 6238: HMAC-SHA1, 30 s, 6 digits) for the base32
 * `secret`, at `at` milliseconds: what the person's phone would show. */
function appCode(secret: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/=+$/, "")].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0xf;
  return ((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

test("two-step sign-in: an authenticator app set up from Account, then asked for after the password, and a recovery code in its place (#1057)", async ({ browser }) => {
  const { page, email } = await person(browser, "twostep-player");
  await (await topBar(page)).getByRole("link", { name: "Your account" }).click();
  await page.locator("main").getByRole("link", { name: "Sign-in and email", exact: true }).click();
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Your second steps", exact: true }) });
  await card.getByRole("button", { name: "Set up an authenticator app" }).click();
  // Asked for the password first (#1148): a wrong one shows no QR code or key.
  const app = card.getByRole("region", { name: "Authenticator app" });
  await app.getByLabel("Your password").fill("not my password");
  await app.getByRole("button", { name: "Show the QR code" }).click();
  await expect(app.getByText("That's not your password.")).toBeVisible();
  await expect(app.getByRole("img", { name: "QR code for your authenticator app" })).toHaveCount(0);
  await app.getByLabel("Your password").fill(PASSWORD);
  await app.getByRole("button", { name: "Show the QR code" }).click();
  await expect(card.getByRole("img", { name: "QR code for your authenticator app" })).toBeVisible();
  const key = (await card.getByText(/^Key:/).textContent())!.replace("Key:", "").replace(/\s/g, "");
  // A wrong code is refused; the one the app shows turns it on.
  await card.getByLabel("Code from your app").fill("000000");
  await card.getByRole("button", { name: "Turn on two-step sign-in" }).click();
  await expect(card.getByText(/That code isn't right/)).toBeVisible();
  await card.getByLabel("Code from your app").fill(appCode(key));
  await card.getByRole("button", { name: "Turn on two-step sign-in" }).click();
  const listed = card.getByRole("list", { name: "Recovery codes" }).getByRole("listitem");
  await expect(listed).toHaveCount(10);
  const codes = await listed.allTextContents();
  await page.screenshot(shots("settings-two-step-codes"));
  await card.getByRole("button", { name: "I've kept them" }).click();
  await expect(card.getByText("Authenticator app set up.")).toBeVisible();
  await expect(card.getByText("10 of 10 recovery codes left.")).toBeVisible();

  // On another device the password alone isn't enough: the app's code is asked next.
  const other = await (await browser.newContext()).newPage();
  await other.goto("/sign-in");
  const signIn = async () => {
    await expect(other.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await other.getByLabel("Email or handle").fill(email);
    await other.getByLabel("Password").fill(PASSWORD);
    await other.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(other.getByRole("heading", { name: "Two-step sign-in" })).toBeVisible();
  };
  await signIn();
  await other.getByLabel("Code from your app").fill("123456");
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.getByText("That code isn't right.")).toBeVisible();
  await other.screenshot(shots("sign-in-second-step"));
  // A code works once, so the next one the app shows (30 s on) signs in.
  await other.getByLabel("Code from your app").fill(appCode(key, Date.now() + 30_000));
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.getByRole("heading", { name: "Your characters" })).toBeVisible();

  // Signed out, a recovery code stands in for the app, once.
  await (await topBar(other)).getByRole("button", { name: "Sign out" }).click();
  await other.getByRole("banner").getByRole("link", { name: "Sign in", exact: true }).click();
  await signIn();
  await other.getByRole("button", { name: "Use a recovery code instead" }).click();
  await other.getByLabel("Recovery code").fill(codes[0]!);
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await page.reload();
  await expect(card.getByText("9 of 10 recovery codes left.")).toBeVisible();
});

/** A passkey on the page's device: Chrome's virtual authenticator, which says yes to
 * the person's face or finger by itself. It also picks the passkey the browser offers
 * from the sign-in page's login box (#1098) as soon as it is offered, as a person
 * might; `present(false)` holds it back until they choose. */
async function passkeyDevice(page: Page, { hasResidentKey = true } = {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return {
    present: (enabled: boolean) => cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled }),
    remove: () => cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId }),
  };
}

/** Whether the sign-in page's login box offers passkeys (#1098). The virtual
 * authenticator picks one from it as soon as it may, which signs in and leaves the
 * page, so a test of the button turns the offer off first: otherwise it can win the
 * race to the click. The app is one page, so this lasts until a reload. */
async function loginBoxOffers(page: Page, on: boolean) {
  await page.evaluate((on) => {
    const kept = window as unknown as { offers?: typeof PublicKeyCredential.isConditionalMediationAvailable };
    kept.offers ??= PublicKeyCredential.isConditionalMediationAvailable;
    PublicKeyCredential.isConditionalMediationAvailable = on ? kept.offers : async () => false;
  }, on);
}

test("two-step sign-in with a passkey: added from Account, then signed in with after the password (#1057)", async ({ browser }) => {
  const { page, email } = await person(browser, "passkey-player");
  const device = await passkeyDevice(page);
  await page.goto("/account/sign-in");
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Your second steps", exact: true }) });
  await card.getByLabel("Passkey name").fill("This laptop");
  // Asked for the password again first, so a sign-in left open can't add one (#1110).
  await card.getByLabel("Your password").fill(PASSWORD);
  await card.getByRole("button", { name: "Add a passkey" }).click();
  // The first second step brings the recovery codes.
  await expect(card.getByRole("list", { name: "Recovery codes" }).getByRole("listitem")).toHaveCount(10);
  await card.getByRole("button", { name: "I've kept them" }).click();
  await expect(card.getByRole("region", { name: "Passkeys" }).getByText("This laptop")).toBeVisible();
  await page.screenshot(shots("settings-two-step-passkey"));

  // Signed out (to the landing page, #1180), the password then the passkey: the same
  // device, so the same passkey. The passkey the login box offers isn't picked.
  // The landing page first: going to sign in while the sign-out is on its way would
  // cancel it, and the sign-in page, still signed in, would send them on (#1324).
  await device.present(false);
  await (await topBar(page)).getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Welcome to Horatio", level: 1 })).toBeVisible();
  await page.goto("/sign-in?next=%2Faccount%2Fsign-in");
  await page.getByLabel("Email or handle").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Two-step sign-in" })).toBeVisible();
  await device.present(true);
  await page.getByRole("button", { name: "Use a passkey" }).click();
  // On to the page the sign-in was for, with the passkey just used.
  await expect(page).toHaveURL(/\/account\/sign-in$/);
  await expect(card.getByText(/This laptop · added .*, last used/)).toBeVisible();
});

test("signing in with a passkey alone: no password, and no second step after it (#1098)", async ({ browser }) => {
  const { page } = await person(browser, "passkey-alone");
  await passkeyDevice(page);
  await page.goto("/account/sign-in");
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Your second steps", exact: true }) });
  await card.getByLabel("Passkey name").fill("This laptop");
  await card.getByLabel("Your password").fill(PASSWORD);
  await card.getByRole("button", { name: "Add a passkey" }).click();
  await card.getByRole("button", { name: "I've kept them" }).click();
  await expect(card.getByRole("region", { name: "Passkeys" }).getByText("This laptop")).toBeVisible();
  // Made to sign in alone, so nothing says it may not.
  await expect(card.getByText(/May not sign you in alone/)).toHaveCount(0);

  // Signed out (to the landing page, #1180, and on to sign in from its top bar), the
  // button: signed in at once, with no password and no second step. The login box
  // offers nothing meanwhile.
  await loginBoxOffers(page, false);
  await (await topBar(page)).getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("banner").getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Email or handle")).toHaveAttribute("autocomplete", "username webauthn");
  await page.screenshot(shots("sign-in-passkey"));
  const asked = page.waitForRequest((r) => r.url().endsWith("/api/auth/passkey/options"));
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await asked;
  await expect(page.getByRole("heading", { name: "Your characters" })).toBeVisible();
  await page.goto("/account/sign-in");
  await expect(card.getByText(/This laptop · added .*, last used/)).toBeVisible();

  // Signed out again, the passkey the login box offers: picked, and signed in by itself.
  const picked = page.waitForResponse((r) => r.url().endsWith("/api/auth/passkey") && r.status() === 200);
  await (await topBar(page)).getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Welcome to Horatio", level: 1 })).toBeVisible();
  await page.goto("/sign-in?next=%2Faccount%2Fsign-in");
  await picked;
  await expect(page).toHaveURL(/\/account\/sign-in$/);
  await expect(card.getByRole("region", { name: "Passkeys" }).getByText("This laptop")).toBeVisible();
});

test("replacing a passkey that may not sign in alone, in one go: the old one stays until the new one is kept (#1110)", async ({ browser }) => {
  const { page } = await person(browser, "passkey-replace");
  // A device that keeps passkeys only as a second step.
  const older = await passkeyDevice(page, { hasResidentKey: false });
  await page.goto("/account/sign-in");
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Your second steps", exact: true }) });
  const passkeys = card.getByRole("region", { name: "Passkeys" });
  await card.getByLabel("Passkey name").fill("Old key");
  await card.getByLabel("Your password").fill(PASSWORD);
  await card.getByRole("button", { name: "Add a passkey" }).click();
  await card.getByRole("button", { name: "I've kept them" }).click();
  await expect(passkeys.getByText(/Signs you in only after your password/)).toBeVisible();

  // It asks for the password first: a wrong one, and the browser isn't asked.
  await passkeys.getByRole("button", { name: "Replace this passkey, Old key" }).click();
  await passkeys.getByLabel("Your password").fill("not my password");
  await passkeys.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(passkeys.getByRole("alert")).toHaveText("That's not your password. Old key is kept as it was.");

  // It can't make one that signs in alone, so nothing changes, and the card says so.
  await passkeys.getByLabel("Your password").fill(PASSWORD);
  await passkeys.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(passkeys.getByRole("alert")).toHaveText(/^(?!That's not).*Old key is kept as it was\.$/);
  await expect(passkeys.getByRole("listitem")).toHaveCount(1);
  await expect(passkeys.getByText(/Signs you in only after your password/)).toBeVisible();

  // On a device that can: replaced, under the same name, and the note is gone.
  await older.remove();
  await passkeyDevice(page);
  await passkeys.getByLabel("Your password").fill(PASSWORD);
  await passkeys.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(page.getByText("Old key replaced. It signs you in alone now, with no password.")).toBeVisible();
  await expect(passkeys.getByRole("listitem")).toHaveCount(1);
  await expect(passkeys.getByText(/Old key · added/)).toBeVisible();
  await expect(passkeys.getByText(/Signs you in only after your password/)).toHaveCount(0);
  await expect(passkeys.getByRole("button", { name: /^Replace this passkey/ })).toHaveCount(0);
  await expect(card.getByText("10 of 10 recovery codes left.")).toBeVisible();

  // It signs in alone: signed out, picked from the login box at once.
  const picked = page.waitForResponse((r) => r.url().endsWith("/api/auth/passkey") && r.status() === 200);
  await (await topBar(page)).getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Welcome to Horatio", level: 1 })).toBeVisible();
  await page.goto("/sign-in?next=%2Faccount%2Fsign-in");
  await picked;
  await expect(page).toHaveURL(/\/account\/sign-in$/);
  await expect(passkeys.getByText(/Old key · added .*, last used/)).toBeVisible();
});

test("the bell links to the notification settings", async ({ browser }) => {
  const { page } = await person(browser, "bellsettings-pl");
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await page.getByRole("dialog", { name: "Notifications" }).getByRole("link", { name: "Notification settings" }).click();
  await expect(page).toHaveURL(/\/account\/notifications$/);
  await expect(page.getByRole("region", { name: "Your account" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Notifications" })).toHaveCount(0);
});

test("dates and times show in each person's zone and format", async ({ browser }) => {
  const { page } = await person(browser, "dates-player");
  // A rename puts a line in the character's log, on the default 12-hour clock in this device's zone.
  await page.goto("/characters");
  await page.getByLabel("Name").fill("Odile Marchand");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Concept" })).toBeVisible();
  await page.getByRole("button", { name: "More for Odile Marchand" }).click();
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  await page.getByLabel("New name").fill("Odile Brun");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Odile Brun");
  await characterTab(page, "Log");
  const renamed = page.locator("main time").first();
  await expect(renamed).toHaveText(/^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2} [ap]m$/);
  const log = page.url();

  // In Tokyo, as ISO dates on a 24-hour clock: the page says at once how a deadline will show.
  // Each change is waited for, to be sure it is saved before the next page.
  const saved = () => page.waitForResponse((r) => r.url().endsWith("/api/preferences") && r.request().method() === "PATCH" && r.ok());
  await page.goto("/account/preferences");
  await Promise.all([saved(), page.getByLabel("Time zone").fill("Asia/Tokyo")]);
  await Promise.all([saved(), page.getByRole("radiogroup", { name: "Dates" }).getByRole("radio", { name: "2026-10-20" }).click()]);
  await Promise.all([saved(), page.getByRole("radiogroup", { name: "Clock" }).getByRole("radio", { name: "21:30" }).click()]);
  await expect(page.getByText(/^[A-Z][a-z]{2} \d{4}-\d{2}-\d{2}, \d{2}:\d{2} GMT\+9$/)).toBeVisible();
  await page.screenshot(shots("settings-dates"));
  await page.goto(log);
  const at = new Date((await renamed.getAttribute("datetime")) ?? "");
  const part = (type: string, parts: Intl.DateTimeFormatPart[]) => parts.find((p) => p.type === type)?.value;
  const tokyo = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  await expect(renamed).toHaveText(`${part("year", tokyo)}-${part("month", tokyo)}-${part("day", tokyo)}, ${part("hour", tokyo)}:${part("minute", tokyo)}`);
  await page.screenshot(shots("log-dates"));

  // Back to this device's zone: the zone is cleared, and kept that way after a reload.
  await page.goto("/account/preferences");
  await Promise.all([saved(), page.getByRole("button", { name: "Use this device's" }).click()]);
  await expect(page.getByLabel("Time zone")).toHaveValue("");
  await page.reload();
  await expect(page.getByLabel("Time zone")).toHaveValue("");
  await expect(page.getByText(/^[A-Z][a-z]{2} \d{4}-\d{2}-\d{2}, \d{2}:\d{2} \S+$/)).toBeVisible();
});

test("large text makes the app bigger, but not printed sheets and badges", async ({ browser }) => {
  const { page } = await person(browser, "large-text");
  await page.getByLabel("Name").fill("Squint");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Concept" })).toBeVisible();
  const character = new URL(page.url()).pathname.split("/")[2]!;
  const fontSize = () => page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
  const normal = await fontSize();

  await (await topBar(page)).getByRole("link", { name: "large-text" }).click();
  await page.locator("main").getByRole("link", { name: "Preferences", exact: true }).click();
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/preferences") && r.ok());
  await page.getByRole("radiogroup", { name: "Text size" }).getByRole("radio", { name: "Large" }).click();
  // At once, with no reload, and still after one (once it has saved).
  await expect.poll(fontSize).not.toBe(normal);
  const large = await fontSize();
  expect(parseFloat(large) / parseFloat(normal)).toBeCloseTo(1.15);
  await saved;
  await page.reload();
  await expect(page.getByRole("radiogroup", { name: "Text size" }).getByRole("radio", { name: "Large" })).toHaveAttribute("aria-checked", "true");
  await expect.poll(fontSize).toBe(large);
  await page.screenshot(shots("settings-large-text"));

  // The Play View too.
  await page.goto(`/play/characters/${character}`);
  await expect(page.getByText("Squint").first()).toBeVisible();
  await expect.poll(fontSize).toBe(large);
  // But the printed sheet and badge keep their own sizes.
  await page.goto(`/print/characters/${character}`);
  await expect(page.getByText("Squint").first()).toBeVisible();
  expect(await fontSize()).toBe(normal);
  await page.goto(`/print/characters/${character}/badge`);
  await expect(page.getByText("Squint").first()).toBeVisible();
  expect(await fontSize()).toBe(normal);

  // And back to normal.
  await page.goto("/account/preferences");
  await expect.poll(fontSize).toBe(large);
  await page.getByRole("radiogroup", { name: "Text size" }).getByRole("radio", { name: "Normal" }).click();
  await expect.poll(fontSize).toBe(normal);
});

test("light mode lets the sun rise, and the person at the screen goes to ash, signed out", async ({ browser }) => {
  test.slow();
  const { page, handle } = await person(browser, "sun-at-dawn");
  await page.goto("/account/preferences");
  const theme = page.getByRole("radiogroup", { name: "Theme" });
  await expect(theme.getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
  // The log is told as the sun starts to rise (#1340).
  const told = page.waitForResponse((r) => r.url().endsWith("/api/preferences/sunrise") && r.request().method() === "POST");
  await theme.getByRole("radio", { name: "Light" }).click();
  expect((await told).status()).toBe(204);
  const joke = "You're a vampire. What did you think light mode would do?";
  await expect(page.getByRole("status").filter({ hasText: "The sun rises" })).toContainText(joke);
  const shot = (name: string) => ({ path: shots(name).path });
  await page.waitForTimeout(2500);
  await page.screenshot(shot("sunrise-night"));
  await page.waitForTimeout(2500);
  await page.screenshot(shot("sunrise-dawn"));
  // The joke, spelt out on the white as it comes, before the ash.
  const line = page.getByTestId("sunrise-joke");
  await expect(line).toHaveText(joke);
  await expect.poll(() => line.evaluate((el) => Number(getComputedStyle(el).opacity)), { intervals: [100] }).toBeGreaterThan(0.5);
  await page.screenshot(shot("sunrise-joke"));
  // Signed out as the screen goes white, and the ash blows away to the landing page (#1180).
  await expect(page).toHaveURL((url) => url.pathname === "/" && url.search === "", { timeout: 15_000 });
  await page.waitForTimeout(3600);
  await page.screenshot(shot("sunrise-ash"));
  await expect(page.getByRole("status").filter({ hasText: "The sun rises" })).not.toBeAttached({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Welcome to Horatio", level: 1 })).toBeVisible();
  // Truly signed out: the account is behind sign-in again, which comes back to it.
  await page.goto("/account/preferences");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount%2Fpreferences$/);

  // And the custodian's audit log has it, in their name.
  const keeper = await person(browser, "sun-keeper");
  makeCustodian(keeper.email);
  await keeper.page.goto(`/custodian/audit?person=${handle}`);
  await expect(keeper.page.getByRole("list", { name: "Audit log" }).getByRole("listitem").filter({ hasText: "light mode" })).toContainText("sun-at-dawn tried light mode and met the sun.");
});

/**
 * Watches the curtains from now until they have gone, as the page draws them: each
 * phase they pass through, the theme on <html> as they close and as they open, and
 * their velvet. A phase lasts well under a second, so a test that waits for one in
 * turn misses it on a slow phone, after a screenshot that takes longer (#1355).
 */
async function watchCurtains(page: Page) {
  type Seen = { phase: string; theme: string | null; velvet: string };
  await page.evaluate(() => {
    const seen: Seen[] = [];
    const watcher = new MutationObserver(() => {
      const curtains = document.querySelector<HTMLElement>('[data-testid="curtains"]');
      if (!curtains) {
        if (seen.length) watcher.disconnect();
        return;
      }
      const now = { phase: curtains.dataset.phase ?? "", theme: document.documentElement.getAttribute("data-theme"), velvet: getComputedStyle(curtains).getPropertyValue("--curtain-velvet").trim() };
      const last = seen.at(-1);
      if (!last || last.phase !== now.phase || last.theme !== now.theme || last.velvet !== now.velvet) seen.push(now);
    });
    watcher.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-phase", "data-theme"] });
    (window as unknown as { curtainsSeen: Seen[] }).curtainsSeen = seen;
  });
  return async () => {
    const seen = await page.evaluate(() => (window as unknown as { curtainsSeen: Seen[] }).curtainsSeen);
    return {
      phases: seen.map((s) => s.phase).filter((phase, i, all) => phase !== all[i - 1]),
      closedOn: seen.find((s) => s.phase === "closing")?.theme,
      openedOn: seen.find((s) => s.phase === "opening")?.theme,
      velvets: [...new Set(seen.map((s) => s.velvet))],
    };
  };
}

test("every change of theme draws the curtains, in the new theme's velvet, and saves it behind them (#1337)", async ({ browser }) => {
  const { page } = await person(browser, "goth-curtains");
  // What the page shows as it is read, before the app starts: no flash of Dark on a reload.
  await page.context().addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState === "interactive") (window as unknown as { themeAtLoad: string | null }).themeAtLoad = document.documentElement.getAttribute("data-theme");
    });
  });
  await page.goto("/account/preferences");
  const theme = page.getByRole("radiogroup", { name: "Theme" });
  const html = page.locator("html");
  const bar = page.locator('meta[name="theme-color"]');
  await expect(theme.getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
  await expect(html).not.toHaveAttribute("data-theme");
  const night = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  expect(await night()).toBe("rgb(20, 16, 22)");

  const saved = () => page.waitForResponse((r) => r.url().endsWith("/api/preferences") && r.ok());
  const goth = saved();
  const watched = await watchCurtains(page);
  await theme.getByRole("radio", { name: "Ultra goth" }).click();
  const curtains = page.getByTestId("curtains");
  await expect(curtains).toHaveAttribute("data-phase", /closed|opening/, { timeout: 10_000 });
  // Only a picture: on a phone it can take as long as the rest of the curtains (#1355).
  await page.screenshot({ ...shots("curtains-ultragoth"), fullPage: false });
  await expect(curtains).toHaveCount(0, { timeout: 10_000 });
  // They closed on Dark, it changed behind them, and they opened on Ultra goth; the
  // velvet was the new theme's own throughout, from its colours in index.css: Ultra goth's red.
  expect(await watched()).toEqual({ phases: ["closing", "closed", "opening"], closedOn: null, openedOn: "ultragoth", velvets: ["#9a1528"] });
  await goth;
  await expect(theme.getByRole("radio", { name: "Ultra goth" })).toHaveAttribute("aria-checked", "true");
  await expect(bar).toHaveAttribute("content", "#0a0909");
  expect(await night()).toBe("rgb(10, 9, 9)");

  // Kept on the account, and on the device: set before the app starts.
  await page.reload();
  await expect(theme.getByRole("radio", { name: "Ultra goth" })).toHaveAttribute("aria-checked", "true");
  expect(await page.evaluate(() => (window as unknown as { themeAtLoad: string | null }).themeAtLoad)).toBe("ultragoth");
  await expect(html).toHaveAttribute("data-theme", "ultragoth");
  await page.screenshot(shots("ultragoth-settings"));

  // Back to Dark through the curtains too, in Dark's plum velvet while the page is still Ultra goth.
  const dark = saved();
  const back = await watchCurtains(page);
  await theme.getByRole("radio", { name: "Dark" }).click();
  await expect(curtains).toHaveAttribute("data-phase", /closed|opening/, { timeout: 10_000 });
  await page.screenshot({ ...shots("curtains-dark"), fullPage: false });
  await expect(curtains).toHaveCount(0, { timeout: 10_000 });
  expect(await back()).toEqual({ phases: ["closing", "closed", "opening"], closedOn: "ultragoth", openedOn: null, velvets: ["#46244f"] });
  await expect(html).not.toHaveAttribute("data-theme");
  await expect(bar).toHaveAttribute("content", "#141016");
  await dark;
  await page.reload();
  await expect(theme.getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
  expect(await page.evaluate(() => (window as unknown as { themeAtLoad: string | null }).themeAtLoad)).toBeNull();

  // With no connection, no change: it couldn't be saved.
  await page.context().setOffline(true);
  await theme.getByRole("radio", { name: "Ultra goth" }).click();
  await expect(page.getByText("Changing the theme needs a connection.")).toBeVisible();
  await expect(curtains).toHaveCount(0);
  await expect(html).not.toHaveAttribute("data-theme");
  await expect(theme.getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
  await page.context().setOffline(false);
});

test("Raven: picked behind the curtains, kept across a reload, and the logo follows it (#1338)", async ({ browser }) => {
  const { page } = await person(browser, "raven-moonlit");
  // What the page shows as it is read, before the app starts: Raven's colours and its logo, no flash of Dark.
  await page.context().addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState !== "interactive") return;
      const seen = window as unknown as { themeAtLoad: string | null; splashAtLoad: string };
      seen.themeAtLoad = document.documentElement.getAttribute("data-theme");
      const logo = document.querySelector(".splash-logo");
      seen.splashAtLoad = logo ? getComputedStyle(logo).backgroundImage : "";
    });
  });
  const atLoad = () =>
    page.evaluate(() => {
      const seen = window as unknown as { themeAtLoad: string | null; splashAtLoad: string };
      return { theme: seen.themeAtLoad, splash: seen.splashAtLoad };
    });
  await page.goto("/account/preferences");
  const theme = page.getByRole("radiogroup", { name: "Theme" });
  const html = page.locator("html");
  const mark = page.locator(".header-mark");
  const markPicture = mark.locator("img.mark-skull");
  await expect(markPicture).toHaveAttribute("src", "/mark-skull.png");
  expect((await atLoad()).splash).toContain("/logo.webp");

  const saved = page.waitForResponse((r) => r.url().endsWith("/api/preferences") && r.ok());
  await theme.getByRole("radio", { name: "Raven" }).click();
  const curtains = page.getByTestId("curtains");
  await expect(curtains).toBeAttached();
  await expect(html).toHaveAttribute("data-theme", "raven", { timeout: 10_000 });
  await expect(curtains).toHaveCount(0, { timeout: 10_000 });
  await saved;
  await expect(theme.getByRole("radio", { name: "Raven" })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#1c1427");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe("rgb(28, 20, 39)");

  // The header's mark is the raven on its moon, and its stars come out round it when pointed at.
  await expect(mark).toHaveAttribute("data-logo", "raven");
  await expect(markPicture).toHaveAttribute("src", "/raven-mark-rest.png");
  await expect(mark.locator("img.mark-flames")).toHaveAttribute("src", "/raven-mark-lit.png");
  await expect.poll(() => markPicture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(96);
  await page.locator("header").getByRole("link", { name: "Horatio", exact: true }).hover();
  await expect(mark).toHaveAttribute("data-mark", "lit");
  await page.screenshot(shots("raven-settings"));

  // Kept on the account, and on the device: set before the app starts, the loading screen's logo with it.
  await page.reload();
  await expect(theme.getByRole("radio", { name: "Raven" })).toHaveAttribute("aria-checked", "true");
  const loaded = await atLoad();
  expect(loaded.theme).toBe("raven");
  expect(loaded.splash).toContain("/raven-logo.webp");
  await expect(markPicture).toHaveAttribute("src", "/raven-mark-rest.png");

  // Back to Dark: the skull again.
  await theme.getByRole("radio", { name: "Dark" }).click();
  await expect(html).not.toHaveAttribute("data-theme", { timeout: 10_000 });
  await expect(markPicture).toHaveAttribute("src", "/mark-skull.png");
  await expect(mark).toHaveAttribute("data-logo", "skull");
});

test("Goblet: parchment sheets on a sepia desk by candlelight, picked behind the curtains, kept across a reload, with the goblet for its logo (#1339)", async ({ browser }) => {
  const { page } = await person(browser, "goblet-candlelit");
  await page.context().addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState !== "interactive") return;
      const seen = window as unknown as { themeAtLoad: string | null; splashAtLoad: string };
      seen.themeAtLoad = document.documentElement.getAttribute("data-theme");
      const logo = document.querySelector(".splash-logo");
      seen.splashAtLoad = logo ? getComputedStyle(logo).backgroundImage : "";
    });
  });
  const atLoad = () =>
    page.evaluate(() => {
      const seen = window as unknown as { themeAtLoad: string | null; splashAtLoad: string };
      return { theme: seen.themeAtLoad, splash: seen.splashAtLoad };
    });
  await page.goto("/account/preferences");
  const theme = page.getByRole("radiogroup", { name: "Theme" });
  const html = page.locator("html");
  const mark = page.locator(".header-mark");
  const markPicture = mark.locator("img.mark-skull");
  const candle = () => page.evaluate(() => getComputedStyle(document.body, "::before").animationName);

  const saved = page.waitForResponse((r) => r.url().endsWith("/api/preferences") && r.ok());
  await theme.getByRole("radio", { name: "Goblet" }).click();
  const curtains = page.getByTestId("curtains");
  await expect(curtains).toBeAttached();
  // In Goblet's sepia velvet.
  expect(await curtains.evaluate((el) => getComputedStyle(el).getPropertyValue("--curtain-velvet").trim())).toBe("#6b3a1f");
  await expect(html).toHaveAttribute("data-theme", "goblet", { timeout: 10_000 });
  await expect(curtains).toHaveCount(0, { timeout: 10_000 });
  await saved;
  await expect(theme.getByRole("radio", { name: "Goblet" })).toHaveAttribute("aria-checked", "true");
  // The page is the desk, a deep sepia, and the bar and the header with it, in cream words.
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#2a1c11");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe("rgb(42, 28, 17)");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).color)).toBe("rgb(246, 234, 211)");
  await expect(page.locator("header").first()).toHaveCSS("color", "rgb(246, 234, 211)");
  // A panel is a sheet of parchment, its words the dark sepia ink, and words on a
  // blood fill are a cream on either.
  const colours = await page.evaluate(() => {
    const sheet = document.createElement("div");
    sheet.className = "rounded-lg bg-dusk p-4";
    sheet.innerHTML = '<p>Ink</p><p class="text-mist">Mist</p><button class="bg-blood text-parchment">Save</button>';
    document.body.append(sheet);
    const [ink, mist, button] = [...sheet.children].map((el) => getComputedStyle(el).color);
    const ground = getComputedStyle(sheet).backgroundColor;
    sheet.remove();
    return { ground, ink, mist, button };
  });
  expect(colours).toEqual({ ground: "rgb(217, 193, 154)", ink: "rgb(36, 22, 11)", mist: "rgb(86, 62, 40)", button: "rgb(251, 242, 224)" });
  // Ash on the desk is the desk's, not a sheet: the chosen tab of a row of them keeps the candles' gold.
  const chosenTab = await page.evaluate(() => {
    const tab = document.createElement("span");
    tab.className = "rounded bg-ash px-2 text-gold";
    document.body.append(tab);
    const seen = [getComputedStyle(tab).backgroundColor, getComputedStyle(tab).color];
    tab.remove();
    return seen;
  });
  expect(chosenTab).toEqual(["rgb(70, 50, 31)", "rgb(234, 166, 82)"]);
  // The candle's light flickers on the page, behind everything.
  expect(await candle()).toBe("candlelight");
  expect(await page.evaluate(() => getComputedStyle(document.body, "::before").zIndex)).toBe("-1");

  // The header's mark is the goblet, and the candles stand lit beside it when pointed at.
  await expect(mark).toHaveAttribute("data-logo", "goblet");
  await expect(markPicture).toHaveAttribute("src", "/goblet-mark-rest.png");
  await expect(mark.locator("img.mark-flames")).toHaveAttribute("src", "/goblet-mark-lit.png");
  await expect.poll(() => markPicture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(96);
  await page.locator("header").getByRole("link", { name: "Horatio", exact: true }).hover();
  await expect(mark).toHaveAttribute("data-mark", "lit");
  await page.screenshot(shots("goblet-settings"));
  // On a phone, the menu drops from the desk's header as a sheet.
  const menu = page.getByRole("button", { name: "Menu" });
  if (await menu.isVisible()) {
    await menu.click();
    await page.screenshot({ ...shots("goblet-menu"), fullPage: false });
    await menu.click();
  }

  // Kept on the account, and on the device: set before the app starts, the loading screen's logo with it.
  await page.reload();
  await expect(theme.getByRole("radio", { name: "Goblet" })).toHaveAttribute("aria-checked", "true");
  const loaded = await atLoad();
  expect(loaded.theme).toBe("goblet");
  expect(loaded.splash).toContain("/goblet-logo.webp");
  await expect(markPicture).toHaveAttribute("src", "/goblet-mark-rest.png");

  // With reduce motion the candle's light holds still.
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await candle()).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  // Back to Dark: the skull, and no candle.
  await theme.getByRole("radio", { name: "Dark" }).click();
  await expect(html).not.toHaveAttribute("data-theme", { timeout: 10_000 });
  await expect(markPicture).toHaveAttribute("src", "/mark-skull.png");
  expect(await candle()).toBe("none");
});

test("Ultra goth fades in with reduced motion, and reads on the sheet, the Play View and a troupe's page", async ({ browser }) => {
  const { page, email, handle } = await person(browser, "goth-screens", { reducedMotion: "reduce" });
  makeCustodian(email);
  const headers = { "X-Horatio": "1" };
  const troupeName = `Court of Velvet ${run}`;
  const made = await page.request.post("/api/troupes", { headers, data: { name: troupeName, lead_handle: handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const id = await builtVampire(page, "Velvetine", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });

  // A short fade to velvet and back, not the curtains.
  await page.goto("/account/preferences");
  await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Ultra goth" }).click();
  const curtains = page.getByTestId("curtains");
  await expect(curtains.locator(".curtain-fade")).toBeAttached();
  await expect(curtains.locator(".curtain")).toHaveCount(0);
  await expect(curtains).toHaveCount(0, { timeout: 5_000 });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "ultragoth");

  await page.goto(`/characters/${id}`);
  await expect(page.getByRole("heading", { name: "Velvetine" })).toBeVisible();
  await expect(page.getByText("Brawl").first()).toBeVisible();
  await page.screenshot(shots("ultragoth-sheet"));
  await page.goto(`/play/characters/${id}`);
  await expect(page.getByRole("tab", { name: "Tracker" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "ultragoth");
  await page.screenshot(shots("ultragoth-play"));
  await page.getByRole("tab", { name: "Pools" }).click();
  await page.getByRole("button", { name: "Forms, powers and modifiers" }).click();
  await expect(page.getByRole("dialog", { name: "Forms, powers and modifiers" })).toBeVisible();
  await page.screenshot({ path: shots("ultragoth-play-drawer").path });
  await page.goto(`/troupes/${troupeId}`);
  await expect(page.getByRole("heading", { name: troupeName })).toBeVisible();
  await page.screenshot(shots("ultragoth-troupe"));
});

test("the Play View opens as the settings say", async ({ browser }) => {
  const { page } = await person(browser, "play-settings-player");
  // Headless browsers may refuse a wake lock, so this one is a stand-in that grants it.
  await page.context().addInitScript(() => {
    class Lock extends EventTarget {
      released = false;
      async release() {
        this.released = true;
        this.dispatchEvent(new Event("release"));
      }
    }
    Object.defineProperty(navigator, "wakeLock", { value: { request: async () => new Lock() }, configurable: true });
  });
  await page.getByLabel("Name").fill("Mireille");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Concept" })).toBeVisible();
  const characterId = new URL(page.url()).pathname.split("/")[2]!;

  // As it opens by default: on the Tracker, quick notes on, and on a phone the screen
  // kept on. A computer has no switch for it (#1246).
  const phone = test.info().project.name === "phone";
  await page.goto(`/play/characters/${characterId}`);
  await expect(page.getByRole("tab", { name: "Tracker" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Quick notes")).toBeChecked();
  const awake = page.getByRole("button", { name: "Keep the screen on" });
  if (phone) {
    await expect(awake).toHaveAttribute("aria-pressed", "true");
    await expect(awake).toHaveText("Screen on");
  } else {
    await expect(awake).toHaveCount(0);
  }

  // Quick notes off, the screen left to dim, opening on Pools.
  await page.goto("/account/preferences");
  const saved = () => page.waitForResponse((r) => r.url().endsWith("/api/preferences") && r.ok());
  for (const label of ["Quick notes", "Keep the screen on"]) {
    const done = saved();
    await page.getByLabel(label).click();
    await done;
  }
  await expect(page.getByLabel("Quick notes")).not.toBeChecked();
  await expect(page.getByLabel("Keep the screen on")).not.toBeChecked();
  const done = saved();
  await page.getByRole("radiogroup", { name: "The Play View opens on" }).getByRole("radio", { name: "Pools" }).click();
  await done;

  await page.goto(`/play/characters/${characterId}`);
  await expect(page.getByRole("tab", { name: "Pools" })).toHaveAttribute("aria-selected", "true");
  if (phone) await expect(awake).toHaveAttribute("aria-pressed", "false");
  else await expect(awake).toHaveCount(0);
  await page.screenshot(shots("play-settings"));
  // Choosing the Tracker stays on it, and a spend asks for no note.
  await page.getByRole("tab", { name: "Tracker" }).click();
  await expect(page.getByRole("tab", { name: "Tracker" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Quick notes")).not.toBeChecked();
  await page.getByRole("button", { name: "Spend Willpower", exact: true }).last().click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("on a phone whose browser refuses the wake lock, or lets it go and refuses it again, the switch says it can't keep the screen on (#1296)", async ({ browser }) => {
  test.skip(test.info().project.name !== "phone", "phone only: a computer has no switch");
  const { page } = await person(browser, "wakeless-player");
  // A stand-in wake lock the test refuses, or lets go of, at will.
  await page.context().addInitScript(() => {
    class Lock extends EventTarget {
      released = false;
      async release() {
        this.released = true;
        this.dispatchEvent(new Event("release"));
      }
    }
    const w = window as unknown as { refuseLock: boolean; locks: Lock[] };
    w.refuseLock = false;
    w.locks = [];
    const request = async () => {
      if (w.refuseLock) throw new DOMException("Battery saver", "NotAllowedError");
      const lock = new Lock();
      w.locks.push(lock);
      return lock;
    };
    Object.defineProperty(navigator, "wakeLock", { value: { request }, configurable: true });
  });
  type Stand = { refuseLock: boolean; locks: { release: () => Promise<void> }[] };
  await page.getByLabel("Name").fill("Ottavia");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Concept" })).toBeVisible();
  const characterId = new URL(page.url()).pathname.split("/")[2]!;

  await page.goto(`/play/characters/${characterId}`);
  const awake = page.getByRole("button", { name: "Keep the screen on" });
  const asked = () => page.evaluate(() => (window as unknown as Stand).locks.length);
  await expect(awake).toHaveText("Screen on");
  await expect.poll(asked).toBe(1);

  // Let go while the page stays shown: asked for again at once, and held.
  await page.evaluate(() => (window as unknown as Stand).locks[0]!.release());
  await expect.poll(asked).toBe(2);
  await expect(awake).toHaveText("Screen on");

  // Let go again, and refused this time: the switch stays on, and says the screen can't be kept on.
  await page.evaluate(() => {
    const w = window as unknown as Stand;
    w.refuseLock = true;
    return w.locks[1]!.release();
  });
  await expect(awake).toHaveText("Can't keep screen on");
  await expect(awake).toHaveAttribute("aria-pressed", "true");

  // Refused from the start, as with battery saver on: switched off and on again, it says so too.
  await page.reload();
  await expect(awake).toHaveText("Screen on");
  await page.evaluate(() => void ((window as unknown as Stand).refuseLock = true));
  await awake.click();
  await expect(awake).toHaveAttribute("aria-pressed", "false");
  await awake.click();
  await expect(awake).toHaveText("Can't keep screen on");
  await page.screenshot(shots("play-wake-lock-refused"));
});
