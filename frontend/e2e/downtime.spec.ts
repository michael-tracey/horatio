import { expect, test, type Page } from "@playwright/test";
import { expectTrail, backstoryOptional, characterTab, inSteps, choosePick, choosePicks, closeContextsAfterEach, makeCustodian, openNewTroupe, openSlot, person, pickedAt, run, shots, switchFeature, topBar, troupeTab, expectTabOpen, expectTabCount, isPhone, openSections, groupTabs, pagePart, expectPartOpen, partNames, setupPage, setupSection, addList, aboutChoice, chooseIn, makeChanges, troupeLog, onceAnswered } from "./support";

/** Downtime: a troupe's whole month, and feeding in a downtime. */

closeContextsAfterEach();

/** How many pages a PDF that Chromium printed has, and the first one's size in points. */
function pdfPages(pdf: Buffer): { count: number; size: string } {
  const text = pdf.toString("latin1");
  const box = text.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/)!;
  return { count: text.match(/\/Type \/Page\b/g)?.length ?? 0, size: `${Math.round(Number(box[1]))} × ${Math.round(Number(box[2]))}` };
}

/** The id of the troupe whose page `page` is on. */
const troupeOf = (page: Page) => new URL(page.url()).pathname.split("/")[2]!;

/**
 * One troupe's month, end to end: the custodian sets up a troupe, a player
 * builds a character and brings it to the troupe, the lead approves it and runs
 * a downtime cycle, a narrator answers an action, and the player reads the
 * results. Each person is a separate browser session.
 */
test("a troupe's month, from new character to downtime results", async ({ browser }) => {
  // The longest journey: the whole month, longer than the others, above all on a phone,
  // with every creation pick chosen in its slot as a player would.
  test.setTimeout(240_000);
  const custodian = await person(browser, "custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "lead");
  const narrator = await person(browser, "narrator");
  const player = await person(browser, "player");
  const troupeName = `Court of Ash ${run}`;

  // The custodian sets up the troupe.
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();
  await backstoryOptional(custodian.page, troupeName);

  // The lead adds a narrator.
  await (await topBar(lead.page)).getByRole("link", { name: "Troupes" }).click();
  await lead.page.getByRole("link", { name: troupeName }).click();
  await troupeTab(lead.page, "Staff");
  await expect(lead.page.getByRole("heading", { name: "Add staff" })).toBeVisible();
  await lead.page.screenshot(shots("troupe-nav"));
  // Found by typing part of their handle, and picked from what comes up.
  await lead.page.getByLabel("Person").fill(narrator.handle.slice(0, -3));
  await lead.page.getByRole("option", { name: `@${narrator.handle}` }).click();
  await expect(lead.page.getByLabel("Person")).toHaveValue(narrator.handle);
  await lead.page.getByRole("button", { name: "Add to staff" }).click();
  await expect(lead.page.getByText(`@${narrator.handle} · Narrator`)).toBeVisible();

  // The player builds a character in the creation wizard, then buys Influence with XP.
  const p = player.page;
  await p.getByLabel("Name").fill("Agnes");
  // Built for the troupe from the start, so its rules and lists apply. (The page
  // loaded before the troupe existed.)
  await p.reload();
  await p.getByLabel("Name").fill("Agnes");
  await p.getByLabel("Which troupe will you play in?").selectOption({ label: troupeName });
  await p.getByRole("button", { name: "Create" }).click();
  await expect(p.getByRole("heading", { name: "Concept" })).toBeVisible();
  await chooseIn(p, "Clan", "Brujah");
  await expect(p.getByLabel("Clan")).toHaveValue("Brujah");
  // Only the Sabbat have a faction, and leaving the Sabbat drops it.
  await expect(p.getByLabel("Faction")).toHaveCount(0);
  await chooseIn(p, "Sect", "Sabbat");
  await chooseIn(p, "Faction", "Orthodox");
  await expect(p.getByLabel("Faction")).toHaveValue("Orthodox");
  await chooseIn(p, "Sect", "Camarilla");
  await expect(p.getByLabel("Faction")).toHaveCount(0);
  // Saving a step reloads what can be taken, which can take several seconds on a busy server.
  const next = async (heading: string) => {
    await p.getByRole("button", { name: "Save and continue" }).click();
    await expect(p.getByRole("heading", { name: heading, exact: true })).toBeVisible({ timeout: 15_000 });
  };
  await next("Attributes & focuses");
  await choosePicks(p, "Attributes", [["Physical", 7], ["Social", 5], ["Mental", 3]]);
  await choosePick(p, "Attributes", 7, "Mental", 0); // swaps with Physical
  await expect.poll(pickedAt(p, "Attributes", 3)).toEqual(["Physical"]);
  await choosePick(p, "Physical Focus", 1, "Strength");
  await choosePick(p, "Mental Focus", 1, "Wits");
  await choosePick(p, "Social Focus", 1, "Charisma");
  await next("Skills");
  await choosePicks(p, "Skills", [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2]]);
  await expect(p.getByText("4 picks left: four at 1")).toBeVisible();
  await choosePicks(p, "Skills", [["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]]);
  await expect(p.getByText("Every pick placed.")).toBeVisible();
  // A skill picked is offered in other slots as where it is, to move it, and Clear frees it again.
  await expect((await openSlot(p, "Skills", 3)).getByRole("option", { name: "Brawl (at 4)", exact: true })).toBeVisible();
  await p.keyboard.press("Escape");
  await p.getByRole("button", { name: "Clear Brawl" }).click();
  await expect(p.getByText("1 pick left: one at 4")).toBeVisible();
  await choosePick(p, "Skills", 4, "Brawl");
  await p.screenshot(shots("creation"));
  await next("Backgrounds");
  // What each background is, a tap away in the list.
  await (await openSlot(p, "Backgrounds", 3)).getByRole("button", { name: "About Generation" }).click();
  await expect(aboutChoice(p).getByText(/Every vampire needs at least 1 dot/)).toBeVisible();
  await p.keyboard.press("Escape");
  // A vampire cannot move on without Generation, nor skip ahead.
  await choosePicks(p, "Backgrounds", [["Fame", 3], ["Herd", 2]]);
  await p.getByRole("button", { name: "Save and continue" }).click();
  await expect(p.getByText(/Before moving on: A vampire needs at least 1 dot of Generation/)).toBeVisible();
  await expect(p.getByRole("heading", { name: "Backgrounds", exact: true })).toBeVisible();
  await inSteps(p, (steps) => expect(steps.getByRole("link", { name: /Disciplines/ })).toHaveCount(0));
  await choosePick(p, "Backgrounds", 1, "Generation");
  await next("Disciplines");
  await expect(p.getByText("in-clan").first()).toBeVisible();
  await choosePicks(p, "Disciplines", [["Celerity", 2], ["Potence", 1], ["Presence", 1]]);
  await next("Merits & flaws");
  // A quick pick shows the clan's merits. Only one clan merit of each value: ticking
  // Burning Wrath (2) greys out Iron Heart (2), with why; unticking frees it again.
  await p.getByRole("button", { name: "Brujah merits" }).click();
  await expect(p.getByRole("button", { name: "Brujah merits" })).toHaveAttribute("aria-pressed", "true");
  // The greying waits on the server's answer for these ticks, slow when the server is busy (#1648).
  const greying = p.waitForResponse((r) => r.url().includes("/refusals?") && new URL(r.url()).searchParams.getAll("picks").includes("Burning Wrath"));
  await p.getByRole("checkbox", { name: /^Burning Wrath/ }).check();
  await greying;
  await expect(p.getByRole("checkbox", { name: /^Iron Heart/ })).toBeDisabled();
  await expect(p.getByText(/Burning Wrath is already a clan merit of this value/)).toBeVisible();
  await p.getByRole("checkbox", { name: /^Burning Wrath/ }).uncheck();
  await expect(p.getByRole("checkbox", { name: /^Iron Heart/ })).toBeEnabled();
  // Clan merits are only for their clan: a Brujah sees Absent Sway barred, with the reason.
  await p.getByLabel("Show Merits").selectOption({ label: "For Toreador" });
  await p.getByLabel("Search Merits").fill("Absent Sway");
  await expect(p.getByText(/Absent Sway is only for Toreador/)).toBeVisible();
  await p.getByLabel("Show Merits").selectOption({ label: "What this character can take" });
  await p.getByLabel("Search Merits").fill("Acute");
  await p.getByLabel(/Acute Sense/).check();
  // It asks which sense as it is ticked (#1412).
  await p.getByLabel("Acute Sense: which?").selectOption("Sight");
  await next("Review");
  await p.screenshot(shots("review"));
  await p.getByRole("button", { name: "Finish creation" }).click();
  await p.getByRole("button", { name: "Yes, finish creation" }).click();
  await expect(p.getByRole("heading", { name: "Experience" })).toBeVisible();
  const part = (title: string) => p.locator("section").filter({ has: p.getByRole("heading", { name: title, exact: true }) });
  // Health is boxes to tick, like the paper sheet: three of each to start, and no dots.
  await expect(part("Health Levels").getByText("Incapacitated characters lose their simple action.")).toBeVisible();
  for (const level of ["Healthy", "Injured", "Incapacitated"])
    await expect(part("Health Levels").getByRole("img", { name: `${level}: 3 boxes` })).toBeVisible();
  await expect(part("Expended").getByText("Healthy")).toHaveCount(0);
  // Changes wait in the cart, with what each costs, until Spend XP.
  const cart = p.getByRole("list", { name: "Changes in the cart" });
  await makeChanges(p);
  await part("Backgrounds").getByRole("button", { name: "Add" }).click();
  await addList(p, "Backgrounds", "Elite");
  await p.getByRole("option", { name: "Influences: The Elite", exact: true }).click();
  await p.getByRole("button", { name: "Add to cart" }).click();
  await expect(cart.getByText("Add Influences: The Elite 1 · 1 XP")).toBeVisible();
  // A focus can be changed after creation, for 10 XP.
  await p.getByRole("listitem").filter({ hasText: "Strength" }).getByRole("button", { name: "Swap" }).click();
  await p.getByLabel("Swap Strength for").selectOption("Dexterity");
  await p.getByRole("button", { name: "Add to cart · 10 XP" }).click();
  await expect(cart.getByText("Strength → Dexterity · 10 XP")).toBeVisible();
  await expect(p.getByText("after these changes", { exact: true })).toBeVisible();
  await expect(p.getByText("18", { exact: true })).toBeVisible(); // 30 − 1 for Acute Sense − 1 for Influence − 10
  await p.getByRole("button", { name: "Spend XP" }).click();
  await expect(p.getByText("Spent 11 XP.")).toBeVisible();
  await expect(p.getByText("Available", { exact: true })).toBeVisible();
  await expect(p.getByText("18", { exact: true })).toBeVisible();
  // Merits that give other traits apply them: Rugged adds a health level to each track.
  await makeChanges(p);
  await part("Merits and Flaws").getByRole("button", { name: "Add" }).click();
  // Every Ventrue merit, though Agnes is Brujah and cannot take them.
  await p.getByLabel("Show").selectOption({ label: "For Ventrue" });
  await expect((await addList(p, "Merits")).getByRole("option", { name: /^Aura of Command/ })).toBeDisabled();
  await p.getByLabel("Show").selectOption({ label: "What this character can take" });
  await addList(p, "Merits", "Rugged");
  await p.getByRole("option", { name: /^Rugged/ }).click();
  await p.getByRole("button", { name: "Add to cart" }).click();
  await p.getByRole("button", { name: "Spend XP" }).click();
  await expect(p.getByText("+1 from Rugged").first()).toBeVisible();
  // 15 Available, as 15 are Spent: Acute Sense 1, Influence 1, the focus 10 and Rugged 3.
  await expect(p.locator("#experience > div").filter({ hasText: "Available" }).locator("dd").first()).toHaveText("15");
  for (const level of ["Healthy", "Injured", "Incapacitated"])
    await expect(part("Health Levels").getByRole("img", { name: `${level}: 4 boxes` })).toBeVisible();
  await p.screenshot(shots("sheet"));
  // A picture of Agnes, cropped to her face, shows at the top of her page.
  await p.getByRole("button", { name: "Add a picture of Agnes" }).click();
  await p.getByLabel("Choose a picture").setInputFiles("e2e/portrait.jpg");
  const portrait = p.getByRole("slider", { name: /Where the portrait is/ });
  await expect(portrait).toBeVisible();
  await p.getByLabel("Size").fill("60");
  await portrait.focus();
  for (let i = 0; i < 12; i++) await p.keyboard.press("ArrowUp");
  await p.screenshot(shots("crop"));
  await p.getByRole("dialog", { name: /'s picture$/ }).getByRole("button", { name: "Save", exact: true }).click();
  await expect(p.getByRole("dialog")).toBeHidden();
  await expect(p.getByRole("button", { name: "Edit Agnes's picture" }).locator('img[src*="/pictures/"]')).toBeVisible();
  await p.screenshot(shots("picture"));
  // The character's own log says when, who and what.
  await characterTab(p, "Log");
  await expect(p.getByText("bought Influences: The Elite 1 for Agnes (1 XP).", { exact: false })).toBeVisible();

  // …and asks to make the troupe its home.
  await characterTab(p, "Troupes");
  await p.getByLabel("Troupe", { exact: true }).selectOption({ label: troupeName });
  await expect(p.getByText("Nothing differs")).toBeVisible();
  await expect(p.getByText(/If accepted now, 10 XP will be lost/)).toBeVisible();
  await p.getByRole("button", { name: "Ask to join as home troupe" }).click();
  await expect(p.getByText(/Waiting for .* storytellers/)).toBeVisible();

  // The lead's bell says so, and leads straight to the troupe's approvals, whose tab counts it too.
  await lead.page.reload();
  await lead.page.getByRole("button", { name: "Notifications, 1 waiting" }).click();
  await lead.page.screenshot(shots("bell"));
  await lead.page.getByRole("button", { name: /Agnes asks to make Court of Ash .* its home/ }).click();
  await expectTabCount(lead.page, "Approvals", "1 waiting");
  await expect(lead.page.getByText("Asking to make this home")).toBeVisible();
  await lead.page.screenshot(shots("approvals"));
  await lead.page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(lead.page.getByText("Nothing pending.")).toBeVisible();

  // Accepted, Agnes keeps only 5 of her unspent creation XP. Her storytellers award her some.
  await troupeTab(lead.page, "Roster");
  const agnesRow = lead.page.getByRole("row").filter({ has: lead.page.getByRole("link", { name: "Agnes", exact: true }) });
  // Her social age: in its column on a wide screen, under her name on a phone.
  await expect(agnesRow.getByText(/^(Neonate|Ancilla|Elder)$/).filter({ visible: true })).toBeVisible();
  await expect(agnesRow.locator('img[src*="/pictures/"]')).toBeVisible();
  await lead.page.screenshot(shots("roster"));
  // Award XP waits behind the ⋯ on her row, and opens in a dialog.
  await agnesRow.getByRole("button", { name: "Actions for Agnes" }).click();
  await lead.page.screenshot(shots("roster-menu"));
  await lead.page.getByRole("menu", { name: "Actions for Agnes" }).getByRole("menuitem", { name: "Award XP…" }).click();
  await lead.page.getByLabel("XP for Agnes").fill("10");
  await lead.page.getByLabel("Reason for Agnes's XP").fill("First game");
  await lead.page.getByRole("button", { name: "Award", exact: true }).click();
  await expect(lead.page.getByRole("dialog")).toBeHidden();

  // A game's XP for everyone at once, starting at the troupe's usual 8, under Games.
  await troupeTab(lead.page, "Award XP");
  await expect(lead.page.getByLabel("XP for Agnes", { exact: true })).toHaveValue("8");
  // Nothing has added to Court of Ash's floor and ceiling yet, so nothing is capped (#1236).
  await expect(lead.page.getByText("This troupe has set no XP ceiling, so nothing is capped.", { exact: false })).toBeVisible();
  await lead.page.getByRole("button", { name: "More XP for Agnes" }).click();
  await lead.page.getByLabel("Note everyone gets").fill("Game, 18 October");
  await lead.page.getByRole("button", { name: "Award…" }).click();
  await lead.page.screenshot(shots("bulk-xp"));
  await lead.page.getByRole("button", { name: "Yes, award 9 XP" }).click();
  await expect(lead.page.getByText("Awarded 9 XP to 1 character for “Game, 18 October”.")).toBeVisible();
  // The everyone amount also raised the troupe's XP floor and ceiling.
  await expect(lead.page.getByText("The floor and ceiling went up by 8.", { exact: false })).toBeVisible();

  // Once accepted, a discipline dot waits on the home troupe, with the XP held.
  await characterTab(p, "Sheet");
  await makeChanges(p);
  await p.getByRole("button", { name: "Raise Celerity" }).click();
  await expect(cart.getByText("Celerity 2 → 3 · 9 XP")).toBeVisible();
  await expect(cart.getByText("Needs approval")).toBeVisible();
  await p.getByRole("button", { name: "Spend XP" }).click();
  await expect(p.getByText("Some of it waits for the home troupe's approval.")).toBeVisible();
  await expect(p.getByText("Awaiting approval").first()).toBeVisible();
  await troupeTab(lead.page, "Approvals");
  await expect(lead.page.getByText(/Celerity 2 → 3, for 9 XP/)).toBeVisible();
  await lead.page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(lead.page.getByText("Nothing pending.")).toBeVisible();
  await p.reload();
  await expect(p.getByRole("heading", { name: "Attributes", exact: true })).toBeVisible();
  await expect(p.getByText("Awaiting approval")).toHaveCount(0);

  // The troupe's characters and log show what happened.
  await troupeTab(lead.page, "Roster");
  // The first: the roster's badge, before the phone's bottom bar's Home (#1517).
  await expect(lead.page.getByText("Home", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  // Ticked characters print together, in a new tab, from the Print… menu.
  await lead.page.getByRole("button", { name: "Print…" }).click();
  await expect(lead.page.getByRole("button", { name: "Print selected (0)" })).toBeDisabled();
  await lead.page.getByLabel("Select Agnes").check();
  const printTab = lead.page.context().waitForEvent("page");
  await lead.page.getByRole("button", { name: "Print selected (1)" }).click();
  const printed = await printTab;
  await expect(printed.getByText("1 sheet", { exact: true })).toBeVisible();
  await expect(printed.getByText("Agnes", { exact: true }).first()).toBeVisible();
  await printed.close();

  // The troupe page's Characters group holds Approvals, the Characters list and Players; NPCs
  // are a group of their own (#1516), At game and Award XP
  // sit under Game night (#779, #1048), and Players lists the player with their character, linking to their profile.
  // The groups are lists in the staff's sidebar, or on a phone their troupe menu (#904, #1517).
  const characterTabs = await groupTabs(lead.page, "Characters");
  for (const tab of ["Approvals", "Roster", "Players"]) await expect(characterTabs.getByRole("link", { name: tab, exact: true })).toBeVisible();
  for (const tab of ["NPCs", "At game", "Award XP"]) await expect(characterTabs.getByRole("link", { name: tab })).toHaveCount(0);
  await characterTabs.getByRole("link", { name: "Players", exact: true }).click();
  const playerRow = lead.page.getByRole("listitem").filter({ has: lead.page.getByRole("link", { name: /^player @/ }) }).first();
  await expect(playerRow.getByRole("link", { name: "Agnes", exact: true })).toBeVisible();
  await expect(playerRow.getByText("Home", { exact: true })).toBeVisible();
  await lead.page.getByLabel("Search players").fill("nobody by this name");
  await expect(lead.page.getByText("No players match.")).toBeVisible();
  await lead.page.getByLabel("Search players").fill("agnes");
  await lead.page.screenshot(shots("players"));
  await playerRow.getByRole("link", { name: /^player @/ }).click();
  await expect(lead.page).toHaveURL(/\/players\//);
  await lead.page.goBack();
  await troupeTab(lead.page, "Roster");

  // Game badges. The custodian adds a logo for Agnes's clan (Horatio ships none)…
  await (await topBar(custodian.page)).getByRole("link", { name: "Custodian", exact: true }).click();
  await custodian.page.getByRole("link", { name: "Clan logos" }).click();
  await custodian.page.getByLabel("Search clans").fill("Brujah");
  await custodian.page.getByLabel("Logo for Brujah", { exact: true }).setInputFiles("e2e/clan-logo.png");
  await expect(custodian.page.getByRole("img", { name: "Brujah logo" })).toBeVisible();
  await custodian.page.screenshot(shots("clan-logos"));
  // …the lead notes what others notice about her, and prints the badges of everyone ticked.
  await lead.page.getByRole("link", { name: "Agnes", exact: true }).click();
  await lead.page.getByRole("button", { name: "Badge", exact: true }).click();
  await lead.page.getByLabel("Also shown on the badge").fill("Smells faintly of brine");
  await lead.page.getByRole("dialog", { name: /'s badge$/ }).getByRole("button", { name: "Save", exact: true }).click();
  await expect(lead.page.getByRole("dialog")).toBeHidden();
  await lead.page.goBack();
  await lead.page.getByLabel("Select Agnes").check();
  await lead.page.getByRole("button", { name: "Print… (1 selected)" }).click();
  const badgeTab = lead.page.context().waitForEvent("page");
  await lead.page.getByRole("button", { name: "Badges for selected (1)" }).click();
  const badges = await badgeTab;
  const badge = badges.getByRole("article", { name: "Badge for Agnes" });
  await expect(badge.getByText("Brujah · Neonate")).toBeVisible();
  const band = badge.getByRole("list", { name: "What others can see" });
  await expect(band).toHaveText("Smells faintly of brine");
  await expect(badge.getByRole("img", { name: "Brujah logo" })).toBeVisible();
  await expect(badge.locator('img[src$="/portrait.jpg"]')).toBeVisible();
  // White, the troupe's name on the bottom line, the visible traits centred in their band.
  await expect(badge).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(badge.getByText(troupeName)).toBeVisible();
  await expect(band).toHaveCSS("text-align", "center");
  await expect(band).toHaveCSS("justify-content", "center");
  await badges.screenshot(shots("badges"));
  await badges.getByLabel("Black and white").check();
  await badges.screenshot(shots("badges-plain"));
  if (test.info().project.name === "desktop") {
    await badges.emulateMedia({ media: "print" });
    const pdf = await badges.pdf({ path: "test-results/screens/badges.pdf", preferCSSPageSize: true, printBackground: true });
    expect(pdfPages(pdf)).toEqual({ count: 1, size: "612 × 792" });
    await badges.emulateMedia({ media: "screen" });
  }
  // Four sizes, for common badge holders, as many to the paper as fit; the
  // contents scale to each, the troupe's name still on the bottom line.
  await expect(badges.getByText("1 badge · four to each US Letter page")).toBeVisible();
  for (const [size, perPage, inches, shot] of [
    ["3 × 4 in", "four", 3, "3x4"],
    ["ID card, 2.25 × 3.5 in", "nine", 2.25, "cr80"],
    ["4 × 6 in", "two", 4, "4x6"],
  ] as const) {
    await badges.getByLabel("Size").selectOption({ label: size });
    await expect(badges.getByText(`1 badge · ${perPage} to each US Letter page`)).toBeVisible();
    expect((await badge.boundingBox())!.width).toBeCloseTo(inches * 96, 0);
    await expect(badge.getByText(troupeName)).toBeVisible();
    expect(await badge.evaluate((card) => card.scrollHeight - card.clientHeight)).toBeLessThanOrEqual(1);
    await badges.screenshot(shots(`badges-${shot}`));
  }
  await badges.close();
  // Each person's paper and badge size are settings: badges open at that size.
  const characters = lead.page.url();
  await lead.page.goto("/account/preferences");
  for (const [setting, choice] of [
    ["Paper", "A4"],
    ["Badge size", "3 × 4 in"],
  ] as const) {
    const saved = lead.page.waitForResponse((r) => r.url().endsWith("/api/preferences") && r.ok());
    await lead.page.getByRole("radiogroup", { name: setting }).getByRole("radio", { name: choice }).click();
    await saved;
  }
  await lead.page.goto(characters);
  await lead.page.getByRole("button", { name: "Print…" }).click();
  const staffTab = lead.page.context().waitForEvent("page");
  await lead.page.getByRole("button", { name: "Storyteller badges" }).click();
  const staffBadges = await staffTab;
  await expect(staffBadges.getByLabel("Size")).toHaveValue("3x4");
  await expect(staffBadges.getByText("2 badges · four to each A4 page")).toBeVisible();
  await expect(staffBadges.getByRole("article", { name: "Badge for lead" }).getByText("Lead storyteller")).toBeVisible();
  await expect(staffBadges.getByRole("article", { name: "Badge for narrator" }).getByText("Narrator", { exact: true })).toBeVisible();
  await expect(staffBadges.getByRole("article", { name: "Badge for lead" }).getByText(troupeName)).toBeVisible();
  await staffBadges.screenshot(shots("staff-badges"));
  await staffBadges.close();
  await troupeLog(lead.page);
  await expect(lead.page.getByText("lead accepted Agnes (player); this is its home.")).toBeVisible();
  // Asking to make the troupe home is one entry, though it started Agnes visiting too.
  await expect(lead.page.getByText(`player asked for ${troupeName} to be Agnes's home troupe, and it started visiting.`)).toBeVisible();
  await expect(lead.page.getByText("Agnes (player) started visiting the troupe.")).toBeHidden();
  await expect(lead.page.getByText(/lead approved Agnes \(player\)'s Celerity/)).toBeVisible();
  await lead.page.screenshot(shots("log"));
  // The troupe's rules: the lead can play a check differently, in Setup › Rules played differently.
  await setupPage(lead.page, troupeOf(lead.page), "rules/checks", "Checks");
  await lead.page.getByLabel("Search checks").fill("Calm Heart");
  await lead.page.getByLabel(/Setting for: Brujah cannot take Calm Heart/).selectOption({ label: "Allow, for our review" });
  await expect(lead.page.getByRole("radio", { name: "House rules (1)" })).toBeVisible();
  await lead.page.screenshot(shots("rules"));
  // …and set its own price, in Setup › Advancement: Generation 1 skills at a flat 1 XP a dot, which Agnes pays.
  await setupPage(lead.page, troupeOf(lead.page), "advancement/costs", "Costs");
  await lead.page.getByRole("button", { name: "Edit the price for All Skills, Generation background 1" }).click();
  await lead.page.getByLabel("How it's priced").selectOption({ label: "The same for each dot" });
  await lead.page.getByLabel("XP per dot").fill("1");
  await lead.page.getByLabel("Note for players").fill("Skills come easily here");
  await expect(lead.page.getByRole("row", { name: "As written 1 3 6 10 15" })).toBeVisible();
  await expect(lead.page.getByRole("row", { name: "With the change 1 2 3 4 5" })).toBeVisible();
  await lead.page.screenshot(shots("costs"));
  await lead.page.getByRole("region", { name: /^Price for / }).getByRole("button", { name: "Save", exact: true }).click();
  await expect(lead.page.getByText("Replaced here")).toBeVisible();
  // A fixed price for a merit held at one rating is its value here, which the editor says.
  await lead.page.getByRole("button", { name: "Add a price" }).click();
  await lead.page.getByLabel("Category").selectOption({ label: "Merits" });
  await lead.page.getByLabel("Trait").fill("Talisman");
  await lead.page.getByLabel("How it's priced").selectOption({ label: "One price, whatever the rating" });
  await expect(lead.page.getByText("Talisman is always held at one rating (3 by the book).", { exact: false })).toBeVisible();
  await lead.page.getByRole("button", { name: "Cancel" }).click();
  await characterTab(p, "Sheet");
  await makeChanges(p);
  await p.getByRole("button", { name: "Raise Investigation" }).click();
  // Until it is spent, the sheet shows what the rating would become.
  const investigation = p.locator(`li[data-trait="Investigation"]`);
  await expect(investigation.getByLabel("1 dots, 2 after the changes in the cart")).toHaveText("1 → 2");
  await p.getByRole("button", { name: "Spend XP" }).click();
  await expect(p.getByText("Spent 1 XP.")).toBeVisible();
  await expect(investigation.getByLabel("2 dots", { exact: true })).toHaveText("2");
  await characterTab(p, "Log");
  await expect(p.getByText("raised Agnes's Investigation from 1 to 2 (1 XP).", { exact: false })).toBeVisible();

  // The troupe lists the areas its Elite influence covers, in Setup › The world; Agnes picks one.
  await setupPage(lead.page, troupeOf(lead.page), "world/specialisations", "Specialisation lists");
  await pagePart(lead.page, "Influence: Elite", "Specialisations");
  await expect(lead.page).toHaveURL(/\/setup\/world\/specialisations\/influence-elite$/);
  await lead.page.screenshot(shots("troupe-specializations"));
  const elite = lead.page.locator("section").filter({ has: lead.page.getByRole("heading", { name: "Influence: Elite", exact: true }) });
  await elite.getByRole("button", { name: "Make our own list" }).click();
  await elite.getByLabel("Influence: Elite, one per line").fill("Police\nFinance");
  await elite.getByRole("button", { name: "Save", exact: true }).click();
  await expect(elite.getByText("Finance, Police")).toBeVisible();
  await characterTab(p, "Sheet");
  await p.reload(); // to see the list the lead has just set
  await makeChanges(p);
  await p.getByRole("button", { name: "Add to Influence: Elite" }).click();
  await p.getByRole("button", { name: "Police", exact: true }).click();
  await expect(p.getByRole("button", { name: "Remove Police" })).toBeVisible();
  // Contacts, named freely: one per dot.
  await part("Backgrounds").getByRole("button", { name: "Add" }).click();
  await addList(p, "Backgrounds", "Contacts");
  await p.getByRole("option", { name: /^Contacts/ }).click();
  await p.getByRole("button", { name: "Add to cart" }).click();
  await p.getByRole("button", { name: "Spend XP" }).click();
  await expect(p.getByRole("list", { name: "Changes in the cart" })).toHaveCount(0);
  await makeChanges(p);
  await p.getByRole("button", { name: "Add to Contacts Specialisations" }).click();
  const contact = p.getByRole("listitem").filter({ has: p.getByLabel("Name a Contacts Specialisations") });
  await contact.getByLabel("Name a Contacts Specialisations").fill("Reyes");
  await contact.getByRole("button", { name: "Add", exact: true }).click();
  await expect(p.getByRole("button", { name: "Remove Reyes" })).toBeVisible();
  await p.screenshot(shots("specializations"));

  // The lead runs a cycle.
  await troupeTab(lead.page, "Downtimes");
  await expect(lead.page.getByRole("heading", { name: "New cycle" })).toBeVisible();
  await lead.page.getByLabel("Name").fill("November");
  await lead.page.getByRole("button", { name: "Create draft" }).click();
  await lead.page.getByRole("link", { name: "November" }).click();
  // Above the cycle, the trail back to Downtimes (#1344).
  await expectTrail(lead.page, [troupeName, "Downtimes"]);
  await lead.page.getByRole("button", { name: "Open for submissions" }).click();
  await expect(lead.page.getByText("0 of 1 submitted")).toBeVisible();

  // The player answers and submits. The deadline shows with its zone, so everyone agrees on it.
  await characterTab(p, "Downtime");
  await expect(p.getByText(/^Due [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}( \d{4})?, \d{1,2}:\d{2} [ap]m \S+$/)).toBeVisible();
  await p.getByRole("button", { name: /Add an action/ }).first().click();
  await p.getByRole("radio", { name: /^Narrative/ }).click();
  await p.getByLabel("Downtime action").fill("Hunt along the river docks.");
  // An influence action is named. Agnes's own Police specialisation lets her Elite 1 reach a level-2 action.
  const influence = p.locator("section").filter({ has: p.getByRole("heading", { name: "Elite influence action" }) });
  await influence.getByRole("button", { name: /Add an action/ }).click();
  await influence.getByLabel("Elite influence action").fill("Ask around the precinct about the missing ledger.");
  const action = influence.getByLabel("Action", { exact: true });
  await expect(action.locator("option", { hasText: "Gossip and Insider Trading" })).toHaveCount(0);
  await influence.getByLabel("Specialisation").selectOption("Police");
  await action.selectOption({ label: "2: Gossip and Insider Trading" });
  await expect(influence.getByText("Your Police specialisation counts your Elite as 2 for this.")).toBeVisible();
  await p.screenshot(shots("downtime"));
  await p.getByRole("button", { name: "Submit downtime" }).click();
  await expect(p.getByText("Submitted", { exact: true })).toBeVisible();

  // The lead hands the action to the narrator, who writes it. Staff see the influence action by name.
  await pagePart(lead.page, "Responses", "Cycle");
  await expect(lead.page.getByText("2: Gossip and Insider Trading (Police)")).toBeVisible();
  // Above a part of the cycle, the cycle too; Back returns to its overview (#1344).
  await expectTrail(lead.page, [troupeName, "Downtimes", "November"]);
  await lead.page.goBack();
  await expect(lead.page).toHaveURL(/\/troupes\/[^/]+\/downtimes\/[^/]+$/);
  await expectTrail(lead.page, [troupeName, "Downtimes"]);
  await lead.page.goForward();
  await expect(lead.page.getByText("2: Gossip and Insider Trading (Police)")).toBeVisible();
  // The lead logs it in the troupe's influence log, its purpose trimmed from the answer.
  await lead.page.getByRole("button", { name: "Log it" }).click();
  await expect(lead.page.getByLabel("Purpose")).toHaveValue("Ask around the precinct about the missing ledger.");
  await lead.page.getByLabel("Purpose").fill("To hear about the missing ledger");
  await lead.page.getByRole("button", { name: "Log it" }).click();
  await expect(lead.page.getByText("Logged as E1")).toBeVisible();
  await lead.page.getByLabel("Assign to").first().selectOption({ label: "narrator (Narrator)" });
  await expect(lead.page.getByLabel("Assign to").first()).not.toHaveValue("none");
  await (await topBar(narrator.page)).getByRole("link", { name: "Troupes" }).click();
  await narrator.page.getByRole("link", { name: troupeName }).click();
  await troupeTab(narrator.page, "My work");
  // Each cycle says when it is due and what is left to write.
  await expect(narrator.page.getByRole("link", { name: "November" }).getByText(/^Due .*, \d{1,2}:\d{2} [ap]m · 1 for you to write$/)).toBeVisible();
  await narrator.page.getByRole("link", { name: "November" }).click();
  // The cycle's own My work (#789): a narrator sees only their work in it, and My work stays open.
  await expect(narrator.page).toHaveURL(/\/troupes\/[^/]+\/downtimes\/[^/]+\/work$/);
  await expect(narrator.page.getByRole("heading", { name: "November" })).toBeVisible();
  await expectTabOpen(narrator.page, "Between games", "My work");
  // Their trail leads back to My work, where they opened it: Downtimes isn't theirs (#1344).
  await expectTrail(narrator.page, [troupeName, "My work"]);
  await expect(narrator.page.getByRole("link", { name: "Fill tables" }).last()).toBeVisible();
  await narrator.page.getByLabel("Response to Agnes").fill("The docks are crowded tonight; you feed well and unseen.");
  await narrator.page.getByRole("button", { name: "Save response" }).click();
  await expect(narrator.page.getByText("Written", { exact: true })).toBeVisible();
  // An old My work link for the cycle comes to the same place.
  const cycleWork = new URL(narrator.page.url()).pathname;
  const [, , troupeAt, , cycleAt] = cycleWork.split("/");
  await narrator.page.goto(`/troupes/${troupeAt}/work/${cycleAt}`);
  await expect(narrator.page).toHaveURL(new RegExp(`${cycleWork}$`));
  await expect(narrator.page.getByText("Written", { exact: true })).toBeVisible();
  await narrator.page.screenshot(shots("narrator"));

  // Storytellers have My work among the cycle's own tabs too, here with nothing of theirs.
  await pagePart(lead.page, "My work", "Cycle");
  await expect(lead.page.getByText("Nothing assigned to you.")).toBeVisible();

  // The lead closes, told first what closing means while it isn't yet due.
  await pagePart(lead.page, "Overview", "Cycle");
  await lead.page.getByRole("button", { name: "Close submissions" }).click();
  const closing = lead.page.getByRole("region", { name: "Close submissions?" });
  await expect(closing.getByText(/^It isn't due until /)).toBeVisible();
  await expect(closing.getByText("The 1 participant has submitted.")).toBeVisible();
  await lead.page.screenshot(shots("cycle-close"));
  await closing.getByRole("button", { name: "Yes, close submissions" }).click();
  await expect(lead.page.getByText("Closed", { exact: true })).toBeVisible();

  // Delivering starts on the Delivery tab, which says what would go. Agnes's influence
  // action and her feeding are still unanswered, so by default nothing goes.
  await lead.page.getByRole("link", { name: "Deliver results" }).click();
  const deliverCard = lead.page.locator("section").filter({ has: lead.page.getByRole("heading", { name: "Deliver results" }) });
  await expect(deliverCard.getByText("0 of 1 downtime has every response written.")).toBeVisible();
  await expect(deliverCard.getByText("Agnes (1 of 3)")).toBeVisible();
  await expect(deliverCard.getByRole("button", { name: "Nothing to deliver" })).toBeDisabled();
  await deliverCard.getByLabel("Also deliver the 1 partly written, with what's written so far").check();
  await deliverCard.getByRole("button", { name: "Deliver 1 downtime" }).click();
  await expect(lead.page.getByText("Delivered 1 downtime.")).toBeVisible();
  // Each participant against each channel; with no connectors, in Horatio only.
  await expect(lead.page.getByRole("columnheader", { name: "In Horatio" })).toBeVisible();
  await expect(lead.page.getByRole("row", { name: /Agnes.*Sent/ })).toBeVisible();
  await characterTab(p, "Results");
  await expect(p.getByText("you feed well and unseen")).toBeVisible();
  // New to the player, with the response under the action it answers.
  await expect(p.getByText("New", { exact: true })).toBeVisible();
  const answered = p.locator("section").filter({ hasText: "you feed well and unseen" }).last();
  await expect(answered.getByText("Your action")).toBeVisible();
  await expect(answered.getByText("Hunt along the river docks.")).toBeVisible();
  await p.screenshot(shots("results"));

  // The rest is answered after delivery: the downtime shows as changed, and goes again as an update.
  await pagePart(lead.page, "Responses", "Cycle");
  // The filter is in the address, which React Router draws in a transition: for a frame
  // or so after the click, All still shows, Agnes's written response with it. Type once
  // Unassigned is chosen and hers is the only box (#1447).
  const unassigned = lead.page.getByRole("button", { name: /^unassigned \(1\)/i });
  await unassigned.click();
  await expect(unassigned).toHaveAttribute("aria-pressed", "true");
  await expect(lead.page.getByLabel("Response to Agnes")).toHaveCount(1);
  await lead.page.getByLabel("Response to Agnes").fill("The desk sergeant owes you a favour.");
  await lead.page.getByRole("button", { name: "Save response" }).click();
  await expect(lead.page.getByRole("button", { name: /^written \(2\)/i })).toBeVisible();
  await pagePart(lead.page, "Feeding", "Cycle");
  await expect(lead.page.getByText("Already delivered: a change goes out as an update with the next delivery.")).toBeVisible();
  await lead.page.getByRole("button", { name: "Answer", exact: true }).click();
  await expect(lead.page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await pagePart(lead.page, "Delivery", "Cycle");
  await expect(lead.page.getByRole("row", { name: /Agnes/ }).getByText("Changed since delivery")).toBeVisible();
  await expect(deliverCard.getByText("Agnes (update)")).toBeVisible();
  await lead.page.screenshot(shots("cycle-delivery"));
  await deliverCard.getByRole("button", { name: "Deliver 1 downtime" }).click();
  await expect(lead.page.getByText("Delivered 1 downtime, as an update.")).toBeVisible();
  await expect(lead.page.getByText("Changed since delivery")).toHaveCount(0);
  await p.reload();
  await expect(p.getByText("The desk sergeant owes you a favour.")).toBeVisible();
  await expect(p.getByText("you feed well and unseen")).toBeVisible();
  // The update is new again, and says when it came.
  await expect(p.getByText(/^Updated \d/)).toBeVisible();
  await expect(p.getByText("New", { exact: true })).toBeVisible();

  // Marking the cycle complete says first that nothing is left.
  await pagePart(lead.page, "Overview", "Cycle");
  await lead.page.getByRole("button", { name: "Mark complete" }).click();
  const completing = lead.page.getByRole("region", { name: "Mark complete?" });
  await expect(completing.getByText("Every response is written.")).toBeVisible();
  await expect(completing.getByText("Players have every result as it stands.")).toBeVisible();
  await completing.getByRole("button", { name: "Yes, mark complete" }).click();
  await expect(lead.page.getByText("Complete", { exact: true })).toBeVisible();

  // Results always go out in Horatio; Discord needs the server set up first.
  await (await topBar(lead.page)).getByRole("link", { name: "Troupes" }).click();
  await lead.page.getByRole("link", { name: troupeName }).click();
  await expect(lead.page).toHaveURL(/\/troupes\/[^/]+$/);
  await setupPage(lead.page, troupeOf(lead.page), "troupe/connectors", "Connectors");
  const inHoratio = lead.page.locator("section").filter({ has: lead.page.getByRole("heading", { name: "In Horatio", exact: true }) });
  await expect(inHoratio.getByText("Always on")).toBeVisible();
  // In plain words, with no server settings named and nothing to fill in.
  await expect(lead.page.getByText(/Discord isn't set up on this server yet. Ask the custodian/)).toBeVisible();
  await expect(lead.page.getByText(/Email isn't set up on this server yet/)).toBeVisible();
  // Where the troupe's cycle archives would go as Google Docs (#1430), not set up here either.
  await expect(lead.page.getByText("Google Drive isn't set up on this server. Ask the custodian if you would like to use it.")).toBeVisible();
  await expect(lead.page.getByText(/HORATIO_/)).toHaveCount(0);
  await expect(lead.page.getByRole("button", { name: "Save" })).toHaveCount(0);

  // The troupe's influence log: the logged answer, and an NPC's action logged by hand.
  await troupeTab(lead.page, "Influence log");
  const e1 = lead.page.getByRole("listitem", { name: "Entry E1" });
  await expect(e1.getByText("To hear about the missing ledger")).toBeVisible();
  await expect(e1.getByText("Elite, Police · 2: Gossip and Insider Trading")).toBeVisible();
  await expect(e1.getByRole("link", { name: "Downtime: November" })).toBeVisible();
  await lead.page.getByRole("button", { name: "Log influence" }).click();
  const form = lead.page.getByRole("form", { name: "Log influence" });
  await form.getByLabel("Who").fill("REDACTED");
  await form.getByRole("option", { name: /^REDACTED/ }).click();
  await form.getByLabel("Type").selectOption({ label: "Underworld" });
  await form.getByLabel("Specialisation").selectOption("Transportation");
  await form.getByLabel("Action").selectOption({ label: "5: Lockdown" });
  await form.getByLabel("Purpose").fill("To secure the location of the gather");
  await form.getByRole("button", { name: "Log it" }).click();
  const uw1 = lead.page.getByRole("listitem", { name: "Entry UW1" });
  await expect(uw1.getByText("REDACTED")).toBeVisible();
  await expect(uw1.getByText("By hand")).toBeVisible();
  // Filtered to Underworld, only the NPC's action shows.
  await lead.page.getByLabel("Type", { exact: true }).selectOption({ label: "Underworld" });
  await expect(e1).toHaveCount(0);
  await expect(lead.page.getByText("1 entry, newest first.")).toBeVisible();
  await lead.page.screenshot(shots("influence-log"));
  // Edited, then deleted.
  await uw1.getByRole("button", { name: "Edit" }).click();
  const edit = lead.page.getByRole("form", { name: "Edit UW1" });
  await edit.getByLabel("Times taken").fill("3");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(uw1.getByText("logged 3 times")).toBeVisible();
  await uw1.getByRole("button", { name: "Delete" }).click();
  await lead.page.getByRole("dialog", { name: "Delete UW1 from the influence log?" }).getByRole("button", { name: "Delete" }).click();
  await expect(lead.page.getByText("No influence actions match these filters.")).toBeVisible();

  // The printable sheet, in the paper sheet's order.
  await characterTab(p, "Sheet");
  await p.getByRole("link", { name: "Print", exact: true }).click();
  await expect(p.getByText(/Home troupe: Court of Ash/)).toBeVisible();
  await expect(p.getByText("Brawl")).toBeVisible();
  // Health as on the paper sheet, with Rugged's extra box in each row.
  await expect(p.getByText("Incapacitated characters lose their simple action.")).toBeVisible();
  for (const level of ["Healthy", "Injured", "Incapacitated"])
    await expect(p.getByRole("img", { name: `${level}: 4 boxes` })).toBeVisible();
  // Specialisations in brackets after their trait, without dots or sections of their
  // own: a short list on the trait's line, a long one on a line under it.
  const specialised = async (page: Page) => {
    await expect(page.getByText("Contacts (Reyes)", { exact: true })).toBeVisible();
    await expect(page.getByText("Influences: The Elite", { exact: true })).toBeVisible();
    await expect(page.getByText("(Police)", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Speciali[sz]ations|Influence: Elite/ })).toHaveCount(0);
  };
  await specialised(p);
  // The whole page shows, scaled down on a phone to fit it; the paper size links to its setting.
  const paper = await p.locator("article").first().boundingBox();
  expect(paper!.width).toBeLessThanOrEqual(p.viewportSize()!.width);
  await expect(p.getByRole("link", { name: "For US Letter · change" })).toHaveAttribute("href", "/account/preferences");
  await p.screenshot(shots("print"));
  if (test.info().project.name === "desktop") {
    await p.emulateMedia({ media: "print" });
    // On one page of US Letter, the paper Horatio starts on.
    const pdf = await p.pdf({ path: "test-results/screens/sheet.pdf", preferCSSPageSize: true });
    expect(pdfPages(pdf)).toEqual({ count: 1, size: "612 × 792" });
    await p.emulateMedia({ media: "screen" });
  }
  // Ratings print as numbers, and each attribute's focus sits beside it in brackets…
  await expect(p.getByText("Mental (Wits)")).toBeVisible();
  await expect(p.getByRole("img", { name: /dots$/ })).toHaveCount(0);
  // …or as pips, for one print, from the chevron beside Print.
  await p.goBack();
  await p.getByRole("button", { name: "Print with numbers or pips" }).click();
  await p.getByRole("menuitem", { name: "With pips" }).click();
  await expect(p.getByText("Mental (Wits)")).toBeVisible();
  await expect(p.getByRole("img", { name: "7 dots" }).first()).toBeVisible();
  await p.screenshot(shots("print-pips"));
  // Pips everywhere, from Settings: the Sheet tab shows them, and Print prints
  // them, with numbers now the chevron's choice.
  await p.goBack();
  const sheetPage = p.url();
  await p.goto("/account/preferences");
  await Promise.all([
    p.waitForResponse((r) => r.url().endsWith("/api/preferences") && r.ok()),
    p.getByRole("radiogroup", { name: "Show ratings as" }).getByRole("radio", { name: "Pips" }).click(),
  ]);
  await p.goto(sheetPage);
  await expect(p.getByRole("img", { name: "7 dots" }).first()).toBeVisible();
  // A change in the cart shows as outlined pips, not yet spent; Clear empties the cart.
  await makeChanges(p);
  await p.getByRole("button", { name: "Raise Investigation" }).click();
  await expect(p.getByRole("img", { name: "2 dots, 3 after the changes in the cart" })).toBeVisible();
  await p.screenshot(shots("sheet-pips"));
  await p.getByRole("button", { name: "Clear" }).click();
  await expect(p.getByRole("img", { name: "2 dots, 3 after the changes in the cart" })).toHaveCount(0);
  await p.getByRole("link", { name: "Print", exact: true }).click();
  await expect(p.getByText("Mental (Wits)")).toBeVisible();
  await expect(p.getByRole("img", { name: "7 dots" }).first()).toBeVisible();
  await p.goBack();
  await p.getByRole("button", { name: "Print with numbers or pips" }).click();
  await p.getByRole("menuitem", { name: "With numbers" }).click();
  await expect(p.getByText("Mental (Wits)")).toBeVisible();
  await expect(p.getByRole("img", { name: /dots$/ })).toHaveCount(0);
  // The troupe's print view prints them the same way, as the lead's setting has
  // them: numbers.
  const troupeSheets = await lead.page.context().newPage();
  await troupeSheets.goto(`/print/troupes/${lead.page.url().match(/\/troupes\/([^/]+)/)![1]}`);
  await expect(troupeSheets.getByText("1 sheet", { exact: true })).toBeVisible();
  await specialised(troupeSheets);
  // On the lead's paper, A4, still one page to a sheet.
  await expect(troupeSheets.getByText("For A4")).toBeVisible();
  if (test.info().project.name === "desktop") {
    await troupeSheets.emulateMedia({ media: "print" });
    const pdf = await troupeSheets.pdf({ path: "test-results/screens/sheet-a4.pdf", preferCSSPageSize: true });
    expect(pdfPages(pdf)).toEqual({ count: 1, size: "595 × 842" });
  }
  await expect(troupeSheets.getByRole("img", { name: /dots$/ })).toHaveCount(0);
  await troupeSheets.close();
});

/**
 * Discord channels (#531). The e2e server has no Discord, so the browser is shown a
 * troupe whose server is connected (a fake Discord, through the Horatio API it
 * answers): staff use the channel a character's name suggests, and delivering
 * names the character left without one, who can be delivered to anyway.
 */
test("staff use the Discord channels names suggest, and delivering warns of a character with none (#531)", async ({ browser }) => {
  const custodian = await person(browser, "dchan-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dchan-lead");
  const player = await person(browser, "dchan-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Discord Channels ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const picks: Record<string, [string, number][]> = {
    attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
    focus_physicals: [["Strength", 1]],
    focus_mentals: [["Wits", 1]],
    focus_socials: [["Charisma", 1]],
    skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
    backgrounds: [["Fame", 3], ["Resources", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  };
  const ids: Record<string, string> = {};
  for (const name of ["Léontine Marsh", "Cassius Thorne"]) {
    const { id } = await send(player.page, "POST", "/api/characters", { splat: "vampire", name });
    await send(player.page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
    for (const [category, list] of Object.entries(picks))
      await send(player.page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
    await send(player.page, "POST", `/api/characters/${id}/creation/complete`);
    const asked = await send(player.page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
    await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
    ids[name] = id;
  }
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Channel month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);
  for (const id of Object.values(ids)) {
    const form = await send(player.page, "GET", `/api/characters/${id}/downtime`);
    const question = form.questions.find((q: { prompt: string }) => q.prompt === "Downtime action");
    await send(player.page, "PUT", `/api/characters/${id}/downtime/answers`, { answers: [{ question_id: question.id, slot: 1, body: "Watch the harbour." }] });
    await send(player.page, "POST", `/api/characters/${id}/downtime/submit`);
  }
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/close`, { add_to_ceiling: false });
  const responses: { id: string }[] = await send(lead.page, "GET", `/api/cycles/${cycle.id}/responses`);
  for (const r of responses) await send(lead.page, "PUT", `/api/responses/${r.id}`, { body: "The harbour is quiet." });

  // The fake Discord: a connected server with four text channels, and what Horatio
  // makes of it. Léontine's channel is named for her; Cassius has only a public one
  // named for his first name.
  const l = lead.page;
  let saved: Record<string, unknown> = { guild_id: "111", guild_name: "Court of Ash", channels: {}, test_channel: null };
  const channels = [
    { id: "201", name: "leontine-marsh", category: "Players", private: true },
    { id: "202", name: "cassius", category: null, private: false },
    { id: "203", name: "general", category: null, private: false },
    { id: "204", name: "st-test", category: null, private: true },
  ];
  const discordOn = (c: { kind: string; name?: string }) =>
    c.kind === "discord" ? { ...c, unavailable: null, needs: [], enabled: true, mode: "alert", test_mode: false, settings: saved } : c;
  await l.route(`**/api/troupes/${troupe.id}/connectors`, async (route) => {
    const real = await (await route.fetch()).json();
    await route.fulfill({ json: real.map(discordOn) });
  });
  await l.route(`**/api/troupes/${troupe.id}/connectors/discord`, async (route) => {
    const body = route.request().postDataJSON();
    const chosen = Object.fromEntries(Object.entries(body.settings.channels as Record<string, string>).filter(([, c]) => c));
    saved = { ...saved, channels: chosen, test_channel: body.settings.test_channel };
    await route.fulfill({ json: discordOn({ kind: "discord", name: "Discord" }) });
  });
  await l.route(`**/api/troupes/${troupe.id}/discord`, (route) =>
    route.fulfill({
      json: {
        guild_id: "111",
        guild_name: "Court of Ash",
        channels,
        characters: [
          { id: ids["Cassius Thorne"], name: "Cassius Thorne" },
          { id: ids["Léontine Marsh"], name: "Léontine Marsh" },
        ],
        suggestions: { [ids["Léontine Marsh"]!]: "201", [ids["Cassius Thorne"]!]: "202" },
      },
    }),
  );
  // Characters whose results went to Discord only in test mode, and whether it is still on.
  let tried: string[] = [];
  let testMode = false;
  await l.route(`**/api/cycles/${cycle.id}/deliveries`, async (route) => {
    const real = await (await route.fetch()).json();
    const chosen = saved.channels as Record<string, string>;
    real.testing = testMode ? ["discord"] : [];
    real.participants = real.participants.map((p: { character_id: string }) => ({
      ...p,
      unreachable: chosen[p.character_id] ? [] : ["discord"],
      test_only: tried.includes(p.character_id) ? ["discord"] : [],
    }));
    await route.fulfill({ json: real });
  });
  let sentOn = 0;
  await l.route(`**/api/cycles/${cycle.id}/send-test-only`, async (route) => {
    sentOn += 1;
    await route.fulfill({ json: { delivered: 0, updated: 0, queued: 1 } });
  });

  // Nothing is chosen until staff use a suggestion.
  await l.goto(`/troupes/${troupe.id}/setup/troupe/connectors`);
  await expect(l.getByText("Connected to Court of Ash.")).toBeVisible();
  await expect(l.getByText("2 characters have no channel: Cassius Thorne, Léontine Marsh.", { exact: false })).toBeVisible();
  await expect(l.getByText("Suggested: #leontine-marsh")).toBeVisible();
  await expect(l.getByLabel("Discord channel for Léontine Marsh")).toHaveValue("");
  await l.getByRole("button", { name: "Use the suggestions" }).click();
  await expect(l.getByLabel("Discord channel for Léontine Marsh")).toHaveValue("201");
  await expect(l.getByLabel("Discord channel for Cassius Thorne")).toHaveValue("202");
  await expect(l.getByText("Not private")).toBeVisible();
  await expect(l.getByRole("button", { name: "Use the suggestions" })).toHaveCount(0);
  // Cassius's is a public channel: the lead takes it back, and it is offered again on its own.
  await l.getByLabel("Discord channel for Cassius Thorne").selectOption("");
  await expect(l.getByText("1 character has no channel: Cassius Thorne.", { exact: false })).toBeVisible();
  await expect(l.getByRole("button", { name: "Use #cassius for Cassius Thorne" })).toBeVisible();
  await l.getByLabel("Test channel", { exact: true }).selectOption("204");
  await l.getByRole("button", { name: "Save" }).click();
  await expect(l.getByText("Saved Discord")).toBeVisible();
  expect(saved.channels).toEqual({ [ids["Léontine Marsh"]!]: "201" });

  // Delivering names Cassius first, and goes ahead only when asked.
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/delivery`);
  const deliverCard = l.locator("section").filter({ has: l.getByRole("heading", { name: "Deliver results" }) });
  await expect(deliverCard.getByText(/ of 2 downtimes have every response written\.$/)).toBeVisible();
  // Their feeding, if the troupe asks for it, is unanswered: those go too.
  const partly = deliverCard.getByLabel("Also deliver the 2 partly written, with what's written so far");
  if (await partly.isVisible()) await partly.check();
  await deliverCard.getByRole("button", { name: "Deliver 2 downtimes" }).click();
  const warning = l.getByRole("region", { name: "Deliver anyway?" });
  await expect(warning.getByText("Some results won't go out on Discord")).toBeVisible();
  await expect(warning.getByText("Cassius Thorne: no Discord channel")).toBeVisible();
  await expect(warning.getByText(/Léontine/)).toHaveCount(0);
  await expect(warning.getByRole("link", { name: "Choose their channels" })).toHaveAttribute("href", `/troupes/${troupe.id}/setup/troupe/connectors`);
  await warning.getByRole("button", { name: "Cancel" }).click();
  await expect(warning).toHaveCount(0);
  await deliverCard.getByRole("button", { name: "Deliver 2 downtimes" }).click();
  await warning.getByRole("button", { name: "Deliver anyway" }).click();
  await expect(l.getByText("Delivered 2 downtimes.")).toBeVisible();
  await expect(warning).toHaveCount(0);

  // Léontine's results went only to the test channel. They wait while test mode is on,
  // and go to her channel only when the lead sends them.
  tried = [ids["Léontine Marsh"]!];
  testMode = true;
  await l.reload();
  const testOnly = deliverCard.getByRole("listitem").filter({ hasText: "Sent to the test channel only:" });
  await expect(testOnly).toContainText("Léontine Marsh");
  await expect(testOnly).not.toContainText("Cassius");
  await expect(deliverCard.getByText(/^Test mode is on\./)).toBeVisible();
  await expect(deliverCard.getByRole("button", { name: "Send to players' channels" })).toHaveCount(0);
  testMode = false;
  await l.reload();
  await deliverCard.getByRole("button", { name: "Send to players' channels" }).click();
  await expect(deliverCard.getByText("1 copy is on the way to players through the troupe's connectors.")).toBeVisible();
  expect(sentOn).toBe(1);
  // The page still polls; its fakes go quietly with it.
  await l.unrouteAll({ behavior: "ignoreErrors" });
});

/**
 * A player's own Discord channel (#1077). The e2e server has no Discord, so each browser is
 * shown the troupe's Discord connector as on, with a channel for the character; the choice
 * itself is the real one. The player turns their character's channel off on Account ›
 * Notifications, beside the line saying the troupe sends to Discord, and staff see that on
 * the connector screen.
 */
test("a player turns off their character's own Discord channel, and staff see it (#1077)", async ({ browser }) => {
  const custodian = await person(browser, "chanoff-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "chanoff-lead");
  const player = await person(browser, "chanoff-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupeName = `Own Channels ${run}`;
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const picks: Record<string, [string, number][]> = {
    attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
    focus_physicals: [["Strength", 1]],
    focus_mentals: [["Wits", 1]],
    focus_socials: [["Charisma", 1]],
    skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
    backgrounds: [["Fame", 3], ["Resources", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  };
  const { id: vesna } = await send(player.page, "POST", "/api/characters", { splat: "vampire", name: "Vesna Kral" });
  await send(player.page, "PUT", `/api/characters/${vesna}/traits`, { category: "clan", name: "Brujah", rating: null });
  for (const [category, list] of Object.entries(picks))
    await send(player.page, "PUT", `/api/characters/${vesna}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
  await send(player.page, "POST", `/api/characters/${vesna}/creation/complete`);
  const asked = await send(player.page, "POST", `/api/characters/${vesna}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);

  // The player's page, as with the troupe's Discord on: the switch sits under downtime
  // results, beside the troupe's line, once for results and quest news alike.
  const p = player.page;
  let on = true;
  type Settings = { groups: { topics: { name: string; troupes_send: unknown[] }[] }[] };
  const withDiscord = (page: Settings) => ({
    ...page,
    groups: page.groups.map((g) => ({
      ...g,
      topics: g.topics.map((t) =>
        ["downtime", "quests"].includes(t.name)
          ? {
              ...t,
              troupes_send: [
                {
                  troupe_id: troupe.id,
                  troupe_name: troupeName,
                  connectors: ["Discord"],
                  own_channels: t.name === "downtime" ? [{ character_id: vesna, character_name: "Vesna Kral", on }] : [],
                },
              ],
            }
          : t,
      ),
    })),
  });
  await p.route("**/api/notification-settings", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: withDiscord(await response.json()) });
  });
  await p.route("**/api/notification-settings/own-channel", async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    on = route.request().postDataJSON().on;
    await route.fulfill({ response, json: withDiscord(await response.json()) });
  });
  await p.goto("/account/notifications");
  const downtimes = p.getByRole("region", { name: "Downtimes" });
  await expect(downtimes.getByText(`${troupeName} also sends them to Discord: the troupe's choice.`)).toBeVisible();
  const own = downtimes.getByRole("switch", { name: `${troupeName}: post to Vesna Kral's own Discord channel` });
  await expect(own).toBeChecked();
  await expect(p.getByRole("switch", { name: /own Discord channel/ })).toHaveCount(1);
  await own.uncheck();
  await expect(p.getByText("Discord won't post to Vesna Kral's channel.")).toBeVisible();
  await expect(own).not.toBeChecked();
  await p.screenshot(shots("own-discord-channel"));

  // Staff see it on the connector screen, from the real choice.
  const l = lead.page;
  const settings = { guild_id: "111", guild_name: "Court of Ash", channels: { [vesna]: "201" }, test_channel: null };
  await l.route(`**/api/troupes/${troupe.id}/connectors`, async (route) => {
    const real = await (await route.fetch()).json();
    await route.fulfill({
      json: real.map((c: { kind: string }) => (c.kind === "discord" ? { ...c, unavailable: null, needs: [], enabled: true, mode: "alert", test_mode: false, settings } : c)),
    });
  });
  await l.route(`**/api/troupes/${troupe.id}/discord`, async (route) => {
    const real = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...real, guild_id: "111", guild_name: "Court of Ash", channels: [{ id: "201", name: "vesna-kral", category: "Players", private: true }], suggestions: {} },
    });
  });
  await l.goto(`/troupes/${troupe.id}/setup/troupe/connectors`);
  const row = l.getByRole("listitem").filter({ has: l.getByLabel("Discord channel for Vesna Kral") });
  await expect(row.getByText("Player turned it off")).toBeVisible();
  await expect(l.getByText(/A player can turn off what Horatio posts to their character's channel/)).toBeVisible();

  // Turned on again, the badge goes.
  await own.check();
  await expect(p.getByText("Discord posts to Vesna Kral's channel again.")).toBeVisible();
  await l.reload();
  await expect(l.getByLabel("Discord channel for Vesna Kral")).toHaveValue("201");
  await expect(row.getByText("Player turned it off")).toHaveCount(0);
  await l.unrouteAll({ behavior: "ignoreErrors" });
  await p.unrouteAll({ behavior: "ignoreErrors" });
});

/**
 * Sharing out a cycle's responses (#376): they come by character, each folding
 * away; filtered by who has them; and several ticked are assigned in one go.
 */
/**
 * Character channels Horatio makes (#855). The e2e server has no Discord, so the
 * browser is shown a connected server and Horatio's answers: staff switch it on,
 * confirm the member a player's typed username found, and the channel made joins
 * the character's choices; another character has no Discord to find.
 */
test("staff let Horatio make character channels, confirming a typed Discord username (#855)", async ({ browser }) => {
  const custodian = await person(browser, "mchan-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mchan-lead");
  await custodian.page.reload();
  const created = await custodian.page.request.post("/api/troupes", { headers: { "X-Horatio": "1" }, data: { name: `Managed Channels ${run}`, lead_handle: lead.handle } });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const troupe = await created.json();
  const l = lead.page;
  const settings = { guild_id: "111", guild_name: "Court of Ash", channels: {}, test_channel: null };
  // Answered here, not fetched, so a refetch at the end can't outlive the test.
  await l.route(`**/api/troupes/${troupe.id}/connectors`, (route) =>
    route.fulfill({ json: [{ kind: "discord", name: "Discord", unavailable: null, needs: [], enabled: true, mode: "alert", test_mode: false, settings }] }),
  );
  // What Horatio says of each character, as staff act.
  let on = false;
  const agnes: Record<string, unknown> = {
    status: "confirm",
    note: "@nightowl on the server has the username their player gave.",
    made: false,
    channel: null,
    discord: "typed",
    username: "nightowl",
    match: { username: "nightowl", display_name: "Owl", avatar: null },
  };
  const bram: Record<string, unknown> = { status: null, note: null, made: false, channel: null, discord: "none", username: null, match: null };
  await l.route(`**/api/troupes/${troupe.id}/discord`, (route) =>
    route.fulfill({
      json: {
        guild_id: "111",
        guild_name: "Court of Ash",
        channels: [
          { id: "203", name: "general", category: null, private: false, missing: [] },
          { id: "301", name: "agnes-wren", category: "Horatio · Characters", private: true, missing: [] },
        ],
        characters: [
          { id: "c-agnes", name: "Agnes Wren" },
          { id: "c-bram", name: "Bram Holt" },
        ],
        suggestions: {},
        managed: {
          on,
          staff_roles: ["800"],
          roles: [
            { id: "800", name: "sts" },
            { id: "801", name: "players" },
          ],
          lacks: [],
          can_invite: true,
          queued: 0,
          characters: { "c-agnes": agnes, "c-bram": bram },
          problems: [],
          checked_at: null,
          checking: false,
          syncing: 0,
        },
      },
    }),
  );
  const switched: unknown[] = [];
  await l.route(`**/api/troupes/${troupe.id}/discord/managed`, async (route) => {
    const body = route.request().postDataJSON();
    switched.push(body);
    on = body.on;
    await route.fulfill({ status: 204 });
  });
  await l.route(`**/api/troupes/${troupe.id}/discord/characters/c-agnes/match`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({ its_them: true });
    Object.assign(agnes, { status: "made", note: "Made #agnes-wren.", made: true, channel: "301", discord: "confirmed", match: null });
    await route.fulfill({ json: { status: "made", note: "Made #agnes-wren.", channel: "301" } });
  });
  await l.route(`**/api/troupes/${troupe.id}/discord/characters/c-bram/channel`, async (route) => {
    Object.assign(bram, { status: "no_discord", note: "Their player hasn't given Horatio a Discord username, or signed in with Discord." });
    await route.fulfill({ json: { status: "no_discord", note: bram.note, channel: null } });
  });

  await l.goto(`/troupes/${troupe.id}/setup/troupe/connectors`);
  const offer = l.getByRole("checkbox", { name: "Let Horatio make each character's private channel" });
  await expect(offer).not.toBeChecked();
  await expect(l.getByRole("button", { name: "Make a channel for Agnes Wren" })).toHaveCount(0);
  await offer.check();
  await expect(offer).toBeChecked();
  expect(switched).toEqual([{ on: true, staff_roles: ["800"] }]);
  await expect(l.getByRole("checkbox", { name: "@sts" })).toBeChecked();

  // The member her player's typed username found: a storyteller says it's them.
  const confirm = l.getByRole("group", { name: "Confirm Agnes Wren's player on Discord" });
  await expect(confirm).toContainText("Is @nightowl (Owl) Agnes Wren's player?");
  await confirm.getByRole("button", { name: "Yes, let them in" }).click();
  await expect(l.getByLabel("Discord channel for Agnes Wren")).toHaveValue("301");
  await expect(l.getByText("Made by Horatio")).toBeVisible();

  await l.getByRole("button", { name: "Make a channel for Bram Holt" }).click();
  await expect(l.getByText("Their player hasn't given Horatio a Discord username, or signed in with Discord.")).toBeVisible();
});

/**
 * Keeping Horatio's channels in step and checking them (#856). As above, the browser
 * is shown Horatio's answers: staff ask for a check, see what it found, and fix it.
 */
test("staff check the channels Horatio made, and fix what a check found (#856)", async ({ browser }) => {
  const custodian = await person(browser, "mkeep-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mkeep-lead");
  await custodian.page.reload();
  const created = await custodian.page.request.post("/api/troupes", { headers: { "X-Horatio": "1" }, data: { name: `Kept Channels ${run}`, lead_handle: lead.handle } });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const troupe = await created.json();
  const l = lead.page;
  const settings = { guild_id: "111", guild_name: "Court of Ash", channels: { "c-agnes": "301" }, test_channel: null };
  await l.route(`**/api/troupes/${troupe.id}/connectors`, (route) =>
    route.fulfill({ json: [{ kind: "discord", name: "Discord", unavailable: null, needs: [], enabled: true, mode: "alert", test_mode: false, settings }] }),
  );
  let checkedAt: string | null = null;
  let problems: Record<string, unknown>[] = [];
  await l.route(`**/api/troupes/${troupe.id}/discord`, (route) =>
    route.fulfill({
      json: {
        guild_id: "111",
        guild_name: "Court of Ash",
        channels: [{ id: "301", name: "agnes-wren", category: "Horatio · Characters", private: true, missing: [] }],
        characters: [{ id: "c-agnes", name: "Agnes Wren" }],
        suggestions: {},
        managed: {
          on: true,
          staff_roles: ["800"],
          roles: [{ id: "800", name: "sts" }],
          lacks: [],
          can_invite: true,
          queued: 0,
          characters: { "c-agnes": { status: "made", note: "Made #agnes-wren.", made: true, channel: "301", discord: "verified", username: null, match: null } },
          problems,
          checked_at: checkedAt,
          checking: false,
          syncing: 0,
        },
      },
    }),
  );
  await l.route(`**/api/troupes/${troupe.id}/discord/check`, async (route) => {
    // The worker checks, and finds Agnes's channel renamed by hand on Discord.
    checkedAt = new Date().toISOString();
    problems = [
      { key: "c-agnes:name", character_id: "c-agnes", name: "Agnes Wren", kind: "name", note: "Its channel #my-own-name was renamed on Discord.", fix: "fix", since: checkedAt },
    ];
    await route.fulfill({ status: 204 });
  });
  await l.route(`**/api/troupes/${troupe.id}/discord/characters/c-agnes/fix`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({ how: "fix" });
    problems = [];
    await route.fulfill({ json: { status: "made", note: "Horatio renamed #my-own-name to #agnes-wren.", channel: "301" } });
  });

  await l.goto(`/troupes/${troupe.id}/setup/troupe/connectors`);
  await expect(l.getByText("Not checked yet. Horatio checks once a day.")).toBeVisible();
  await l.getByRole("button", { name: "Check channels" }).click();
  await expect(l.getByText(/Last checked/)).toBeVisible();
  const found = l.getByRole("list", { name: "Problems with Horatio's channels" });
  await expect(found).toContainText("Agnes Wren: Its channel #my-own-name was renamed on Discord.");
  await found.getByRole("button", { name: "Fix: Agnes Wren: Its channel #my-own-name was renamed on Discord." }).click();
  await expect(l.getByRole("list", { name: "Problems with Horatio's channels" })).toHaveCount(0);
});

/**
 * The clan and discipline symbols as the server's emoji (#870). As above, the browser
 * is shown Horatio's answers: staff switch it on, see the server's room, choose the
 * troupe's clans and more than fits, and push them.
 */
test("staff add the clan and discipline symbols to the troupe's Discord server as emoji (#870)", async ({ browser }) => {
  const custodian = await person(browser, "memoji-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "memoji-lead");
  await custodian.page.reload();
  const created = await custodian.page.request.post("/api/troupes", { headers: { "X-Horatio": "1" }, data: { name: `Emoji Server ${run}`, lead_handle: lead.handle } });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const troupe = await created.json();
  const l = lead.page;
  const settings = { guild_id: "111", guild_name: "Court of Ash", channels: {}, test_channel: null };
  await l.route(`**/api/troupes/${troupe.id}/connectors`, (route) =>
    route.fulfill({ json: [{ kind: "discord", name: "Discord", unavailable: null, needs: [], enabled: true, mode: "alert", test_mode: false, settings }] }),
  );
  await l.route(`**/api/troupes/${troupe.id}/discord`, (route) =>
    route.fulfill({ json: { guild_id: "111", guild_name: "Court of Ash", channels: [], characters: [], suggestions: {}, managed: null } }),
  );
  const symbol = (key: string, group: string, label: string, name: string) => ({ key, group, label, name, added: null, other_style: false, status: null, note: null });
  const emoji = {
    on: false,
    style: "png_wb",
    own: false,
    fetched: true,
    lacks: [],
    room: { boost: 0, room: 50, used: 49 },
    symbols: [
      symbol("clan/brujah", "clan", "Brujah", "brujah"),
      symbol("clan/tremere", "clan", "Tremere", "tremere"),
      symbol("disc/sup/aus", "disc/sup", "Auspex (superior)", "aus_sup"),
    ],
    clans: ["clan/tremere"],
    disciplines: ["disc/sup/aus"],
    queued: 0,
  };
  await l.route(`**/api/troupes/${troupe.id}/discord/emoji`, async (route) => {
    if (route.request().method() === "PUT") {
      Object.assign(emoji, route.request().postDataJSON());
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: emoji });
  });
  const pushed: unknown[] = [];
  await l.route(`**/api/troupes/${troupe.id}/discord/emoji/push`, async (route) => {
    pushed.push(route.request().postDataJSON());
    await route.fulfill({ json: { adding: 2, removing: 0, fits: 1 } });
  });

  await l.goto(`/troupes/${troupe.id}/setup/troupe/connectors`);
  const offer = l.getByRole("checkbox", { name: "Let Horatio add the clan and discipline symbols to the server as emoji" });
  await expect(offer).not.toBeChecked();
  await offer.check();
  await expect(l.getByText("The server has 1 of 50 emoji slots free (Server Boost level 0).")).toBeVisible();
  await expect(l.getByRole("radio", { name: "White-bordered, as on the cards" })).toBeChecked();

  await l.getByRole("button", { name: "This troupe's clans" }).click();
  await l.getByRole("button", { name: "Disciplines in use" }).click();
  await expect(l.getByText(/1 of the 2 to add won't fit/)).toBeVisible();
  await l.getByRole("button", { name: "Add the chosen emoji" }).click();
  await expect.poll(() => pushed).toEqual([{ symbols: ["clan/tremere", "disc/sup/aus"], remove_others: false }]);
});

/**
 * Updating the bot's permissions on a server it's in already (#891). As above, the
 * browser is shown Horatio's answers, and Discord's add-bot screen is skipped: it
 * sends the storyteller straight back, as Discord does once they accept.
 */
test("staff update the Horatio bot's permissions on a server it's in already (#891)", async ({ browser }) => {
  const custodian = await person(browser, "mperm-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mperm-lead");
  await custodian.page.reload();
  const created = await custodian.page.request.post("/api/troupes", { headers: { "X-Horatio": "1" }, data: { name: `Bot Permissions ${run}`, lead_handle: lead.handle } });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const troupe = await created.json();
  const l = lead.page;
  const settings = { guild_id: "111", guild_name: "Court of Ash", channels: {}, test_channel: null };
  await l.route(`**/api/troupes/${troupe.id}/connectors`, (route) =>
    route.fulfill({ json: [{ kind: "discord", name: "Discord", unavailable: null, needs: [], enabled: true, mode: "alert", test_mode: false, settings }] }),
  );
  // A server that added the bot before Horatio asked for webhooks and emoji.
  let lacks = ["Manage Webhooks", "Create Expressions"];
  await l.route(`**/api/troupes/${troupe.id}/discord`, (route) =>
    route.fulfill({ json: { guild_id: "111", guild_name: "Court of Ash", channels: [], characters: [], suggestions: {}, managed: null, lacks } }),
  );
  let invited = 0;
  await l.route(`**/api/troupes/${troupe.id}/discord/invite`, async (route) => {
    invited += 1;
    lacks = [];
    await route.fulfill({ json: { url: `/troupes/${troupe.id}/setup/troupe/connectors?discord=updated` } });
  });

  await l.goto(`/troupes/${troupe.id}/setup/troupe/connectors`);
  await expect(l.getByText("The Horatio bot lacks Manage Webhooks and Create Expressions on this server", { exact: false })).toBeVisible();
  await expect(l.getByRole("link", { name: "What each is for" })).toHaveAttribute("href", /adding-the-horatio-bot/);
  await l.getByRole("button", { name: "Update the bot's permissions" }).click();

  await expect(l.getByText("Discord has updated the Horatio bot's permissions on the server.")).toBeVisible();
  await expect(l.getByText("Connected to Court of Ash.")).toBeVisible();
  await expect(l.getByRole("button", { name: "Update the bot's permissions" })).toHaveCount(0);
  expect(invited).toBe(1);
});

/**
 * A troupe's overflow servers (#1464). As above, the browser is shown Horatio's
 * answers, and Discord's add-bot screen is skipped: staff see how full each server
 * and Horatio category is, add an overflow server, put them in order and remove one.
 */
test("staff add, order and remove the troupe's overflow Discord servers (#1464)", async ({ browser }) => {
  const custodian = await person(browser, "mserv-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mserv-lead");
  await custodian.page.reload();
  const created = await custodian.page.request.post("/api/troupes", { headers: { "X-Horatio": "1" }, data: { name: `Overflow Servers ${run}`, lead_handle: lead.handle } });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const troupe = await created.json();
  const l = lead.page;
  const settings = { guild_id: "111", guild_name: "Court of Ash", channels: {}, test_channel: null };
  await l.route(`**/api/troupes/${troupe.id}/connectors`, (route) =>
    route.fulfill({ json: [{ kind: "discord", name: "Discord", unavailable: null, needs: [], enabled: true, mode: "alert", test_mode: false, settings }] }),
  );
  const server = (guild_id: string, name: string, channels: number) => ({ guild_id, name, main: false, channels, categories: [], lacks: [], problem: null, readd: false });
  let servers = [
    { ...server("111", "Court of Ash", 497), main: true, categories: [{ id: "10", name: "Horatio · Characters", channels: 50 }] },
    server("222", "Court of Ash II", 12),
  ];
  await l.route(`**/api/troupes/${troupe.id}/discord`, (route) =>
    route.fulfill({ json: { guild_id: "111", guild_name: "Court of Ash", channels: [], characters: [], suggestions: {}, managed: null, lacks: [], servers } }),
  );
  await l.route(`**/api/troupes/${troupe.id}/discord/servers/invite`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({ guild_id: null });
    servers = [...servers, server("333", "Court of Ash III", 3)];
    await route.fulfill({ json: { url: `/troupes/${troupe.id}/setup/troupe/connectors?discord=server_added` } });
  });
  const ordered: unknown[] = [];
  await l.route(`**/api/troupes/${troupe.id}/discord/servers`, async (route) => {
    const { order } = route.request().postDataJSON();
    ordered.push(order);
    servers = [servers[0]!, ...order.map((g: string) => servers.find((s) => s.guild_id === g)!)];
    await route.fulfill({ status: 204 });
  });
  await l.route(`**/api/troupes/${troupe.id}/discord/servers/222`, async (route) => {
    expect(route.request().method()).toBe("DELETE");
    servers = servers.filter((s) => s.guild_id !== "222");
    await route.fulfill({ status: 204 });
  });

  await l.goto(`/troupes/${troupe.id}/setup/troupe/connectors`);
  const list = l.getByRole("list", { name: "The troupe's Discord servers" });
  await expect(list).toContainText("Court of AshMain server497 of 500 channels");
  await expect(l.getByRole("list", { name: "Horatio's categories on Court of Ash" })).toHaveText("Horatio · Characters: 50 of 50 channels");
  await expect(list).toContainText("Court of Ash IIOverflow 112 of 500 channels");

  await l.getByRole("button", { name: "Add an overflow server" }).click();
  await expect(l.getByText("The overflow server is added. Horatio puts new channels there once the servers before it are full.")).toBeVisible();
  await expect(list).toContainText("Court of Ash IIIOverflow 23 of 500 channels");

  await list.getByRole("button", { name: "Move Court of Ash III up" }).click();
  await expect(list).toContainText("Court of Ash IIIOverflow 1");
  expect(ordered).toEqual([["333", "222"]]);
  await list.getByRole("button", { name: "Remove Court of Ash II", exact: true }).click();
  await expect(list.getByText("Court of Ash II", { exact: true })).toHaveCount(0);
  await expect(list).toContainText("Court of Ash IIIOverflow 1");
});

/**
 * The troupe's own channels under Connectors › Discord (#882), where News agencies
 * had them: the news and announcements channels, apart, and an agency's own. As
 * above, the browser is shown a connected server; the agency is real, and the News
 * agencies tab names its channel, with a link back to change it.
 */
test("staff choose the news, announcements and agency channels under Connectors › Discord (#882)", async ({ browser }) => {
  const custodian = await person(browser, "pchan-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "pchan-lead");
  await custodian.page.reload();
  const created = await custodian.page.request.post("/api/troupes", { headers: { "X-Horatio": "1" }, data: { name: `Post Channels ${run}`, lead_handle: lead.handle } });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const troupe = await created.json();
  const l = lead.page;
  const made = await l.request.post(`/api/troupes/${troupe.id}/agencies`, { headers: { "X-Horatio": "1" }, data: { name: "The Harbour Crier" } });
  expect(made.status(), await made.text()).toBeLessThan(300);
  const agency = await made.json();

  const settings = { guild_id: "111", guild_name: "Court of Ash", channels: {}, test_channel: null };
  await l.route(`**/api/troupes/${troupe.id}/connectors`, (route) =>
    route.fulfill({ json: [{ kind: "discord", name: "Discord", unavailable: null, needs: [], enabled: true, mode: "alert", test_mode: false, settings }] }),
  );
  await l.route(`**/api/troupes/${troupe.id}/discord`, (route) =>
    route.fulfill({ json: { guild_id: "111", guild_name: "Court of Ash", channels: [], characters: [], suggestions: {}, managed: null } }),
  );
  // The server's channels for posts, and what is chosen; the bot can't embed links in #crier-desk.
  const posts = {
    server: "Court of Ash",
    unavailable: null,
    channels: [
      { id: "301", name: "court-news", category: null, private: false, missing: [] },
      { id: "302", name: "announcements", category: null, private: false, missing: [] },
      { id: "303", name: "crier-desk", category: "News", private: false, missing: ["Embed Links"] },
    ],
    news: null as string | null,
    announcements: null as string | null,
    can_change: true,
  };
  const chosen: unknown[] = [];
  await l.route(`**/api/troupes/${troupe.id}/post-channels`, async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      chosen.push(body);
      if (body.kind === "news") posts.news = body.channel;
      else posts.announcements = body.channel;
    }
    await route.fulfill({ json: posts });
  });
  // The agency's own channel needs a connected server, so its change is answered here too.
  let own: string | null = null;
  const agencyChanges: unknown[] = [];
  await l.route(`**/api/agencies/${agency.id}`, async (route) => {
    const body = route.request().postDataJSON();
    agencyChanges.push(body);
    own = body.discord_channel;
    await route.fulfill({ json: { ...agency, discord_channel: own } });
  });
  await l.route(`**/api/troupes/${troupe.id}/agencies`, async (route) => {
    const real: { id: string }[] = await (await route.fetch()).json();
    await route.fulfill({ json: real.map((a) => (a.id === agency.id ? { ...a, discord_channel: own } : a)) });
  });

  await l.goto(`/troupes/${troupe.id}/setup/troupe/connectors`);
  const troupeChannels = l.getByRole("region", { name: "Channels for the whole troupe" });
  await troupeChannels.getByLabel("The troupe's news channel, on Court of Ash").selectOption("301");
  await expect(l.getByText("Channel chosen.")).toBeVisible();
  await troupeChannels.getByLabel("The troupe's announcements channel, on Court of Ash").selectOption("302");
  await expect.poll(() => chosen).toEqual([
    { kind: "news", channel: "301" },
    { kind: "announcement", channel: "302" },
  ]);
  await expect(troupeChannels.getByLabel("The troupe's news channel, on Court of Ash")).toHaveValue("301");
  await expect(troupeChannels.getByLabel("The troupe's announcements channel, on Court of Ash")).toHaveValue("302");

  // The agency posts to the news channel until it has its own; its name and colour go back unchanged.
  const agencyChannel = troupeChannels.getByLabel("The Harbour Crier's channel");
  await expect(agencyChannel).toHaveValue("");
  await agencyChannel.selectOption("303");
  await expect(l.getByText("The Harbour Crier's channel is chosen.")).toBeVisible();
  await expect.poll(() => agencyChanges).toEqual([{ name: "The Harbour Crier", description: "", colour: agency.colour, discord_channel: "303" }]);
  await expect(agencyChannel).toHaveValue("303");
  await expect(troupeChannels.getByText(/The Horatio bot lacks Embed Links in #crier-desk/)).toBeVisible();

  // News agencies no longer chooses channels: it names the agency's, with a link to change it.
  await l.goto(`/troupes/${troupe.id}/news/agencies`);
  const row = l.getByRole("row").filter({ hasText: "The Harbour Crier" });
  await expect(row).toContainText("#crier-desk");
  await expect(l.getByText("News on Discord")).toHaveCount(0);
  await row.getByRole("button", { name: "Actions for The Harbour Crier" }).click();
  await l.getByRole("menuitem", { name: "Edit…" }).click();
  await expect(l.getByRole("dialog", { name: "Edit The Harbour Crier" }).getByLabel("Discord channel")).toHaveCount(0);
  await l.keyboard.press("Escape");
  await row.getByRole("link", { name: "Edit in Connectors" }).click();
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupe.id}/setup/troupe/connectors$`));
  await expect(l.getByRole("region", { name: "Channels for the whole troupe" }).getByLabel("The Harbour Crier's channel")).toHaveValue("303");
  // A refetch still in a handler as the test ends would fail it when the page closes.
  await l.unrouteAll({ behavior: "ignoreErrors" });
});

test("staff share out a cycle's responses by character, and assign several in one go", async ({ browser }) => {
  const custodian = await person(browser, "bulkassign-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "bulkassign-lead");
  const narrator = await person(browser, "bulkassign-narr");
  const players = [await person(browser, "bulkassign-ana"), await person(browser, "bulkassign-bo")];
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Bulk Assignment ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  await send(lead.page, "PUT", `/api/troupes/${troupe.id}/staff`, { handle: narrator.handle, role: "narrator" });
  const picks: Record<string, [string, number][]> = {
    attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
    focus_physicals: [["Strength", 1]],
    focus_mentals: [["Wits", 1]],
    focus_socials: [["Charisma", 1]],
    skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
    backgrounds: [["Fame", 3], ["Resources", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  };
  const ids: string[] = [];
  for (const [player, name] of [
    [players[0]!, "Clementine"],
    [players[1]!, "Barnaby"],
  ] as const) {
    const { id } = await send(player.page, "POST", "/api/characters", { splat: "vampire", name });
    await send(player.page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
    for (const [category, list] of Object.entries(picks))
      await send(player.page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
    await send(player.page, "POST", `/api/characters/${id}/creation/complete`);
    const asked = await send(player.page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
    await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
    ids.push(id);
  }
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Sharing month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);
  for (const [i, player] of players.entries()) {
    const form = await send(player.page, "GET", `/api/characters/${ids[i]}/downtime`);
    const question = form.questions.find((q: { prompt: string }) => q.prompt === "Downtime action");
    const answers = [1, 2].map((slot) => ({ question_id: question.id, slot, body: `Errand ${slot} for ${i ? "Barnaby" : "Clementine"}.` }));
    await send(player.page, "PUT", `/api/characters/${ids[i]}/downtime/answers`, { answers });
    await send(player.page, "POST", `/api/characters/${ids[i]}/downtime/submit`);
  }

  // A long staff name and a long fill table name, which the choices of who has a response
  // and of a table to roll on carry: on a phone they keep to the screen (#945).
  await send(lead.page, "PUT", "/api/profile", { display_name: "Bartholomew Featherstonehaugh-Smythe of Port Halden", links: [] });
  await send(lead.page, "PUT", `/api/troupes/${troupe.id}/random-tables`, { name: "What the harbour whispers after midnight, by the old docks", entries: ["Nothing"] });

  // The responses come by character, each with how many are written; one folds away.
  const l = lead.page;
  const phone = test.info().project.name === "phone";
  const sideways = () => l.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (phone) await l.setViewportSize({ width: 375, height: 800 });
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/responses`);
  const clementine = l.getByRole("region", { name: "Clementine" });
  const barnaby = l.getByRole("region", { name: "Barnaby" });
  await expect(clementine.getByRole("button", { name: "Clementine 0 of 2 responses written" })).toBeVisible();
  await expect(l.getByLabel("Fill table").first().locator("option", { hasText: "What the harbour whispers" })).toHaveCount(1);
  await expect(l.getByLabel("Who has it").locator("option", { hasText: "Bartholomew Featherstonehaugh" })).toHaveCount(1);
  if (phone) expect(await sideways()).toBe(0);
  await expect(barnaby.getByLabel("Response to Barnaby")).toHaveCount(2);
  await barnaby.getByRole("button", { name: /^Barnaby/ }).click();
  await expect(barnaby.getByLabel("Response to Barnaby")).toHaveCount(0);
  await barnaby.getByRole("button", { name: /^Barnaby/ }).click();
  await expect(barnaby.getByLabel("Response to Barnaby")).toHaveCount(2);
  // The assignment list names each staff member's role.
  await expect(l.getByLabel("Assign to").first().locator("option", { hasText: "bulkassign-narr (Narrator)" })).toHaveCount(1);

  // All of Clementine's and one of Barnaby's, to the narrator, in one go.
  await clementine.getByLabel("Select all of Clementine's").check();
  await barnaby.getByLabel("Select Barnaby: Downtime action").first().check();
  const bar = l.getByRole("form", { name: "Assign selected" });
  await expect(bar.getByText("3 selected")).toBeVisible();
  if (phone) expect(await sideways()).toBe(0);
  await bar.getByLabel("Assign selected to").selectOption({ label: "bulkassign-narr (Narrator)" });
  await l.screenshot(shots("responses-bulk"));
  await bar.getByRole("button", { name: "Assign 3" }).click();
  await expect(l.getByText("3 responses now with bulkassign-narr.")).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expect(l.getByRole("button", { name: /^assigned \(3\)/i })).toBeVisible();

  // Filtered to the narrator's, the three show; the one left is still unassigned.
  await l.getByLabel("Who has it").selectOption({ label: "bulkassign-narr (Narrator)" });
  await expect(l.getByRole("textbox", { name: /^Response to / })).toHaveCount(3);
  await l.getByLabel("Who has it").selectOption({ label: "Unassigned" });
  await expect(l.getByRole("textbox", { name: /^Response to / })).toHaveCount(1);
  await expect(barnaby.getByLabel("Response to Barnaby")).toHaveCount(1);

  // The narrator has the three to write.
  const mine = await send(narrator.page, "GET", `/api/cycles/${cycle.id}/responses/mine`);
  expect(mine.map((m: { character_name: string }) => m.character_name)).toEqual(["Barnaby", "Clementine", "Clementine"]);

  // The cycle's archive (#1430): one response written, the other three waiting. Exporting
  // it changes nothing about the cycle.
  const responses = await send(l, "GET", `/api/cycles/${cycle.id}/responses`);
  const first = responses.find((r: { answer: string }) => r.answer === "Errand 1 for Barnaby.");
  await send(l, "PUT", `/api/responses/${first.id}`, { body: "Æthelflæd’s “gift” 🦇\n# not a heading" });
  const progress = await send(l, "GET", `/api/cycles/${cycle.id}/progress`);
  await onceAnswered(l, `/api/troupes/${troupe.id}/google-drive`, () => l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}`));
  const exporting = l.locator("section", { has: l.getByRole("heading", { name: "Export", exact: true }) });
  // With no Google Drive on this server, the card offers no Drive.
  await expect(exporting.getByRole("link", { name: "Download Markdown" })).toBeVisible();
  await expect(exporting.getByRole("button", { name: "Save to Google Drive" })).toHaveCount(0);
  const downloading = l.waitForEvent("download");
  await exporting.getByRole("link", { name: "Download Markdown" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(`bulk-assignment-${run}-sharing-month-downtime.md`);
  const { readFile } = await import("node:fs/promises");
  const markdown = await readFile(await download.path(), "utf8");
  expect(markdown).toContain("2 participants · 4 actions · 1 written · 3 waiting");
  expect(markdown.match(/\*\*Response: Waiting\*\*/g)).toHaveLength(3);
  expect(markdown).toContain("Æthelflæd’s “gift” 🦇\\\n\\# not a heading");

  // Unticked, the print view leaves the unanswered out and says how many.
  await exporting.getByLabel("Include unanswered actions").uncheck();
  await expect(exporting.getByText("They're left out, and the export says how many.")).toBeVisible();
  await exporting.getByRole("link", { name: "Print or save as PDF" }).click();
  await expect(l).toHaveURL(new RegExp(`/print/cycles/${cycle.id}\\?include_unanswered=false$`));
  await expect(l.getByRole("note")).toHaveText("3 unanswered actions are left out of this export.");
  await expect(l.getByRole("region", { name: "Barnaby" }).getByText("1 unanswered action left out.")).toBeVisible();
  await expect(l.getByText(/Æthelflæd’s “gift” 🦇/)).toBeVisible();
  await expect(l.getByText("Waiting", { exact: true })).toHaveCount(0);
  // Ticked again here, each shows as Waiting.
  await l.getByLabel("Include unanswered actions").check();
  await expect(l.getByText("Waiting", { exact: true })).toHaveCount(3);
  await expect(l.getByRole("note")).toHaveCount(0);
  await l.screenshot(shots("cycle-archive-print"));
  if (!phone) {
    await l.emulateMedia({ media: "print" });
    const pdf = await l.pdf({ path: "test-results/screens/cycle-archive.pdf", preferCSSPageSize: true });
    expect(pdfPages(pdf).count).toBeGreaterThanOrEqual(1);
    await l.emulateMedia({ media: "screen" });
  }
  await expect(l.getByRole("button", { name: "Print or save as PDF" })).toBeVisible();
  expect(await send(l, "GET", `/api/cycles/${cycle.id}/progress`)).toEqual(progress);
  // Narrators can't read the staff archive.
  expect((await narrator.page.request.get(`/api/cycles/${cycle.id}/archive`)).status()).toBe(403);
});

/**
 * An action aimed at another character (#507): its player picks whom, staff see it
 * on the cycle's Aimed at tab with a link to its response, and the character it is
 * aimed at never learns of it.
 */
test("a player aims an action at another character, and only staff see who", async ({ browser }) => {
  const custodian = await person(browser, "dtaim-cust");
  const lead = await person(browser, "dtaim-lead");
  const bramPlayer = await person(browser, "dtaim-bram");
  const agnesPlayer = await person(browser, "dtaim-agnes");
  const { troupe, bram, agnes, cycle, open } = await feedingTroupe(custodian, lead, bramPlayer, `Aimed Night ${run}`, agnesPlayer);
  await open();

  const b = bramPlayer.page;
  await b.goto(`/characters/${bram}/downtime`);
  const actions = b.locator("section").filter({ has: b.getByRole("heading", { name: "Downtime action" }) });
  await actions.getByRole("button", { name: /^Add an action/ }).click();
  await actions.getByRole("radio", { name: /^Investigate/ }).click();
  await actions.getByRole("textbox", { name: "Downtime action" }).fill("Follow Agnes home from Elysium.");
  await actions.getByLabel("Aimed at").selectOption({ label: "Agnes" });
  await expect(actions.getByRole("button", { name: "No longer aimed at Agnes" })).toBeVisible();
  await expect(actions.getByText("They don't learn who aimed it at them.", { exact: false })).toBeVisible();
  await b.screenshot(shots("downtime-aimed"));
  await b.getByRole("button", { name: "Submit downtime" }).click();
  await expect(b.getByText("Submitted", { exact: true })).toBeVisible();

  // Staff see it under Agnes, and follow it to its response.
  const l = lead.page;
  await l.goto(`/troupes/${troupe}/downtimes/${cycle}/aimed`);
  const atAgnes = l.getByRole("region", { name: "Aimed at Agnes" });
  await expect(atAgnes.getByText("Follow Agnes home from Elysium.")).toBeVisible();
  await expect(atAgnes.getByText("Bram", { exact: true })).toBeVisible();
  await l.screenshot(shots("cycle-aimed"));
  await atAgnes.getByRole("link", { name: /^Response/ }).click();
  await expect(l).toHaveURL(/\/responses#response-/);
  await expect(l.getByRole("note").filter({ hasText: "Aimed at Agnes" })).toBeVisible();

  // Agnes's player learns nothing of it.
  const a = agnesPlayer.page;
  const refused = await a.request.get(`/api/cycles/${cycle}/aimed`);
  expect(refused.status()).toBe(403);
  await a.goto(`/characters/${agnes}/downtime`);
  await expect(a.getByRole("heading", { name: "Downtime action" })).toBeVisible();
  await expect(a.getByText("Follow Agnes", { exact: false })).toHaveCount(0);
});

/**
 * NPCs as targets (#1362): the list offers those the Who's Who shows players, never a
 * secret one, and someone not listed is named in words for staff to link to whom they
 * mean. The player never learns whom.
 */
test("a player aims at a listed NPC and someone not listed, and staff link the words", async ({ browser }) => {
  const custodian = await person(browser, "dtnpc-cust");
  const lead = await person(browser, "dtnpc-lead");
  const bramPlayer = await person(browser, "dtnpc-bram");
  const agnesPlayer = await person(browser, "dtnpc-agnes");
  const { troupe, bram, cycle, open, send } = await feedingTroupe(custodian, lead, bramPlayer, `Masked Court ${run}`, agnesPlayer);
  await open();
  const l = lead.page;
  const harpy = await send(l, "POST", `/api/troupes/${troupe}/npcs`, { name: "Harpy Lisette", wizard: false });
  await send(l, "PUT", `/api/troupes/${troupe}/npcs/${harpy.id}/whos-who`, { listed: true });
  await send(l, "POST", `/api/troupes/${troupe}/npcs`, { name: "Secret Ghoul", wizard: false });

  const b = bramPlayer.page;
  await b.goto(`/characters/${bram}/downtime`);
  const actions = b.locator("section").filter({ has: b.getByRole("heading", { name: "Downtime action" }) });
  await actions.getByRole("button", { name: /^Add an action/ }).click();
  await actions.getByRole("radio", { name: /^Investigate/ }).click();
  await actions.getByRole("textbox", { name: "Downtime action" }).fill("Ask after the Harpy's new friend.");
  const aimedAt = actions.getByLabel("Aimed at", { exact: true });
  await expect(aimedAt.locator("option", { hasText: "Secret Ghoul" })).toHaveCount(0);
  await aimedAt.selectOption({ label: "Harpy Lisette" });
  await aimedAt.selectOption({ label: "Someone not listed…" });
  await actions.getByLabel("Who you mean").fill("  the man from the docks ");
  await actions.getByRole("button", { name: "Add", exact: true }).click();
  await expect(actions.getByRole("button", { name: "No longer aimed at “the man from the docks”" })).toBeVisible();
  await expect(actions.getByText("Your storytellers work out who you mean", { exact: false })).toBeVisible();
  await b.screenshot(shots("downtime-aimed-not-listed"));
  await b.getByRole("button", { name: "Submit downtime" }).click();
  await expect(b.getByText("Submitted", { exact: true })).toBeVisible();

  // Staff see the words first, and say whom they mean: any character, listed or not.
  await l.goto(`/troupes/${troupe}/downtimes/${cycle}/aimed`);
  await expect(l.getByRole("region", { name: "Aimed at Harpy Lisette" }).getByText("Ask after the Harpy's new friend.")).toBeVisible();
  const notListed = l.getByRole("region", { name: "Someone not listed" });
  await expect(notListed.getByText("aimed at “the man from the docks”", { exact: false })).toBeVisible();
  await l.screenshot(shots("cycle-aimed-not-listed"));
  await notListed.getByLabel("Who they mean by “the man from the docks”").selectOption({ label: "Secret Ghoul (NPC)" });
  const atGhoul = l.getByRole("region", { name: "Aimed at Secret Ghoul" });
  await expect(atGhoul.getByText("Ask after the Harpy's new friend.")).toBeVisible();
  await expect(notListed).toHaveCount(0);
  await atGhoul.getByRole("link", { name: /^Response/ }).click();
  await expect(l.getByRole("note").filter({ hasText: "“the man from the docks” (Secret Ghoul)" })).toBeVisible();

  // Bram still sees only his own words.
  await b.reload();
  await expect(b.getByText("the man from the docks", { exact: false }).first()).toBeVisible();
  await expect(b.getByText("Secret Ghoul")).toHaveCount(0);
});

/**
 * Investigating an Alternate Identity (Vol. II Issue 1 p. 88, #1376): over two cycles a
 * player aims actions at a character with a 2-dot identity. Staff count each toward it;
 * on the second there are enough to test, and staff record the cover broken. Only staff
 * ever see the tally: the investigator's results hold only staff's words.
 */
test("staff count aimed actions toward an Alternate Identity over two cycles, and break its cover (#1376)", async ({ browser }) => {
  const custodian = await person(browser, "dtident-cust");
  const lead = await person(browser, "dtident-lead");
  const bramPlayer = await person(browser, "dtident-bram");
  const agnesPlayer = await person(browser, "dtident-agnes");
  const { troupe, bram, agnes, cycle, open, send } = await feedingTroupe(custodian, lead, bramPlayer, `Hidden Faces ${run}`, agnesPlayer);
  const l = lead.page;
  await send(l, "POST", `/api/characters/${agnes}/give`, {
    category: "backgrounds",
    name: "Alternate Identity",
    detail: "Mr Smith",
    rating: 2,
    free: true,
    reason: "Her cover",
  });
  await open();

  const b = bramPlayer.page;
  // Bram's action at Agnes, submitted; its response's card.
  const investigate = async (cycleId: string, text: string) => {
    const form = await send(b, "GET", `/api/characters/${bram}/downtime`);
    const general = form.questions.find((q: { prompt: string }) => q.prompt === "Downtime action").id;
    await send(b, "PUT", `/api/characters/${bram}/downtime/answers`, {
      answers: [{ question_id: general, slot: 1, body: text, structured: { aimed_at: [agnes] } }],
    });
    await send(b, "POST", `/api/characters/${bram}/downtime/submit`);
    const responses = await send(l, "GET", `/api/cycles/${cycleId}/responses`);
    const id = responses.find((r: { answer: string }) => r.answer === text).id;
    await l.goto(`/troupes/${troupe}/downtimes/${cycleId}/responses`);
    return l.locator(`#response-${id}`);
  };
  const count = async (card: ReturnType<Page["locator"]>) => {
    await card.getByRole("button", { name: "Counts as investigating an identity…" }).click();
    const form = card.getByRole("form", { name: "Count as investigating an identity" });
    await form.getByLabel("Agnes's identity").selectOption({ label: "Mr Smith (2 dots)" });
    await form.getByRole("button", { name: "Count it" }).click();
  };

  const first = await investigate(cycle, "Dig through the county records for Agnes.");
  await count(first);
  const counted = first.getByRole("region", { name: "Investigating an identity" });
  await expect(counted.getByText("Agnes's Mr Smith (2 dots): this counts for 1 action; 1 of 2 spent so far.")).toBeVisible();
  await expect(counted.getByText("Enough to test")).toHaveCount(0);
  await send(l, "POST", `/api/cycles/${cycle}/close`, { add_to_ceiling: false });
  await send(l, "POST", `/api/cycles/${cycle}/complete`);

  const now = Date.now();
  const next = await send(l, "POST", `/api/troupes/${troupe}/cycles`, {
    name: "Second month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(l, "POST", `/api/cycles/${next.id}/open`);
  const second = await investigate(next.id, "Ask at the bank where Mr Smith's money comes from.");
  await count(second);
  const ready = second.getByRole("region", { name: "Investigating an identity" });
  await expect(ready.getByText("2 of 2 spent so far", { exact: false })).toBeVisible();
  await expect(ready.getByText("Enough to test")).toBeVisible();
  await expect(ready.getByText("Bram: Mental 3 + Investigation 1 = 4, against Agnes: Mental 3 + Subterfuge 0 = 3.", { exact: false })).toBeVisible();
  await l.screenshot(shots("response-identity-investigation"));
  await ready.getByRole("button", { name: "It's broken" }).click();
  await expect(ready.getByText("Cover broken")).toBeVisible();
  await expect(ready.getByText("Tested in Second month: the cover was broken after 2 actions.")).toBeVisible();
  await second.getByRole("textbox", { name: "Response to Bram" }).fill("The bank's ledgers lead to a woman who signs as Agnes.");
  await second.getByRole("button", { name: "Save response" }).click();

  // The Aimed at tab shows it beside the action, and Agnes's sheet marks the identity, for staff.
  await l.goto(`/troupes/${troupe}/downtimes/${next.id}/aimed`);
  await expect(l.getByRole("region", { name: "Aimed at Agnes" }).getByText("the cover was broken after 2 actions", { exact: false })).toBeVisible();
  await l.goto(`/characters/${agnes}`);
  await expect(l.getByLabel("About Mr Smith").getByText("Its cover was broken by Bram in Second month.")).toBeVisible();
  const a = agnesPlayer.page;
  await a.goto(`/characters/${agnes}`);
  await expect(a.getByLabel("About Mr Smith")).toBeVisible();
  await expect(a.getByText("Its cover was broken", { exact: false })).toHaveCount(0);

  // Bram's results hold staff's words and nothing of the tally.
  await send(l, "POST", `/api/cycles/${next.id}/close`, { add_to_ceiling: false });
  await send(l, "POST", `/api/cycles/${next.id}/deliver`, { partial: true });
  const results = await send(b, "GET", `/api/characters/${bram}/downtime/results`);
  const message = results.map((r: { message: string }) => r.message).join("\n");
  expect(message).toContain("The bank's ledgers lead to a woman who signs as Agnes.");
  expect(message).not.toMatch(/investigat|Mr Smith's cover|Enough to test|Subterfuge/i);
  await b.goto(`/characters/${bram}/results`);
  await expect(b.getByText("The bank's ledgers lead to a woman who signs as Agnes.")).toBeVisible();
  await expect(b.getByText("Enough to test")).toHaveCount(0);
});

/**
 * A project over two cycles (#507): the player proposes it, staff confirm it, and
 * each completed cycle counts the actions spent on it until it finishes.
 */
test("a project a player proposes advances over two cycles until it finishes", async ({ browser }) => {
  const custodian = await person(browser, "dtproj-cust");
  const lead = await person(browser, "dtproj-lead");
  const player = await person(browser, "dtproj-player");
  const { troupe, bram, cycle, send } = await feedingTroupe(custodian, lead, player, `Long Study ${run}`);
  const p = player.page;
  const l = lead.page;

  await p.goto(`/characters/${bram}/downtime`);
  const projects = p.locator("section").filter({ has: p.getByRole("heading", { name: "Projects" }) });
  await projects.getByRole("button", { name: "Propose a project" }).click();
  const form = projects.getByRole("form", { name: "Propose a project" });
  await form.getByLabel("Kind").selectOption({ label: "Research" });
  await form.getByLabel("Name").fill("The Book of Nod");
  await form.getByLabel("Actions it takes").fill("2");
  await form.getByRole("button", { name: "Propose it" }).click();
  const book = projects.getByRole("listitem", { name: "The Book of Nod" });
  await expect(book.getByText("Proposed")).toBeVisible();

  // Staff confirm it from the cycle's Projects tab.
  await l.goto(`/troupes/${troupe}/downtimes/${cycle}/projects`);
  const theirs = l.getByRole("listitem", { name: "Bram: The Book of Nod" });
  await theirs.getByRole("button", { name: "Confirm" }).click();
  await expect(theirs.getByText("Under way")).toBeVisible();

  // An action counts toward it; completing the cycle counts it.
  const spend = async (text: string) => {
    await p.goto(`/characters/${bram}/downtime`);
    const actions = p.locator("section").filter({ has: p.getByRole("heading", { name: "Downtime action" }) });
    await actions.getByRole("button", { name: /^Add an action/ }).click();
    await actions.getByRole("radio", { name: /^Narrative/ }).click();
    await actions.getByRole("textbox", { name: "Downtime action" }).fill(text);
    await actions.getByLabel("Counts toward").selectOption({ label: "The Book of Nod" });
    await p.getByRole("button", { name: "Submit downtime" }).click();
    await expect(p.getByText("Submitted", { exact: true })).toBeVisible();
  };
  await spend("Read the first fragments by candlelight.");
  await l.reload();
  await expect(theirs.getByText("1 action toward it this cycle so far.")).toBeVisible();
  await l.screenshot(shots("cycle-projects"));
  await send(l, "POST", `/api/cycles/${cycle}/close`, { add_to_ceiling: false });
  await send(l, "POST", `/api/cycles/${cycle}/complete`);
  await p.goto(`/characters/${bram}/downtime`);
  await expect(book.getByText("1 of 2 actions")).toBeVisible();

  const now = Date.now();
  const next = await send(l, "POST", `/api/troupes/${troupe}/cycles`, {
    name: "Second month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(l, "POST", `/api/cycles/${next.id}/open`);
  await spend("Read the rest.");
  await send(l, "POST", `/api/cycles/${next.id}/close`, { add_to_ceiling: false });
  await send(l, "POST", `/api/cycles/${next.id}/complete`);
  await p.goto(`/characters/${bram}/downtime`);
  await expect(book.getByText("2 of 2 actions")).toBeVisible();
  await expect(book.getByText("Finished")).toBeVisible();
  await p.screenshot(shots("downtime-projects"));
});

/**
 * Projects and quests (#615): while the troupe runs quests, the project form points
 * a goal with things to gather and tests to pass at a quest request, and staff can
 * make a proposed Research project one. Each project shows its kind.
 */
test("the project form points at quests while the troupe runs them, and a project shows its kind", async ({ browser }) => {
  const custodian = await person(browser, "dtpq-cust");
  const lead = await person(browser, "dtpq-lead");
  const player = await person(browser, "dtpq-player");
  const { troupe, bram, send } = await feedingTroupe(custodian, lead, player, `Quest Or Project ${run}`);
  const p = player.page;
  const l = lead.page;
  const projects = p.locator("section").filter({ has: p.getByRole("heading", { name: "Projects" }) });
  const proposing = async () => {
    await p.goto(`/characters/${bram}/downtime`);
    await projects.getByRole("button", { name: "Propose a project" }).click();
    return projects.getByRole("form", { name: "Propose a project" });
  };

  // Quests off: no such line.
  let form = await proposing();
  await expect(form.getByLabel("Kind")).toBeVisible();
  await expect(form.getByText("is a quest, not a project")).toHaveCount(0);

  await send(l, "PUT", `/api/troupes/${troupe}/quest-settings`, { enabled: true, requests_per_cycle: 1 });
  form = await proposing();
  await expect(form.getByRole("note")).toContainText("A goal with things to gather and tests to pass is a quest, not a project");
  await expect(form.getByRole("link", { name: "ask for one on the Quests tab" })).toHaveAttribute("href", `/characters/${bram}/quests`);
  await form.getByLabel("Kind").selectOption({ label: "Research" });
  await form.getByLabel("Name").fill("Locate the Nosferatu primogen");
  await form.getByLabel("Actions it takes").fill("6");
  await form.getByRole("button", { name: "Propose it" }).click();
  const locate = projects.getByRole("listitem", { name: "Locate the Nosferatu primogen" });
  await expect(locate.getByText("Research · 0 of 6 actions")).toBeVisible();

  // Staff: the line points at the troupe's Quests tab, and they make the project a quest request.
  await l.goto(`/characters/${bram}/projects`);
  const theirs = l.locator("section").filter({ has: l.getByRole("heading", { name: "Projects" }) });
  await theirs.getByRole("button", { name: "Start a project" }).click();
  const starting = theirs.getByRole("form", { name: "Start a project" });
  await expect(starting.getByRole("link", { name: "build one on the troupe's Quests tab" })).toHaveAttribute("href", `/troupes/${troupe}/quests`);
  const item = theirs.getByRole("listitem", { name: "Locate the Nosferatu primogen" });
  await item.getByRole("button", { name: "Make it a quest request instead" }).click();
  await expect(item.getByText("Stopped")).toBeVisible();

  await p.goto(`/characters/${bram}/quests`);
  await expect(p.getByText("Locate the Nosferatu primogen")).toBeVisible();
});

/**
 * Running a cycle: staff add a character accepted after it opened, find who
 * hasn't submitted, and remind them, which their player sees in the bell.
 */
test("staff add a character to an open cycle, filter to those not submitted, and remind them", async ({ browser }) => {
  const custodian = await person(browser, "dtchase-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dtchase-lead");
  const ivy = await person(browser, "dtchase-ivy");
  const wren = await person(browser, "dtchase-wren");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupeName = `Chasing Court ${run}`;
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  /** A finished character whose home troupe this is. */
  const member = async (page: Page, name: string) => {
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
  const ivyThorne = await member(ivy.page, "Ivy Thorne");
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Chase month",
    closes_at: new Date(now + 7.5 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9.5 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);
  await send(ivy.page, "POST", `/api/characters/${ivyThorne}/downtime/submit`);
  // Tobias is accepted after the cycle opened, so he isn't taking part yet.
  const tobias = await member(wren.page, "Tobias Wren");

  // The list of cycles says when each is due and how far it has got; the form
  // for the next waits behind a button while this one runs.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/downtimes`);
  const row = l.getByRole("link", { name: /Chase month/ });
  await expect(row.getByText(/^Due [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}( \d{4})?, \d{1,2}:\d{2} [ap]m · 1 of 1 submitted$/)).toBeVisible();
  await expect(l.getByRole("heading", { name: "New cycle" })).toHaveCount(0);
  await expect(l.getByRole("button", { name: "New cycle" })).toBeVisible();
  await l.screenshot(shots("troupe-cycles"));
  await row.click();

  // The cycle opens inside its troupe, under Downtimes › Cycles (#776), and while
  // open its progress is who has submitted.
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupe.id}/downtimes/${cycle.id}$`));
  await expect(l.getByRole("heading", { level: 1, name: troupeName })).toBeVisible();
  await expectTabOpen(l, "Between games", "Downtimes");
  await expect(l.getByRole("heading", { level: 2, name: "Chase month" })).toBeVisible();
  await expect(l).toHaveTitle(`Overview · Chase month · Downtimes · ${troupeName} · Horatio`);
  await expectPartOpen(l, "Overview", "Cycle");
  await expect(l.getByText("1 of 1 submitted")).toBeVisible();
  await expect(l.getByRole("progressbar", { name: "Submitted" })).toBeVisible();
  await expect(l.getByText(/^7 days left · accepted until [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}( \d{4})?, \d{1,2}:\d{2} [ap]m$/)).toBeVisible();
  await expect(l.getByText("By who")).toHaveCount(0);
  await l.screenshot(shots("cycle-overview-open"));

  // Staff add Tobias from Participants.
  await pagePart(l, "Participants", "Cycle");
  await expect(l.getByText("1 submitted", { exact: true })).toBeVisible();
  await expect(l).toHaveTitle(`Participants · Chase month · Downtimes · ${troupeName} · Horatio`);
  await l.getByRole("button", { name: "Add a character" }).click();
  const adding = l.getByRole("region", { name: "Add a character" });
  await adding.getByLabel("Character").selectOption({ label: `Tobias Wren (@${wren.handle})` });
  await adding.getByRole("button", { name: "Add to the cycle" }).click();
  await expect(l.getByText("Added Tobias Wren to Chase month.")).toBeVisible();
  await expect(l.getByText("1 submitted · 1 not started")).toBeVisible();
  await expect(l.getByRole("row", { name: new RegExp(`Tobias Wren.*@${wren.handle}.*Not started`) })).toBeVisible();

  // Filtered to those not submitted, only Tobias is left; the overview links straight here.
  await l.getByRole("radio", { name: "Not submitted (1)" }).click();
  await expect(l).toHaveURL(/participants\?show=not-submitted$/);
  await expect(l.getByRole("row", { name: /Tobias Wren/ })).toBeVisible();
  await expect(l.getByRole("row", { name: /Ivy Thorne/ })).toHaveCount(0);
  await pagePart(l, "Overview", "Cycle");
  await l.getByRole("link", { name: "See who hasn't submitted" }).click();
  await expect(l.getByRole("radio", { name: "Not submitted (1)" })).toHaveAttribute("aria-checked", "true");

  // An old link from before the cycle moved inside its troupe, in a bookmark or an
  // old notice, lands on the same tab of it (#776).
  await l.goto(`/cycles/${cycle.id}/participants?show=not-submitted`);
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupe.id}/downtimes/${cycle.id}/participants\\?show=not-submitted$`));
  await expect(l.getByRole("radio", { name: "Not submitted (1)" })).toHaveAttribute("aria-checked", "true");

  // Reminding says first who it reaches.
  await l.getByRole("button", { name: "Remind those not submitted" }).click();
  const reminding = l.getByRole("region", { name: "Remind players?" });
  await expect(reminding.getByText("Remind 1 player?")).toBeVisible();
  await expect(reminding.getByText("Tobias Wren isn't submitted.")).toBeVisible();
  await l.screenshot(shots("cycle-participants-remind"));
  await reminding.getByRole("button", { name: "Yes, remind 1 player" }).click();
  await expect(l.getByText("Reminded 1 player.")).toBeVisible();
  await expect(l.getByText(/^Last reminded .* by dtchase-lead, 1 player\.$/)).toBeVisible();
  await l.getByRole("radio", { name: "All (2)" }).click();
  await l.screenshot(shots("cycle-participants"));

  // Tobias's player has it in the bell, and it leads to his downtime.
  const w = wren.page;
  await w.reload();
  await w.getByRole("button", { name: "Notifications, 1 waiting" }).click();
  await w.getByRole("button", { name: /Tobias Wren's downtime for Chase month isn't submitted yet/ }).click();
  await expect(w).toHaveURL(new RegExp(`/characters/${tobias}/downtime$`));
});

test("an NPC assigned to a narrator joins the open cycle, and the narrator fills in its downtime (#1361)", async ({ browser }) => {
  const custodian = await person(browser, "dtassign-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dtassign-lead");
  const nadia = await person(browser, "dtassign-nadia");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupeName = `Court of Lent Shadows ${run}`;
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  await send(lead.page, "PUT", `/api/troupes/${troupe.id}/staff`, { handle: nadia.handle, role: "narrator" });
  const npc = await send(lead.page, "POST", `/api/troupes/${troupe.id}/npcs`, { name: "Corin Vale", wizard: false });
  await send(lead.page, "PUT", `/api/characters/${npc.id}/npc/ratings`, { category: "backgrounds", name: "Influences: The Elite", rating: 2 });
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Shadow month",
    closes_at: new Date(now + 7.5 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9.5 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);
  // No one takes part yet. Assigned while the cycle is open, Corin joins it at once.
  const me = await send(nadia.page, "GET", "/api/auth/me");
  await send(lead.page, "POST", `/api/troupes/${troupe.id}/npc-assignments`, { character_id: npc.id, user_id: me.id });

  // The narrator finds its downtime due beside its sheet, and fills in the whole form.
  const n = nadia.page;
  await n.goto(`/characters/${npc.id}`);
  await expect(n.getByText("Assigned to you by its troupe's staff to view and play.")).toBeVisible();
  await characterTab(n, "Downtime");
  await expect(n).toHaveURL(new RegExp(`/characters/${npc.id}/downtime$`));
  await n.getByRole("button", { name: /Add an action/ }).first().click();
  await n.getByRole("radio", { name: /^Narrative/ }).click();
  await n.getByLabel("Downtime action").fill("Watch the harbour master's office.");
  const influence = n.locator("section").filter({ has: n.getByRole("heading", { name: "Elite influence action" }) });
  await influence.getByRole("button", { name: /Add an action/ }).click();
  await influence.getByLabel("Elite influence action").fill("Lean on the port authority.");
  await influence.getByLabel("Action", { exact: true }).selectOption({ index: 1 });
  // An NPC earns no XP for it, and keeps no projects.
  await expect(n.getByText(/Submitting it earns/)).toHaveCount(0);
  await expect(n.getByRole("heading", { name: "Projects" })).toHaveCount(0);
  await n.screenshot(shots("npc-downtime"));
  await n.getByRole("button", { name: "Submit downtime" }).click();
  await expect(n.getByText("Submitted", { exact: true })).toBeVisible();

  // Staff see it marked NPC, with who plays it, on Participants and on its responses.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/participants`);
  await expect(l.getByRole("row", { name: new RegExp(`Corin Vale.*NPC.*@${nadia.handle}.*Submitted`) })).toBeVisible();
  await l.screenshot(shots("cycle-participants-npc"));
  await pagePart(l, "Responses", "Cycle");
  await expect(l.getByText(`(NPC, played by @${nadia.handle})`).first()).toBeVisible();
});

test("a cycle's parts are one list down the side on a wide screen, behind one button on a phone (#1219)", async ({ browser }) => {
  const custodian = await person(browser, "cyclepart-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "cyclepart-lead", { viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: data ?? {} });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const troupeName = `Cycle Parts ${run}`;
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Picking month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  const l = lead.page;
  // Player Nominations on, for every part a cycle can have.
  await switchFeature(l, troupe.id, "Player Nominations", true);
  const base = `/troupes/${troupe.id}/downtimes/${cycle.id}`;
  const parts = ["Overview", "Form", "Participants", "Feeding", "Responses", "My work", "Aimed at", "Projects", "Delivery", "Nominations"];

  // On a desktop: the parts in one column down the left, one line each, the open part beside them.
  await l.goto(base);
  const list = l.locator("main").getByRole("navigation", { name: "Cycle", exact: true });
  await expect(list.getByRole("link")).toHaveText(parts);
  await expect(list.getByRole("button")).toBeHidden();
  await expect(list.getByRole("link", { name: "Overview", exact: true })).toHaveAttribute("aria-current", "page");
  const boxes = await Promise.all((await list.getByRole("link").all()).map(async (link) => (await link.boundingBox())!));
  for (const [i, box] of boxes.entries()) {
    expect(box.x).toBe(boxes[0]!.x);
    expect(box.height).toBeLessThan(40);
    if (i > 0) expect(box.y).toBeGreaterThan(boxes[i - 1]!.y + boxes[i - 1]!.height - 1);
  }
  const card = (await l.getByRole("heading", { name: "Where it stands" }).boundingBox())!;
  expect(card.x).toBeGreaterThan(boxes[0]!.x + boxes[0]!.width);
  expect(await l.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await l.screenshot(shots("cycle-parts-desktop"));
  // Each part keeps its address.
  await pagePart(l, "Responses", "Cycle");
  await expect(l).toHaveURL(new RegExp(`${base}/responses$`));
  await expectPartOpen(l, "Responses", "Cycle");
  await expect(l).toHaveTitle(`Responses · Picking month · Downtimes · ${troupeName} · Horatio`);

  // On a phone: no row of parts, one button naming the open one, and every part in its sheet.
  const phone = await (await browser.newContext({ storageState: await l.context().storageState(), viewport: { width: 375, height: 800 }, isMobile: true, hasTouch: true })).newPage();
  await phone.goto(`${base}/participants`);
  const picker = phone.locator("main").getByRole("navigation", { name: "Cycle", exact: true });
  const button = picker.getByRole("button");
  await expect(button).toHaveAccessibleName("Participants");
  await expect(picker.getByRole("link")).toHaveCount(0);
  expect((await button.boundingBox())!.height).toBeLessThan(50);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await button.click();
  const sheet = phone.getByRole("dialog", { name: "Cycle" });
  await expect(sheet.getByRole("link")).toHaveText(parts);
  await expect(sheet.getByRole("link", { name: "Participants", exact: true })).toHaveAttribute("aria-current", "page");
  await phone.screenshot(shots("cycle-parts-sheet"));
  await sheet.getByRole("link", { name: "Delivery", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(phone).toHaveURL(new RegExp(`${base}/delivery$`));
  await expectPartOpen(phone, "Delivery", "Cycle");
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await phone.screenshot(shots("cycle-parts-phone"));
});

/**
 * The player's writing is never lost: it saves itself once they stop typing, a
 * save that fails says so and keeps the text, a refetch while it is unsaved
 * leaves it be, and a removed action can be put back.
 */
test("a downtime keeps the player's writing: autosave, a failed save, a refetch, and Undo", async ({ browser }) => {
  const custodian = await person(browser, "dtkeep-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dtkeep-lead");
  const player = await person(browser, "dtkeep-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Kept Words ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const { id } = await send(player.page, "POST", "/api/characters", { splat: "vampire", name: "Corvin" });
  await send(player.page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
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
    await send(player.page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
  await send(player.page, "POST", `/api/characters/${id}/creation/complete`);
  const asked = await send(player.page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Quiet month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);

  // On a phone, the deadline comes before the first question (on a desktop it is beside them).
  const p = player.page;
  await p.goto(`/characters/${id}/downtime`);
  const due = p.getByText(/^Due /);
  await expect(due).toBeVisible();
  if (test.info().project.name === "phone")
    expect((await due.boundingBox())!.y).toBeLessThan((await p.getByRole("heading", { name: "Feeding" }).boundingBox())!.y);

  // The answer saves itself once typing stops, and is there after a reload.
  const saved = p.getByText(/^Saved \d/);
  await p.getByRole("button", { name: /Add an action/ }).first().click();
  await p.getByRole("radio", { name: /^Narrative/ }).click();
  const answer = p.getByLabel("Downtime action");
  await answer.fill("Watch the docks for the courier.");
  await expect(p.getByText("Not saved yet")).toBeVisible();
  await expect(saved).toBeVisible({ timeout: 10_000 });
  await p.reload();
  await expect(answer).toHaveValue("Watch the docks for the courier.");

  // A save that can't get through says so, and the writing stays.
  await p.route("**/downtime/answers", (route) => route.abort());
  const longer = "Watch the docks for the courier, then follow him to his haven.";
  await answer.fill(longer);
  await expect(p.getByText("Couldn't save:")).toBeVisible({ timeout: 10_000 });
  // Staff give another action meanwhile, and the page asks again when the player comes back to it.
  const [participant] = await send(lead.page, "GET", `/api/cycles/${cycle.id}/participants`);
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/participants/${participant.id}/adjustments`, { action_kind: "general", delta: 1, reason: "Helped at game" });
  await p.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(p.getByText("+1 general: Helped at game")).toBeVisible();
  await expect(answer).toHaveValue(longer);
  await p.unroute("**/downtime/answers");
  await p.getByRole("button", { name: "try again" }).click();
  await expect(saved).toBeVisible();

  // Leaving with no signal, before the page has heard, asks and keeps the writing (#1748); with one, it is saved first.
  await p.route("**/downtime/answers", (route) => route.abort("internetdisconnected"));
  await answer.fill("Watch the docks.");
  await p.getByRole("link", { name: "Horatio", exact: true }).click();
  const leaving = p.getByRole("dialog", { name: "Leave this page?" });
  await expect(leaving).toBeVisible();
  await leaving.getByRole("button", { name: "Cancel" }).click();
  await expect(answer).toHaveValue("Watch the docks.");
  await p.unroute("**/downtime/answers");
  await answer.fill(longer);
  await p.getByRole("link", { name: "Horatio", exact: true }).click();
  await expect(p).toHaveURL(/\/characters$/);
  await p.goto(`/characters/${id}/downtime`);
  await expect(answer).toHaveValue(longer);

  // Removing an action can be undone.
  await p.getByRole("button", { name: "Remove this action" }).click();
  await expect(answer).toHaveCount(0);
  await p.getByRole("button", { name: "Undo" }).click();
  await expect(answer).toHaveValue(longer);
  await expect(saved).toBeVisible({ timeout: 10_000 });
  await p.screenshot(shots("downtime-saved"));
  await p.reload();
  await expect(answer).toHaveValue(longer);
});

test("a character's tabs show a downtime due and new results, and on a phone both are a tap away without scrolling sideways (#360)", async ({ browser }) => {
  const custodian = await person(browser, "dtcount-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dtcount-lead");
  const player = await person(browser, "dtcount-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Waiting Counts ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const { id } = await send(player.page, "POST", "/api/characters", { splat: "vampire", name: "Perpetua" });
  await send(player.page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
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
    await send(player.page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
  await send(player.page, "POST", `/api/characters/${id}/creation/complete`);
  const asked = await send(player.page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Counting month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);

  // On the Sheet, the downtime waiting shows. On a phone the section picker carries
  // the count, and its sheet has Downtime and Results under Between games.
  const p = player.page;
  const phone = test.info().project.name === "phone";
  const width = p.viewportSize()!.width;
  const main = p.locator("main");
  // On a phone, the section picker (#904): it counts what is due, and its sheet has every tab.
  const picker = main.getByRole("navigation", { name: "Character tabs" }).getByRole("button");
  const fits = async (link: ReturnType<Page["getByRole"]>) => {
    const box = (await link.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  };
  await p.goto(`/characters/${id}`);
  if (phone) {
    await expect(picker.getByLabel("1 waiting")).toBeVisible();
    await fits(picker);
    await p.screenshot(shots("character-tabs-grouped"));
    const between = (await openSections(p, "Character tabs")).getByRole("list", { name: "Between games", exact: true });
    await fits(between.getByRole("link", { name: "Downtime 1 due" }));
    await fits(between.getByRole("link", { name: "Results", exact: true }));
    await p.screenshot(shots("character-tabs-downtime-due"));
    await between.getByRole("link", { name: "Downtime 1 due" }).click();
    await expect(p).toHaveURL(new RegExp(`/characters/${id}/downtime$`));
  } else {
    await expect(main.getByRole("link", { name: "Downtime 1 due" })).toBeVisible();
  }

  // Submitted, nothing is due.
  const form = await send(p, "GET", `/api/characters/${id}/downtime`);
  const question = form.questions.find((q: { prompt: string }) => q.prompt === "Downtime action");
  await send(p, "PUT", `/api/characters/${id}/downtime/answers`, { answers: [{ question_id: question.id, slot: 1, body: "Count the ships in the harbour." }] });
  await send(p, "POST", `/api/characters/${id}/downtime/submit`);
  await onceAnswered(p, `/api/characters/${id}/downtime/waiting`, () => p.goto(`/characters/${id}`));
  await expect(phone ? picker : main.getByRole("link", { name: "Results", exact: true })).toBeVisible();
  if (phone) await expect(picker.getByLabel(/waiting/)).toHaveCount(0);
  else await expect(main.getByRole("link", { name: "Downtime", exact: true })).toBeVisible();

  // The results are delivered: new until the player opens Results.
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/close`, { add_to_ceiling: true });
  const [response] = await send(lead.page, "GET", `/api/cycles/${cycle.id}/responses`);
  await send(lead.page, "PUT", `/api/responses/${response.id}`, { body: "Eleven ships, and one flies no flag." });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/deliver`, { partial: true });
  await p.reload();
  if (phone) await expect(picker.getByLabel("1 waiting")).toBeVisible();
  await characterTab(p, "Results");
  await expect(p.getByText("Eleven ships, and one flies no flag.")).toBeVisible();
  await expectTabCount(p, "Results", null, "Character tabs");
  if (phone) await expect(picker.getByLabel(/waiting/)).toHaveCount(0);
  await p.reload();
  await expect(p.getByText("Eleven ships, and one flies no flag.")).toBeVisible();
  await expect(main.getByRole("link", { name: /^Results \d/ })).toHaveCount(0);
});

/**
 * Equipment from a response (#508): staff give an item while writing the answer; it
 * reaches the character with the results, which say so, and its history links back.
 */
test("staff give an item from a response, and the player receives it with the results", async ({ browser }) => {
  const custodian = await person(browser, "respitem-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "respitem-lead");
  const player = await person(browser, "respitem-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Response Items ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const { id } = await send(player.page, "POST", "/api/characters", { splat: "vampire", name: "Dorcas" });
  await send(player.page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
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
    await send(player.page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
  await send(player.page, "POST", `/api/characters/${id}/creation/complete`);
  const asked = await send(player.page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Beyond means month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);
  const form = await send(player.page, "GET", `/api/characters/${id}/downtime`);
  const question = form.questions.find((q: { prompt: string }) => q.prompt === "Downtime action");
  await send(player.page, "PUT", `/api/characters/${id}/downtime/answers`, { answers: [{ question_id: question.id, slot: 1, body: "Buy a rifle I can't afford." }] });
  await send(player.page, "POST", `/api/characters/${id}/downtime/submit`);
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/close`, { add_to_ceiling: false });

  // The lead answers, and gives the rifle from the response with the Equipment tab's editor.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/responses`);
  await l.getByLabel("Response to Dorcas").fill("A dealer at the docks owes you one.");
  await l.getByRole("button", { name: "Save response" }).click();
  const receives = l.getByRole("region", { name: "What Dorcas receives" });
  await receives.getByRole("button", { name: "Give an item" }).click();
  const editor = l.getByRole("dialog", { name: "Give Dorcas an item" }).getByRole("form", { name: "Give equipment" });
  await editor.getByLabel("Name", { exact: true }).fill("Sniper rifle");
  await editor.getByLabel("Kind").selectOption({ label: "Ranged weapon" });
  for (const quality of ["Accurate", "Long Range"]) await editor.getByLabel("Add a quality").selectOption({ label: quality });
  await editor.getByRole("button", { name: "Give to Dorcas" }).click();
  await expect(l.getByRole("dialog")).toHaveCount(0);
  // It waits for the results.
  await expect(receives).toContainText("Gives: Sniper rifle (Accurate, Long Range)");
  await expect(receives.getByText("With the results")).toBeVisible();
  const held = await send(player.page, "GET", `/api/characters/${id}/equipment`);
  expect(held.items).toEqual([]);

  // Delivered (feeding unanswered, so in part), it's given, and the player reads it with the results.
  expect(await send(lead.page, "POST", `/api/cycles/${cycle.id}/deliver`, { partial: true })).toMatchObject({ delivered: 1 });
  await l.reload();
  await expect(receives).toContainText("Received: Sniper rifle (Accurate, Long Range)");
  await expect(receives.getByRole("button", { name: /^Take .* off$/ })).toHaveCount(0);
  const p = player.page;
  await p.goto(`/characters/${id}`);
  await characterTab(p, "Results");
  await expect(p.getByText("You received:")).toBeVisible();
  await expect(p.getByText("Sniper rifle (Accurate, Long Range)")).toBeVisible();
  await characterTab(p, "Equipment");
  await expect(p.locator("main").getByText("Sniper rifle").first()).toBeVisible();

  // Its history says where it came from, and leads back to the response.
  await l.goto(`/troupes/${troupe.id}/equipment`);
  const row = "Sniper rifle, held by Dorcas";
  await l.getByRole("table", { name: "Equipment", exact: true }).getByRole("row", { name: row }).getByRole("button", { name: `Actions for ${row}` }).click();
  await l.getByRole("menu", { name: `Actions for ${row}` }).getByRole("menuitem", { name: "History" }).click();
  await l.getByRole("dialog", { name: "History of Sniper rifle" }).getByRole("link", { name: "From the Beyond means month downtime" }).click();
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupe.id}/downtimes/${cycle.id}/responses#response-`));
  await expect(l.getByLabel("Response to Dorcas")).toHaveValue("A dealer at the docks owes you one.");
});

/**
 * Downtime production (#1374): the lead switches it on, the player keeps blood with a Produce
 * action (Medicine keeps it a month a dot, core p. 96), the lead approves it with the book's
 * numbers worked out, and it arrives with the results; at a game the player uses a point, and
 * undoes it.
 */
test("a player produces an item in downtime, staff approve it, and the player uses it at a game (#1374)", async ({ browser }) => {
  const custodian = await person(browser, "dtprod-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dtprod-lead");
  const player = await person(browser, "dtprod-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Produce Night ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const { id } = await send(player.page, "POST", "/api/characters", { splat: "vampire", name: "Wenna" });
  await send(player.page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
  const picks: Record<string, [string, number][]> = {
    attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
    focus_physicals: [["Strength", 1]],
    focus_mentals: [["Wits", 1]],
    focus_socials: [["Charisma", 1]],
    skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Medicine", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Empathy", 1], ["Melee", 1]],
    backgrounds: [["Fame", 3], ["Resources", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  };
  for (const [category, list] of Object.entries(picks))
    await send(player.page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
  await send(player.page, "POST", `/api/characters/${id}/creation/complete`);
  const asked = await send(player.page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);

  // Off at first: the lead switches it on with the troupe's features.
  const l = lead.page;
  await switchFeature(l, troupe.id, "Characters produce items", true);
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Harvest month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);

  // The player keeps blood with a Produce action.
  const p = player.page;
  await p.goto(`/characters/${id}/downtime`);
  const produce = p.locator("section").filter({ has: p.getByRole("heading", { name: "Produce" }) });
  await produce.getByRole("button", { name: /^Add an action/ }).click();
  await produce.getByLabel("What to make").selectOption({ label: "Blood (MET: VTM p. 96)" });
  await produce.getByLabel("Whose blood").fill("Bram");
  await produce.getByLabel("Points").fill("2");
  await p.screenshot(shots("downtime-produce"));
  await p.getByRole("button", { name: "Submit downtime" }).click();
  await expect(p.getByText("Submitted", { exact: true })).toBeVisible();
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/close`, { add_to_ceiling: false });

  // The lead sees the book's numbers worked out, and approves.
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/responses`);
  const panel = l.getByRole("region", { name: "Produce: Blood of Bram" });
  await expect(panel).toContainText("By the book: 1 item, 2 points each, spoiling at the end of");
  await expect(panel).toContainText("keeps 2 months for Medicine");
  await l.screenshot(shots("response-produce"));
  await panel.getByRole("button", { name: "Approve" }).click();
  await expect(panel).toContainText("1 item approved: they go with the results.");
  await expect(l.getByRole("region", { name: "What Wenna receives" })).toContainText("Blood of Bram (2 points)");
  await l.getByLabel("Response to Wenna").fill("The clinic's fridge keeps it cold.");
  await l.getByRole("button", { name: "Save response" }).click();
  // Delivered once the server has it written.
  const responses = async () => (await send(lead.page, "GET", `/api/cycles/${cycle.id}/responses`)) as { status: string }[];
  await expect.poll(async () => (await responses()).map((r) => r.status)).toEqual(["written"]);
  expect(await send(lead.page, "POST", `/api/cycles/${cycle.id}/deliver`, { partial: true })).toMatchObject({ delivered: 1 });

  // At a game the player uses a point of it, and undoes it.
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("tab", { name: "Equipment" }).click();
  const blood = p.getByRole("listitem", { name: "Blood of Bram" });
  await expect(blood.getByLabel("Uses left")).toHaveText("Blood of Bram · 2 points left");
  await blood.getByRole("button", { name: "Use Blood of Bram" }).click();
  await expect(blood.getByLabel("Uses left")).toHaveText("Blood of Bram · 1 point left");
  const used = p.getByRole("region", { name: "Used this game" });
  await expect(used).toContainText("Used Blood of Bram");
  await expect.poll(async () => (await send(p, "GET", `/api/characters/${id}/equipment`)).items[0].uses_left).toBe(1);
  await p.screenshot(shots("play-equipment-used"));
  await used.getByRole("button", { name: /^Undo Used Blood of Bram/ }).click();
  await expect.poll(async () => (await send(p, "GET", `/api/characters/${id}/equipment`)).items[0].uses_left).toBe(2);
  await expect(blood.getByLabel("Uses left")).toHaveText("Blood of Bram · 2 points left");

  // Her printed card names whose blood it is, with its points as of printing (#1404).
  await p.goto(`/print/characters/${id}/item-cards`);
  await expect(p.getByRole("article", { name: "Blood of Bram" })).toContainText(/Blood of Bram · 2 points left on .*\d{4}/);
});

/**
 * Flaws that cost an action every cycle (#1375): a Tzimisce with Humble Gardener sees its upkeep on
 * the form, where paying it takes a general action; she leaves it unpaid and submits, staff see it
 * unpaid, and when the cycle closes her next game starts with a Beast trait (Vol. 2, p. 278).
 */
test("a Tzimisce leaves Humble Gardener's upkeep unpaid and starts the next game with a Beast trait (#1375)", async ({ browser }) => {
  const custodian = await person(browser, "dtupkeep-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dtupkeep-lead");
  const player = await person(browser, "dtupkeep-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Garden Night ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const { id } = await send(player.page, "POST", "/api/characters", { splat: "vampire", name: "Ilona" });
  await send(player.page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Tzimisce", rating: null });
  const picks: Record<string, { name: string; rating?: number }[]> = {
    attributes: [{ name: "Physical", rating: 7 }, { name: "Mental", rating: 5 }, { name: "Social", rating: 3 }],
    focus_physicals: [{ name: "Stamina", rating: 1 }],
    focus_mentals: [{ name: "Intelligence", rating: 1 }],
    focus_socials: [{ name: "Manipulation", rating: 1 }],
    skills: [["Medicine", 4], ["Occult", 3], ["Survival", 3], ["Awareness", 2], ["Brawl", 2], ["Dodge", 2], ["Investigation", 1], ["Intimidation", 1], ["Lore", 1], ["Stealth", 1]].map(([name, rating]) => ({ name: name as string, rating: rating as number })),
    backgrounds: [{ name: "Resources", rating: 3 }, { name: "Haven", rating: 2 }, { name: "Generation", rating: 1 }],
    disciplines: [{ name: "Vicissitude", rating: 2 }, { name: "Animalism", rating: 1 }, { name: "Auspex", rating: 1 }],
    flaws: [{ name: "Tzimisce: Humble Gardener" }],
  };
  for (const [category, list] of Object.entries(picks)) await send(player.page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list });
  await send(player.page, "POST", `/api/characters/${id}/creation/complete`);
  const asked = await send(player.page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Tending month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);

  // Her form has the upkeep: paying it takes one of her general actions.
  const p = player.page;
  await p.goto(`/characters/${id}/downtime`);
  const upkeep = p.locator("section").filter({ has: p.getByRole("heading", { name: "Upkeep" }) });
  const gardener = upkeep.getByRole("radiogroup", { name: /Humble Gardener/ });
  await expect(gardener).toContainText("Vol. 2, p. 278");
  await expect(gardener).toContainText("Starts the next game with 1 Beast trait.");
  // "general 0 / 3": its general actions used, of those it has.
  const general = p.locator("section").filter({ has: p.getByRole("heading", { name: "Your actions" }) }).getByRole("listitem").filter({ hasText: /^general\d+ \/ \d+$/i });
  await expect(general).toHaveText(/^general0 \//i);
  await gardener.getByRole("radio", { name: "Pay it: 1 general action" }).check();
  await expect(general).toHaveText(/^general1 \//i);
  await expect.poll(async () => (await send(p, "GET", `/api/characters/${id}/downtime`)).upkeep[0].paid).toBe("self");
  await p.screenshot(shots("downtime-upkeep"));
  // She leaves it unpaid after all, and submits.
  await gardener.getByRole("radio", { name: "Leave it unpaid" }).check();
  await expect(general).toHaveText(/^general0 \//i);
  await expect.poll(async () => (await send(p, "GET", `/api/characters/${id}/downtime`)).upkeep[0].paid).toBe("no");
  await p.getByRole("button", { name: "Submit downtime" }).click();
  await expect(p.getByText("Submitted", { exact: true })).toBeVisible();

  // Staff see it unpaid on the Participants tab.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/participants`);
  await expect(l.getByRole("row").filter({ hasText: "Ilona" })).toContainText("Humble Gardener upkeep not paid");
  await l.getByRole("button", { name: "More for Ilona" }).click();
  await expect(l.getByRole("list", { name: "Ilona's upkeep" })).toContainText("Humble Gardener upkeep: not paid: starts the next game with 1 Beast trait");
  await l.screenshot(shots("participants-upkeep"));

  // The cycle closes, and her next game starts with a Beast trait.
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/close`, { add_to_ceiling: false });
  expect((await send(p, "GET", `/api/characters/${id}/play`)).beast.value).toBe(1);
});

test("feeding in a downtime: Herd given to another character, both answered, and half Blood at the next game", async ({ browser }) => {
  const custodian = await person(browser, "dtfeed-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dtfeed-lead");
  const giver = await person(browser, "dtfeed-giver");
  const receiver = await person(browser, "dtfeed-receiver");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupeName = `Hungry Night ${run}`;
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);

  // Agnes (Toreador, Herd 2) and Bram (Brujah, no Herd), both at home in the troupe.
  const build = async (page: Page, name: string, clan: string, backgrounds: [string, number][]) => {
    const { id } = await send(page, "POST", "/api/characters", { splat: "vampire", name });
    await send(page, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: clan, rating: null });
    const picks: Record<string, [string, number][]> = {
      attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
      focus_physicals: [["Strength", 1]],
      focus_mentals: [["Wits", 1]],
      focus_socials: [["Charisma", 1]],
      skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
      backgrounds,
      disciplines: clan === "Toreador" ? [["Auspex", 2], ["Celerity", 1], ["Presence", 1]] : [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
    };
    for (const [category, list] of Object.entries(picks))
      await send(page, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
    await send(page, "POST", `/api/characters/${id}/creation/complete`);
    const asked = await send(page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
    await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
    return id as string;
  };
  const agnes = await build(giver.page, "Agnes", "Toreador", [["Fame", 3], ["Herd", 2], ["Generation", 1]]);
  const bram = await build(receiver.page, "Bram", "Brujah", [["Fame", 3], ["Resources", 2], ["Generation", 1]]);

  // The lead makes a cycle, and Brujah need 2 this time.
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Lean month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/feeding`);
  await l.getByLabel("Feeding for Brujah").fill("2");
  await l.getByLabel("Reason for Brujah").fill("riots downtown");
  await l.getByRole("listitem").filter({ hasText: "Brujah" }).getByRole("button", { name: "Save" }).click();
  await expect(l.getByText("Needs 2 feeding: Brujah 2 (riots downtown).")).toBeVisible();

  // Agnes keeps one dot of Herd for her own feeding and gives the other to Bram.
  const a = giver.page;
  await a.goto(`/characters/${agnes}/downtime`);
  const feeding = a.locator("section").filter({ has: a.getByRole("heading", { name: "Feeding" }) });
  await expect(feeding.getByText("You need 1 feeding this cycle: Toreador 1.")).toBeVisible();
  await feeding.getByLabel("Use for my feeding").fill("1");
  await feeding.getByRole("button", { name: "Give Herd to another character" }).click();
  await expect(feeding.getByLabel("Give to…")).toHaveValue(bram);
  await expect(feeding.getByText("2 of your 2 dots shared out")).toBeVisible();
  await expect(feeding.getByRole("status")).toHaveText("Enough feeding: 1 of the 1 needed (1 from your Herd) ✓");
  await a.screenshot(shots("downtime-feeding"));
  await a.getByRole("button", { name: "Submit downtime" }).click();
  await expect(a.getByText("Submitted", { exact: true })).toBeVisible();

  // Bram sees the gift in his tally: 1 of the 2 he needs. Nothing stops him submitting.
  const b = receiver.page;
  await b.goto(`/characters/${bram}/downtime`);
  const his = b.locator("section").filter({ has: b.getByRole("heading", { name: "Feeding" }) });
  await expect(his.getByText("You need 2 feeding this cycle: Brujah 2 (riots downtown).")).toBeVisible();
  await expect(his.getByText("Agnes gave you 1 Herd.")).toBeVisible();
  await expect(his.getByRole("status")).toHaveText("1 of the 2 feeding needed so far (1 from Agnes): you'll come to game at half Blood unless staff say otherwise.");
  await his.getByLabel("Where and how").fill("The back rooms of the Rack");
  await b.getByRole("button", { name: "Submit downtime" }).click();
  await expect(b.getByText("Submitted", { exact: true })).toBeVisible();

  // The tally suggests Full for Agnes and Half for Bram; the lead answers both.
  await l.reload();
  const agnesCard = l.locator("section").filter({ has: l.getByRole("heading", { name: "Agnes" }) });
  const bramCard = l.locator("section").filter({ has: l.getByRole("heading", { name: "Bram" }) });
  await expect(agnesCard.getByText("0 feeding actions · Herd: 1 for my feeding, 1 to Bram")).toBeVisible();
  await expect(agnesCard.getByRole("radio", { name: "Full Blood next game" })).toBeChecked();
  await agnesCard.getByLabel("Flavour (optional)").fill("Your admirers keep you well fed.");
  await agnesCard.getByRole("button", { name: "Answer" }).click();
  await expect(agnesCard.getByText(/How it was worked out: needed 1 \(Toreador 1\)/)).toBeVisible();
  await expect(bramCard.getByRole("radio", { name: "Half Blood next game" })).toBeChecked();
  await bramCard.getByRole("button", { name: "Answer" }).click();
  await expect(bramCard.getByText("How it was worked out: needed 2 (Brujah 2 (riots downtown)). Feeding actions 0; Herd from Agnes 1. Total 1.")).toBeVisible();
  await l.screenshot(shots("cycle-feeding"));
  await send(l, "POST", `/api/cycles/${cycle.id}/close`, { add_to_ceiling: false });
  const delivered = await send(l, "POST", `/api/cycles/${cycle.id}/deliver`);
  expect(delivered.delivered).toBe(2);

  // Each player reads the answer, with the working folded away beneath it.
  await a.goto(`/characters/${agnes}/results`);
  await expect(a.getByText("Full Blood next game.")).toBeVisible();
  await b.goto(`/characters/${bram}/results`);
  await expect(b.getByText("Half Blood next game.")).toBeVisible();
  const working = b.getByText("Feeding actions 0; Herd from Agnes 1. Total 1.", { exact: false });
  await expect(working).toBeHidden();
  await b.getByText("How it was worked out").click();
  await expect(working).toBeVisible();

  // Bram's next game starts at half Blood, rounded up; Agnes's at full.
  await b.goto(`/play/characters/${bram}`);
  await expect(b.getByLabel("Blood: 5 of 10")).toBeVisible();
  await expect(b.getByText("Half Blood: fed short last downtime")).toBeVisible();
  await b.screenshot(shots("play-half-blood"));
  await a.goto(`/play/characters/${agnes}`);
  await expect(a.getByLabel("Blood: 10 of 10")).toBeVisible();
  await expect(a.getByText("Half Blood: fed short last downtime")).toHaveCount(0);
});

test("what the book gives and takes: Science's own action, Quick Hands, Quick Work, and Crafts applied from a response (#506)", async ({ browser }) => {
  const custodian = await person(browser, "dtquick-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dtquick-lead");
  const player = await person(browser, "dtquick-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Quick Study ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);

  // Ottilie, a Toreador with Computer, Science (Chemistry), Resources 3 and Herd 2.
  const p = player.page;
  const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name: "Ottilie" });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Toreador", rating: null });
  const picks: Record<string, { name: string; rating: number; detail?: string }[]> = {
    attributes: [{ name: "Physical", rating: 7 }, { name: "Social", rating: 5 }, { name: "Mental", rating: 3 }],
    focus_physicals: [{ name: "Dexterity", rating: 1 }],
    focus_mentals: [{ name: "Intelligence", rating: 1 }],
    focus_socials: [{ name: "Charisma", rating: 1 }],
    skills: [
      { name: "Crafts", rating: 4, detail: "Painting" },
      { name: "Dodge", rating: 3 },
      { name: "Awareness", rating: 3 },
      { name: "Empathy", rating: 2 },
      { name: "Investigation", rating: 2 },
      { name: "Firearms", rating: 2 },
      { name: "Computer", rating: 1 },
      { name: "Science", rating: 1, detail: "Chemistry" },
      { name: "Medicine", rating: 1 },
      { name: "Melee", rating: 1 },
    ],
    backgrounds: [{ name: "Resources", rating: 3 }, { name: "Herd", rating: 2 }, { name: "Generation", rating: 1 }],
    disciplines: [{ name: "Auspex", rating: 2 }, { name: "Celerity", rating: 1 }, { name: "Presence", rating: 1 }],
  };
  for (const [category, list] of Object.entries(picks)) await send(p, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list });
  await send(p, "POST", `/api/characters/${id}/creation/complete`);
  const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
  // The lead gives her the technique, as if learned long ago.
  await send(lead.page, "POST", `/api/characters/${id}/give`, {
    category: "techniques",
    name: "Quick Hands, Quick Work",
    rating: 1,
    free: true,
    despite: true,
    reason: "Learned before the chronicle",
  });
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Busy month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);

  // Her actions name Computer and her Science, and the Science action says what it's for.
  await p.goto(`/characters/${id}/downtime`);
  const actions = p.locator("section").filter({ has: p.getByRole("heading", { name: "Your actions" }) });
  await expect(actions.getByText("+1 general action from Computer")).toBeVisible();
  await expect(actions.getByText("+1 general action from Science: Chemistry (Chemistry only)")).toBeVisible();
  await expect(p.getByText("Of these, 1 Science action (Chemistry only). Staff judge what fits.")).toBeVisible();

  // Quick Hands, Quick Work: two more actions, and the Feeding section closed.
  const feeding = p.locator("section").filter({ has: p.getByRole("heading", { name: "Feeding" }) });
  await expect(feeding.getByLabel("Use for my feeding")).toBeVisible();
  await p.getByRole("checkbox", { name: /Use Quick Hands, Quick Work this cycle/ }).check();
  await expect(actions.getByText("+2 general actions from Quick Hands, Quick Work")).toBeVisible();
  await expect(feeding.getByText(/Using Quick Hands, Quick Work, you don't feed this cycle/)).toBeVisible();
  await expect(feeding.getByLabel("Use for my feeding")).toHaveCount(0);
  await p.getByRole("button", { name: /^Add an action/ }).first().click();
  // Not feeding this cycle, she isn't offered Feed.
  await expect(p.getByRole("radio", { name: /^Feed/ })).toHaveCount(0);
  await p.getByRole("radio", { name: /^Craft/ }).click();
  await p.getByRole("textbox", { name: "Downtime action" }).fill("Paint a portrait of the Prince and sell it");
  await p.getByRole("button", { name: "Submit downtime" }).click();
  await expect(p.getByText("Submitted", { exact: true })).toBeVisible();
  await expect(p.getByRole("checkbox", { name: /Use Quick Hands, Quick Work this cycle/ })).toBeDisabled();

  // Staff see the same breakdown, and the technique beside her feeding.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/participants`);
  await l.getByRole("button", { name: "More for Ottilie" }).click();
  await expect(l.getByRole("list", { name: "Where Ottilie's actions come from" }).getByText("+2 general from Quick Hands, Quick Work")).toBeVisible();
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/feeding`);
  await expect(l.getByText(/Using Quick Hands, Quick Work this cycle: two more actions, no feeding/)).toBeVisible();

  // The lead answers the painting with Crafts: Resources +1 for the month.
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/responses`);
  await l.getByRole("button", { name: "Effects on allowances and backgrounds…" }).click();
  const effects = l.getByRole("region", { name: "Effects of Ottilie's action" });
  await effects.getByLabel("Effect").selectOption("crafts");
  await effects.getByRole("button", { name: "Apply" }).click();
  await expect(effects.getByRole("button", { name: "Take back Crafts: Resources +1 this month" })).toBeVisible();

  // Her sheet shows it, until the next cycle opens.
  await p.goto(`/characters/${id}`);
  await expect(p.getByText("Resources 4 (+1 this month, Crafts)")).toBeVisible();
});

test("staff lower a background from a response: the player sees it on the sheet and in feeding, and staff give it back (#1373)", async ({ browser }) => {
  const custodian = await person(browser, "dtlower-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dtlower-lead");
  const player = await person(browser, "dtlower-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Scattered Flock ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);

  // Ines, a Brujah with Herd 3.
  const p = player.page;
  const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name: "Ines" });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
  const picks: Record<string, [string, number][]> = {
    attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
    focus_physicals: [["Strength", 1]],
    focus_mentals: [["Wits", 1]],
    focus_socials: [["Charisma", 1]],
    skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
    backgrounds: [["Herd", 3], ["Resources", 2], ["Generation", 1]],
    disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
  };
  for (const [category, list] of Object.entries(picks))
    await send(p, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([name, rating]) => ({ name, rating })) });
  await send(p, "POST", `/api/characters/${id}/creation/complete`);
  const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
  await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Bad month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);

  await p.goto(`/characters/${id}/downtime`);
  const actions = p.locator("section").filter({ has: p.getByRole("heading", { name: "Downtime action" }) });
  await actions.getByRole("button", { name: /^Add an action/ }).click();
  await actions.getByRole("radio", { name: /^Narrative/ }).click();
  await actions.getByRole("textbox", { name: "Downtime action" }).fill("Pick a fight with the Anarchs at the docks");
  await p.getByRole("button", { name: "Submit downtime" }).click();
  await expect(p.getByText("Submitted", { exact: true })).toBeVisible();

  // The lead answers it: the Anarchs scatter her Herd, 2 dots by the book's clock.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/responses`);
  await l.getByRole("button", { name: "Effects on allowances and backgrounds…" }).click();
  const effects = l.getByRole("region", { name: "Effects of Ines's action" });
  await effects.getByLabel("Effect").selectOption("lowered");
  await effects.getByLabel("On").selectOption({ label: "Ines" });
  const form = effects.getByRole("form", { name: "Lower one of Ines's backgrounds" });
  await form.getByLabel("Background").selectOption({ label: "Herd 3" });
  await form.getByLabel("Dots lost").selectOption("2");
  await form.getByRole("textbox", { name: "Why" }).fill("The Anarchs drove off her flock");
  await form.getByRole("button", { name: "Lower" }).click();
  await expect(effects.getByRole("button", { name: "Take back Ines's Herd −2, lowered: a dot back every two games or a month" })).toBeVisible();

  // Her sheet says when a dot comes back, but not why; and she feeds as Herd 1.
  await p.goto(`/characters/${id}`);
  const card = p.getByText(/^Herd 1 \(−2 lowered, a dot back on .+, or after 2 more games if that is later\)$/);
  await expect(card).toBeVisible();
  await expect(p.getByText(/drove off her flock/)).toHaveCount(0);
  await p.goto(`/play/characters/${id}`);
  await p.getByRole("button", { name: "Feed", exact: true }).click();
  await expect(p.getByRole("dialog", { name: "Feed" }).getByRole("radio", { name: /Feed from your Herd: 5 minutes, \+1 Blood \(Herd 1\)/ })).toBeVisible();

  // The lead sees why on her sheet, and gives it back early.
  await l.goto(`/characters/${id}`);
  const changed = l.locator("section").filter({ has: l.getByRole("heading", { name: "Backgrounds changed for now" }) });
  await expect(l.getByText(/^Herd 1 \(−2 lowered, .+ — The Anarchs drove off her flock\)$/)).toBeVisible();
  await expect(changed.getByText("Only staff see why.")).toBeVisible();
  await changed.getByRole("button", { name: "Give Herd back now" }).click();
  await expect(changed.getByText("None now.")).toBeVisible();
  await onceAnswered(p, `/api/characters/${id}/background-changes`, () => p.goto(`/characters/${id}`));
  await expect(p.getByRole("heading", { name: "Attributes", exact: true })).toBeVisible();
  await expect(card).toHaveCount(0);
});

type Person = Awaited<ReturnType<typeof person>>;

/**
 * A troupe with a lead and one player whose vampire (Brujah, no Herd) is at home
 * there, and an open cycle: for the feeding setting's tests.
 */
async function feedingTroupe(custodian: Person, lead: Person, player: Person, troupeName: string, other?: Person, sect?: string) {
  makeCustodian(custodian.email);
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) => {
    const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const home = async (p: Page, name: string, clan: string) => {
    const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name });
    await send(p, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: clan, rating: null });
    if (sect) await send(p, "PUT", `/api/characters/${id}/traits`, { category: "sect", name: sect, rating: null });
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
      await send(p, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
    await send(p, "POST", `/api/characters/${id}/creation/complete`);
    const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
    await send(lead.page, "POST", `/api/approvals/${asked.id}/approve`);
    return id as string;
  };
  const bram = await home(player.page, "Bram", "Brujah");
  const agnes = other ? await home(other.page, "Agnes", "Brujah") : "";
  const now = Date.now();
  const cycle = await send(lead.page, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Thin month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  // With a second player, opened by the test once the troupe's optional rules are set.
  const open = () => send(lead.page, "POST", `/api/cycles/${cycle.id}/open`);
  if (!other) await open();
  return { lead: lead.page, player: player.page, troupe: troupe.id as string, bram, agnes, cycle: cycle.id as string, send, open };
}

/** The Feeding card of Setup, in Between games (#908, #1515). */
const feedingCard = (page: Page) => page.locator("#setting-feeding");

test("a troupe that doesn't track feeding sees none of it, and switching it back on brings back what was recorded", async ({ browser }) => {
  const people = [await person(browser, "dtoff-custodian"), await person(browser, "dtoff-lead"), await person(browser, "dtoff-player")] as const;
  const { lead: l, player: b, troupe, bram, cycle, send } = await feedingTroupe(...people, `Fasting Court ${run}`);

  // Bram writes an action and his feeding, and the lead answers his feeding with half Blood.
  const form = await send(b, "GET", `/api/characters/${bram}/downtime`);
  const general = form.questions.find((q: { prompt: string }) => q.prompt === "Downtime action").id;
  await send(b, "PUT", `/api/characters/${bram}/downtime/answers`, {
    answers: [{ question_id: general, slot: 1, body: "Watch the docks" }],
    feeding: { actions: 1, where: "The night market" },
  });
  await send(b, "POST", `/api/characters/${bram}/downtime/submit`);
  const fed = await send(l, "GET", `/api/cycles/${cycle}/feeding`);
  await send(l, "PUT", `/api/cycles/${cycle}/participants/${fed.characters[0].participant_id}/feeding-answer`, { result: "half" });

  // The lead switches feeding off in its card in Setup; its options are folded away until it is on.
  await switchFeature(l, troupe, "Feeding", false);
  await expect(feedingCard(l).getByText("Off. Switch it on to set it up.")).toBeVisible();
  await expect(feedingCard(l).getByRole("switch", { name: /^Blood Resonance/ })).toHaveCount(0);
  // At a glance lists it off, and its chip lands on its card (#908).
  const uses = (await setupSection(l, troupe)).getByRole("list", { name: "What the troupe uses" });
  await uses.getByRole("link", { name: "Feeding · Off" }).click();
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupe}/setup/between-games#setting-feeding$`));
  await expect(feedingCard(l)).toBeInViewport();
  await l.screenshot(shots("settings-feeding-off"));
  await l.goto(`/troupes/${troupe}/house-rules`);
  await expect(l.getByText("Not tracked: no feeding in downtimes, results or at the next game")).toBeVisible();

  // No Feeding tab on the cycle, and no Feeding section on Bram's form.
  await l.goto(`/troupes/${troupe}/downtimes/${cycle}`);
  await expectPartOpen(l, "Overview", "Cycle");
  const parts = await partNames(l, "Cycle");
  expect(parts).toContain("Participants");
  expect(parts).not.toContain("Feeding");
  await b.goto(`/characters/${bram}/downtime`);
  await expect(b.getByText("Submitted", { exact: true })).toBeVisible();
  await expect(b.getByRole("heading", { name: "Feeding" })).toHaveCount(0);

  // His action alone is enough to deliver: no feeding in the results, and full Blood at game.
  await send(l, "POST", `/api/cycles/${cycle}/close`, { add_to_ceiling: false });
  const [response] = await send(l, "GET", `/api/cycles/${cycle}/responses`);
  await send(l, "PUT", `/api/responses/${response.id}`, { body: "Quiet night." });
  expect((await send(l, "POST", `/api/cycles/${cycle}/deliver`)).delivered).toBe(1);
  await b.goto(`/characters/${bram}/results`);
  await expect(b.getByText("Quiet night.")).toBeVisible();
  await expect(b.getByText("Half Blood next game.")).toHaveCount(0);
  await b.goto(`/play/characters/${bram}`);
  await expect(b.getByLabel("Blood: 10 of 10")).toBeVisible();

  // Switched back on, the Feeding tab has his answer as it was, and it goes out as an update.
  await switchFeature(l, troupe, "Feeding", true);
  await l.goto(`/troupes/${troupe}/downtimes/${cycle}`);
  await pagePart(l, "Feeding", "Cycle");
  const card2 = l.locator("section").filter({ has: l.getByRole("heading", { name: "Bram" }) });
  await expect(card2.getByText("1 feeding action (The night market)")).toBeVisible();
  await expect(card2.getByRole("radio", { name: "Half Blood next game" })).toBeChecked();
  expect((await send(l, "POST", `/api/cycles/${cycle}/deliver`)).updated).toBe(1);
  await b.goto(`/characters/${bram}/results`);
  await expect(b.getByText("Half Blood next game.")).toBeVisible();
  await b.goto(`/play/characters/${bram}`);
  await expect(b.getByLabel("Blood: 5 of 10")).toBeVisible();
});

test("with Blood Resonance, the player hunts for a humor and staff answer with the Resonance and a Dyscrasia", async ({ browser }) => {
  const people = [await person(browser, "dtres-custodian"), await person(browser, "dtres-lead"), await person(browser, "dtres-player")] as const;
  const { lead: l, player: b, troupe, bram, cycle, send } = await feedingTroupe(...people, `Humoral Court ${run}`);

  await setupSection(l, troupe, "between-games");
  await feedingCard(l).getByRole("switch", { name: /^Blood Resonance/ }).click();
  await expect(feedingCard(l).getByRole("switch", { name: /^Blood Resonance/ })).toBeChecked();
  await expect(l.getByText("Blood Resonance: on.")).toBeVisible();

  // Bram hunts for sanguine blood.
  await b.goto(`/characters/${bram}/downtime`);
  const feeding = b.locator("section").filter({ has: b.getByRole("heading", { name: "Feeding" }) });
  await feeding.getByLabel("Resonance you hunt for").selectOption("Sanguine");
  await expect(feeding.getByText("Sanguine blood brings enthusiasm, vitality, excitement or joy. Staff say what you found.")).toBeVisible();
  await b.screenshot(shots("downtime-feeding-resonance"));
  await b.getByRole("button", { name: "Submit downtime" }).click();
  await expect(b.getByText("Submitted", { exact: true })).toBeVisible();

  // The lead answers with what he hunted for, and a Dyscrasia.
  await l.goto(`/troupes/${troupe}/downtimes/${cycle}/feeding`);
  const card = l.locator("section").filter({ has: l.getByRole("heading", { name: "Bram" }) });
  await expect(card.getByText("0 feeding actions · hunting sanguine blood")).toBeVisible();
  await expect(card.getByLabel("Resonance fed on")).toHaveValue("sanguine");
  await card.getByLabel("Dyscrasia").selectOption("Manic High");
  await expect(card.getByText("+1 wild card if you won your last challenge, within the last minute.")).toBeVisible();
  await card.getByRole("button", { name: "Answer" }).click();
  await expect(card.getByText("Fed on sanguine blood, with the Dyscrasia Manic High.")).toBeVisible();
  await l.screenshot(shots("cycle-feeding-resonance"));

  await send(l, "POST", `/api/cycles/${cycle}/close`, { add_to_ceiling: false });
  expect((await send(l, "POST", `/api/cycles/${cycle}/deliver`)).delivered).toBe(1);
  await b.goto(`/characters/${bram}/results`);
  await expect(b.getByText(/Fed on sanguine blood \(enthusiasm, vitality, excitement or joy\)\. Dyscrasia: Manic High/)).toBeVisible();
  await l.goto(`/troupes/${troupe}/house-rules`);
  await expect(l.getByText("Blood Resonance", { exact: true })).toBeVisible();
});

test("a player chooses each action's keyword first: Feed, Investigate, and a Learn action ready-made (#509)", async ({ browser }) => {
  const people = [await person(browser, "dtkw-custodian"), await person(browser, "dtkw-lead"), await person(browser, "dtkw-player")] as const;
  const other = await person(browser, "dtkw-other");
  const { lead: l, player: b, troupe, bram, open, send } = await feedingTroupe(...people, `Keyword Court ${run}`, other);
  // Bram learns a second dot of Potence, which owes a downtime action of the cycle that opens.
  await send(l, "POST", `/api/characters/${bram}/xp`, { amount: 10, reason: "Game, last month" });
  await send(b, "PUT", `/api/characters/${bram}/traits`, { category: "disciplines", name: "Potence", rating: 2 });
  for (const asked of await send(l, "GET", `/api/troupes/${troupe}/approvals`)) await send(l, "POST", `/api/approvals/${asked.id}/approve`);
  await open();

  await b.goto(`/characters/${bram}/downtime`);
  const feeding = b.locator("section").filter({ has: b.getByRole("heading", { name: "Feeding" }) });
  const actions = b.locator("section").filter({ has: b.getByRole("heading", { name: "Downtime action" }) });
  await expect(feeding.getByText("0 feeding actions, from your Feed actions below.")).toBeVisible();
  await expect(feeding.getByLabel("Actions spent feeding")).toHaveCount(0);

  // What he is learning is ready-made: he confirms it, and it costs nothing more.
  await expect(actions.getByRole("list", { name: "Ready-made actions" })).toContainText("Potence 2");
  await actions.getByRole("button", { name: "Confirm learning Potence 2" }).click();
  await expect(actions.getByLabel("What to learn")).toHaveValue("Potence 2");
  await expect(actions.getByLabel("What to learn")).toBeDisabled();
  await actions.getByRole("textbox", { name: "Downtime action" }).fill("Learn to take a beating from the old sparring master.");

  // A new action asks its keyword first, from those it can be: no Observe without the Computer skill.
  await actions.getByRole("button", { name: /^Add an action/ }).click();
  await expect(actions.getByRole("radio", { name: /^Observe/ })).toHaveCount(0);
  await expect(actions.getByRole("textbox", { name: "Downtime action" })).toHaveCount(1);
  await actions.getByRole("radio", { name: /^Feed/ }).click();
  await actions.getByRole("textbox", { name: "Downtime action" }).nth(1).fill("Hunt the late trains.");
  await expect(feeding.getByText("1 feeding action, from your Feed actions below.")).toBeVisible();
  await expect(feeding.getByRole("status")).toHaveText("Enough feeding: 1 of the 1 needed (1 feeding action) ✓");

  await actions.getByRole("button", { name: /^Add an action/ }).click();
  await actions.getByRole("radio", { name: /^Investigate/ }).click();
  await actions.getByLabel("Aimed at").nth(2).selectOption({ label: "Agnes" });
  await actions.getByLabel("Or something else").fill("Her new ghoul");
  await actions.getByRole("textbox", { name: "Downtime action" }).nth(2).fill("Find out where Agnes found her new ghoul.");
  // Changing the keyword keeps what he wrote, after a warning of what goes.
  await actions.getByRole("button", { name: "Edit the kind of action: Investigate" }).click();
  await actions.getByRole("radio", { name: /^Narrative/ }).last().click();
  await expect(actions.getByRole("alert")).toHaveText(/Changing it to Narrative drops what it is aimed at\. What you wrote stays\./);
  await actions.getByRole("button", { name: "Keep Investigate" }).first().click();
  await actions.getByRole("button", { name: "Keep Investigate" }).click();
  await expect(actions.getByRole("textbox", { name: "Downtime action" }).nth(2)).toHaveValue("Find out where Agnes found her new ghoul.");
  await b.screenshot(shots("downtime-keywords"));
  await b.getByRole("button", { name: "Submit downtime" }).click();
  await expect(b.getByText("Submitted", { exact: true })).toBeVisible();
});

test("staff reorder the troupe's keywords, and filter and order the responses by them (#509)", async ({ browser }) => {
  const people = [await person(browser, "dtkwo-custodian"), await person(browser, "dtkwo-lead"), await person(browser, "dtkwo-player")] as const;
  const { lead: l, player: b, troupe, bram, cycle, send } = await feedingTroupe(...people, `Keyword Order Court ${run}`);
  const form = await send(b, "GET", `/api/characters/${bram}/downtime`);
  const general = form.questions.find((q: { prompt: string }) => q.prompt === "Downtime action").id;
  const answer = (slot: number, body: string, keyword: string | null) => ({ question_id: general, slot, body, structured: keyword ? { keyword } : {} });
  await send(b, "PUT", `/api/characters/${bram}/downtime/answers`, {
    answers: [answer(1, "Sing at the Elysium", "perform"), answer(2, "Hunt the late trains", "feed"), answer(3, "Call on the Prince", null)],
  });
  await send(b, "POST", `/api/characters/${bram}/downtime/submit`);

  // The lead moves Narrative to the top, and renames Perform.
  await setupPage(l, troupe, "between-games/keywords", "Downtime keywords");
  const table = l.getByRole("table", { name: "Downtime keywords" });
  await expect(table.getByRole("row").nth(1)).toContainText("Feed");
  for (let i = 0; i < 8; i++) {
    await table.getByRole("button", { name: "Actions for Narrative" }).click();
    await l.getByRole("menuitem", { name: "Move up" }).click();
  }
  await expect(table.getByRole("row").nth(1)).toContainText("Narrative");
  await table.getByRole("button", { name: "Actions for Perform" }).click();
  await l.getByRole("menuitem", { name: "Edit…" }).click();
  const dialog = l.getByRole("dialog", { name: "Edit Perform" });
  await dialog.getByLabel("Name").fill("Recital");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(table.getByText("Changed from Perform")).toBeVisible();
  await l.screenshot(shots("rules-keywords"));

  // On the Responses tab: filtered by keyword, and in the resolution order, Narrative first now.
  await l.goto(`/troupes/${troupe}/downtimes/${cycle}/responses`);
  await l.getByRole("combobox", { name: /^Keyword/ }).selectOption("Recital");
  await expect(l.getByText("Sing at the Elysium")).toBeVisible();
  await expect(l.getByText("Hunt the late trains")).toHaveCount(0);
  await l.getByRole("combobox", { name: /^Keyword/ }).selectOption("");
  await l.getByRole("combobox", { name: /^Order/ }).selectOption("In resolution order");
  const step = l.getByRole("region", { name: /^5\. Downtime actions/ });
  await expect(step.getByText(/^(Call on the Prince|Hunt the late trains|Sing at the Elysium)$/)).toHaveText([
    "Call on the Prince",
    "Hunt the late trains",
    "Sing at the Elysium",
  ]);
});

test("feeding territories: a holder patrols hers, a poacher is caught there, and both read what came of it", async ({ browser }) => {
  const people = [await person(browser, "dtterr-custodian"), await person(browser, "dtterr-lead"), await person(browser, "dtterr-player")] as const;
  const holder = await person(browser, "dtterr-holder");
  const { lead: l, player: b, troupe, bram, agnes, cycle, send, open } = await feedingTroupe(...people, `Docklands Court ${run}`, holder);
  const a = holder.page;

  // The lead switches feeding territories on in Setup, and assigns the Docks to Agnes on their page, under City (#1524).
  await setupSection(l, troupe, "between-games");
  await feedingCard(l).getByRole("switch", { name: /^Feeding territories/ }).click();
  await expect(feedingCard(l).getByRole("switch", { name: /^Feeding territories/ })).toBeChecked();
  await l.goto(`/troupes/${troupe}`);
  await troupeTab(l, "Feeding territories");
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupe}/feeding-territories$`));
  const territories = l.locator("section").filter({ has: l.getByRole("heading", { name: "Feeding territories" }) });
  await territories.getByRole("button", { name: "Add a territory" }).click();
  await territories.getByLabel("Name").fill("Docks");
  await expect(territories.getByText("2 vessels; usually 1 to 2 vampires (p. 304).")).toBeVisible();
  await territories.getByLabel("Assigned to").selectOption("named");
  await territories.getByLabel("Proclaimed for").fill("the Harbour Coterie");
  await territories.getByRole("checkbox", { name: "Agnes" }).check();
  await territories.getByRole("button", { name: "Add", exact: true }).click();
  await expect(territories.getByText("Held by Agnes (the Harbour Coterie)")).toBeVisible();
  await l.screenshot(shots("settings-territories"));
  await open();

  // Agnes feeds in her territory and patrols it; Bram feeds there too, which is poaching.
  await a.goto(`/characters/${agnes}/downtime`);
  // Feed and Patrol actions (#509) are her feeding and her patrol.
  const hers = a.locator("section").filter({ has: a.getByRole("heading", { name: "Feeding" }) });
  const herActions = a.locator("section").filter({ has: a.getByRole("heading", { name: "Downtime action" }) });
  await herActions.getByRole("button", { name: /^Add an action/ }).click();
  await herActions.getByRole("radio", { name: /^Feed/ }).click();
  await herActions.getByLabel("Feed in a territory").selectOption({ label: "Docks (yours)" });
  await herActions.getByRole("textbox", { name: "Downtime action" }).fill("Feed on the night shift at the docks.");
  await herActions.getByRole("button", { name: /^Add an action/ }).click();
  await herActions.getByRole("radio", { name: /^Patrol/ }).click();
  await herActions.getByLabel("Territory to patrol").selectOption({ label: "Docks (yours)" });
  await herActions.getByRole("textbox", { name: "Downtime action" }).nth(1).fill("Walk the wharves at midnight.");
  await expect(hers.getByRole("status")).toHaveText("Enough feeding: 1 of the 1 needed (1 from feeding in Docks) ✓");
  await expect(hers.getByText("Patrolling Docks (1 action), from your Patrol actions.")).toBeVisible();
  await a.getByRole("button", { name: "Submit downtime" }).click();
  await expect(a.getByText("Submitted", { exact: true })).toBeVisible();
  await b.goto(`/characters/${bram}/downtime`);
  const his = b.locator("section").filter({ has: b.getByRole("heading", { name: "Downtime action" }) });
  await his.getByRole("button", { name: /^Add an action/ }).click();
  await his.getByRole("radio", { name: /^Feed/ }).click();
  await his.getByLabel("Feed in a territory").selectOption({ label: "Docks (held by Agnes)" });
  await his.getByRole("textbox", { name: "Downtime action" }).fill("Slip into the docks after the shift change.");
  await expect(his.getByText("That is poaching: Agnes may be patrolling it.")).toBeVisible();
  await b.screenshot(shots("downtime-feeding-territory"));
  await b.getByRole("button", { name: "Submit downtime" }).click();
  await expect(b.getByText("Submitted", { exact: true })).toBeVisible();

  // The lead sees both feeding in the Docks, and marks Bram caught by Agnes's patrol.
  await l.goto(`/troupes/${troupe}/downtimes/${cycle}/feeding`);
  await expect(l.getByText("Feeding here: Agnes, Bram")).toBeVisible();
  const bramCard = l.locator("section").filter({ has: l.getByRole("heading", { name: "Bram" }) });
  await expect(bramCard.getByText(/^Poaching in Docks\./)).toBeVisible();
  await bramCard.getByRole("checkbox", { name: "Caught by Agnes (1 action patrolling)" }).check();
  await bramCard.getByRole("button", { name: "Answer" }).click();
  await expect(bramCard.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  const agnesCard = l.locator("section").filter({ has: l.getByRole("heading", { name: "Agnes" }) });
  await agnesCard.getByRole("button", { name: "Answer" }).click();
  await expect(agnesCard.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await l.screenshot(shots("cycle-feeding-territories"));

  await send(l, "POST", `/api/cycles/${cycle}/close`, { add_to_ceiling: false });
  // Their Feed and Patrol actions are responses still to write: the feeding answers go first.
  expect((await send(l, "POST", `/api/cycles/${cycle}/deliver`, { partial: true })).delivered).toBe(2);
  await b.goto(`/characters/${bram}/results`);
  await expect(b.getByText("You were caught poaching in Docks by Agnes.")).toBeVisible();
  await a.goto(`/characters/${agnes}/results`);
  await expect(a.getByText("Patrolling Docks, you caught Bram poaching.")).toBeVisible();
});

test("feeding territories: a Triumphant character is told she may feed in another's without poaching, but can't patrol it (#1635)", async ({ browser }) => {
  const people = [await person(browser, "dttrium-custodian"), await person(browser, "dttrium-lead"), await person(browser, "dttrium-player")] as const;
  const guest = await person(browser, "dttrium-guest");
  const { lead: l, troupe, bram, agnes, send, open } = await feedingTroupe(...people, `Laurel Court ${run}`, guest, "Camarilla");
  await send(l, "PUT", `/api/troupes/${troupe}/feeding`, { feeding: "book", territories: true });
  await send(l, "POST", `/api/troupes/${troupe}/feeding-territories`, { name: "Docks", size: "small", holder_ids: [bram] });
  await send(l, "POST", `/api/characters/${agnes}/status`, { name: "Triumphant", patron_text: "Prince Aurelian", reason: "Brought down a Forsaken" });
  await open();

  const a = guest.page;
  await a.goto(`/characters/${agnes}/downtime`);
  const actions = a.locator("section").filter({ has: a.getByRole("heading", { name: "Downtime action" }) });
  await actions.getByRole("button", { name: /^Add an action/ }).click();
  await actions.getByRole("radio", { name: /^Feed/ }).click();
  await actions.getByLabel("Feed in a territory").selectOption({ label: "Docks (held by Bram)" });
  await expect(actions.getByText(/^Your character may feed here without poaching\./)).toBeVisible();
  await expect(actions.getByText(/That is poaching/)).toHaveCount(0);
  await a.screenshot(shots("downtime-feeding-triumphant"));
  await actions.getByRole("button", { name: /^Add an action/ }).click();
  await actions.getByRole("radio", { name: /^Patrol/ }).click();
  await expect(actions.getByLabel("Territory to patrol").getByRole("option")).toHaveText(["Choose…"]);
});

test("with the Rack, staff lay out the cycle's vessels and a player takes one in place of feeding actions", async ({ browser }) => {
  const people = [await person(browser, "dtrack-custodian"), await person(browser, "dtrack-lead"), await person(browser, "dtrack-player")] as const;
  const { lead: l, player: b, troupe, bram, cycle, send } = await feedingTroupe(...people, `Rack Court ${run}`);

  // The Rack needs Blood Resonance: it is offered once that is on.
  await setupSection(l, troupe, "between-games");
  const rackBox = feedingCard(l).getByRole("switch", { name: /^The Rack/ });
  await expect(rackBox).toBeDisabled();
  await feedingCard(l).getByRole("switch", { name: /^Blood Resonance/ }).click();
  await expect(rackBox).toBeEnabled();
  await rackBox.click();
  await expect(rackBox).toBeChecked();

  // The lead lays out the cards the book suggests for one player: 2.
  await l.goto(`/troupes/${troupe}/downtimes/${cycle}/feeding`);
  const rack = l.locator("section").filter({ has: l.getByRole("heading", { name: "The Rack" }) });
  await expect(rack.getByText("The book suggests 2 for 1 taking part (p. 306).")).toBeVisible();
  await expect(l.getByRole("heading", { name: "Feeding by clan" })).toHaveCount(0);
  await rack.getByRole("button", { name: "Lay out 2 cards" }).click();
  await expect(rack.getByText("2 of 2 left on the Rack.")).toBeVisible();

  // Bram takes the first vessel on the Rack.
  await b.goto(`/characters/${bram}/downtime`);
  const feeding = b.locator("section").filter({ has: b.getByRole("heading", { name: "Feeding" }) });
  const first = feeding.getByRole("region", { name: "On the Rack" }).getByRole("listitem").first();
  await expect(first).toBeVisible();
  await expect(feeding.getByLabel("Actions spent feeding")).toHaveCount(0);
  const label = (await first.getAttribute("aria-label"))!;
  const number = label.replace("Feeding Card ", "");
  await first.getByRole("button", { name: "Take" }).click();
  await expect(feeding.getByRole("status")).toContainText(`Your vessel: ${number}`);
  await b.screenshot(shots("downtime-feeding-rack"));
  await b.getByRole("button", { name: "Submit downtime" }).click();
  await expect(b.getByText("Submitted", { exact: true })).toBeVisible();

  // The lead answers full Blood, with the vessel's Resonance already chosen.
  await l.reload();
  const card = l.locator("section").filter({ has: l.getByRole("heading", { name: "Bram" }) });
  await expect(card.getByLabel("Bram's vessel")).toContainText(`Took Feeding Card ${number}`);
  await expect(card.getByRole("radio", { name: "Full Blood next game" })).toBeChecked();
  await expect(card.getByLabel("Resonance fed on")).not.toHaveValue("");
  await card.getByRole("button", { name: "Answer" }).click();
  await expect(card.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await expect(rack.getByText("1 of 2 left on the Rack.")).toBeVisible();
  await l.screenshot(shots("cycle-feeding-rack"));

  await send(l, "POST", `/api/cycles/${cycle}/close`, { add_to_ceiling: false });
  expect((await send(l, "POST", `/api/cycles/${cycle}/deliver`)).delivered).toBe(1);
  await b.goto(`/characters/${bram}/results`);
  await expect(b.getByText(new RegExp(`Feeding Card ${number}, `)).first()).toBeVisible();
  await expect(b.getByText("Full Blood next game.")).toBeVisible();
});

test("with the Rack, a Ventrue's feeding names her prey, and staff are told she has no feeding numbers until they give her some (#1218)", async ({ browser }) => {
  const custodian = await person(browser, "larder-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "larder-lead");
  const player = await person(browser, "larder-player");
  const headers = { "X-Horatio": "1" };
  const send = async (page: Page, method: "POST" | "PUT", url: string, data: object = {}) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Royal Larder ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  await send(l, "PUT", `/api/troupes/${troupe.id}/feeding`, { feeding: "book", resonance: true, rack: true });
  // Octavia, a Ventrue who named her prey with her clan.
  const p = player.page;
  const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name: "Octavia Rusu" });
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Ventrue", detail: "night-shift nurses", rating: null });
  const picks: Record<string, [string, number][]> = {
    attributes: [["Physical", 7], ["Social", 5], ["Mental", 3]],
    focus_physicals: [["Strength", 1]],
    focus_mentals: [["Wits", 1]],
    focus_socials: [["Charisma", 1]],
    skills: [["Brawl", 4], ["Dodge", 3], ["Athletics", 3], ["Awareness", 2], ["Empathy", 2], ["Firearms", 2], ["Investigation", 1], ["Leadership", 1], ["Medicine", 1], ["Melee", 1]],
    backgrounds: [["Fame", 3], ["Resources", 2], ["Generation", 1]],
    disciplines: [["Dominate", 2], ["Fortitude", 1], ["Presence", 1]],
  };
  for (const [category, list] of Object.entries(picks))
    await send(p, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([n, rating]) => ({ name: n, rating })) });
  await send(p, "POST", `/api/characters/${id}/creation/complete`);
  const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
  await send(l, "POST", `/api/approvals/${asked.id}/approve`);
  const now = Date.now();
  const cycle = await send(l, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Lean month",
    closes_at: new Date(now + 7 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9 * 86400e3).toISOString(),
  });
  await send(l, "POST", `/api/cycles/${cycle.id}/open`);

  // Her downtime's Feeding section says what she feeds on (core p. 68).
  await p.goto(`/characters/${id}/downtime`);
  const feeding = p.locator("section").filter({ has: p.getByRole("heading", { name: "Feeding" }) });
  await expect(feeding).toContainText("Ventrue weakness: you feed only on night-shift nurses;");

  // Staff are told she has no feeding numbers yet, until they give her some (Vol. 2, p. 301).
  await l.goto(`/troupes/${troupe.id}/downtimes/${cycle.id}/feeding`);
  const card = l.locator("section").filter({ has: l.getByRole("heading", { name: "Octavia Rusu" }) });
  const flags = card.getByLabel("Octavia Rusu's feeding numbers to look at");
  await expect(flags).toContainText("Ventrue weakness: Octavia Rusu has no feeding numbers yet.");
  await card.getByText("Set a feeding restriction for Octavia Rusu").click();
  await card.getByLabel("Restriction").selectOption("only");
  await card.getByRole("group", { name: "Last digits" }).getByLabel("5", { exact: true }).check();
  await card.getByRole("group", { name: "Last digits" }).getByLabel("9", { exact: true }).check();
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card.getByText("Feeding restriction: Only cards ending in 5 or 9")).toBeVisible();
  await expect(flags).toHaveCount(0);
});
