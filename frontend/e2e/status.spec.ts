import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { closeContextsAfterEach, run, shots, person, makeCustodian, backstoryOptional, characterTab, builtVampire, ATTRIBUTES_AND_FOCUSES, switchFeature, troupeTab, tabSettings, settingsPart } from "./support";

/** Status and titles, on the sheet, on badges and at a game. */

closeContextsAfterEach();

test("a player keeps their own sect status, naming its patron from the home troupe, until the troupe gives it to staff only", async ({ browser }) => {
  const custodian = await person(browser, "status-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "status-lead");
  const player = await person(browser, "status-player");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Standing ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  await backstoryOptional(custodian.page, (await made.json()).id);
  const troupeId = (await made.json()).id;
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };

  // Celestine, a Camarilla Brujah, built through the API and accepted home. The Brujah
  // are no pillar clan in Volume II (#553), so she carries 3 fleeting status, not 5.
  const p = player.page;
  const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name: "Celestine" });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "sect", name: "Camarilla", rating: null });
  const build: Record<string, [string, number][]> = {
    attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
    focus_physicals: [["Strength", 1]],
    focus_mentals: [["Wits", 1]],
    focus_socials: [["Charisma", 1]],
    skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  };
  for (const [category, picks] of Object.entries(build))
    await send(p, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: picks.map(([name, rating]) => ({ name, rating })) });
  await send(p, "POST", `/api/characters/${id}/creation/complete`, {});
  const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupeId });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`, {});

  // The troupe's NPCs: its Prince, an untitled one, and a Sabbat Bishop.
  for (const [name, sect, title] of [["Prince Aurelio", "Camarilla", "Prince"], ["Udo the Quiet", "Camarilla", null], ["Bishop Corvin", "Sabbat", "Bishop"]] as const) {
    const npc = await send(lead.page, "POST", `/api/troupes/${troupeId}/npcs`, { name, wizard: false });
    await send(lead.page, "PUT", `/api/characters/${npc.id}/npc/ratings`, { category: "sect", name: sect, rating: null, detail: "" });
    if (title) await send(lead.page, "PUT", `/api/troupes/${troupeId}/characters/${npc.id}/titles`, { titles: [title] });
  }

  // On the character's Status & Titles tab: Accepted, and no fleeting status yet.
  await p.goto(`/characters/${id}`);
  await characterTab(p, "Status & Titles");
  const card = p.locator("section").filter({ has: p.getByRole("heading", { name: "Status", exact: true }) });
  await expect(card.getByRole("listitem", { name: "Acknowledged" })).toContainText("by the Camarilla");
  await expect(card.getByText("Fleeting: 0 of 3")).toBeVisible();

  // Celestine is given Loyal by the Prince, picked from the home troupe's characters.
  await card.getByRole("button", { name: "Add status" }).click();
  const form = p.getByRole("form", { name: "Add status" });
  await form.getByLabel("Status").selectOption("Loyal");
  await form.getByRole("combobox", { name: "A character" }).click();
  const patrons = p.getByRole("listbox", { name: "Patrons" });
  await expect(patrons.getByRole("option")).toHaveText(["Prince Aurelio (Prince)NPC"]);
  await form.getByRole("combobox", { name: "A character" }).fill("aur");
  await patrons.getByRole("option", { name: /Prince Aurelio/ }).click();
  await form.getByLabel("The story (optional)").fill("For keeping the Masquerade at the docks");
  await p.screenshot(shots("status-add"));
  await form.getByRole("button", { name: "Add status" }).click();
  await expect(card.getByText("from Prince Aurelio (Prince at the time)")).toBeVisible();
  await expect(card.getByText("Fleeting: 1 of 3")).toBeVisible();
  await expect(card.getByText("For keeping the Masquerade at the docks")).toBeVisible();
  await p.screenshot(shots("status-sheet"));

  // Taken off again, and both in the character's log.
  await card.getByRole("button", { name: "Remove Loyal" }).click();
  await expect(card.getByText("Fleeting: 0 of 3")).toBeVisible();
  await characterTab(p, "Log");
  await expect(p.getByText("status-player gave Celestine the fleeting status Loyal, from Prince Aurelio (Prince at the time).")).toBeVisible();
  await expect(p.getByText("status-player removed Celestine's Loyal (from Prince Aurelio (Prince at the time)).")).toBeVisible();

  // The lead gives status to staff only, in the troupe's settings.
  const l = lead.page;
  await settingsPart(l, troupeId, "status");
  const setting = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status on sheets" }) });
  await expect(setting.getByRole("radio", { name: "Players keep their own" })).toBeChecked();
  await setting.getByLabel(/Staff only/).click();
  await expect(l.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(setting.getByRole("radio", { name: "Staff only" })).toBeChecked();

  // Now Celestine's player cannot add status, and the API refuses them.
  await p.goto(`/characters/${id}/status`);
  await expect(card.getByText("Fleeting: 0 of 3")).toBeVisible();
  await expect(card.getByRole("button", { name: "Add status" })).toHaveCount(0);
  const refused = await p.request.post(`/api/characters/${id}/status`, { headers, data: { name: "Loyal", patron_text: "The Prince" } });
  expect(refused.status()).toBe(409);
});

test("status warns of a character not checked in at the troupe for 30 days, and staff time the Camarilla's ban on joining within the year (#1381)", async ({ browser }) => {
  test.slow();
  const custodian = await person(browser, "juris-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "juris-lead");
  const player = await person(browser, "juris-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const { id: troupeId } = await send(custodian.page, "POST", "/api/troupes", { name: `Court of Thirty Nights ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupeId);

  // Isidore, a Camarilla Toreador at home in the troupe.
  const p = player.page;
  const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name: "Isidore" });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Toreador", rating: null });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "sect", name: "Camarilla", rating: null });
  const build: Record<string, [string, number][]> = {
    attributes: [["Physical", 3], ["Social", 7], ["Mental", 5]],
    focus_physicals: [["Dexterity", 1]],
    focus_mentals: [["Intelligence", 1]],
    focus_socials: [["Charisma", 1]],
    skills: [["Leadership", 4], ["Subterfuge", 3], ["Academics", 3], ["Awareness", 2], ["Empathy", 2], ["Investigation", 2], ["Dodge", 1], ["Drive", 1], ["Medicine", 1], ["Security", 1]],
    backgrounds: [["Resources", 3], ["Fame", 2], ["Generation", 1]],
    disciplines: [["Auspex", 2], ["Celerity", 1], ["Presence", 1]],
  };
  for (const [category, picks] of Object.entries(build))
    await send(p, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: picks.map(([name, rating]) => ({ name, rating })) });
  await send(p, "POST", `/api/characters/${id}/creation/complete`);
  const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupeId });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);

  // He came to a game 40 days ago, and to none since: checked in tonight, and the game moved back.
  const day = 24 * 60 * 60_000;
  const game = async (daysAgo: number) => {
    const start = new Date(Date.now() - 60 * 60_000);
    const made = await send(lead.page, "POST", `/api/troupes/${troupeId}/games`, { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 4 * 60 * 60_000).toISOString() });
    await send(lead.page, "POST", `/api/troupes/${troupeId}/games/${made.id}/attendance`, { character_id: id });
    movedBack(made.id, daysAgo);
  };
  await game(40);

  // Giving him status warns that he is out of the troupe's jurisdiction; it never refuses.
  await p.goto(`/characters/${id}/status`);
  const card = p.locator("section").filter({ has: p.getByRole("heading", { name: "Status", exact: true }) });
  await expect(card.getByRole("note")).toContainText(/^Isidore last checked in at Court of Thirty Nights .* on .*\. Status is used only on characters in the user's jurisdiction in the last 30 days \(MET: VTM p\. 314\)/);
  await card.getByRole("button", { name: "Add status" }).click();
  const form = p.getByRole("form", { name: "Add status" });
  await expect(form.getByRole("note")).toContainText("in the last 30 days (MET: VTM p. 314)");
  await form.getByLabel("Status").selectOption("Loyal");
  await p.screenshot(shots("status-jurisdiction"));
  await form.getByRole("button", { name: "Cancel" }).click();

  // Checked in two days ago, he is within it again.
  await game(2);
  await p.reload();
  await expect(card.getByText("Fleeting: 0 of 5")).toBeVisible();
  await expect(card.getByRole("note")).toHaveCount(0);

  // The lead records that he joined the Camarilla 100 days ago, from the Sabbat: both bans apply, until they lapse by themselves.
  const l = lead.page;
  await l.goto(`/characters/${id}/status`);
  const bans = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status bans" }) });
  const joined = bans.getByRole("button", { name: "Greater ban: Joined the Camarilla within the last year." });
  await expect(joined).toContainText("does not apply");
  await bans.getByRole("button", { name: "Sect dates…" }).click();
  const dates = l.getByRole("form", { name: "Sect dates" });
  await dates.getByLabel("Joined the Camarilla").fill(new Date(Date.now() - 100 * day).toISOString().slice(0, 10));
  await dates.getByLabel("Sect before (optional)").selectOption("Sabbat");
  await dates.getByLabel("Why, for the character's log").fill("Defected at the Rite of Ashes");
  await expect(dates.getByRole("button", { name: "Save sect dates" })).toBeDisabled();
  await dates.getByLabel("Left the Sabbat").fill(new Date(Date.now() - 120 * day).toISOString().slice(0, 10));
  await l.screenshot(shots("status-sect-dates"));
  await dates.getByRole("button", { name: "Save sect dates" }).click();
  await expect(joined).toContainText(/applies until/);
  await expect(bans.getByRole("button", { name: "Lesser ban: A member of the Sabbat within the past 10 years." })).toContainText(/applies until/);
  await expect(bans.getByText(/^Camarilla: Joined .* · before that Sabbat, left /)).toBeVisible();
  await joined.click();
  await expect(l.getByRole("dialog")).toContainText("It applies by Isidore's sect dates, until");
  await l.keyboard.press("Escape");

  // Isidore's player sees the cap fall to 1 and the dates, but cannot change them.
  await p.reload();
  await expect(card.getByText("Fleeting: 0 of 1")).toBeVisible();
  const own = p.locator("section").filter({ has: p.getByRole("heading", { name: "Status bans" }) });
  await expect(own.getByText(/^Camarilla: Joined /)).toBeVisible();
  await expect(own.getByRole("button", { name: "Sect dates…" })).toHaveCount(0);
  const refused = await p.request.put(`/api/characters/${id}/status/sect-dates`, { headers, data: { joined_on: null, reason: "mine" } });
  expect(refused.status()).toBe(409);
});

/** Moves a scheduled game `days` back, as if it were played then: a game can't be scheduled in the past. */
function movedBack(gameId: string, days: number) {
  const script = [
    "import uuid",
    "from datetime import timedelta",
    "from horatio.db import get_sessionmaker",
    "from horatio.models import ScheduledGame",
    "with get_sessionmaker()() as db, db.begin():",
    `    game = db.get_one(ScheduledGame, uuid.UUID("${gameId}"))`,
    `    game.starts_at -= timedelta(days=${days})`,
    `    game.ends_at -= timedelta(days=${days})`,
  ].join("\n");
  execFileSync("uv", ["run", "python", "-c", script], { cwd: "../backend", stdio: "ignore" });
}

test("a blood hunt: staff give a Primogen Bloodhunted, which brings Forsaken, loses his fleeting status for good and his title's status while it lasts (#340)", async ({ browser }) => {
  const custodian = await person(browser, "bhunt-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "bhunt-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of the Hunt ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const l = lead.page;
  const send = async (url: string, data: object, method: "POST" | "PUT" = "POST") => {
    const response = await l.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };

  // Gaspard, a Camarilla NPC, the troupe's Primogen, Loyal from the Prince.
  const { id } = await send(`/api/troupes/${troupeId}/npcs`, { name: "Gaspard Lenoir", wizard: false });
  await send(`/api/characters/${id}/npc/ratings`, { category: "sect", name: "Camarilla", rating: null, detail: "" }, "PUT");
  await send(`/api/troupes/${troupeId}/characters/${id}/titles`, { titles: ["Primogen"] }, "PUT");
  await send(`/api/characters/${id}/status`, { name: "Loyal", patron_text: "Prince Ottavio" });

  await l.goto(`/characters/${id}/status`);
  const card = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status", exact: true }) });
  await expect(card.getByRole("listitem", { name: "Noble" })).toContainText("from the title Primogen");
  // Of no pillar clan, he is under a lesser ban.
  await expect(card.getByText("Fleeting: 1 of 3")).toBeVisible();

  // The Prince calls a blood hunt: the form says what Bloodhunted does.
  await card.getByRole("button", { name: "Add status" }).click();
  const form = l.getByRole("form", { name: "Add status" });
  await form.getByLabel("Status").selectOption("Bloodhunted");
  await expect(form.getByText(/Censure: Lose all abiding, innate and fleeting status for good, and gain Forsaken/)).toBeVisible();
  await expect(form.getByText(/^Lasts: Until you are destroyed, or the hunt is lifted/)).toBeVisible();
  await form.getByLabel("Or in your own words").fill("Prince Ottavio");
  await form.getByRole("button", { name: "Add status" }).click();

  // Forsaken comes with it; Loyal is gone, and the Primogen's Noble is lost while the hunt lasts.
  await expect(card.getByText("Gaspard Lenoir holds Bloodhunted: its titles, social age and merits give it no status while it does, and it holds no fleeting status.")).toBeVisible();
  await expect(card.getByRole("listitem", { name: "Bloodhunted" })).toContainText("from Prince Ottavio");
  await expect(card.getByRole("listitem", { name: "Forsaken" })).toContainText("from Prince Ottavio");
  await expect(card.getByRole("listitem", { name: "Loyal" })).toHaveCount(0);
  await expect(card.getByRole("listitem", { name: "Noble" })).toContainText("lost while Bloodhunted: from the title Primogen");
  await expect(card.getByText("Fleeting: 0 of 0 · Cap: Bloodhunted: none")).toBeVisible();
  await l.screenshot(shots("status-bloodhunted"));

  // Lifted at an Elysium's milestone: Noble is back, Forsaken stays, and Loyal stays lost.
  await card.getByRole("button", { name: "Remove Bloodhunted" }).click();
  await expect(card.getByRole("listitem", { name: "Bloodhunted" })).toHaveCount(0);
  await expect(card.getByRole("listitem", { name: "Noble" })).toContainText("from the title Primogen");
  await expect(card.getByRole("listitem", { name: "Noble" })).not.toContainText("lost");
  await expect(card.getByRole("listitem", { name: "Forsaken" })).toBeVisible();
  await expect(card.getByText("Fleeting: 0 of 3")).toBeVisible();

  // The status reference says what it does and where it comes from; no title gives it.
  // Its old places, under Rules and the troupe's Status tab, lead to the Rulebook's
  // Status with the troupe chosen (#787), and each sect opens to read.
  await l.goto(`/troupes/${troupeId}/rules/status`);
  await expect(l).toHaveURL(new RegExp(`/rules\\?troupe=${troupeId}&category=status$`));
  await l.getByRole("heading", { name: "Camarilla status", exact: true }).click();
  const hunted = l.getByRole("listitem", { name: "Bloodhunted", exact: true });
  await expect(hunted.getByText("Negative", { exact: true })).toBeVisible();
  await expect(hunted).toContainText("Censure: Lose all abiding, innate and fleeting status for good, and gain Forsaken.");
  await expect(hunted).toContainText("Comes from: A Prince's blood hunt, by spending Sovereign");
  await expect(hunted).not.toContainText("Given here by");
});

test("Enlightened: a Sabbat follower of an Accepted path holds it, and a Camarilla Golconda Seeker only once the troupe's house option is on (#340)", async ({ browser }) => {
  const custodian = await person(browser, "enlight-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "enlight-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of the Seekers ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const l = lead.page;
  const send = async (url: string, data: object, method: "POST" | "PUT" = "POST") => {
    const response = await l.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const npc = async (name: string, sect: string, ratings: [string, string, number][]) => {
    const { id } = await send(`/api/troupes/${troupeId}/npcs`, { name, wizard: false });
    await send(`/api/characters/${id}/npc/ratings`, { category: "sect", name: sect, rating: null, detail: "" }, "PUT");
    for (const [category, trait, rating] of ratings) await send(`/api/characters/${id}/npc/ratings`, { category, name: trait, rating, detail: "" }, "PUT");
    return id as string;
  };
  // Brother Anselm follows the Path of Caine, which the Sabbat Accepts (Vol. 2, p. 266).
  const anselm = await npc("Brother Anselm", "Sabbat", [["merits", "Path of Caine", 3]]);
  // Seraphine seeks Golconda in the Camarilla.
  const seraphine = await npc("Seraphine Vautrin", "Camarilla", [
    ["skills", "Lore", 4],
    ["paths", "Humanity", 5],
    ["merits", "Golconda Seeker", 5],
  ]);

  const card = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status", exact: true }) });
  await l.goto(`/characters/${anselm}/status`);
  await expect(card.getByRole("listitem", { name: "Enlightened" })).toContainText("from Path of Caine");
  await card.getByRole("button", { name: "Enlightened" }).click();
  await expect(card.getByText("Vol. 2, p. 267")).toBeVisible();
  await l.goto(`/characters/${seraphine}/status`);
  await expect(card.getByRole("listitem", { name: "Acknowledged" })).toBeVisible();
  await expect(card.getByRole("listitem", { name: "Enlightened" })).toHaveCount(0);

  // The lead switches on the optional rule, in the Features list of the troupe's settings.
  await switchFeature(l, troupeId, "Golconda and Enlightened", true);
  await l.screenshot(shots("golconda-setting"));

  await l.goto(`/characters/${seraphine}/status`);
  await expect(card.getByRole("listitem", { name: "Enlightened" })).toContainText("from Golconda Seeker");

  // The status reference lists the merits that give it here, Golconda Seeker among them.
  await l.goto(`/troupes/${troupeId}/status`);
  await l.getByRole("heading", { name: "General status", exact: true }).click();
  const rule = l.getByRole("listitem", { name: "Enlightened", exact: true });
  await expect(rule.getByText("Innate", { exact: true })).toBeVisible();
  await expect(rule).toContainText("Given here by the merits Golconda Seeker, Path of Caine, Path of Cathari");
  await expect(rule).toContainText("Path of Typhon-Set.");
  await expect(rule).toContainText("Vol. 2, p. 267");
});

test("a troupe names the Gangrel a pillar clan in Setting up, and the Camarilla's lesser status ban on its Gangrel goes (#553)", async ({ browser }) => {
  const custodian = await person(browser, "pillar-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "pillar-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Pillars ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const l = lead.page;
  const send = async (url: string, data: object, method: "POST" | "PUT" = "POST") => {
    const response = await l.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  // Gunnar, a Camarilla Gangrel NPC: of no pillar clan as Volume II has them, a lesser ban.
  const { id } = await send(`/api/troupes/${troupeId}/npcs`, { name: "Gunnar Wolfe", wizard: false });
  for (const [category, name] of [["sect", "Camarilla"], ["clan", "Gangrel"]])
    await send(`/api/characters/${id}/npc/ratings`, { category, name, rating: null, detail: "" }, "PUT");

  const card = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status", exact: true }) });
  const bans = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status bans" }) });
  const pillarBan = bans.getByRole("button", { name: /Lesser ban: Not Embraced into a pillar clan/ });
  await l.goto(`/characters/${id}/status`);
  await expect(pillarBan).toContainText("applies");
  await expect(card.getByText("Fleeting: 0 of 3")).toBeVisible();

  // The lead ticks the Gangrel among the Camarilla's pillar clans, in the troupe's settings.
  await settingsPart(l, troupeId, "status");
  const setting = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status bans on clans" }) });
  const pillars = setting.getByRole("region", { name: "Camarilla: Pillar clans" });
  await expect(pillars).toContainText("Not Embraced into a pillar clan: Banu Haqim, Malkavian, Nosferatu, Toreador, Tremere or Ventrue.");
  // Its tick boxes are folded until asked for (#908).
  await expect(pillars.getByLabel("Brujah", { exact: true })).toBeHidden();
  await pillars.getByText("Edit the clans").click();
  await expect(pillars.getByLabel("Brujah", { exact: true })).not.toBeChecked();
  await pillars.getByLabel("Gangrel", { exact: true }).click();
  await expect(pillars.getByLabel("Gangrel", { exact: true })).toBeChecked();
  await expect(pillars).toContainText("Not Embraced into a pillar clan: Banu Haqim, Gangrel, Malkavian, Nosferatu, Toreador, Tremere or Ventrue.");
  await expect(pillars).toContainText("The book's: Not Embraced into a pillar clan: Banu Haqim, Malkavian");
  await l.screenshot(shots("status-ban-clans-setting"));

  await l.goto(`/characters/${id}/status`);
  await expect(card.getByText("Fleeting: 0 of 5")).toBeVisible();
  await expect(pillarBan).toContainText("does not apply");

  // The core book's list, a preset, keeps the Gangrel out and the Brujah in.
  await settingsPart(l, troupeId, "status");
  await pillars.getByText("Edit the clans").click();
  await pillars.getByRole("button", { name: "As the core book (2013)" }).click();
  await expect(pillars.getByLabel("Brujah", { exact: true })).toBeChecked();
  await expect(pillars.getByLabel("Gangrel", { exact: true })).not.toBeChecked();
  await l.goto(`/characters/${id}/status`);
  await expect(pillarBan).toContainText("applies");
  await expect(card.getByText("Fleeting: 0 of 3")).toBeVisible();
});

test("with a boon ledger, the ban on no boons registered with the Harpy is judged from it (#692)", async ({ browser }) => {
  const custodian = await person(browser, "harpy-ban-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "harpy-ban-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Debts ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const l = lead.page;
  const send = async (url: string, data: object, method: "POST" | "PUT" = "POST") => {
    const response = await l.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  // Ilsa, a Camarilla Ventrue NPC: of a pillar clan, so only the boons ban can touch her.
  const { id } = await send(`/api/troupes/${troupeId}/npcs`, { name: "Ilsa Marten", wizard: false });
  for (const [category, name] of [["sect", "Camarilla"], ["clan", "Ventrue"]])
    await send(`/api/characters/${id}/npc/ratings`, { category, name, rating: null, detail: "" }, "PUT");
  await send(`/api/troupes/${troupeId}/boon-ledger`, { on: true }, "PUT");

  const card = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status", exact: true }) });
  const bans = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status bans" }) });
  const boonsBan = bans.getByRole("button", { name: /Lesser ban: No boons registered with the Harpy/ });
  // A ledger alone doesn't judge the ban: it may not hold every boon yet.
  await l.goto(`/characters/${id}/status`);
  await expect(boonsBan).toContainText("does not apply");
  await expect(card.getByText("Fleeting: 0 of 5")).toBeVisible();

  // The lead has the ledger judge it, in the Boons tab's settings (#784, #909).
  await l.goto(`/troupes/${troupeId}/boons#settings`);
  const judge = (await tabSettings(l, "Boons")).getByRole("switch", { name: /Judge “No boons registered” from the boon ledger/ });
  await judge.check();
  await expect(l.getByText("The boon ledger now judges the ban on no boons registered with the Harpy.")).toBeVisible();
  await expect(judge).toBeChecked();

  await l.goto(`/characters/${id}/status`);
  await expect(boonsBan).toContainText("applies");
  await expect(card.getByText("Fleeting: 0 of 3")).toBeVisible();
  await boonsBan.click();
  const panel = l.getByRole("dialog");
  await expect(panel.getByText("It applies: the boon ledger has no boon of Ilsa Marten's registered.")).toBeVisible();
  await l.screenshot(shots("status-ban-boon-ledger"));
  await l.keyboard.press("Escape");

  // Staff register one she's owed: the ban no longer holds.
  const boon = { debtor: { name: "Old Varga" }, creditor: { character_id: id }, kind: "minor", made_on: "2026-10-03", reason: "Information" };
  await send(`/api/troupes/${troupeId}/boons`, { boons: [boon], note: "" });
  await l.goto(`/characters/${id}/status`);
  await expect(boonsBan).toContainText("does not apply");
  await expect(card.getByText("Fleeting: 0 of 5")).toBeVisible();
});

test("Status & Titles: a Camarilla player sees the status held with its sources, takes Harpy from the titles sidebar and gains its status, switches to Keeper of Elysium, and opens a status ban, on desktop and phone (#321, #339)", async ({ browser }) => {
  const custodian = await person(browser, "stitles-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "stitles-lead");
  const player = await person(browser, "stitles-player");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Titles ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  await backstoryOptional(custodian.page, (await made.json()).id);
  const troupeId = (await made.json()).id;
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };

  // Lady Vasquez, a Camarilla Gangrel (not of a pillar clan: a lesser status ban), built
  // through the API and accepted home.
  const p = player.page;
  const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name: "Lady Vasquez" });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Gangrel", rating: null });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "sect", name: "Camarilla", rating: null });
  const build: Record<string, [string, number][]> = {
    attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
    focus_physicals: [["Strength", 1]],
    focus_mentals: [["Wits", 1]],
    focus_socials: [["Charisma", 1]],
    skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Animalism", 2], ["Fortitude", 1], ["Protean", 1]],
  };
  for (const [category, picks] of Object.entries(build))
    await send(p, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: picks.map(([name, rating]) => ({ name, rating })) });
  await send(p, "POST", `/api/characters/${id}/creation/complete`, {});
  const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupeId });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`, {});
  // The troupe's Prince, an NPC.
  const prince = await send(lead.page, "POST", `/api/troupes/${troupeId}/npcs`, { name: "Mirela Stoica", wizard: false });
  await send(lead.page, "PUT", `/api/characters/${prince.id}/npc/ratings`, { category: "sect", name: "Camarilla", rating: null, detail: "" });
  await send(lead.page, "PUT", `/api/troupes/${troupeId}/characters/${prince.id}/titles`, { titles: ["Prince"] });
  // Loyal, from the Prince.
  await send(p, "POST", `/api/characters/${id}/status`, { name: "Loyal", patron_id: prince.id, patron_text: "", place: "Elysium", story: "For holding the door" });

  // The status held is the main column, a line each with its type and where it comes
  // from; the titles are a sidebar beside it, listing the troupe's Camarilla titles,
  // each with the status it gives.
  await p.goto(`/characters/${id}`);
  await characterTab(p, "Status & Titles");
  const titles = p.getByRole("complementary", { name: "Titles" });
  const choices = titles.getByRole("region", { name: "Titles to choose" });
  const held = titles.getByRole("region", { name: "Titles held" });
  const status = p.locator("section").filter({ has: p.getByRole("heading", { name: "Status", exact: true }) });
  const list = status.getByRole("list", { name: "Status held" });
  const line = (name: string) => list.getByRole("listitem", { name, exact: true });
  await expect(line("Acknowledged").getByText("Accepted", { exact: true })).toBeVisible();
  await expect(line("Acknowledged")).toContainText("by the Camarilla");
  await expect(line("Loyal").getByText("Fleeting", { exact: true })).toBeVisible();
  await expect(line("Loyal")).toContainText("from Mirela Stoica (Prince at the time)");
  await expect(line("Loyal")).toContainText("For holding the door");
  await expect(choices.getByRole("listitem", { name: "Harpy", exact: true }).getByText("Gives Prominent · Noble · Guardian")).toBeVisible();
  // The Master Harpy is the Harpy by another name, and gives the same (#340).
  await expect(choices.getByRole("listitem", { name: "Master Harpy" }).getByText("Gives Prominent · Noble · Guardian")).toBeVisible();
  const statusBox = (await status.boundingBox())!;
  const titlesBox = (await titles.boundingBox())!;
  if (p.viewportSize()!.width >= 1024) expect(titlesBox.x).toBeGreaterThanOrEqual(statusBox.x + statusBox.width);
  else expect(titlesBox.y).toBeGreaterThanOrEqual(statusBox.y + statusBox.height);
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // The Prince is held, but several may hold a title (two domains, two Princes) until
  // the troupe holds it to one holder at a time (#551).
  const princeRow = choices.getByRole("listitem", { name: "Prince", exact: true });
  await expect(princeRow.getByText("Held by Mirela Stoica", { exact: true })).toBeVisible();
  await expect(princeRow.getByRole("button", { name: "Take Prince" })).toBeVisible();
  // Once the troupe does, it isn't for the taking.
  await send(lead.page, "PUT", `/api/troupes/${troupeId}/titles/Prince/one-holder`, { on: true });
  await p.reload();
  await expect(princeRow.getByText(/Held by Mirela Stoica: only one holds it at a time/)).toBeVisible();
  await expect(princeRow.getByRole("button", { name: "Take Prince" })).toHaveCount(0);

  // Harpy, the first title, is active at once, and gives its status.
  await choices.getByRole("button", { name: "Take Harpy" }).click();
  await expect(held.getByRole("listitem", { name: "Harpy", exact: true }).getByText("Active", { exact: true })).toBeVisible();
  for (const name of ["Prominent", "Noble", "Guardian"]) await expect(line(name)).toContainText("from the title Harpy");
  await expect(line("Noble").getByText("Abiding", { exact: true })).toBeVisible();
  await p.screenshot(shots("status-titles"));
  // The storytellers are told, with a link to the tab.
  const bell = (await (await lead.page.request.get("/api/notifications")).json()).items as { summary: string; link: string }[];
  expect(bell.find((i) => i.summary === "Lady Vasquez took the title Harpy (Camarilla): +Prominent, +Noble, +Guardian")?.link).toBe(`/characters/${id}/status`);

  // Keeper of Elysium, made active in place of Harpy: its status instead.
  await choices.getByRole("button", { name: "Take Keeper of Elysium" }).click();
  await choices.getByRole("group", { name: "Take Keeper of Elysium" }).getByRole("button", { name: "Make it active" }).click();
  await expect(held.getByRole("listitem", { name: "Keeper of Elysium" }).getByText("Active", { exact: true })).toBeVisible();
  await expect(held.getByRole("listitem", { name: "Harpy", exact: true }).getByText("Not active")).toBeVisible();
  for (const name of ["Enforcer", "Guardian"]) await expect(line(name)).toContainText("from the title Keeper of Elysium");
  await expect(list).not.toContainText("Harpy");

  // Given up, it leaves Harpy held but not active, and no status from either.
  await held.getByRole("button", { name: "Give up Keeper of Elysium" }).click();
  await held.getByRole("button", { name: "Yes, give it up" }).click();
  await expect(held.getByRole("listitem", { name: "Keeper of Elysium" })).toHaveCount(0);
  await expect(titles.getByText("No title is active, so none gives status.")).toBeVisible();
  await expect(list).not.toContainText("from the title");
  await held.getByRole("button", { name: "Make Harpy active" }).click();
  await expect(line("Noble")).toContainText("from the title Harpy");
  // Back on the tab holding a title, the titles to choose wait behind a button.
  await p.reload();
  const another = choices.getByRole("button", { name: /Choose another title/ });
  await expect(another).toHaveAttribute("aria-expanded", "false");
  await expect(choices.getByRole("listitem", { name: "Sheriff" })).toHaveCount(0);
  await expect(line("Loyal")).toBeVisible();
  await p.screenshot(shots("status-titles-held"));
  await another.click();
  await expect(choices.getByRole("listitem", { name: "Sheriff" })).toBeVisible();

  // The bans are below the status; one opens in a panel saying what it does and why.
  const bans = p.locator("section").filter({ has: p.getByRole("heading", { name: "Status bans" }) });
  await bans.getByRole("button", { name: /Lesser ban: Not Embraced into a pillar clan/ }).click();
  const panel = p.getByRole("dialog", { name: "Lesser status ban" });
  await expect(panel.getByText("A lesser ban cuts fleeting status to 3, a greater to 1 (MET: VTM p. 312).", { exact: false })).toBeVisible();
  await expect(panel.getByText("It applies: Lady Vasquez's sheet shows it.")).toBeVisible();
  await expect(panel.getByRole("button", { name: /Exempt/ })).toHaveCount(0);
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toBeHidden();

  // How status works in the home troupe is the Rulebook's, with the troupe chosen (#787).
  await p.getByRole("link", { name: "How status works here" }).click();
  await expect(p).toHaveURL(new RegExp(`/rules\\?troupe=${troupeId}&category=status$`));
  await expect(p.getByRole("button", { name: "Status", pressed: true })).toBeVisible();
  await expect(p.getByRole("heading", { name: "Camarilla status", exact: true })).toBeVisible();
  await p.goBack();

  // The lead, on a phone: the titles sidebar sits below the status and its bans, and
  // the panel fills the screen, where the lead makes Lady Vasquez exempt with a reason.
  const l = lead.page;
  await l.setViewportSize({ width: 390, height: 844 });
  await l.goto(`/characters/${id}/status`);
  const leadBans = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status bans" }) });
  const leadStatus = l.locator("section").filter({ has: l.getByRole("heading", { name: "Status", exact: true }) });
  const leadTitles = l.getByRole("complementary", { name: "Titles" });
  await expect(leadBans.getByRole("button", { name: /Lesser ban: Not Embraced into a pillar clan/ })).toBeVisible();
  await expect(leadTitles.getByRole("listitem", { name: "Harpy", exact: true })).toBeVisible();
  const leadStatusBox = (await leadStatus.boundingBox())!;
  const bansBox = (await leadBans.boundingBox())!;
  const leadTitlesBox = (await leadTitles.boundingBox())!;
  expect(bansBox.y).toBeGreaterThan(leadStatusBox.y + leadStatusBox.height - 1);
  expect(leadTitlesBox.y).toBeGreaterThan(bansBox.y + bansBox.height - 1);
  expect(await l.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await l.screenshot(shots("status-titles-lead-phone"));
  await leadBans.getByRole("button", { name: /Lesser ban: Not Embraced into a pillar clan/ }).click();
  const leadPanel = l.getByRole("dialog", { name: "Lesser status ban" });
  await expect(leadPanel).toBeVisible();
  const panelBox = (await leadPanel.boundingBox())!;
  expect(Math.round(panelBox.width)).toBe(390);
  expect(Math.round(panelBox.height)).toBe(844);
  await l.screenshot(shots("status-ban-panel-phone"));
  await leadPanel.getByRole("button", { name: "Exempt Lady Vasquez" }).click();
  await leadPanel.getByLabel("Why, for the character's log").fill("Petitioned the Prince");
  await leadPanel.getByRole("button", { name: "Exempt Lady Vasquez" }).click();
  await expect(leadPanel.getByText("Staff made Lady Vasquez exempt: Petitioned the Prince")).toBeVisible();
  await leadPanel.getByRole("button", { name: "Close" }).click();
  await expect(leadPanel).toBeHidden();
  await expect(leadBans.getByRole("button", { name: /Lesser ban: Not Embraced into a pillar clan/ })).toContainText("exempt");
});

test("titles say what they give, or why not, and the troupe's rules list every status by sect with where it comes from, on desktop and phone (#340)", async ({ browser }) => {
  const custodian = await person(browser, "tgives-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "tgives-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Many Names ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;
  const npc = async (name: string, sect: string) => {
    const response = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name, wizard: false } });
    expect(response.status(), await response.text()).toBe(201);
    const id = (await response.json()).id as string;
    const rated = await p.request.put(`/api/characters/${id}/npc/ratings`, { headers, data: { category: "sect", name: sect, rating: null } });
    expect(rated.status(), await rated.text()).toBe(200);
    return id;
  };
  const cosima = await npc("Cosima Thorne", "Camarilla");
  const ilse = await npc("Ilse Varnhagen", "Independent Alliance");
  const noScroll = async () => expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // A Camarilla NPC's titles to choose: each says what it gives, why it gives none
  // with its page, or its clan; another name says whose it is.
  await p.goto(`/characters/${cosima}/status`);
  const choices = p.getByRole("complementary", { name: "Titles" }).getByRole("region", { name: "Titles to choose" });
  const choice = (name: string) => choices.getByRole("listitem", { name, exact: true });
  await expect(choice("Harpy")).toContainText("Gives Prominent · Noble · Guardian · MET: VTM p. 379");
  await expect(choice("Master Harpy")).toContainText("Master Harpy — another name for Harpy");
  await expect(choice("Master Harpy")).toContainText("Gives Prominent · Noble · Guardian");
  await expect(choice("Josian Archon")).toContainText("The book describes the Josians but gives them no status of their own · MET: VTM p. 373");
  await expect(choice("Myrmidon")).toContainText("Sanctioned in place of an Archon's Noble");
  await choices.getByText(/Titles of any sect/).click();
  await expect(choice("Lord")).toContainText("A Tremere title: it gives no sect status");
  await noScroll();
  await p.screenshot(shots("titles-gives"));
  // Taken, the Master Harpy is held as the Harpy by another name.
  await choices.getByRole("button", { name: "Take Master Harpy" }).click();
  const held = p.getByRole("complementary", { name: "Titles" }).getByRole("region", { name: "Titles held" });
  await expect(held.getByRole("listitem", { name: "Master Harpy" })).toContainText("another name for Harpy");
  await expect(held.getByRole("listitem", { name: "Master Harpy" })).toContainText("Gives Prominent · Noble · Guardian");

  // The Independent Alliance's titles have no rules yet.
  await p.goto(`/characters/${ilse}/status`);
  await expect(choice("Actuary")).toContainText("No rules yet: no book describes it, so it gives no status");

  // The troupe's Titles page says the same, once its vacant titles are shown.
  await p.goto(`/troupes/${troupeId}/titles`);
  await p.getByRole("button", { name: /^Show vacant \(\d+\)$/ }).click();
  const title = (name: string) => p.getByRole("row", { name, exact: true });
  await expect(title("Abbot")).toContainText("An Abbot gains no abiding status for the office · MET: VTM p. 421");
  await expect(title("Paladin")).toContainText("another name for Templar");
  await expect(title("Trustee").getByText("No rules yet", { exact: true })).toBeVisible();
  await expect(title("Pontifex")).toContainText("A Tremere title: it gives no sect status");

  // The status reference, from there, in the Rulebook: every status by sect, its type,
  // what it does, and what gives it in this troupe. Each sect is folded away until opened.
  await p.getByRole("link", { name: "Rulebook's Status" }).click();
  await expect(p).toHaveURL(new RegExp(`/rules\\?troupe=${troupeId}&category=status$`));
  await expect(p.getByText(/^A reference, with nothing to set/)).toBeVisible();
  await expect(p.getByRole("listitem", { name: "Noble", exact: true })).toBeHidden();
  for (const sect of ["General", "Anarch", "Camarilla", "Independent Alliance", "Sabbat"])
    await p.getByRole("heading", { name: `${sect} status`, exact: true }).click();
  const rule = (name: string) => p.getByRole("listitem", { name, exact: true });
  await expect(rule("Noble").getByText("Abiding", { exact: true })).toBeVisible();
  await expect(rule("Noble")).toContainText("Held: ");
  await expect(rule("Noble")).toContainText(
    "Given here by the titles Archon, Seneschal, Primogen, Whip (while the Primogen is absent) and Harpy (or Master Harpy).",
  );
  await expect(rule("Confirmed")).toContainText("Given here by the social ages Ancilla and Elder.");
  await expect(rule("Loyal")).toContainText("the merit Prestigious Sire");
  await expect(rule("Warned").getByText("Negative", { exact: true })).toBeVisible();
  await expect(rule("Chairman").getByText("No rules yet", { exact: true })).toBeVisible();
  await expect(rule("Chairman")).toContainText("No rules yet: no book describes it, so the storytellers say what it does.");
  await noScroll();
  await p.screenshot(shots("status-rules"));
});

test("a troupe chooses whether its badges print titles and status: by default all of it, or negative status only", async ({ browser }) => {
  const custodian = await person(browser, "badgeset-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "badgeset-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Ribbons ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const l = lead.page;
  const send = async (url: string, data: object, method: "POST" | "PUT" = "POST") => {
    const response = await l.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };

  // Two Camarilla NPCs: Prince Ottavio, and Lisette, the Sheriff, Loyal and Warned.
  const npc = async (name: string, title: string) => {
    const { id } = await send(`/api/troupes/${troupeId}/npcs`, { name, wizard: false });
    await send(`/api/characters/${id}/npc/ratings`, { category: "sect", name: "Camarilla", rating: null, detail: "" }, "PUT");
    await send(`/api/troupes/${troupeId}/characters/${id}/titles`, { titles: [title] }, "PUT");
    return id as string;
  };
  const prince = await npc("Prince Ottavio", "Prince");
  const lisette = await npc("Lisette Marchand", "Sheriff");
  for (const name of ["Loyal", "Warned"]) await send(`/api/characters/${lisette}/status`, { name, patron_text: "Prince Ottavio" });

  // By default, a badge prints the titles held here and the status carried into a game, negative status marked out.
  await l.goto(`/print/troupes/${troupeId}/badges?characters=${prince},${lisette}`);
  let ottavio = l.getByRole("article", { name: "Badge for Prince Ottavio" });
  let warned = l.getByRole("article", { name: "Badge for Lisette Marchand" });
  await expect(ottavio.getByText("Prince", { exact: true })).toBeVisible();
  await expect(ottavio.getByText("Status: Authority, Commander, Sovereign")).toBeVisible();
  await expect(warned.getByText("Sheriff", { exact: true })).toBeVisible();
  await expect(warned.getByText(/^Status: .*Loyal, Warned$/)).toBeVisible();
  await expect(warned.getByLabel("Negative status: Warned")).toBeVisible();
  await l.screenshot(shots("badges-status"));

  // In At game's settings (#784), the lead turns titles off and prints negative status only.
  await l.goto(`/troupes/${troupeId}/at-game#settings`);
  const setting = (await tabSettings(l, "At game")).locator("section").filter({ has: l.getByRole("heading", { name: "Badges", exact: true }) });
  await expect(setting.getByLabel("Print titles")).toBeChecked();
  await expect(setting.getByLabel(/^All/)).toBeChecked();
  // Each saves as it is clicked, and shows once saved.
  await setting.getByLabel("Print titles").click();
  await expect(setting.getByLabel("Print titles")).not.toBeChecked();
  await setting.getByLabel(/^Negative only/).click();
  await expect(setting.getByLabel(/^Negative only/)).toBeChecked();
  await l.screenshot(shots("badge-setting"));

  // Now Lisette's badge shows her Warned and nothing else from either section; the Prince's, neither.
  await l.goto(`/print/troupes/${troupeId}/badges?characters=${prince},${lisette}`);
  ottavio = l.getByRole("article", { name: "Badge for Prince Ottavio" });
  warned = l.getByRole("article", { name: "Badge for Lisette Marchand" });
  await expect(warned.getByText("Status: Warned", { exact: true })).toBeVisible();
  await expect(warned.getByLabel("Negative status: Warned")).toBeVisible();
  await expect(warned.getByText("Sheriff", { exact: true })).toHaveCount(0);
  await expect(warned.getByText(/Loyal/)).toHaveCount(0);
  await expect(ottavio.getByText("Neonate", { exact: true })).toBeVisible();
  await expect(ottavio.getByText("Prince", { exact: true })).toHaveCount(0);
  await expect(ottavio.getByText(/^Status:/)).toHaveCount(0);
});

test("at a game, a Seneschal elder chooses one source of status, spends Authority and Loyal with Undo, and adds Courageous from the Prince", async ({ browser }) => {
  const custodian = await person(browser, "gstatus-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "gstatus-lead");
  const player = await person(browser, "gstatus-player");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Choices ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  await backstoryOptional(custodian.page, (await made.json()).id);
  const troupeId = (await made.json()).id;
  const send = async (page: Page, method: "POST" | "PUT" | "GET", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };

  // Isadora, a Camarilla Brujah, built through the API and accepted home.
  const p = player.page;
  const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name: "Isadora" });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "sect", name: "Camarilla", rating: null });
  const build: Record<string, [string, number][]> = {
    attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
    focus_physicals: [["Strength", 1]],
    focus_mentals: [["Wits", 1]],
    focus_socials: [["Charisma", 1]],
    skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
    backgrounds: [["Generation", 3], ["Fame", 2], ["Herd", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  };
  for (const [category, picks] of Object.entries(build))
    await send(p, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: picks.map(([name, rating]) => ({ name, rating })) });
  await send(p, "POST", `/api/characters/${id}/creation/complete`, {});
  const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupeId });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`, {});

  // The court: an NPC Prince, and Isadora, an elder, is Seneschal and Primogen; the
  // Seneschal, the higher, is her active title. She holds Loyal.
  const prince = await send(lead.page, "POST", `/api/troupes/${troupeId}/npcs`, { name: "Prince Varga", wizard: false });
  await send(lead.page, "PUT", `/api/characters/${prince.id}/npc/ratings`, { category: "sect", name: "Camarilla", rating: null, detail: "" });
  await send(lead.page, "PUT", `/api/troupes/${troupeId}/characters/${prince.id}/titles`, { titles: ["Prince"] });
  await send(lead.page, "PUT", `/api/troupes/${troupeId}/characters/${id}/titles`, { titles: ["Seneschal", "Primogen"] });
  await send(p, "POST", `/api/characters/${id}/status`, { name: "Loyal", patron_text: "The Keeper of Elysium" });

  // The Status tab: one source of abiding status to choose for the game.
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Status" }).click();
  await expect(p.getByText("Acknowledged by the Camarilla")).toBeVisible();
  await expect(p.getByText("Choose your one source of abiding status for this game")).toBeVisible();
  await expect(p.getByRole("heading", { name: "Abiding status" })).toHaveCount(0);
  await p.screenshot(shots("play-status-choose"));
  await p.getByRole("button", { name: "Choose Seneschal" }).click();
  const abiding = p.locator("section").filter({ has: p.getByRole("heading", { name: "Abiding status" }) });
  await expect(abiding.getByText("Noble", { exact: true })).toBeVisible();
  await expect(abiding.getByText("Authority", { exact: true })).toHaveCount(0);
  await expect(p.getByText("Your choices are locked for this game; staff can change them.")).toBeVisible();
  await expect(p.getByRole("button", { name: "Choose Primogen" })).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);

  // The Prince is away tonight: the Seneschal holds Authority.
  await p.getByRole("button", { name: "The Prince is absent" }).click();
  await expect(p.getByText("The Prince is absent: Authority")).toBeVisible();
  await expect(abiding.getByText("Authority", { exact: true })).toBeVisible();

  // Spending Authority greys it out for the game; Undo gives it back.
  await abiding.getByRole("button", { name: "Spend Authority" }).click();
  await p.getByRole("dialog", { name: "Note for this spend" }).getByRole("button", { name: "Skip the note" }).click();
  await expect(abiding.getByRole("button", { name: "Undo spending Authority" })).toBeVisible();
  await expect(abiding.getByText("Spent", { exact: true })).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
  await abiding.getByRole("button", { name: "Undo spending Authority" }).click();
  await expect(abiding.getByRole("button", { name: "Spend Authority" })).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");

  // Spending Loyal takes it off the sheet for good; Undo puts it back.
  const fleeting = p.locator("section").filter({ has: p.getByRole("heading", { name: "Fleeting status" }) });
  await fleeting.getByRole("button", { name: "Spend Loyal" }).click();
  const note = p.getByRole("dialog", { name: "Note for this spend" });
  await note.getByLabel("What was Loyal for? (optional)").fill("a car from the motor pool");
  await note.getByRole("button", { name: "Save" }).click();
  await expect(fleeting.getByText("Spent for good")).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
  expect((await send(p, "GET", `/api/characters/${id}/status`)).held).toEqual([]);
  await p.screenshot(shots("play-status-spent"));
  await fleeting.getByRole("button", { name: "Undo spending Loyal" }).click();
  await expect(fleeting.getByRole("button", { name: "Spend Loyal" })).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
  expect((await send(p, "GET", `/api/characters/${id}/status`)).held.map((h: { name: string }) => h.name)).toEqual(["Loyal"]);

  // Courageous, from the Prince, added at the game.
  await p.getByRole("button", { name: "Add status" }).click();
  const form = p.getByRole("form", { name: "Add status" });
  await form.getByLabel("Status").selectOption("Courageous");
  await form.getByRole("combobox", { name: "A character" }).fill("varga");
  await p.getByRole("listbox", { name: "Patrons" }).getByRole("option", { name: /Prince Varga/ }).click();
  await form.getByRole("button", { name: "Add status" }).click();
  await expect(fleeting.getByText("Courageous", { exact: true })).toBeVisible();
  await p.screenshot(shots("play-status-added"));

  // The Status tab and the log show it, given at this game.
  await p.goto(`/characters/${id}/status`);
  const card = p.locator("section").filter({ has: p.getByRole("heading", { name: "Status", exact: true }) });
  await expect(card.getByText("from Prince Varga (Prince at the time)")).toBeVisible();
  await characterTab(p, "Log");
  await expect(p.getByText("gstatus-player gave Isadora the fleeting status Courageous, from Prince Varga (Prince at the time) at game 1.")).toBeVisible();
  await expect(p.getByText("gstatus-player spent Isadora's Loyal (from The Keeper of Elysium) (a car from the motor pool).")).toBeVisible();
  await expect(p.getByText("gstatus-player undid spending Isadora's Loyal (from The Keeper of Elysium): it is back.")).toBeVisible();

  // The lead, from the game's Play View, can change the locked choice.
  const l = lead.page;
  await l.goto(`/play/characters/${id}?tab=status`);
  await l.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(l.getByRole("button", { name: "Choose Primogen" })).toHaveCount(0);
  await l.getByRole("button", { name: "Choose Elder" }).click();
  await expect(l.getByText("Abiding status from Elder, chosen for this game.")).toBeVisible();
});

test("where the troupe chooses the night's status at check-in, an elder Seneschal picks Elder at the door and the Play View keeps it fixed (#441)", async ({ browser }) => {
  const custodian = await person(browser, "nightsrc-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "nightsrc-lead");
  const player = await person(browser, "nightsrc-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT" | "GET", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const { id: troupeId } = await send(custodian.page, "POST", "/api/troupes", { name: `Court at the Door ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupeId);

  // Wenna, a Camarilla elder at home in the troupe, is its Seneschal: two sources of abiding status.
  const p = player.page;
  const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name: "Wenna" });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "sect", name: "Camarilla", rating: null });
  const build: Record<string, [string, number][]> = {
    attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
    focus_physicals: [["Strength", 1]],
    focus_mentals: [["Wits", 1]],
    focus_socials: [["Charisma", 1]],
    skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
    backgrounds: [["Generation", 3], ["Fame", 2], ["Herd", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  };
  for (const [category, picks] of Object.entries(build))
    await send(p, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: picks.map(([name, rating]) => ({ name, rating })) });
  await send(p, "POST", `/api/characters/${id}/creation/complete`, {});
  const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupeId });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`, {});
  await send(lead.page, "PUT", `/api/troupes/${troupeId}/characters/${id}/titles`, { titles: ["Seneschal"] });

  // The lead switches the house rule on in At game's settings (#784), and the players' House rules tab says so.
  const l = lead.page;
  await l.goto(`/troupes/${troupeId}/at-game#settings`);
  const card = (await tabSettings(l, "At game")).locator("section").filter({ has: l.getByRole("heading", { name: "The night's status" }) });
  await card.getByLabel("Choose the night's status at check-in").click();
  await expect(card.getByLabel("Choose the night's status at check-in")).toBeChecked();
  await p.goto(`/troupes/${troupeId}/house-rules`);
  await expect(p.getByText("The night's status")).toBeVisible();

  // A game under way, its check-in open.
  const start = new Date(Date.now() - 60 * 60_000);
  const game = await send(l, "POST", `/api/troupes/${troupeId}/games`, { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 5 * 60 * 60_000).toISOString() });
  const { checkin } = await send(l, "PUT", `/api/troupes/${troupeId}/games/${game.id}/checkin`);

  // At the door: Wenna must say which status she carries tonight.
  await p.goto(`/check-in/${checkin.code}`);
  await expect(p.getByRole("heading", { name: "Check in" })).toBeVisible();
  const which = p.getByRole("radiogroup", { name: "Which status do you carry tonight?" });
  await expect(which.getByRole("radio")).toHaveCount(2);
  await expect(p.getByRole("button", { name: "Check in Wenna" })).toBeDisabled();
  await which.getByRole("radio", { name: /^Elder/ }).check();
  await p.screenshot(shots("check-in-status"));
  await p.getByRole("button", { name: "Check in Wenna" }).click();
  await expect(p.getByRole("heading", { name: "Wenna" })).toBeVisible();

  // The Play View has it fixed: no choosing, no changing.
  await p.getByRole("tab", { name: "Status" }).click();
  await expect(p.getByText("Abiding status from Elder, chosen at check-in and fixed for this game.")).toBeVisible();
  const abiding = p.locator("section").filter({ has: p.getByRole("heading", { name: "Abiding status" }) });
  await expect(abiding.getByText("Confirmed", { exact: true })).toBeVisible();
  await expect(p.getByRole("button", { name: "Choose Seneschal" })).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  await p.screenshot(shots("play-status-fixed"));

  // Staff see it on Game night, and change it on the Play View with a reason for the game's log.
  await l.goto(`/troupes/${troupeId}/games/${game.id}`);
  const wenna = l.getByRole("table", { name: "Checked in" }).locator("tbody tr").filter({ hasText: "Wenna" });
  await expect(wenna.getByText("Status from Elder").filter({ visible: true })).toBeVisible();
  await wenna.getByRole("button", { name: "Actions for Wenna" }).click();
  await l.getByRole("menuitem", { name: "Edit status" }).click();
  await expect(l).toHaveURL(new RegExp(`/play/characters/${id}\\?tab=status$`));
  await l.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(l.getByRole("button", { name: "Choose Seneschal" })).toBeDisabled();
  await l.getByLabel("Why change it? (for the game's log)").fill("She named the wrong one at the door");
  await l.getByRole("button", { name: "Choose Seneschal" }).click();
  await expect(l.getByText("Abiding status from Seneschal, chosen at check-in and fixed for this game.")).toBeVisible();
  await p.goto(`/play/characters/${id}?tab=status`);
  await expect(p.getByText("Abiding status from Seneschal, chosen at check-in and fixed for this game.")).toBeVisible();
});

test("at a game, a Camarilla character with Leadership 2 learns about two of a rival's status, and a Sabbat character sees none", async ({ browser }) => {
  const custodian = await person(browser, "rival-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "rival-lead");
  const player = await person(browser, "rival-player");
  const rival = await person(browser, "rival-elena");
  const sabbat = await person(browser, "rival-sabbat");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Rivals ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  await backstoryOptional(custodian.page, (await made.json()).id);
  const troupeId = (await made.json()).id;
  const send = async (page: Page, method: "POST" | "PUT" | "GET", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  // A Brujah of `sect`, built through the API and accepted home.
  const build = async (page: Page, name: string, sect: string, leadership: number): Promise<string> => {
    const { id } = await send(page, "POST", "/api/characters", { splat: "vampire", name });
    await send(page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
    await send(page, "PUT", `/api/characters/${id}/traits`, { category: "sect", name: sect, rating: null });
    const picks: Record<string, [string, number][]> = {
      attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
      focus_physicals: [["Strength", 1]],
      focus_mentals: [["Wits", 1]],
      focus_socials: [["Charisma", 1]],
      skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 3 - leadership], ["Firearms", 2], ["Investigation", 1], ["Leadership", leadership], ["Medicine", 1], ["Melee", 1]],
      backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
      disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
    };
    for (const [category, chosen] of Object.entries(picks))
      await send(page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: chosen.map(([name, rating]) => ({ name, rating })) });
    await send(page, "POST", `/api/characters/${id}/creation/complete`, {});
    const asked = await send(page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupeId });
    await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`, {});
    return id;
  };

  // Marguerite has Leadership 2. Her rival Elena Moretti holds three fleeting status
  // and a Warned, and has spent Honorable tonight. Brother Ash is of the Sabbat.
  const marguerite = await build(player.page, "Marguerite", "Camarilla", 2);
  const elena = await build(rival.page, "Elena Moretti", "Camarilla", 1);
  const ash = await build(sabbat.page, "Brother Ash", "Sabbat", 1);
  for (const [name, patron, story] of [
    ["Loyal", "Prince Varga", "For holding the door"],
    ["Courageous", "Keeper Ines", "For facing the Sheriff"],
    ["Honorable", "Seneschal Roth", "For keeping her word"],
    ["Warned", "Sheriff Hale", "For the brawl at the docks"],
  ])
    await send(rival.page, "POST", `/api/characters/${elena}/status`, { name, patron_text: patron, place: "Elysium", story });
  const honorable = (await send(rival.page, "GET", `/api/characters/${elena}/status`)).held.find((h: { name: string }) => h.name === "Honorable").id;
  const spend = { id: crypto.randomUUID(), happened_at: new Date().toISOString(), kind: "change", tracker: `held:${honorable}`, amount: -1 };
  await send(rival.page, "POST", `/api/characters/${elena}/play/taps`, { taps: [spend] });

  // Leadership's two uses are under Uses this game.
  const p = player.page;
  await p.goto(`/play/characters/${marguerite}?tab=tracker`);
  const uses = p.locator("section").filter({ has: p.getByRole("heading", { name: "Uses this game" }) });
  await expect(uses.getByText("Leadership", { exact: true })).toBeVisible();
  await expect(uses.getByText("Skills · 2 of 2 left")).toBeVisible();

  // On the Status tab, Marguerite finds Elena and knows her status, but not where it came from.
  await p.getByRole("tab", { name: "Status" }).click();
  const others = p.locator("section").filter({ has: p.getByRole("heading", { name: "Others at this game" }) });
  await others.getByLabel("Find a character").fill("moretti");
  await others.getByRole("button", { name: /Elena Moretti/ }).click();
  await expect(others.getByText("Acknowledged by the Camarilla")).toBeVisible();
  for (const name of ["Warned", "Loyal", "Courageous", "Honorable"]) await expect(others.getByText(name, { exact: true })).toBeVisible();
  await expect(others.getByText("Spent", { exact: true })).toBeVisible();
  // Negative status is public, its patron and all.
  await expect(others.getByText("From Sheriff Hale, at Elysium")).toBeVisible();
  await expect(others.getByText("Prince Varga")).toHaveCount(0);
  await expect(others.getByText("Leadership: 2 of 2 left this game", { exact: false })).toBeVisible();

  // Learning about Loyal and Courageous uses both of her Leadership.
  await others.getByRole("button", { name: "Learn about Loyal" }).click();
  await expect(others.getByText("From Prince Varga, at Elysium")).toBeVisible();
  await expect(others.getByText("For holding the door")).toBeVisible();
  await expect(others.getByText("Leadership: 1 of 2 left this game", { exact: false })).toBeVisible();
  await others.getByRole("button", { name: "Learn about Courageous" }).click();
  await expect(others.getByText("For facing the Sheriff")).toBeVisible();
  await expect(others.getByText("Leadership: 0 of 2 left this game", { exact: false })).toBeVisible();
  await p.screenshot(shots("play-others-learned"));

  // A third is refused: the button is off, and the API says no.
  await expect(others.getByRole("button", { name: "Learn about Honorable" })).toBeDisabled();
  const looked = await send(p, "GET", `/api/characters/${marguerite}/play/others/${elena}`);
  const key = looked.status.find((s: { name: string }) => s.name === "Honorable").key;
  const refused = await p.request.post(`/api/characters/${marguerite}/play/others/${elena}/learn`, { headers, data: { id: crypto.randomUUID(), key } });
  expect(refused.status()).toBe(409);
  await expect(others.getByText("For keeping her word")).toHaveCount(0);

  // Undo gives a use back, and what it learned is forgotten.
  await others.getByRole("button", { name: "Undo learning about Loyal" }).click();
  await expect(others.getByText("For holding the door")).toHaveCount(0);
  await expect(others.getByText("Leadership: 1 of 2 left this game", { exact: false })).toBeVisible();
  await expect(p.getByRole("status")).toHaveText("Saved");
  await expect(others.getByRole("button", { name: "Learn about Loyal" })).toBeEnabled();
  await p.getByRole("tab", { name: "Tracker" }).click();
  await expect(uses.getByText("Skills · 1 of 2 left")).toBeVisible();
  // The log replays without the undone tap.
  await expect(p.getByText("Learned about Elena Moretti's Courageous: Leadership 2 → 1")).toBeVisible();
  await expect(p.getByText("Undid: Learned about Elena Moretti's Loyal: Leadership 2 → 1")).toBeVisible();

  // Brother Ash, of the Sabbat, sees Elena's name and sect, and none of her status.
  const s = sabbat.page;
  await s.goto(`/play/characters/${ash}?tab=status`);
  const theirs = s.locator("section").filter({ has: s.getByRole("heading", { name: "Others at this game" }) });
  await theirs.getByRole("button", { name: /Elena Moretti/ }).click();
  await expect(theirs.getByText("Only the Camarilla’s own know their status.")).toBeVisible();
  for (const name of ["Warned", "Loyal", "Courageous", "Sheriff Hale"]) await expect(theirs.getByText(name)).toHaveCount(0);
  await s.screenshot(shots("play-others-sabbat"));
});

test("titles by sect: a Camarilla troupe gives Camarilla titles only to its own, and a house title gives status", async ({ browser }) => {
  const custodian = await person(browser, "sects-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "sects-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Elysium ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;
  const limited = await p.request.patch(`/api/troupes/${troupeId}`, { headers, data: { allowed_sects: ["Camarilla"] } });
  expect(limited.status(), await limited.text()).toBe(200);
  const npc = async (name: string, sect: string) => {
    const response = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name, wizard: false } });
    expect(response.status(), await response.text()).toBe(201);
    const id = (await response.json()).id;
    const rated = await p.request.put(`/api/characters/${id}/npc/ratings`, { headers, data: { category: "sect", name: sect, rating: null } });
    expect(rated.status(), await rated.text()).toBe(200);
    return id as string;
  };
  await npc("Elena Varga", "Camarilla");
  const tomas = await npc("Tomas Reyes", "Anarch");

  // The Titles tab: no one holds a title yet, and the vacant ones are folded away. Shown,
  // they are the Camarilla's titles and those of any sect, with the status each gives.
  await p.goto(`/troupes/${troupeId}/titles`);
  await expect(p.getByText("No one holds a title yet.")).toBeVisible();
  await expect(p.getByRole("heading", { name: "Camarilla titles" })).toHaveCount(0);
  await p.getByRole("button", { name: /^Show vacant \(\d+\)$/ }).click();
  await expect(p.getByRole("heading", { name: "Camarilla titles" })).toBeVisible();
  await expect(p.getByRole("heading", { name: "Titles of any sect" })).toBeVisible();
  await expect(p.getByRole("heading", { name: "Sabbat titles" })).toHaveCount(0);
  await expect(p.getByRole("row", { name: "Prince", exact: true }).getByText("Gives Authority · Commander · Sovereign").filter({ visible: true })).toBeVisible();
  // Several characters may hold any title until the troupe switches One holder at a time
  // on for it, a book title or its own (#551).
  const oneHolder = p.getByRole("row", { name: "Prince", exact: true }).getByRole("switch", { name: /^One holder at a time/ });
  await expect(oneHolder).not.toBeChecked();
  await oneHolder.click();
  await expect(oneHolder).toBeChecked();

  // A house title of the Camarilla, giving Guardian.
  const adding = p.locator("section").filter({ has: p.getByRole("heading", { name: "Add a title" }) });
  await adding.getByLabel("Name").fill("Master of Elysium");
  await adding.getByLabel("Sect").selectOption("Camarilla");
  await adding.getByLabel("Guardian").check();
  await adding.getByRole("button", { name: "Add", exact: true }).click();
  const master = p.getByRole("row", { name: "Master of Elysium" });
  await expect(master.getByText("Gives Guardian").filter({ visible: true })).toBeVisible();
  await expect(master.getByText("House rule").filter({ visible: true })).toBeVisible();
  await expect(master.getByRole("switch", { name: /^One holder at a time/ })).not.toBeChecked();
  // No one holds it yet, so it is among the vacant Camarilla titles.
  await expect(p.getByRole("table", { name: "Camarilla titles" }).getByRole("row", { name: "Master of Elysium" })).toBeVisible();

  // The picker offers each character the titles of its sect and of any sect.
  await troupeTab(p, "Roster");
  await p.getByRole("navigation", { name: "Show" }).getByRole("link", { name: "NPCs" }).click();
  const titlesFor = async (name: string) => {
    await p.getByRole("button", { name: `Actions for ${name}` }).click();
    await p.getByRole("menuitem", { name: "Titles…" }).click();
  };
  await titlesFor("Elena Varga");
  const dialog = p.getByRole("dialog");
  await expect(dialog.getByText("Elena Varga is Camarilla: Camarilla titles and those of any sect.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Prince", exact: true })).toBeVisible();
  await p.screenshot(shots("give-title-by-sect"));
  await dialog.getByRole("button", { name: "Master of Elysium", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Take the title Master of Elysium from Elena Varga" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await titlesFor("Tomas Reyes");
  await expect(dialog.getByText("Tomas Reyes is Anarch: Anarch titles and those of any sect.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Prince", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();
  // And the API refuses Prince to an Anarch.
  const refused = await p.request.put(`/api/troupes/${troupeId}/characters/${tomas}/titles`, { headers, data: { titles: ["Prince"] } });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).detail).toBe("Prince is a Camarilla title, and Tomas Reyes is Anarch.");

  // Held titles come first, and only those: the vacant ones stay folded away below.
  await p.goto(`/troupes/${troupeId}/titles`);
  const held = p.getByRole("table", { name: "Held titles" });
  await expect(held.locator("tbody").getByRole("row")).toHaveCount(1);
  await expect(held.getByRole("row", { name: "Master of Elysium" })).toContainText("Camarilla");
  await expect(p.getByRole("row", { name: "Prince", exact: true })).toHaveCount(0);
  const showVacant = p.getByRole("button", { name: /^Show vacant \(\d+\)$/ });
  expect((await held.boundingBox())!.y).toBeLessThan((await showVacant.boundingBox())!.y);
  // Who holds what; and changing what the house title gives changes it for its holders.
  await expect(master.getByRole("link", { name: "Elena Varga" })).toBeVisible();
  await master.getByRole("button", { name: "Actions for Master of Elysium" }).click();
  await p.getByRole("menuitem", { name: "Edit…" }).click();
  await dialog.getByLabel("Prominent").check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(master.getByText("Gives Guardian · Prominent").filter({ visible: true })).toBeVisible();
  await p.screenshot(shots("titles-by-sect"));

  // Its ⋯ moves it to another holder of the sect, in a dialog: an Anarch isn't offered.
  await master.getByRole("button", { name: "Actions for Master of Elysium" }).click();
  await p.getByRole("menuitem", { name: "Move to another holder…" }).click();
  const moving = p.getByRole("dialog", { name: "Move Master of Elysium to another holder" });
  await expect(moving.getByText("From Elena Varga.")).toBeVisible();
  await expect(moving.getByRole("option", { name: "Tomas Reyes" })).toHaveCount(0);
  await expect(moving.getByText("No other Camarilla character here can hold it.")).toBeVisible();
  await moving.getByRole("button", { name: "Close" }).click();

  // Taken from Elena, it is vacant again, and given back to her from the vacant list.
  await master.getByRole("button", { name: "Actions for Master of Elysium" }).click();
  await p.getByRole("menuitem", { name: "Take from Elena Varga" }).click();
  await expect(p.getByText("Master of Elysium taken from Elena Varga.")).toBeVisible();
  await expect(p.getByText("No one holds a title yet.")).toBeVisible();
  await p.getByRole("button", { name: /^Show vacant \(\d+\)$/ }).click();
  const vacant = p.getByRole("table", { name: "Camarilla titles" }).getByRole("row", { name: "Master of Elysium" });
  await vacant.getByRole("button", { name: "Actions for Master of Elysium" }).click();
  await p.getByRole("menuitem", { name: "Give…" }).click();
  const giving = p.getByRole("dialog", { name: "Give Master of Elysium" });
  await giving.getByLabel("To").selectOption({ label: "Elena Varga" });
  await giving.getByRole("button", { name: "Give", exact: true }).click();
  await expect(giving).toBeHidden();
  await expect(held.getByRole("row", { name: "Master of Elysium" }).getByRole("link", { name: "Elena Varga" })).toBeVisible();
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wide).toBeLessThanOrEqual(0);
});

test("on a phone the Titles tab folds into blocks, nothing sideways with 20 long names; from lg up its titles are tables (#914)", async ({ browser }) => {
  const custodian = await person(browser, "tfold914-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "tfold914-lead");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Court of Long Titles ${run}`, lead_handle: lead.handle });
  const l = lead.page;
  // Twenty long names, one a single word longer than a phone is wide.
  const names = Array.from({ length: 20 }, (_, i) =>
    i === 0 ? "Wolfeschlegelsteinhausenbergerdorffvoralternwarengewissenhaft" : `Bartholomew Featherstonehaugh-Cholmondeley of Wolverhampton ${i + 1}`,
  );
  // Twenty titles of the troupe's own, each held by an NPC: the first title is the long word.
  const titles = names.map((name, i) => (i === 0 ? name : `Hereditary Keeper of the Featherstonehaugh-Cholmondeley Archives ${i + 1}`));
  for (const [i, title] of titles.entries()) {
    await send(l, "POST", `/api/troupes/${troupe.id}/titles`, { name: title, sect: null, status: [], unique: false });
    const npc = await send(l, "POST", `/api/troupes/${troupe.id}/npcs`, { name: names[i]!, wizard: false });
    await send(l, "PUT", `/api/troupes/${troupe.id}/characters/${npc.id}/titles`, { titles: [title] });
  }
  const phone = test.info().project.name === "phone";
  // The narrowest phone the review measured.
  if (phone) await l.setViewportSize({ width: 375, height: 800 });
  // Against the viewport, not innerWidth: a phone widens its layout to fit what is too wide.
  const sideways = async () => (await l.evaluate(() => document.documentElement.scrollWidth)) - l.viewportSize()!.width;

  await l.goto(`/troupes/${troupe.id}/titles`);
  const held = l.getByRole("table", { name: "Held titles" });
  await expect(held.locator("tbody tr")).toHaveCount(20);
  const first = held.getByRole("row", { name: titles[0], exact: true });
  await expect(first.getByText(titles[0]!, { exact: true })).toBeVisible();
  await expect(first.getByRole("link", { name: names[0] })).toBeVisible();
  expect(await sideways()).toBe(0);
  // From lg up a table, its headings showing; on a phone what the columns show folds under the title, each with what it is.
  if (phone) {
    await expect(first.getByText("Sect:", { exact: true })).toBeVisible();
    await expect(first.getByRole("switch", { name: "One holder at a time", exact: true })).toBeVisible();
  } else {
    await expect(held.getByRole("columnheader", { name: "Holder", exact: true })).toBeVisible();
    await expect(first.getByRole("switch", { name: `One holder at a time: ${titles[0]}` })).toBeVisible();
  }
  await l.screenshot(shots("titles-long-names"));
  // The vacant ones, without a holder, fold the same way.
  await l.getByRole("button", { name: /^Show vacant \(\d+\)$/ }).click();
  await expect(l.getByRole("table", { name: "Camarilla titles" })).toBeVisible();
  expect(await sideways()).toBe(0);
});

test("the court over time: staff give a Prince and take it away, and see one finished bar with its dates, and let players see it (#712)", async ({ browser }) => {
  const custodian = await person(browser, "court-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "court-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Ages ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;
  const npc = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Aurelio Vance", wizard: false } });
  expect(npc.status(), await npc.text()).toBe(201);
  const aurelio = (await npc.json()).id;
  // Prince is a Camarilla title, so the NPC needs that sect to hold it.
  const sect = await p.request.put(`/api/characters/${aurelio}/npc/ratings`, { headers, data: { category: "sect", name: "Camarilla", rating: null } });
  expect(sect.status(), await sect.text()).toBe(200);
  const titles = async (names: string[]) => {
    const response = await p.request.put(`/api/troupes/${troupeId}/characters/${aurelio}/titles`, { headers, data: { titles: names } });
    expect(response.status(), await response.text()).toBe(200);
  };
  await titles(["Prince"]);
  await titles([]);

  // Court › Court over time: the Prince's row, with one bar, ended.
  await p.goto(`/troupes/${troupeId}/titles`);
  await troupeTab(p, "Court over time");
  const chart = p.getByRole("figure", { name: "Who held each title" });
  await expect(chart).toBeVisible();
  const bar = chart.getByRole("img", { name: /^Prince: Aurelio Vance: from / });
  await expect(bar).toHaveCount(1);
  await expect(bar).not.toHaveAccessibleName(/holds it still/);
  await expect(bar).toHaveAccessibleName(/ended taken by staff/);
  await p.screenshot(shots("court-over-time"));
  // The same as a table.
  await chart.getByRole("button", { name: "Show as table" }).click();
  const row = chart.getByRole("row", { name: /Prince Aurelio Vance/ });
  await expect(row).toContainText("taken by staff");
  await expect(row).not.toContainText("holds it still");

  // Staff give it its in-game dates, and the chart can show the court in the chronicle's time.
  await p.locator("summary", { hasText: "In-game dates" }).click();
  await p.getByLabel("Prince: Aurelio Vance: began in game").fill("1791-03-01");
  await p.getByLabel("Prince: Aurelio Vance: ended in game").fill("1888-10-31");
  await p.getByRole("button", { name: "Save" }).click();
  // Saved, the dates are the holding's own, so there is nothing left to save.
  await expect(p.getByRole("button", { name: "Save" })).toBeDisabled();
  await chart.getByRole("button", { name: "Show as chart" }).click();
  await chart.getByRole("checkbox", { name: "In-game dates" }).check();
  await expect(chart.getByRole("img", { name: /^Prince: Aurelio Vance: from 1 Mar 1791, to 31 Oct 1888/ })).toBeVisible();

  // Staff see it all; the troupe can let its players see the titles too.
  const shown = await p.request.get(`/api/troupes/${troupeId}/court-history`);
  expect((await shown.json()).full).toBe(true);
  await switchFeature(p, troupeId, "The court over time, for players", true);
  const saved = await p.request.get(`/api/troupes/${troupeId}/court-history`);
  expect((await saved.json()).players_see).toBe(true);
});

test("the chronicle: staff see an Embrace and a diablerie on the troupe's timeline at their in-game dates, and the players see only what is public (#711)", async ({ browser }) => {
  test.slow();
  const custodian = await person(browser, "chron-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "chron-lead");
  const player = await person(browser, "chron-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT" | "PATCH", url: string, data: object) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const { id: troupeId } = await send(custodian.page, "POST", "/api/troupes", { name: `Annals of the Night ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupeId);
  await send(lead.page, "PATCH", `/api/troupes/${troupeId}`, { allowed_splats: ["vampire", "ghoul"] });
  const p = player.page;
  const accept = async (id: string) => {
    const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupeId });
    await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`, {});
  };

  // A Brujah neonate, accepted, who later commits diablerie.
  const teodor = await builtVampire(p, "Teodor Ash", "Brujah", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  });
  await accept(teodor);
  await send(lead.page, "POST", `/api/characters/${teodor}/diablerie`, { committed_on: "1999-08-15", victim: "Elder Mercy", humanity_lowered: 1 });

  // A ghoul, accepted, who dies in an Embrace long ago.
  // Built as the book's Vivian (p. 299), which the ghoul tests build too.
  const { id: mireval } = await send(p, "POST", "/api/characters", { splat: "ghoul", name: "Mireval", building_troupe_id: troupeId, domitor: { name: "The Vizier", clan: "Assamite: Vizier" } });
  await send(p, "PUT", `/api/characters/${mireval}/traits`, { category: "sect", name: "Camarilla", rating: null });
  const build: Record<string, [string, number][]> = {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Fame", 3], ["Herd", 2], ["Allies", 1]],
    disciplines: [["Auspex", 3], ["Quietus", 2]],
    merits: [["Uncommon Clan", 2], ["Code of Honor", 2]],
  };
  // Code of Honor names its code (#1412).
  const code = (name: string) => (name === "Code of Honor" ? { detail: "Never betray her domitor" } : {});
  for (const [category, picks] of Object.entries(build))
    await send(p, "PUT", `/api/characters/${mireval}/creation/categories/${category}`, { picks: picks.map(([name, rating]) => ({ name, rating, ...code(name) })) });
  await send(p, "POST", `/api/characters/${mireval}/creation/complete`, {});
  await accept(mireval);
  await send(lead.page, "POST", `/api/characters/${mireval}/embrace/died`, { embraced_on: "1791-06-02", sire_name: "Lucien" });

  // Court › Chronicle: both, at their in-game dates.
  const l = lead.page;
  await l.goto(`/troupes/${troupeId}/titles`);
  await troupeTab(l, "Chronicle");
  const chart = l.getByRole("figure", { name: "The chronicle" });
  await expect(chart).toBeVisible();
  await expect(chart.getByRole("checkbox", { name: "In-game dates" })).toBeChecked();
  const embrace = chart.getByRole("img", { name: /^Died in the Embrace: Mireval: / });
  await expect(embrace).toHaveAccessibleName(/in game 2 Jun 1791/);
  const diablerie = chart.getByRole("img", { name: /^Diablerie: Teodor Ash: / });
  await expect(diablerie).toHaveAccessibleName(/in game 15 Aug 1999/);
  await expect(diablerie).toHaveAccessibleName(/Of Elder Mercy/);
  // Joining the troupe has no in-game date: it is listed under the chart instead.
  await expect(l.locator("summary", { hasText: /no in-game date/ })).toBeVisible();
  await l.screenshot(shots("chronicle"));

  // Picking an event shows it in full, with the way to its record.
  await diablerie.click();
  const chosen = l.getByRole("region", { name: "Chosen event" });
  await expect(chosen).toContainText("Diablerie: Teodor Ash");
  await expect(chosen.getByRole("link", { name: "Open Teodor Ash" })).toHaveAttribute("href", `/characters/${teodor}`);

  // The same as a table.
  await chart.getByRole("button", { name: "Show as table" }).click();
  await expect(chart.getByRole("row", { name: /Diablerie Teodor Ash/ })).toContainText("15 Aug 1999");
  await chart.getByRole("button", { name: "Show as chart" }).click();

  // The players see it once the troupe lets them, and only what is public.
  expect((await p.request.get(`/api/troupes/${troupeId}/chronicle`)).status()).toBe(403);
  await switchFeature(l, troupeId, "The chronicle, for players", true);
  const seen = await (await p.request.get(`/api/troupes/${troupeId}/chronicle`)).json();
  expect(seen.full).toBe(false);
  expect(seen.events.map((e: { kind: string }) => e.kind)).not.toContain("diablerie");
  expect(seen.events.map((e: { kind: string }) => e.kind)).not.toContain("embrace");
});
