import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { characterTab, closeContextsAfterEach, closeTabSettings, expectTrail, isPhone, makeCustodian, onceAnswered, openNewTroupe, openSections, PASSWORD, person, run, shots, shutSections, tabSettings, topBar, troupeTab, troupeLog } from "./support";

/** Storytellers building NPCs, of every kind and form. */

closeContextsAfterEach();

test("storytellers build an NPC quickly and give it a title", async ({ browser }) => {
  const custodian = await person(browser, "npc-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "npc-lead");
  const troupeName = `Court of Smoke ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  const created = custodian.page.waitForResponse((r) => r.url().endsWith("/api/troupes") && r.request().method() === "POST");
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  const response = await created;
  expect(response.status(), await response.text()).toBe(201);
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  const p = lead.page;
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  // The NPCs are a group of the troupe's own, apart from the player characters (#1516).
  await troupeTab(p, "All NPCs");
  await expect(p).toHaveURL(/\/npcs$/);
  await p.getByRole("button", { name: "New NPC" }).click();
  await expect(p.getByRole("heading", { name: "New NPC" })).toBeVisible();
  await p.getByLabel("Name").fill("Prince Vasquez");
  await p.getByRole("button", { name: "Quick build" }).click();
  await expect(p.getByRole("heading", { name: "Prince Vasquez" })).toBeVisible();

  // Each choice is a drop-down that searches as one types and says what each option is (#1039):
  // a clan, its in-clan disciplines, under its name and in the detail of the one highlighted.
  // The mouse is where Ventrue comes to be as the list narrows, on a clan that goes from it (#1772).
  await p.getByRole("combobox", { name: "Clan", exact: true }).click();
  await p.getByRole("listbox", { name: "Clan" }).getByRole("option").first().hover();
  await p.getByRole("combobox", { name: "Clan", exact: true }).fill("ventr");
  const ventrue = p.getByRole("option", { name: "Ventrue", exact: true });
  await expect(ventrue).toHaveAccessibleDescription(/In-clan: Dominate, Fortitude, Presence/);
  await ventrue.hover();
  await expect(p.getByText("In-clan disciplines: Dominate, Fortitude, Presence.")).toBeVisible();
  await p.screenshot(shots("npc-clan-choice"));
  await ventrue.click();
  await expect(p.getByLabel("Clan", { exact: true })).toHaveValue("Ventrue");
  // A Prince must be Camarilla: a title of a sect goes only to its characters.
  await choose(p, "Sect", "Camarilla");
  await expect(p.getByLabel("Sect", { exact: true })).toHaveValue("Camarilla");
  // Creation picks are fitted to an NPC built quickly, so its creation dots are free as a
  // player character's are (#527): Social takes the attribute pick at 7, and its eighth
  // dot is bought (attributes: 3 a dot).
  await p.getByRole("button", { name: "Social 8", exact: true }).click();
  await expect(p.getByText("3 XP", { exact: true })).toBeVisible();
  // Each attribute's focus is chosen beside it, one of three; choosing again swaps it.
  await expect(p.getByRole("heading", { name: "Focuses" })).toHaveCount(0);
  await choose(p, "Social focus", "Charisma");
  await expect(p.getByLabel("Social focus", { exact: true })).toHaveValue("Charisma");
  await choose(p, "Social focus", "Manipulation");
  await expect(p.getByLabel("Social focus", { exact: true })).toHaveValue("Manipulation");
  await expect(p.getByText("3 XP", { exact: true })).toBeVisible(); // focuses are free
  // The skill pick at 4, and the fifth dot bought: 5 at Generation 1's × 1.
  await p.getByRole("button", { name: "Leadership 5", exact: true }).click();
  await expect(p.getByText("8 XP", { exact: true })).toBeVisible();
  // Morality is one path at one rating: moving to a Path keeps the rating, free.
  await expect(p.getByLabel("Morality", { exact: true })).toHaveValue("Humanity");
  await p.getByRole("button", { name: "Humanity 4", exact: true }).click();
  await expect(p.getByRole("button", { name: "Humanity 4", exact: true })).toHaveAttribute("aria-pressed", "true");
  await choose(p, "Morality", "Path of Caine");
  await expect(p.getByLabel("Morality", { exact: true })).toHaveValue("Path of Caine");
  await expect(p.getByRole("button", { name: "Caine 4", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(p.getByRole("button", { name: /^Humanity \d+$/ })).toHaveCount(0);
  await expect(p.getByText("8 XP", { exact: true })).toBeVisible();
  await p.screenshot(shots("npc"));

  // Its badge, from the Build tab: the same dialog as a player character's, then printing.
  await p.getByRole("button", { name: "Badge", exact: true }).click();
  await expect(p.getByRole("dialog").getByText("Path of Caine")).toBeVisible();
  const npcBadgeTab = p.context().waitForEvent("page");
  await p.getByRole("dialog").getByRole("button", { name: "Print badge" }).click();
  const npcBadge = await npcBadgeTab;
  await expect(npcBadge.getByRole("article", { name: "Badge for Prince Vasquez" }).getByText("Ventrue · Neonate")).toBeVisible();
  await npcBadge.close();
  await p.getByRole("dialog").getByRole("button", { name: "Close" }).click();

  // Titles are given on the troupe's Roster tab, where Show NPCs too shows NPCs beside player characters (#1516).
  await (await topBar(p)).getByRole("link", { name: "Troupes" }).click();
  await p.getByRole("link", { name: troupeName }).click();
  await troupeTab(p, "Roster");
  await expect(p.getByText("No player characters have joined this troupe yet.")).toBeVisible();
  // A click, not check(): the tick goes in the address, which redraws the list.
  await p.getByRole("checkbox", { name: "Show NPCs too" }).click();
  await expect(p.getByRole("checkbox", { name: "Show NPCs too" })).toBeChecked();
  await expect(p).toHaveURL(/\/roster\?npcs=1$/);
  await p.getByRole("button", { name: "Actions for Prince Vasquez" }).click();
  await p.getByRole("menuitem", { name: "Titles…" }).click();
  const titles = p.getByRole("dialog", { name: "Prince Vasquez's titles" });
  await titles.getByLabel("Title").fill("Prince");
  await p.screenshot(shots("give-title"));
  await titles.getByLabel("Title").press("Enter");
  await expect(titles.getByRole("button", { name: "Take the title Prince from Prince Vasquez" })).toBeVisible();
  await titles.getByRole("button", { name: "Close" }).click();
  // The title shows on the row, to read.
  await expect(p.getByRole("list", { name: "Prince Vasquez's titles" }).getByText("Prince")).toBeVisible();
  // Under the list, what the pill's star means: a hover title never shows on a phone (#919).
  await expect(p.getByText("★ marks a character's active title, the one that gives status.")).toBeVisible();
  await p.screenshot(shots("roster-titles"));
  await troupeLog(p);
  await expect(p.getByText("npc-lead gave Prince Vasquez the title Prince.")).toBeVisible();

  // The NPCs: badges for those ticked or for every NPC, and each one's Play View.
  const troupeId = new URL(p.url()).pathname.split("/")[2]!;
  const another = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers: { "X-Horatio": "1" }, data: { name: "Sheriff Ilse", wizard: false } });
  expect(another.status(), await another.text()).toBe(201);
  await p.goto(`/troupes/${troupeId}/npcs`);
  await expect(p.getByRole("heading", { name: "NPCs", exact: true })).toBeVisible();
  await p.getByLabel("Select Prince Vasquez").check();
  await p.getByRole("button", { name: /^Print…/ }).click();
  let badgesTab = p.context().waitForEvent("page");
  await p.getByRole("button", { name: "Badges for selected (1)" }).click();
  let badges = await badgesTab;
  await expect(badges.getByRole("article")).toHaveCount(1);
  await expect(badges.getByRole("article", { name: "Badge for Prince Vasquez" }).getByText("Prince", { exact: true })).toBeVisible();
  await badges.close();
  badgesTab = p.context().waitForEvent("page");
  await p.getByRole("button", { name: "Badges for all 2" }).click();
  badges = await badgesTab;
  await expect(badges.getByRole("article")).toHaveCount(2);
  await expect(badges.getByRole("article", { name: "Badge for Sheriff Ilse" })).toBeVisible();
  await badges.close();
  // Each NPC's actions are behind the same ⋯ as a player character's: Play first, listing it
  // on the Who's Who, and its badge.
  // Listed shows as Yes in its column, or under the name on a phone.
  const listed = p.getByRole("row", { name: "Sheriff Ilse" }).getByText(/^(Yes|On the Who’s Who)$/).filter({ visible: true });
  await expect(listed).toHaveCount(0);
  await p.getByRole("button", { name: "Actions for Sheriff Ilse" }).click();
  await p.getByRole("menuitem", { name: "List on the Who’s Who" }).click();
  await expect(listed).toBeVisible();
  await p.getByRole("button", { name: "Actions for Sheriff Ilse" }).click();
  await p.getByRole("menuitem", { name: "Take off the Who’s Who" }).click();
  await expect(listed).toHaveCount(0);
  await p.getByRole("button", { name: "Actions for Prince Vasquez" }).click();
  await p.getByRole("menuitem", { name: "Badge…" }).click();
  await expect(p.getByRole("dialog", { name: "Prince Vasquez's badge" }).getByText("Path of Caine")).toBeVisible();
  await p.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(p.getByRole("button", { name: "Actions for Prince Vasquez" })).toBeFocused();
  await p.getByRole("button", { name: "Actions for Sheriff Ilse" }).click();
  await p.screenshot(shots("npcs"));
  await p.getByRole("menuitem", { name: "Play", exact: true }).click();
  await expect(p.getByRole("heading", { name: "Sheriff Ilse" })).toBeVisible();
  await expect(p.getByRole("tab", { name: "Tracker" })).toBeVisible();
});

test("a quick NPC's creation picks are fitted, and staff move one by hand", async ({ browser }) => {
  const custodian = await person(browser, "picks-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "picks-lead");
  const { npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Picks", "Corvin Hale");
  const p = lead.page;
  const occult = await p.request.put(`/api/characters/${npcId}/npc/ratings`, { headers: { "X-Horatio": "1" }, data: { category: "skills", name: "Occult", rating: 3 } });
  expect(occult.status(), await occult.text()).toBe(200);
  await p.goto(`/characters/${npcId}`);

  // Fitted for the most XP saved: Brawl 5 takes the pick at 4, Occult 3 the pick at 3;
  // only Brawl's fifth dot is bought. The picks show in the wizard's slots.
  const card = p.getByRole("region", { name: "Skills picks" });
  await expect(p.getByRole("heading", { name: "Creation picks" })).toBeVisible();
  // Each part of the picks is closed to a line of what it holds and what is left (#1037),
  // and opens on demand, one at a time.
  const skills = p.getByRole("button", { name: "Skills", exact: true });
  await expect(skills).toHaveAttribute("aria-expanded", "false");
  await expect(skills).toHaveAccessibleDescription("Brawl 4, Occult 3 · 8 to choose");
  await expect(card).toHaveCount(0);
  await skills.click();
  await expect(skills).toHaveAttribute("aria-expanded", "true");
  await expect(card.getByRole("combobox", { name: "Skills at 4", exact: true })).toHaveValue("Brawl");
  await expect(card.getByRole("combobox", { name: "Skills at 3, pick 1 of 2" })).toHaveValue("Occult");
  await expect(p.getByText("5 XP", { exact: true })).toBeVisible();
  await expect(p.getByText("by hand", { exact: true })).toHaveCount(0);

  // Its player had Occult at 2 in Yorick: chosen there, it moves, placed by hand, and its third dot is bought.
  const at2 = card.getByRole("combobox", { name: "Skills at 2, pick 1 of 3" });
  await at2.click();
  await p.screenshot(shots("npc-picks-open"));
  await p.getByRole("listbox", { name: "Skills at 2, pick 1 of 3" }).getByRole("option", { name: "Occult (at 3)" }).click();
  await expect(at2).toHaveValue("Occult");
  await expect(card.getByRole("combobox", { name: "Skills at 3, pick 1 of 2" })).toHaveValue("");
  await expect(card.getByText("by hand", { exact: true })).toBeVisible();
  await expect(p.getByText("8 XP", { exact: true })).toBeVisible();
  await p.screenshot(shots("npc-picks"));

  // Clearing a slot takes the pick off its trait, and the fitting leaves it alone.
  await card.getByRole("button", { name: "Take Brawl off" }).click();
  await expect(p.getByText("Kept without a pick: Brawl.")).toBeVisible();
  await expect(card.getByRole("combobox", { name: "Skills at 4", exact: true })).toHaveValue("");

  // Fitting all again forgets both.
  await p.getByRole("button", { name: "Fit all again" }).click();
  await expect(card.getByRole("combobox", { name: "Skills at 4", exact: true })).toHaveValue("Brawl");
  await expect(card.getByRole("combobox", { name: "Skills at 3, pick 1 of 2" })).toHaveValue("Occult");
  await expect(p.getByText("by hand", { exact: true })).toHaveCount(0);
  await expect(p.getByText("5 XP", { exact: true })).toBeVisible();
});

test("a quick NPC's Ventrue Royalty places its free backgrounds, and staff take one off", async ({ browser }) => {
  const custodian = await person(browser, "places-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "places-lead");
  const { npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Places", "Aurelia Vane");
  const p = lead.page;
  for (const [category, name, rating] of [
    ["backgrounds", "Resources", 5],
    ["backgrounds", "Haven", 3],
    ["backgrounds", "Allies", 2],
    ["merits", "Ventrue Royalty", 2],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${npcId}/npc/ratings`, { headers: { "X-Horatio": "1" }, data: { category, name, rating } });
    expect(rated.status(), await rated.text()).toBe(200);
  }
  await p.goto(`/characters/${npcId}`);

  // The merit's 4, 3 and 2 are fitted where they save the most (#566): only Resources' fifth
  // dot is bought, beside Brawl's, and the merit's own 2 XP, as a player's (#657).
  const royalty = p.getByRole("region", { name: "Ventrue Royalty places" });
  const royaltyFold = p.getByRole("button", { name: "Ventrue Royalty", exact: true });
  await expect(royaltyFold).toHaveAccessibleDescription("Resources 4, Haven 3, Allies 2");
  await royaltyFold.click();
  await expect(royalty.getByRole("combobox", { name: "Ventrue Royalty at 4", exact: true })).toHaveValue("Resources");
  await expect(royalty.getByRole("combobox", { name: "Ventrue Royalty at 3", exact: true })).toHaveValue("Haven");
  await expect(royalty.getByRole("combobox", { name: "Ventrue Royalty at 2", exact: true })).toHaveValue("Allies");
  await expect(p.getByText("12 XP", { exact: true })).toBeVisible();
  await p.screenshot(shots("npc-places"));

  // Its player had Haven bought, not placed: taken off, Haven takes the creation pick at 3 instead.
  await royalty.getByRole("button", { name: "Take Haven off" }).click();
  await expect(p.getByText("Kept without a merit's free dots: Haven.")).toBeVisible();
  await expect(royalty.getByRole("combobox", { name: "Ventrue Royalty at 3", exact: true })).toHaveValue("");
  await expect(royaltyFold).toHaveAccessibleDescription("Resources 4, Allies 2 · 1 to choose");
  // Opening another part closes this one.
  await p.getByRole("button", { name: "Backgrounds", exact: true }).click();
  await expect(royalty).toHaveCount(0);
  await expect(p.getByRole("region", { name: "Backgrounds picks" }).getByRole("combobox", { name: "Backgrounds at 3", exact: true })).toHaveValue("Haven");

  // Fitting all again puts it back.
  await p.getByRole("button", { name: "Fit all again" }).click();
  await royaltyFold.click();
  await expect(royalty.getByRole("combobox", { name: "Ventrue Royalty at 3", exact: true })).toHaveValue("Haven");
  await expect(p.getByText("Kept without a merit's free dots: Haven.")).toHaveCount(0);
});

test("staff choose a quick NPC's Thaumaturgic Expertise path and a skill's field, keeping its picks", async ({ browser }) => {
  const custodian = await person(browser, "paths-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "paths-lead");
  const { npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Paths", "Isadora Quill");
  const p = lead.page;
  const path = "Thaumaturgy: Path of Caelestikinesis";
  // As a Yorick import leaves it (#570): the merit held with no path chosen, and Crafts with no field.
  for (const [category, name, rating] of [
    ["clan", "Tremere", null],
    ["disciplines", "Thaumaturgy: Path of Blood", 3],
    ["disciplines", path, 2],
    ["merits", "Thaumaturgic Expertise", 1],
    ["skills", "Crafts", 2],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${npcId}/npc/ratings`, { headers: { "X-Horatio": "1" }, data: { category, name, rating } });
    expect(rated.status(), await rated.text()).toBe(200);
  }
  await p.goto(`/characters/${npcId}`);
  await expect(p.getByText("27 XP", { exact: true })).toBeVisible();

  // Both are flagged where they're listed, each with the box to put it right in.
  const expertise = p.getByRole("listitem").filter({ has: p.getByLabel("What Thaumaturgic Expertise applies to") });
  await expect(expertise.getByText("Choose what it applies to:")).toBeVisible();
  await expect(p.getByText("Crafts needs a field:")).toBeVisible();

  // The NPC's own paths are listed first. Chosen, the path is priced in-clan: 6 XP, not 12.
  await expertise.getByLabel("What Thaumaturgic Expertise applies to").selectOption(path);
  await p.screenshot(shots("npc-detail"));
  await expertise.getByRole("button", { name: "Set" }).click();
  await expect(p.getByText("21 XP", { exact: true })).toBeVisible();
  await expect(p.getByText("Choose what it applies to:")).toHaveCount(0);
  await expect(p.getByText(`Thaumaturgic Expertise: ${path}`, { exact: true })).toBeVisible();

  // Crafts takes its field in place, and keeps its rating and its creation pick.
  await p.getByLabel("Crafts field", { exact: true }).fill("Illumination");
  await p.getByLabel("Crafts field", { exact: true }).press("Enter");
  await expect(p.getByRole("button", { name: "Crafts: Illumination 2", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(p.getByText("Crafts needs a field:")).toHaveCount(0);
  await expect(p.getByText("21 XP", { exact: true })).toBeVisible();

  // And it can be changed again later.
  await p.getByRole("button", { name: "Edit the detail of Crafts: Illumination" }).click();
  await p.getByLabel("Crafts field", { exact: true }).fill("Painting");
  await p.getByRole("button", { name: "Set", exact: true }).click();
  await expect(p.getByRole("button", { name: "Crafts: Painting 2", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(p.getByText("21 XP", { exact: true })).toBeVisible();
});

test("staff give a quick NPC Elite specialisations from the troupe's list, naming their own until the troupe holds NPCs to it (#1360)", async ({ browser }) => {
  const custodian = await person(browser, "npclist-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "npclist-lead");
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Tallies", "Silas Merrow");
  const p = lead.page;
  const headers = { "X-Horatio": "1" };
  const listed = await p.request.put(`/api/troupes/${troupeId}/specializations/influence_elite_specializations`, { headers, data: { names: ["Police", "Finance"] } });
  expect(listed.status(), await listed.text()).toBe(200);
  const rated = await p.request.put(`/api/characters/${npcId}/npc/ratings`, { headers, data: { category: "backgrounds", name: "Influences: The Elite", rating: 3 } });
  expect(rated.status(), await rated.text()).toBe(200);
  await p.goto(`/characters/${npcId}`);

  // Under the Influence in the builder, as on a player's sheet: no free-text Detail box for it.
  await expect(p.getByText("Influence: Elite 0 of 3")).toBeVisible();
  await expect(p.getByRole("button", { name: "Add a detail to Influences: The Elite" })).toHaveCount(0);
  await p.getByRole("button", { name: "Add to Influence: Elite" }).click();
  await expect(p.getByRole("button", { name: "Finance", exact: true })).toBeVisible();
  // The troupe's list is offered, and staff may name their own while the troupe allows it.
  const own = p.locator("form").filter({ has: p.getByLabel("Name a Influence: Elite") });
  await own.getByLabel("Name a Influence: Elite").fill("Shipping");
  await own.getByRole("button", { name: "Add", exact: true }).click();
  await expect(p.getByRole("button", { name: "Remove Shipping" })).toBeVisible();
  await p.getByRole("button", { name: "Add to Influence: Elite" }).click();
  await p.getByRole("button", { name: "Police", exact: true }).click();
  await expect(p.getByRole("button", { name: "Remove Police" })).toBeVisible();

  // The troupe holds its NPCs to its lists.
  await p.goto(`/troupes/${troupeId}/setup/world/specialisations/influence-elite`);
  const toggle = p.getByRole("switch", { name: /^NPCs choose from these lists/ });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();

  // Now only the list: no box to name another. What it held stays.
  await p.goto(`/characters/${npcId}`);
  await expect(p.getByText("Influence: Elite 2 of 3")).toBeVisible();
  await p.getByRole("button", { name: "Add to Influence: Elite" }).click();
  await expect(p.getByRole("button", { name: "Finance", exact: true })).toBeVisible();
  await expect(p.getByLabel("Name a Influence: Elite")).toHaveCount(0);
  await p.getByRole("button", { name: "Finance", exact: true }).click();
  await expect(p.getByRole("button", { name: "Remove Finance" })).toBeVisible();
  await expect(p.getByRole("button", { name: "Remove Shipping" })).toBeVisible();
  await expect(p.getByText("Influence: Elite 3 of 3")).toBeVisible();
});

test("staff choose what a quick NPC's Piece That Remains gives on its sheet, and change it in the builder (#577)", async ({ browser }) => {
  const custodian = await person(browser, "given-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "given-lead");
  const { npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of the Given", "Mercy Ashgrove");
  const p = lead.page;
  // As an import from before #577 left it: the merit held, with nothing given.
  for (const [category, name, rating] of [
    ["clan", "Caitiff", null],
    ["backgrounds", "Resources", 5],
    ["backgrounds", "Haven", 3],
    ["backgrounds", "Allies", 2],
    ["merits", "Piece That Remains", 2],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${npcId}/npc/ratings`, { headers: { "X-Horatio": "1" }, data: { category, name, rating } });
    expect(rated.status(), await rated.text()).toBe(200);
  }
  await p.goto(`/characters/${npcId}`);
  await expect(p.getByText("21 XP", { exact: true })).toBeVisible();

  // On the Sheet tab, staff choose the clan merit it gives.
  await characterTab(p, "Sheet");
  const piece = p.locator('[data-free-choices="Piece That Remains"]');
  await expect(piece).toContainText("not chosen yet");
  await piece.getByRole("button", { name: "Choose the free traits for Piece That Remains" }).click();
  await piece.getByRole("combobox").selectOption("Ventrue Royalty");
  await p.screenshot(shots("npc-given-merit"));
  await piece.getByRole("button", { name: "Save" }).click();
  await expect(piece.getByRole("button", { name: "Edit the free traits for Piece That Remains" })).toBeVisible();
  await expect(piece).toContainText("Ventrue Royalty");
  // Royalty is held, free, and its own dots are placed with the creation picks.
  await expect(p.locator('[data-free-choices="Ventrue Royalty"]')).toContainText("placed with the NPC's creation picks");

  // Back in the builder, Royalty's 4, 3 and 2 are fitted onto the backgrounds: 21 XP falls to 12.
  await characterTab(p, "Build");
  await expect(p.getByText("12 XP", { exact: true })).toBeVisible();
  const royalty = p.getByRole("region", { name: "Ventrue Royalty places" });
  await p.getByRole("button", { name: "Ventrue Royalty", exact: true }).click();
  await expect(royalty.getByRole("combobox", { name: "Ventrue Royalty at 4", exact: true })).toHaveValue("Resources");

  // In the builder the merit's free traits are one line (#1037), opening into the choices and closing again.
  const built = p.locator('[data-free-choices="Piece That Remains"]');
  await expect(built).toHaveText(/^Given free:\s*Ventrue Royalty/);
  await expect(built.getByRole("combobox")).toHaveCount(0);
  const change = built.getByRole("button", { name: "Edit the free traits for Piece That Remains" });
  await expect(change).toHaveAttribute("aria-expanded", "false");
  await change.click();
  await expect(built.getByRole("combobox")).toHaveValue("Ventrue Royalty");
  await built.getByRole("button", { name: "Close the free traits for Piece That Remains" }).click();
  await expect(built.getByRole("combobox")).toHaveCount(0);

  // Changed under the merit in the builder: Royalty goes, with its places, and the price with it.
  await change.click();
  await built.getByRole("combobox").selectOption("Aura of Command");
  await built.getByRole("button", { name: "Save" }).click();
  await expect(built).toHaveText(/^Given free:\s*Aura of Command/);
  await expect(p.getByText("21 XP", { exact: true })).toBeVisible();
  await expect(royalty).toHaveCount(0);
});

/** Choose `option` from one of the NPC builder's drop-downs (#1039). */
async function choose(p: Page, label: string, option: string) {
  await p.getByRole("combobox", { name: label, exact: true }).click();
  await p.getByRole("listbox", { name: label }).getByRole("option", { name: option, exact: true }).click();
}

/** A troupe led by `lead`, made by the custodian, with a sheeted vampire NPC built in it. */
async function troupeWithNpc(custodian: Page, lead: string, troupe: string, npc: string): Promise<{ troupeId: string; npcId: string }> {
  const headers = { "X-Horatio": "1" };
  const made = await custodian.request.post("/api/troupes", { headers, data: { name: `${troupe} ${run}`, lead_handle: lead } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const built = await custodian.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: npc, wizard: false } });
  expect(built.status(), await built.text()).toBe(201);
  const npcId = (await built.json()).id;
  for (const [category, name, rating] of [
    // Physical and Brawl take creation picks at 5 and 4 (#527); Brawl's fifth dot is bought.
    ["attributes", "Physical", 5],
    ["skills", "Brawl", 5],
  ] as const) {
    const rated = await custodian.request.put(`/api/characters/${npcId}/npc/ratings`, { headers, data: { category, name, rating } });
    expect(rated.status(), await rated.text()).toBe(200);
  }
  return { troupeId, npcId };
}

test("a storyteller gives an NPC to a player, who finds it among their characters", async ({ browser }) => {
  const custodian = await person(browser, "gift-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "gift-lead");
  const heir = await person(browser, "gift-heir");
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Gifts", "Odette Lamarr");

  const p = lead.page;
  await p.goto(`/troupes/${troupeId}/npcs`);
  await p.getByRole("button", { name: "Actions for Odette Lamarr" }).click();
  await p.getByRole("menuitem", { name: "Give to a player…" }).click();
  const dialog = p.getByRole("dialog", { name: "Give Odette Lamarr to a player" });
  await dialog.getByLabel("Player").fill(heir.handle);
  await dialog.getByRole("listbox", { name: "People" }).getByRole("option", { name: `@${heir.handle}` }).click();
  await dialog.getByLabel("Unspent XP to carry over").fill("6");
  await dialog.getByLabel("Why").fill("Banked in our old records");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByText(/^It becomes .*'s character, at home in Court of Gifts/)).toBeVisible();
  await expect(dialog.getByText(/Then 6 XP carried over/)).toBeVisible();
  await p.screenshot(shots("give-npc"));
  await dialog.getByRole("button", { name: `Give Odette Lamarr to @${heir.handle}` }).click();
  await expect(dialog).toBeHidden();
  await expect(p.getByText("No NPCs yet.")).toBeVisible();

  // The player is told, and has it: at home in the troupe, its XP balanced plus what was carried over.
  const h = heir.page;
  await h.reload();
  await expect(h.getByRole("link", { name: /Odette Lamarr/ }).first()).toBeVisible();
  await h.goto(`/characters/${npcId}/xp`);
  await expect(h.getByText("Unspent XP carried over: Banked in our old records")).toBeVisible();
  await expect(h.getByText(/^Imported: what Odette Lamarr's sheet cost/)).toBeVisible();
  const xp = await (await h.request.get(`/api/characters/${npcId}/xp`)).json();
  expect(xp.reduce((sum: number, e: { amount: number }) => sum + e.amount, 0)).toBe(6);
  const character = await (await h.request.get(`/api/characters/${npcId}`)).json();
  expect([character.kind, character.home_troupe_id]).toEqual(["pc", troupeId]);
  const notes = await (await h.request.get("/api/notifications")).json();
  expect(notes.items.map((n: { summary: string }) => n.summary)).toContain(`Odette Lamarr is yours now: Court of Gifts ${run} gave it to you, at home there and accepted`);
});

test("a storyteller assigns an NPC to a narrator, who sees and plays it alone, then takes it back (#1341)", async ({ browser }) => {
  const custodian = await person(browser, "npca-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "npca-lead");
  const narrator = await person(browser, "npca-narrator");
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Borrowed Masks", "Corvin Hale");
  const headers = { "X-Horatio": "1" };
  const other = await custodian.page.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Mirela Voss", wizard: false } });
  expect(other.status(), await other.text()).toBe(201);
  const staffed = await lead.page.request.put(`/api/troupes/${troupeId}/staff`, { headers, data: { handle: narrator.handle, role: "narrator" } });
  expect(staffed.status(), await staffed.text()).toBe(200);

  // From the NPC's ⋯ under NPCs: narrators first, then players, under headings.
  const p = lead.page;
  await p.goto(`/troupes/${troupeId}/npcs`);
  await p.getByRole("button", { name: "Actions for Corvin Hale" }).click();
  await p.getByRole("menuitem", { name: "Assign to someone…" }).click();
  const dialog = p.getByRole("dialog", { name: "Assign Corvin Hale" });
  await dialog.getByLabel("Assign to").selectOption({ label: `npca-narrator (@${narrator.handle})` });
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await p.screenshot(shots("assign-npc"));
  await dialog.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(dialog).toBeHidden();
  const assignedTo = p.getByRole("list", { name: "Corvin Hale is assigned to" }).filter({ visible: true });
  await expect(assignedTo.getByText(`@${narrator.handle}`)).toBeVisible();
  await expect(assignedTo.getByText("· Narrator", { exact: true })).toBeVisible();

  // The narrator's My NPCs, under NPCs (#1516), shows that NPC alone, and its page its sheet to read and Play.
  const n = narrator.page;
  await n.goto(`/troupes/${troupeId}`);
  await troupeTab(n, "My NPCs");
  await expect(n).toHaveURL(new RegExp(`/troupes/${troupeId}/npcs$`));
  await expect(n.getByRole("link", { name: "Corvin Hale" })).toBeVisible();
  await expect(n.getByRole("link", { name: "Mirela Voss" })).toHaveCount(0);
  await expect(n.getByRole("button", { name: "New NPC" })).toHaveCount(0);
  await n.getByRole("link", { name: "Corvin Hale" }).click();
  await expect(n).toHaveURL(new RegExp(`/characters/${npcId}$`));
  await expect(n.getByText("Assigned to you by its troupe's staff to view and play.")).toBeVisible();
  // Its picture is the troupe's to change.
  await expect(n.getByRole("button", { name: /picture/ })).toHaveCount(0);
  await n.screenshot(shots("assigned-npc"));
  // Its trail leads to where it lives, the NPCs, which shows them theirs (#1345, #1516); each crumb opens for them.
  const masks = `Court of Borrowed Masks ${run}`;
  await expectTrail(n, [masks, "NPCs"]);
  const trail = n.getByRole("navigation", { name: "Breadcrumb" });
  await trail.getByRole("link", { name: isPhone(n) ? "← NPCs" : "NPCs", exact: true }).click();
  await expect(n).toHaveURL(new RegExp(`/troupes/${troupeId}/npcs$`));
  await expect(n.getByRole("link", { name: "Corvin Hale" })).toBeVisible();
  await n.goto(`/characters/${npcId}`);
  await n.getByRole("link", { name: "Play", exact: true }).first().click();
  await expect(n).toHaveURL(new RegExp(`/play/characters/${npcId}`));
  await expect(n.getByRole("heading", { name: "Corvin Hale" })).toBeVisible();
  // Their Characters page lists it apart from their own, with its troupe.
  await n.goto("/characters");
  const yours = n.getByRole("region", { name: "NPCs you play" });
  await expect(yours.getByRole("link", { name: "Corvin Hale" })).toBeVisible();
  await expect(yours.getByRole("link", { name: masks })).toBeVisible();

  // Taken back from the Roster, asked first: the narrator is told, and it's gone.
  await p.reload();
  await assignedTo.getByRole("button", { name: `Take back Corvin Hale from @${narrator.handle}` }).click();
  await p.getByRole("dialog", { name: "Take back Corvin Hale?" }).getByRole("button", { name: "Take back" }).click();
  await expect(p.getByRole("list", { name: "Corvin Hale is assigned to" }).filter({ visible: true })).toHaveCount(0);
  await onceAnswered(n, "/api/npc-assignments/mine", () => n.reload());
  await expect(n.getByRole("region", { name: "NPCs you play" })).toHaveCount(0);
  const notes = await (await n.request.get("/api/notifications")).json();
  expect(notes.items.map((i: { summary: string }) => i.summary)).toContain(`npca-lead took back Corvin Hale in ${masks}. You can no longer see or play it.`);
});

test("a storyteller archives an NPC: it leaves the NPC list, search and the sire picker until Show archived is ticked, and is unarchived (#1457)", async ({ browser }) => {
  const custodian = await person(browser, "npcarc-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "npcarc-lead");
  // A word only this test's NPCs have, for the search.
  const word = `Gaunt${run}`;
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Dust Covers", `Philippa ${word}`);
  const headers = { "X-Horatio": "1" };
  const other = await custodian.page.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: `Linus ${word}`, wizard: false } });
  expect(other.status(), await other.text()).toBe(201);
  const linus = (await other.json()).id;
  const philippa = `Philippa ${word}`;

  // From its ⋯: archived, with a badge and a banner to undo it.
  const p = lead.page;
  await p.goto(`/characters/${npcId}`);
  await p.getByRole("button", { name: `More for ${philippa}` }).click();
  await p.getByRole("menuitem", { name: "Archive…" }).click();
  const dialog = p.getByRole("dialog", { name: `Archive ${philippa}` });
  await expect(dialog.getByText(/Nothing in play changes, and you can unarchive it at any time/)).toBeVisible();
  await dialog.getByRole("button", { name: `Archive ${philippa}` }).click();
  await expect(dialog).toBeHidden();
  const banner = p.locator("section", { has: p.getByRole("heading", { name: "Archived", exact: true }) });
  await expect(banner.getByText(`npcarc-lead archived ${philippa} on`)).toBeVisible();
  await p.screenshot(shots("archived-npc"));

  // Gone from the NPCs, until Show archived is ticked.
  await p.goto(`/troupes/${troupeId}/npcs`);
  await expect(p.getByRole("link", { name: `Linus ${word}` })).toBeVisible();
  await expect(p.getByRole("link", { name: philippa })).toHaveCount(0);
  // A click, not check(): the tick goes in the address, which redraws the list.
  await p.getByRole("checkbox", { name: "Show archived" }).click();
  await expect(p.getByRole("checkbox", { name: "Show archived" })).toBeChecked();
  await expect(p.getByRole("link", { name: philippa })).toBeVisible();
  await expect(p).toHaveURL(/archived=1/);

  // Gone from search, which offers Show archived.
  await p.getByRole("banner").getByRole("button", { name: "Search everything" }).click();
  await p.getByRole("searchbox", { name: "Search for" }).fill(word);
  const search = p.getByRole("dialog", { name: "Search" });
  const characters = search.getByRole("region", { name: "Characters" });
  await expect(characters.getByRole("link", { name: `Linus ${word}` })).toBeVisible();
  await expect(characters.getByRole("link", { name: philippa })).toHaveCount(0);
  await search.getByRole("checkbox", { name: "Show archived" }).check();
  await expect(characters.getByRole("link", { name: philippa })).toBeVisible();
  await p.keyboard.press("Escape");

  // Gone from a picker: Linus's sire can't be her.
  await p.goto(`/characters/${linus}`);
  await p.getByRole("button", { name: `More for Linus ${word}` }).click();
  await p.getByRole("menuitem", { name: "Sire…" }).click();
  const form = p.locator("section", { has: p.getByRole("heading", { name: `Linus ${word}'s sire` }) });
  await form.getByRole("radio", { name: "A vampire in the troupe" }).check();
  const sire = form.getByLabel("Sire", { exact: true });
  await expect(sire.locator("option")).toHaveText(["Choose…"]);

  // Unarchived from her banner: back in the NPCs.
  await p.goto(`/characters/${npcId}`);
  await banner.getByRole("button", { name: "Unarchive" }).click();
  await expect(banner).toBeHidden();
  await p.goto(`/troupes/${troupeId}/npcs`);
  await expect(p.getByRole("link", { name: philippa })).toBeVisible();
  await expect(p.getByRole("checkbox", { name: "Show archived" })).not.toBeChecked();
});

test("a storyteller deletes an NPC that owes a boon and has a ghoul: the dialog lists both as kept with its name, and they keep it (#1457)", async ({ browser }) => {
  const custodian = await person(browser, "npcdel-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "npcdel-lead");
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Last Rites", "Ambrose Kettle");
  const p = lead.page;
  const headers = { "X-Horatio": "1" };
  const send = async (method: "POST" | "PUT" | "PATCH", url: string, data: object) => {
    const response = await p.request.fetch(url, { method, headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return response.json();
  };
  // A Toreador, who owes the Harbourmaster a boon and is domitor to Fennick Dray.
  await send("PUT", `/api/characters/${npcId}/npc/ratings`, { category: "clan", name: "Toreador" });
  await send("PUT", `/api/troupes/${troupeId}/boon-ledger`, { on: true });
  await send("POST", `/api/troupes/${troupeId}/boons`, {
    boons: [{ debtor: { character_id: npcId }, creditor: { name: "The Harbourmaster" }, kind: "minor", made_on: "2026-10-03", reason: "Passage past the docks" }],
    note: "",
  });
  const ghoul = await send("POST", "/api/characters", { splat: "ghoul", name: "Fennick Dray", domitor: { character_id: npcId } });

  await p.goto(`/characters/${npcId}`);
  await p.getByRole("button", { name: "More for Ambrose Kettle" }).click();
  await p.getByRole("menuitem", { name: "Delete…" }).click();
  const dialog = p.getByRole("dialog", { name: "Delete Ambrose Kettle" });
  const kept = dialog.getByRole("region", { name: "Kept, with its name" });
  await expect(kept.getByText("Boons it owes (1): The Harbourmaster")).toBeVisible();
  await expect(kept.getByText("Ghouls it is domitor to (1): Fennick Dray")).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Removed with it" })).toBeVisible();
  // Archive instead is the default.
  await expect(dialog.getByRole("button", { name: "Archive instead" })).toBeFocused();
  await p.screenshot(shots("delete-npc"));
  await dialog.getByRole("button", { name: "Delete Ambrose Kettle for good" }).click();
  await expect(p).toHaveURL(new RegExp(`/troupes/${troupeId}/npcs`));

  // The boon and the ghoul still name it.
  await p.goto(`/troupes/${troupeId}/boons`);
  await expect(p.getByText("Ambrose Kettle").first()).toBeVisible();
  await p.goto(`/characters/${ghoul.id}`);
  await expect(p.getByText(/Bound to Ambrose Kettle/).first()).toBeVisible();
});

test("a storyteller makes an NPC of a retired character, and its player keeps the original (#764)", async ({ browser }) => {
  const custodian = await person(browser, "turn-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "turn-lead");
  const player = await person(browser, "turn-player");
  const { troupeId, npcId: sylvieId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Turncoats", "Sylvie Marchand");
  // The player's character, at home in the troupe, then retired by its Final Death.
  const headers = { "X-Horatio": "1" };
  const given = await lead.page.request.post(`/api/characters/${sylvieId}/give-to-player`, { headers, data: { handle: player.handle, carried_xp: 0, carried_reason: "" } });
  expect(given.status(), await given.text()).toBe(204);
  const retired = await player.page.request.post(`/api/characters/${sylvieId}/retire`, { headers, data: { reason: "final_death", note: "", listed: false } });
  expect(retired.status(), await retired.text()).toBe(200);

  const p = lead.page;
  await p.goto(`/troupes/${troupeId}/roster`);
  // Retired characters are hidden until the list's default filter is taken off.
  await p.getByRole("button", { name: "Remove “Is active”" }).click();
  await p.getByRole("button", { name: "Actions for Sylvie Marchand" }).click();
  await p.getByRole("menuitem", { name: "Make an NPC…" }).click();
  const dialog = p.getByRole("dialog", { name: "Make an NPC of Sylvie Marchand" });
  await expect(dialog.getByText("Sylvie Marchand stays retired, in its player's characters.", { exact: false })).toBeVisible();
  await expect(dialog.getByText("Its player isn't told.")).toBeVisible();
  await dialog.getByRole("button", { name: "Make [NPC] Sylvie Marchand" }).click();

  // The new NPC's page, with the same sheet.
  await expect(p.getByRole("heading", { level: 1, name: "[NPC] Sylvie Marchand" })).toBeVisible();
  const copyId = p.url().match(/\/characters\/([0-9a-f-]+)/)![1]!;
  expect(copyId).not.toBe(sylvieId);
  const traits = async (id: string) =>
    ((await (await p.request.get(`/api/characters/${id}/sheet`)).json()).traits as { category: string; name: string; rating: number | null }[])
      .map((t) => `${t.category}/${t.name}/${t.rating}`)
      .sort();
  expect(await traits(copyId)).toEqual(await traits(sylvieId));

  // The player still has the original, retired and theirs, and hears nothing of the copy.
  const h = player.page;
  const original = await (await h.request.get(`/api/characters/${sylvieId}`)).json();
  expect([original.name, original.status, original.kind]).toEqual(["Sylvie Marchand", "retired", "pc"]);
  const notes = await (await h.request.get("/api/notifications")).json();
  expect(notes.items.map((n: { summary: string }) => n.summary).join("\n")).not.toContain("[NPC]");
});

test("a storyteller retires a character and makes an NPC of it in one step, and its player hears only that it was retired (#1712)", async ({ browser }) => {
  const custodian = await person(browser, "exit-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "exit-lead");
  const player = await person(browser, "exit-player");
  const { troupeId, npcId: id } = await troupeWithNpc(custodian.page, lead.handle, "Court of Quiet Exits", "Odile Renard");
  const headers = { "X-Horatio": "1" };
  const p = lead.page;
  const given = await p.request.post(`/api/characters/${id}/give-to-player`, { headers, data: { handle: player.handle, carried_xp: 0, carried_reason: "" } });
  expect(given.status(), await given.text()).toBe(204);
  const item = await p.request.post(`/api/troupes/${troupeId}/equipment`, {
    headers,
    data: { character_id: id, name: "Silver Dagger", kind: "melee", grade: "standard", qualities: [{ name: "Silver" }] },
  });
  expect(item.status(), await item.text()).toBe(201);

  await p.goto(`/characters/${id}`);
  await p.getByRole("button", { name: "More for Odile Renard" }).click();
  await p.getByRole("menuitem", { name: "Retire and make an NPC…" }).click();
  const dialog = p.getByRole("dialog", { name: "Retire Odile Renard and make an NPC" });
  await expect(dialog.getByText("They aren't told of the NPC.", { exact: false })).toBeVisible();
  const boxes = dialog.getByRole("group", { name: "What the NPC takes" });
  const equipment = boxes.getByRole("checkbox", { name: /^Equipment \(1\)/ });
  // All off to start, and nothing to tick where it has none.
  await expect(equipment).not.toBeChecked();
  await expect(boxes.getByRole("checkbox", { name: /^Blood bonds/ })).toBeDisabled();
  await dialog.getByRole("radio", { name: /^Off-field/ }).check();
  await dialog.getByLabel("Note (optional)").fill("Left the city");
  await equipment.check();
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await p.screenshot(shots("retire-as-npc"));
  await dialog.getByRole("button", { name: "Retire and make an NPC" }).click();

  // The new NPC's page, with the dagger.
  await expect(p.getByRole("heading", { level: 1, name: "[NPC] Odile Renard" })).toBeVisible();
  const copyId = p.url().match(/\/characters\/([0-9a-f-]+)/)![1]!;
  const held = await (await p.request.get(`/api/characters/${copyId}/equipment`)).json();
  expect(held.items.map((i: { name: string }) => i.name)).toEqual(["Silver Dagger"]);

  // Its player still has it, retired, and hears why; nothing says an NPC was made.
  const h = player.page;
  const notes = (await (await h.request.get("/api/notifications")).json()).items.map((n: { summary: string }) => n.summary) as string[];
  expect(notes).toContain("exit-lead retired Odile Renard: Off-field. Left the city");
  expect(notes.join("\n")).not.toContain("[NPC]");
  await h.goto(`/characters/${id}/log`);
  await expect(h.getByText(/^exit-lead retired Odile Renard/)).toBeVisible();
  await expect(h.locator("main")).not.toContainText("[NPC]");
});

test("a storyteller opens Post in IC chat as NPC, told where to choose the channel, and sees the NPC's IC chat, through the section picker on a phone (#884, #1220)", async ({ browser }) => {
  const custodian = await person(browser, "echo-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "echo-lead");
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Echoes", "Bastien Moreau");

  const p = lead.page;
  await p.goto(`/characters/${npcId}`);
  await expect(p.getByRole("heading", { level: 1, name: "Bastien Moreau" })).toBeVisible();
  await p.getByRole("button", { name: "More for Bastien Moreau" }).click();
  await p.getByRole("menuitem", { name: "Post in IC chat as NPC…" }).click();
  // No In-Character channel is chosen (e2e has no Discord), so the composer says where it is set.
  const dialog = p.getByRole("dialog", { name: "Post in IC chat as Bastien Moreau" });
  await expect(dialog.getByText(/The In-Character channel is set in/)).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Connectors › Discord" })).toHaveAttribute("href", `/troupes/${troupeId}/setup/troupe/connectors`);
  await expect(dialog.getByRole("button", { name: "Post as Bastien Moreau" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();

  // Its IC chat tab lists what it has said, for staff: nothing yet.
  await characterTab(p, "IC chat");
  await expect(p).toHaveURL(new RegExp(`/characters/${npcId}/ic-chat$`));
  await expect(p.getByText("Bastien Moreau hasn't posted in IC chat yet.")).toBeVisible();
  await expect(p.getByRole("link", { name: "Connectors › Discord" })).toBeVisible();
  // On a phone its tabs are one picker, as a PC's are (#1220), with every tab in its sheet
  // and no row to scroll sideways; on a wide screen they are still one row. With no Discord
  // server, its troupe holds conversations in Horatio, so it has a Conversations tab (#1510).
  const tabs = ["Build", "Sheet", "Status & Titles", "Equipment", "Influence", "IC chat", "Conversations", "Backstory", "Log"];
  if (isPhone(p)) {
    await expect(p.locator("main").getByRole("navigation", { name: "Character tabs" }).getByRole("button")).toHaveAccessibleName(/^IC chat\b/);
    const sheet = await openSections(p, "Character tabs");
    await expect(sheet.getByRole("link")).toHaveText(tabs);
    await expect(sheet.getByRole("link", { name: "IC chat" })).toHaveAttribute("aria-current", "page");
    await p.screenshot(shots("npc-tabs-phone"));
    await shutSections(p, "Character tabs");
  } else {
    await expect(p.locator("main nav").filter({ has: p.getByRole("link", { name: "Build", exact: true }) }).getByRole("link")).toHaveText(tabs);
    await expect(p.locator("main").getByRole("link", { name: "IC chat", exact: true })).toHaveAttribute("aria-current", "page");
  }

  // A retired NPC can't post, so the item goes.
  const retired = await p.request.post(`/api/characters/${npcId}/retire`, { headers: { "X-Horatio": "1" } });
  expect(retired.status(), await retired.text()).toBe(200);
  await p.reload();
  await p.getByRole("button", { name: "More for Bastien Moreau" }).click();
  await expect(p.getByRole("menuitem", { name: "Rename…" })).toBeVisible();
  await expect(p.getByRole("menuitem", { name: "Post in IC chat as NPC…" })).toHaveCount(0);
});

test("a storyteller exports the troupe's characters and NPCs as a .zip, with emails only if ticked (#567)", async ({ browser }) => {
  const custodian = await person(browser, "export-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "export-lead");
  const { troupeId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Ledgers", "Archivist Bel");

  const p = lead.page;
  await p.goto(`/troupes/${troupeId}/npcs`);
  await p.getByRole("button", { name: "More for the troupe's characters" }).click();
  await p.getByRole("menuitem", { name: "Export characters and NPCs…" }).click();
  const dialog = p.getByRole("dialog", { name: "Export characters and NPCs" });
  await dialog.getByRole("radio", { name: "NPCs" }).check();
  await dialog.getByRole("checkbox", { name: "Retainers and Alternate Identities" }).check();
  await expect(dialog.getByRole("checkbox", { name: /Include players' emails/ })).not.toBeChecked();
  await p.screenshot(shots("export-characters"));
  const [download] = await Promise.all([p.waitForEvent("download"), dialog.getByRole("link", { name: "Download .zip" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^court-of-ledgers-\d+-characters-\d{4}-\d{2}-\d{2}\.zip$/);
  const zipped = readFileSync(await download.path());
  // A zip names its files in the clear.
  expect(zipped.subarray(0, 2).toString()).toBe("PK");
  const day = download.suggestedFilename().match(/(\d{4}-\d{2}-\d{2})\.zip$/)![1];
  for (const name of ["manifest.json", `npcs/ArchivistBel-${day}.horatio-character.json`, `sheets/ArchivistBel-${day}.html`]) expect(zipped.includes(name)).toBe(true);
});

test("a storyteller imports the troupe's export, choosing what to do with an NPC already here (#567)", async ({ browser }) => {
  const custodian = await person(browser, "reimport-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "reimport-lead");
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Returns", "Keeper Anselm");

  const p = lead.page;
  const dagger = { name: "Silver Dagger", kind: "melee", grade: "standard", qualities: [{ name: "Concealable" }, { name: "Silver" }] };
  const given = await p.request.post(`/api/troupes/${troupeId}/equipment`, { headers: { "X-Horatio": "1" }, data: { character_id: npcId, ...dagger } });
  expect(given.status(), await given.text()).toBe(201);
  const zip = await p.request.get(`/api/troupes/${troupeId}/character-backups?which=npcs&sections=equipment`);
  expect(zip.status()).toBe(200);
  // Since the export, the dagger here has lost Silver, and Anselm has a rifle the file hasn't.
  const changed = await p.request.put(`/api/troupes/${troupeId}/equipment/${(await given.json()).id}`, {
    headers: { "X-Horatio": "1" },
    data: { ...dagger, qualities: [{ name: "Concealable" }], reason: "Tarnished" },
  });
  expect(changed.status(), await changed.text()).toBe(200);
  const rifle = { name: "Hunting rifle", kind: "ranged", grade: "standard", qualities: [{ name: "Accurate" }, { name: "Long Range" }] };
  const second = await p.request.post(`/api/troupes/${troupeId}/equipment`, { headers: { "X-Horatio": "1" }, data: { character_id: npcId, ...rifle } });
  expect(second.status(), await second.text()).toBe(201);
  await p.goto(`/troupes/${troupeId}/npcs`);
  await p.getByRole("button", { name: "More for the troupe's characters" }).click();
  await p.getByRole("menuitem", { name: "Import characters and NPCs…" }).click();
  await p.getByLabel("Files to import").setInputFiles({ name: "court.zip", mimeType: "application/zip", buffer: await zip.body() });

  // It has the name of the NPC here, so it waits for a choice.
  const anselm = p.getByRole("listitem", { name: "Keeper Anselm" });
  await expect(anselm).toContainText("has this name: skip it, replace it or add a copy.");
  await expect(p.getByRole("button", { name: "Import 0 characters" })).toBeDisabled();
  // Replacing it keeps the dagger it holds, rather than giving it a second (#1100), with
  // the file's qualities (#1130). The rifle the file hasn't is left alone.
  await anselm.getByRole("radio", { name: "Replace it" }).check();
  await anselm.getByText("What comes in").click();
  await expect(anselm).toContainText("Held here already: qualities updated.");
  await expect(anselm.getByText("Kept", { exact: true })).toBeVisible();
  await expect(anselm).toContainText("Held here and not in the file.");
  await expect(anselm.getByText("Left alone", { exact: true })).toBeVisible();
  // A copy is given its own.
  await anselm.getByRole("radio", { name: "Add a copy" }).check();
  await expect(anselm).toContainText("Comes in as a new NPC of the troupe.");
  await expect(anselm).toContainText("Given from the troupe's equipment.");
  await p.getByRole("button", { name: "Import 1 character" }).click();
  await expect(p.getByText("1 new NPC.", { exact: true })).toBeVisible();

  await expect(p.getByRole("link", { name: "Keeper Anselm" })).toBeVisible();
  await p.goto(`/troupes/${troupeId}/npcs`);
  await expect(p.getByRole("row", { name: /Keeper Anselm/ })).toHaveCount(2);
});

test("a storyteller sends a claim link, and a newcomer signs up through it and claims the NPC", async ({ browser }) => {
  const custodian = await person(browser, "claim-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "claim-lead");
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Claims", "Bastien Roux");

  // From the NPC's own page this time.
  const p = lead.page;
  await p.goto(`/characters/${npcId}`);
  await p.getByRole("button", { name: "More for Bastien Roux" }).click();
  await p.getByRole("menuitem", { name: "Claim link…" }).click();
  const dialog = p.getByRole("dialog", { name: "Claim link for Bastien Roux" });
  await dialog.getByRole("button", { name: "Make a claim link" }).click();
  const url = await dialog.getByLabel("Claim link").inputValue();
  await p.screenshot(shots("claim-link"));
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await p.goto(`/troupes/${troupeId}/npcs`);
  await expect(p.getByRole("row", { name: /Bastien Roux/ }).getByText("Claim link out")).toBeVisible();

  // Someone with no account opens it, sees whose it is, and signs up to claim it.
  // The page sends no Referer, which would carry the link's secret (#1060).
  const n = await (await browser.newContext()).newPage();
  const claimRead = n.waitForRequest((r) => new URL(r.url()).pathname.startsWith("/api/claims/"));
  const opened = await n.goto(new URL(url).pathname);
  expect(opened?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(await (await claimRead).headerValue("referer")).toBeNull();
  await expect(n.getByText("Bastien Roux", { exact: true })).toBeVisible();
  await n.getByRole("link", { name: "Sign up to claim it" }).click();
  await n.getByLabel("Your name").fill("claim-newcomer");
  await n.getByLabel("Handle").fill(`claim-newcomer_${run.slice(-10)}`);
  await n.getByLabel("Email").fill(`claim-newcomer-${run}@example.com`);
  await n.getByLabel("Password").fill(PASSWORD);
  await n.getByRole("button", { name: "Create account" }).click();
  await n.screenshot(shots("claim"));
  await n.getByRole("button", { name: "Claim Bastien Roux" }).click();
  await expect(n.getByRole("heading", { name: "Bastien Roux", level: 1 })).toBeVisible();
  await expect(n).toHaveURL(new RegExp(`/characters/${npcId}`));

  // Used, the link stops working.
  await n.goto(new URL(url).pathname);
  await expect(n.getByText("This claim link has expired or been used. Ask the troupe for a new one.")).toBeVisible();
});

test("storytellers make NPCs of other kinds, sheeted or Stock, and filter the list by kind and form", async ({ browser }) => {
  const custodian = await person(browser, "kinds-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "kinds-lead");
  const headers = { "X-Horatio": "1" };
  const antlers = `Court of Antlers ${run}`;
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: antlers, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;

  const p = lead.page;
  await p.goto(`/troupes/${troupeId}/npcs`);
  await expect(p.getByText("No NPCs yet.")).toBeVisible();
  await p.getByRole("button", { name: "New NPC" }).click();
  await expect(p.getByRole("heading", { name: "New NPC" })).toBeVisible();
  // A Stock werewolf: the kind's resource and pages show as it is picked.
  await p.getByLabel("Name").fill("Bites-the-Hand");
  await p.getByLabel("Kind", { exact: true }).selectOption("werewolf");
  await expect(p.getByText("Supernatural · Rage 10, up to 3 a turn, regains 1 every five turns · pp. 494–495")).toBeVisible();
  await p.getByRole("radio", { name: "Stock" }).click();
  // The rating is a drop-down of 1 to the kind's highest, at 1 to begin with, so Make Stock NPC is ready (#1040).
  const rating = p.getByLabel("Rating");
  await expect(rating).toHaveValue("1");
  await expect(rating.getByRole("option")).toHaveText(["1", "2", "3", "4", "5"]);
  await expect(p.getByRole("button", { name: "Make Stock NPC" })).toBeEnabled();
  // A Blood Brother goes up to 20; back to a werewolf, a rating of 12 comes down to 5.
  await p.getByLabel("Kind", { exact: true }).selectOption("blood_brother");
  await rating.selectOption("12");
  await p.getByLabel("Kind", { exact: true }).selectOption("werewolf");
  await expect(rating).toHaveValue("5");
  await rating.selectOption("3");
  await p.getByRole("button", { name: "Make Stock NPC" }).click();
  // It opens its own page, with the rating chosen.
  await expect(p.getByRole("heading", { name: "Bites-the-Hand", level: 1 })).toBeVisible();
  await expect(p).toHaveURL(new RegExp(`/troupes/${troupeId}/npcs/`));
  await expect(p.getByLabel("Rating")).toHaveValue("3");
  await p.goto(`/troupes/${troupeId}/npcs`);
  const wolf = p.getByRole("row", { name: "Bites-the-Hand" });
  // On a phone the kind, form and rating fold in under the name.
  const shows = (row: typeof wolf, text: string | RegExp) => row.getByText(text, { exact: true }).filter({ visible: true });
  await expect(shows(wolf, "Werewolf")).toBeVisible();
  await expect(shows(wolf, "Stock")).toBeVisible();
  await expect(shows(wolf, /^(Rating )?3$/)).toBeVisible();
  // A Stock NPC plays from a Play View of its own.
  // It has no sheet to print, only its badge.
  await p.getByRole("button", { name: "Actions for Bites-the-Hand" }).click();
  await expect(p.getByRole("menuitem", { name: "Play", exact: true })).toBeVisible();
  await expect(p.getByRole("menuitem", { name: "Badge…" })).toBeVisible();
  await expect(p.getByRole("menuitem", { name: "Print sheet" })).toHaveCount(0);
  await p.keyboard.press("Escape");

  // A sheeted mage goes to its quick build, on the Vampire sheet.
  await p.getByRole("button", { name: "New NPC" }).click();
  await p.getByLabel("Name").fill("Sarah Juniper");
  await p.getByLabel("Kind", { exact: true }).selectOption("mage");
  await p.getByRole("radio", { name: "Sheeted" }).click();
  await p.getByRole("button", { name: "Quick build" }).click();
  await expect(p.getByRole("heading", { name: "Sarah Juniper" })).toBeVisible();

  await p.goto(`/troupes/${troupeId}/npcs`);
  const mage = p.getByRole("row", { name: "Sarah Juniper" });
  await expect(shows(mage, "Mage")).toBeVisible();
  await expect(shows(mage, "Sheeted")).toBeVisible();
  await p.getByRole("button", { name: "Actions for Sarah Juniper" }).click();
  await expect(p.getByRole("menuitem", { name: "Play", exact: true })).toBeVisible();
  await p.keyboard.press("Escape");
  await p.screenshot(shots("npc-kinds"));

  // A kind and a form chosen before the page redraws: both are kept (#1715).
  await p.evaluate(() => {
    for (const [label, value] of [["Show kind", "mage"], ["Show form", "sheeted"]]) {
      const list = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
      list.value = value!;
      list.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  await expect(p).toHaveURL(new RegExp(`/troupes/${troupeId}/npcs\\?kind=mage&form=sheeted$`));
  await expect(mage).toBeVisible();
  await expect(wolf).toHaveCount(0);
  await p.getByLabel("Show kind").selectOption("");

  // The filter: by form, then by kind.
  await p.getByLabel("Show form").selectOption("stock");
  await expect(wolf).toBeVisible();
  await expect(mage).toHaveCount(0);
  await p.getByLabel("Show form").selectOption("");
  await p.getByLabel("Show kind").selectOption("mage");
  await expect(mage).toBeVisible();
  await expect(wolf).toHaveCount(0);
  await p.getByLabel("Show form").selectOption("stock");
  await expect(p.getByText("No NPCs of that kind.")).toBeVisible();
  // Kept in the address with the rest.
  await expect(p).toHaveURL(new RegExp(`/troupes/${troupeId}/npcs\\?kind=mage&form=stock$`));

  // The NPCs are a page of their own, with no trail: the troupe's heading and its open tab say where it is (#1516).
  await p.getByLabel("Show form").selectOption("");
  await expect(p).toHaveURL(new RegExp(`/troupes/${troupeId}/npcs\\?kind=mage$`));
  await expect(p.getByRole("heading", { name: "NPCs", exact: true })).toBeVisible();
  await expect(p.getByRole("navigation", { name: "Breadcrumb" })).toHaveCount(0);
  await p.screenshot(shots("roster-npcs-level"));
  // The Roster opens on player characters; Show NPCs too puts the NPCs beside them, and their filters with them.
  await p.goto(`/troupes/${troupeId}/roster`);
  await expect(p.getByText("No player characters have joined this troupe yet.")).toBeVisible();
  await expect(p.getByRole("navigation", { name: "Breadcrumb" })).toHaveCount(0);
  // A click, not check(): the tick goes in the address, which redraws the list.
  await p.getByRole("checkbox", { name: "Show NPCs too" }).click();
  await expect(p.getByRole("checkbox", { name: "Show NPCs too" })).toBeChecked();
  await expect(p).toHaveURL(new RegExp(`/troupes/${troupeId}/roster\\?npcs=1$`));
  await expect(p.getByRole("heading", { name: "Characters and NPCs", exact: true })).toBeVisible();
  await p.getByLabel("Show kind").selectOption("mage");
  await expect(mage).toBeVisible();
  await expect(wolf).toHaveCount(0);
  // A click, not check(): the tick goes in the address, which redraws the list.
  await p.getByRole("checkbox", { name: "Show NPCs too" }).click();
  await expect(p.getByRole("checkbox", { name: "Show NPCs too" })).not.toBeChecked();
  await expect(p.getByText("No player characters have joined this troupe yet.")).toBeVisible();
});

test("storytellers build a Stock NPC from the NPCs tab and see the book's stat block", async ({ browser }) => {
  const custodian = await person(browser, "stockb-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "stockb-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Moss ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;

  const p = lead.page;
  await p.goto(`/troupes/${troupeId}/npcs`);
  await p.getByRole("button", { name: "New NPC" }).click();
  await p.getByLabel("Name").fill("Gnashes-the-Moon");
  await p.getByLabel("Kind", { exact: true }).selectOption("werewolf");
  await p.getByRole("radio", { name: "Stock" }).click();
  await p.getByLabel("Rating").selectOption("3");
  await p.getByRole("button", { name: "Make Stock NPC" }).click();
  await expect(p.getByRole("heading", { name: "Gnashes-the-Moon" })).toBeVisible();

  const add = async (choice: string) => {
    await p.getByLabel("Add a specialisation").selectOption(choice);
    await p.getByRole("button", { name: "Add", exact: true }).click();
  };
  await add("skill:Brawl");
  await add("power:Celerity");
  const block = p.getByRole("list", { name: "Stat block" });
  await expect(block.getByText("Test pool 6 in most challenges")).toBeVisible();
  await expect(block.getByText("Brawl 11")).toBeVisible();
  await expect(block.getByText("Celerity up to 3")).toBeVisible();
  await expect(block.getByText("Rage 10, up to 3 a turn")).toBeVisible();
  await expect(block.getByText("6 health")).toBeVisible();
  await expect(block.getByText("No Willpower: no retests unless it overbids")).toBeVisible();
  await expect(p.getByRole("heading", { name: "Werewolf rules card" })).toBeVisible();
  await p.screenshot(shots("stock-npc-builder"));

  // The rating holds the count; a discipline off the werewolf's list is refused.
  await add("power:Dominate");
  await expect(p.getByText("Werewolf Stock NPCs cannot specialise in Dominate.")).toBeVisible();
  await expect(p.getByRole("listitem", { name: "Dominate" })).toHaveCount(0);
  // Any kind may take the SRD's Infernal Investment, which opens Dark Thaumaturgy (#414).
  await add("power:Infernal Investment");
  await expect(p.getByRole("heading", { name: "Specialisations (3 of 3)" })).toBeVisible();
  await expect(block.getByText(/^Infernal Investment/)).toContainText("Every Dark Thaumaturgy ritual");
  await add("skill:Melee");
  await expect(p.getByText("as many specialisations as its rating")).toBeVisible();
  await expect(p.getByRole("listitem", { name: "Melee" })).toHaveCount(0);
});

test("staff switch on Epic Stock NPCs and Volume 2's hunters, and a rating-8 hunter of faith plays with Willpower, True Faith and miracles (#1382)", async ({ browser }) => {
  const custodian = await person(browser, "epicst-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "epicst-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Vigils ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;

  // The Roster's Settings › opens Setup › Rules played differently at the Stock NPCs card: both off until chosen.
  await p.goto(`/troupes/${troupeId}/roster`);
  const dialog = await tabSettings(p, "Rules played differently");
  await expect(p).toHaveURL(new RegExp(`/troupes/${troupeId}/setup/rules#setting-stock-npcs$`));
  const options = dialog.getByRole("region", { name: "Stock NPCs", exact: true });
  await expect(options.getByLabel("Epic Stock NPCs")).not.toBeChecked();
  await options.getByLabel("Epic Stock NPCs").check();
  await options.getByLabel("Vampire Hunter: Inquisition: play Volume 2's").check();
  await options.getByRole("button", { name: "Save", exact: true }).click();
  await expect(p.getByText("Saved.", { exact: true })).toBeVisible();
  await closeTabSettings(dialog);

  // A rating-8 hunter of faith: Volume 2's, rated past 5.
  await p.goto(`/troupes/${troupeId}/npcs`);
  await p.getByRole("button", { name: "New NPC" }).click();
  await p.getByLabel("Name").fill("Father Ignatius");
  await p.getByLabel("Kind", { exact: true }).selectOption({ label: "Vampire Hunter: Faith" });
  await p.getByRole("radio", { name: "Stock" }).click();
  await p.getByLabel("Rating").selectOption("8");
  await p.getByRole("button", { name: "Make Stock NPC" }).click();
  await expect(p.getByRole("heading", { name: "Father Ignatius" })).toBeVisible();
  const add = async (choice: string) => {
    await p.getByLabel("Add a specialisation").selectOption(choice);
    await p.getByRole("button", { name: "Add", exact: true }).click();
  };
  await add("power:True Faith");
  await add("power:Valeren");
  const block = p.getByRole("list", { name: "Stat block" });
  await expect(block.getByText("Test pool 16 in most challenges")).toBeVisible();
  await expect(block.getByText("True Faith up to 4")).toBeVisible();
  await expect(block.getByText("Mana 16, up to 2 a turn, regains every morning")).toBeVisible();
  await expect(block.getByText("Minor Miracles 4, back each night")).toBeVisible();
  await expect(block.getByText("Major Miracle 1, back each night")).toBeVisible();
  await expect(block.getByText("Willpower 8, to retest with (Epic, Vol. 2 p. 315)")).toBeVisible();
  await expect(p.getByRole("heading", { name: "Vampire Hunter: Faith rules card" })).toBeVisible();
  // A giant monster's size sets the attacks it takes a round.
  await expect(block.getByText("Takes 2 Physical attacks a round")).toBeVisible();
  await p.getByLabel("Size").selectOption("alpha");
  await expect(block.getByText("Alpha, the size of a small car: Takes 3 Physical attacks a round")).toBeVisible();
  await p.getByLabel("Size").selectOption("");
  await expect(block.getByText("Takes 2 Physical attacks a round")).toBeVisible();

  // Its Play View: Willpower to retest with, and a miracle spent and back.
  const npc = new URL(p.url()).pathname.split("/").pop()!;
  await p.goto(`/play/characters/${npc}`);
  await expect(p.getByLabel("Willpower: 8 of 8")).toBeVisible();
  await expect(p.getByLabel("Mana: 16 of 16")).toBeVisible();
  await expect(p.getByLabel("True Faith traits: 4 of 4")).toBeVisible();
  await expect(p.getByLabel("Major Miracle: 1 of 1")).toBeVisible();
  await p.getByRole("button", { name: "Spend Minor Miracles" }).click();
  await expect(p.getByLabel("Minor Miracles: 3 of 4")).toBeVisible();
  await p.getByRole("button", { name: "Spend Willpower" }).click();
  await expect(p.getByLabel("Willpower: 7 of 8")).toBeVisible();
  await p.screenshot(shots("stock-npc-epic-faith"));
});

test("a storyteller gives a Stock NPC a weapon from its page, and its Play View and Scene card show what it does (#1043)", async ({ browser }) => {
  const custodian = await person(browser, "stockeq-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "stockeq-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Talons ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;
  const p = lead.page;
  const stock = await p.request.post(`/api/troupes/${troupeId}/npcs`, {
    headers,
    data: { name: "Tears-the-Veil", npc_kind: "mortal", npc_form: "stock", stock: { rating: 3, specializations: [{ type: "skill", name: "Melee" }] } },
  });
  expect(stock.status(), await stock.text()).toBe(201);
  const npc = (await stock.json()).id as string;

  // From its page, on a phone: the book's Silver Dagger, given as to anyone.
  await p.setViewportSize({ width: 375, height: 800 });
  await p.goto(`/troupes/${troupeId}/npcs/${npc}`);
  const card = p.locator("section").filter({ has: p.getByRole("heading", { name: "Equipment", exact: true }) });
  await expect(card.getByText("No equipment yet.")).toBeVisible();
  await card.getByRole("button", { name: "Give equipment" }).click();
  const form = p.getByRole("dialog").getByRole("form", { name: "Give equipment" });
  await form.getByLabel("Start from").selectOption({ label: "Silver Dagger" });
  await expect(form.getByLabel("What it is")).toHaveText("1 hand · 1 damage · range 2 steps");
  await form.getByRole("button", { name: "Give to Tears-the-Veil" }).click();
  await expect(p.getByText("Gave Tears-the-Veil Silver Dagger.")).toBeVisible();
  const dagger = card.getByRole("listitem", { name: "Silver Dagger" });
  await expect(dagger).toContainText("Concealable");
  await expect(dagger.getByRole("button", { name: "Give" })).toBeVisible();
  await expect(card.getByText("Items don't change its test pool")).toBeVisible();
  // Its pool is still rating × 2.
  await expect(p.getByRole("list", { name: "Stat block" }).getByText("Test pool 6 in most challenges")).toBeVisible();

  // Its Play View lists it with what it does, at 375 and at 1280 px.
  await p.goto(`/play/characters/${npc}`);
  for (const width of [375, 1280]) {
    await p.setViewportSize({ width, height: 900 });
    const item = p.getByRole("listitem", { name: "Silver Dagger" });
    await expect(item).toContainText("1 hand · 1 damage · range 2 steps");
    await expect(item).toContainText("Silver: Aggravated damage to werewolves");
    await expect(p.getByText("Items don't change its test pool: add what an item gives when it's used.")).toBeVisible();
    await expect(p.getByRole("list", { name: "Stat block" }).getByText("Test pool 6 in most challenges")).toBeVisible();
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await p.screenshot(shots(`stock-equipment-play-${width}`));
  }

  // Its Scene card carries it too.
  const scene = await p.request.post(`/api/troupes/${troupeId}/scenes`, { headers, data: { name: "Ambush at the docks", characters: [npc] } });
  expect(scene.status(), await scene.text()).toBe(201);
  await p.goto(`/play/troupes/${troupeId}/scenes/${(await scene.json()).id}`);
  const carries = p.getByRole("article", { name: "Tears-the-Veil" }).getByRole("list", { name: "Carries" });
  await expect(carries.getByRole("listitem", { name: "Silver Dagger" })).toContainText("1 hand · 1 damage");
});

test("a storyteller makes a Stock werewolf a full sheet, which plays with Rage and no Beast", async ({ browser }) => {
  const custodian = await person(browser, "tosheet-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "tosheet-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Burrs ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;

  const p = lead.page;
  const stock = await p.request.post(`/api/troupes/${troupeId}/npcs`, {
    headers,
    data: {
      name: "Grinds-the-Bone",
      npc_kind: "werewolf",
      npc_form: "stock",
      stock: { rating: 3, specializations: [{ type: "skill", name: "Brawl" }, { type: "power", name: "Celerity" }], notes: "Hunts alone." },
    },
  });
  expect(stock.status(), await stock.text()).toBe(201);
  const npc = (await stock.json()).id as string;

  await p.goto(`/troupes/${troupeId}/npcs/${npc}`);
  await p.getByRole("button", { name: "Make this a full sheet…" }).click();
  const confirm = p.getByRole("dialog", { name: "Make Grinds-the-Bone a full sheet?" });
  await expect(confirm.getByText("Physical, Social and Mental are each its test pool, rating × 2: 6.")).toBeVisible();
  await expect(p.getByText("It cannot be turned back.")).toBeVisible();
  await confirm.getByRole("button", { name: "Make a full sheet" }).click();

  // Its sheet starts from the Stock data, labelled as a werewolf, with the rules card at hand.
  await expect(p).toHaveURL(new RegExp(`/characters/${npc}$`));
  await expect(p.getByRole("heading", { name: "Grinds-the-Bone" })).toBeVisible();
  await expect(p.getByText("Werewolf", { exact: true }).first()).toBeVisible();
  await p.getByRole("button", { name: "Rules card" }).click();
  await expect(p.getByRole("dialog", { name: "Rules card" }).getByRole("heading", { name: "Werewolf rules card" })).toBeVisible();
  await p.keyboard.press("Escape");
  await characterTab(p, "Sheet");
  await expect(p.getByText("Brawl", { exact: true }).first()).toBeVisible();
  const sheet = await (await p.request.get(`/api/characters/${npc}/sheet`)).json();
  const rating = (name: string) => sheet.traits.find((t: { name: string }) => t.name === name)?.rating;
  expect([rating("Brawl"), rating("Celerity"), rating("Physical")]).toEqual([3, 3, 6]);

  // Its Play View has Rage in Blood's place, and no Beast, Humanity or Generation.
  await p.goto(`/play/characters/${npc}?tab=tracker`);
  await expect(p.getByText("Werewolf", { exact: true }).first()).toBeVisible();
  await expect(p.getByLabel("Rage: 10 of 10")).toBeVisible();
  await expect(p.getByLabel(/^Beast traits/)).toHaveCount(0);
  await expect(p.getByLabel(/^Humanity/)).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Frenzy" })).toHaveCount(0);
  await expect(p.getByText(/Generation \d/)).toHaveCount(0);
  await p.getByRole("button", { name: "Spend Rage" }).first().click();
  await expect(p.getByLabel("Rage: 9 of 10")).toBeVisible();
  await p.screenshot(shots("npc-werewolf-play"));
});

test("a sheeted Mortal NPC's Play View has no Beast or Humanity panel", async ({ browser }) => {
  const custodian = await person(browser, "mortal-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "mortal-lead");
  const headers = { "X-Horatio": "1" };
  const made = await custodian.page.request.post("/api/troupes", { headers, data: { name: `Court of Thistles ${run}`, lead_handle: lead.handle } });
  expect(made.status(), await made.text()).toBe(201);
  const troupeId = (await made.json()).id;

  const p = lead.page;
  const npc = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Constable Marsh", npc_kind: "mortal", wizard: false } });
  expect(npc.status(), await npc.text()).toBe(201);
  const id = (await npc.json()).id as string;

  await p.goto(`/characters/${id}`);
  await expect(p.getByText("Mortal", { exact: true }).first()).toBeVisible();
  // The quick build leaves out what a mortal does not have.
  await expect(p.getByRole("heading", { name: "Skills" })).toBeVisible();
  await expect(p.getByRole("heading", { name: "Humanity" })).toHaveCount(0);

  await p.goto(`/play/characters/${id}?tab=tracker`);
  await expect(p.getByLabel("Blood: 5 of 5")).toBeVisible();
  await expect(p.getByLabel("Willpower: 6 of 6")).toBeVisible();
  await expect(p.getByLabel(/^Beast traits/)).toHaveCount(0);
  await expect(p.getByLabel(/^Humanity/)).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Frenzy" })).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Feed" })).toHaveCount(0);
});

test("storytellers give an NPC powers, and one out of order is marked until it is in order", async ({ browser }) => {
  const custodian = await person(browser, "powers-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "powers-lead");
  const troupeName = `Court of Kindling ${run}`;
  await custodian.page.reload();
  await openNewTroupe(custodian.page);
  await custodian.page.getByLabel("Name").fill(troupeName);
  await custodian.page.getByLabel("Lead storyteller").fill(lead.handle);
  const created = custodian.page.waitForResponse((r) => r.url().endsWith("/api/troupes") && r.request().method() === "POST");
  await custodian.page.getByRole("button", { name: "Create troupe" }).click();
  const troupeId = (await (await created).json()).id as string;
  await expect(custodian.page.getByRole("link", { name: troupeName })).toBeVisible();

  const p = lead.page;
  const headers = { "X-Horatio": "1" };
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Matriarch Odile", wizard: false } });
  expect(made.status(), await made.text()).toBe(201);
  const npc = (await made.json()).id;
  for (const [category, name, rating] of [
    ["clan", "Toreador", null],
    ["backgrounds", "Generation", 2],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${npc}/npc/ratings`, { headers, data: { category, name, rating, detail: "" } });
    expect(rated.status(), await rated.text()).toBe(200);
  }

  // Each tap saves and works the marks out again, which takes a while under load.
  const slowly = expect.configure({ timeout: 20_000 });
  await p.goto(`/characters/${npc}`);
  await slowly(p.getByRole("heading", { name: "Techniques", exact: true })).toBeVisible();

  // A technique is found by typing part of its name in the drop-down, which says what each one
  // does (#1039); its disciplines are missing, but staff add it all the same, and it is marked.
  const techniques = p.getByRole("combobox", { name: "Search Techniques" });
  await techniques.fill("Da Shealladh");
  await p.getByRole("option", { name: "An Da Shealladh", exact: true }).click();
  await slowly(p.getByRole("checkbox", { name: "An Da Shealladh" })).toBeChecked();
  await slowly(p.getByText("Marked: An Da Shealladh needs Dementation 3 and Auspex 2.")).toBeVisible();

  // A discipline: part of its name typed, the one highlighted shows what its dots give, and Enter takes it.
  const disciplines = p.getByRole("combobox", { name: "Search Disciplines" });
  await disciplines.fill("demen");
  await expect(p.getByRole("option")).toHaveCount(1);
  await disciplines.press("ArrowDown");
  await expect(p.getByText("Dots 1 to 5 give:")).toBeVisible();
  await expect(p.getByText("Voice of Madness", { exact: true })).toBeVisible();
  await p.screenshot(shots("npc-discipline-choice"));
  await disciplines.press("Enter");
  await slowly(p.getByRole("button", { name: "Dementation 1", exact: true })).toHaveAttribute("aria-pressed", "true");
  await p.getByRole("button", { name: "Dementation 3", exact: true }).click();
  await slowly(p.getByRole("button", { name: "Dementation 3", exact: true })).toHaveAttribute("aria-pressed", "true");
  // The clan's own disciplines are marked in-clan; another's are not.
  await disciplines.fill("Au");
  await expect(p.getByRole("option", { name: "Auspex", exact: true })).toHaveAccessibleDescription(/^in-clan /);
  await expect(p.getByRole("option", { name: "Dominate", exact: true })).toHaveCount(0);
  await disciplines.fill("Dominate");
  await expect(p.getByRole("option", { name: "Dominate", exact: true })).not.toHaveAccessibleDescription(/in-clan/);
  await disciplines.fill("Auspex");
  await p.getByRole("option", { name: "Auspex", exact: true }).click();
  await slowly(p.getByRole("button", { name: "Auspex 1", exact: true })).toHaveAttribute("aria-pressed", "true");
  await p.getByRole("button", { name: "Auspex 2", exact: true }).click();
  await slowly(p.getByRole("button", { name: "Auspex 2", exact: true })).toHaveAttribute("aria-pressed", "true");
  // Adding the disciplines clears the technique's mark.
  await slowly(p.getByText("Marked: An Da Shealladh")).toHaveCount(0);
  await slowly(p.getByRole("checkbox", { name: "An Da Shealladh" })).toBeChecked();

  // An elder power, a ritual (shown with its level) and an extra in-clan discipline.
  await p.getByRole("combobox", { name: "Search Elder & luminary powers" }).fill("Crimson Fury");
  await p.getByRole("option", { name: "Animalism: Crimson Fury", exact: true }).click();
  await slowly(p.getByRole("checkbox", { name: "Animalism: Crimson Fury" })).toBeChecked();
  await slowly(p.getByText("Marked: A Neonate's or Ancilla's blood is too thin for elder powers.")).toBeVisible();

  // What one not held does is read in the drop-down, from its chevron as on a phone, without taking it.
  await techniques.fill("Second Wind");
  await p.getByRole("listbox", { name: "Search Techniques" }).getByRole("button", { name: "About Second Wind" }).click();
  await expect(p.getByText("all your aggravated damage becomes normal damage")).toBeVisible();
  await expect(p.getByText("MET: VTM p. 231").first()).toBeVisible();
  await techniques.press("Escape");
  await expect(p.getByRole("listbox")).toHaveCount(0);
  await expect(p.getByRole("checkbox", { name: "Second Wind" })).toHaveCount(0);
  // What one held does opens under its row (#1000): an elder power's own line, and the power a
  // discipline's next dot gives.
  await p.getByRole("button", { name: "About Animalism: Crimson Fury" }).click();
  await expect(p.getByText("flees in a fear frenzy Willpower can't stop")).toBeVisible();
  await expect(p.getByRole("checkbox", { name: "Animalism: Crimson Fury" })).toBeChecked();
  await p.getByRole("button", { name: "About Dementation" }).click();
  await expect(p.getByText("Dot 4 gives:")).toBeVisible();
  await expect(p.getByText("Voice of Madness", { exact: true })).toBeVisible();

  await p.getByRole("combobox", { name: "Search Rituals" }).fill("Abyssal Ichor");
  await p.getByRole("option", { name: "Abyssal: Abyssal Ichor", exact: true }).click();
  await slowly(p.getByRole("checkbox", { name: "Abyssal: Abyssal Ichor" })).toBeChecked();
  // A ritual says what it does too (#1024).
  await p.getByRole("button", { name: "About Abyssal: Abyssal Ichor" }).click();
  await expect(p.getByText("used as ink only the supernatural can read")).toBeVisible();
  await expect(p.getByText("Vol. 2, p. 100")).toBeVisible();

  await p.getByRole("combobox", { name: "Search Extra in-clan disciplines" }).fill("Fortitude");
  await p.getByRole("option", { name: "Fortitude", exact: true }).click();
  await slowly(p.getByRole("checkbox", { name: "Fortitude", exact: true })).toBeChecked();

  // They are on the sheet, and stay after a reload; one tap takes a power off.
  await p.reload();
  for (const name of ["An Da Shealladh", "Animalism: Crimson Fury", "Abyssal: Abyssal Ichor", "Fortitude"]) {
    await slowly(p.getByRole("checkbox", { name, exact: true })).toBeChecked();
  }
  await p.getByRole("checkbox", { name: "An Da Shealladh" }).click();
  await slowly(p.getByRole("checkbox", { name: "An Da Shealladh" })).toHaveCount(0);
});

test("staff give an NPC what the rules refuse a player, and are warned of each rule it breaks (#1411)", async ({ browser }) => {
  const custodian = await person(browser, "npcrules-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "npcrules-lead");
  await custodian.page.reload();
  // Brawl at 5, as high as a player's character buys a skill.
  const { npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Loose Rules", "Margrave Ulm");
  const headers = { "X-Horatio": "1" };
  for (const [category, name, rating] of [
    ["clan", "Brujah", null],
    ["backgrounds", "Generation", 1],
  ] as const) {
    const rated = await custodian.page.request.put(`/api/characters/${npcId}/npc/ratings`, { headers, data: { category, name, rating } });
    expect(rated.status(), await rated.text()).toBe(200);
  }

  const p = lead.page;
  const slowly = expect.configure({ timeout: 20_000 });
  await p.goto(`/characters/${npcId}`);
  await slowly(p.getByRole("heading", { name: "Merits & flaws", exact: true })).toBeVisible();
  const broken = p.getByRole("region", { name: "Rules it breaks" });
  await expect(p.getByRole("button", { name: "Brawl 5", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(broken).toHaveCount(0);

  // A sixth dot of Brawl, past the 5 a skill is bought to: taken, and marked.
  await p.getByRole("button", { name: "Brawl 6", exact: true }).click();
  await slowly(p.getByRole("button", { name: "Brawl 6", exact: true })).toHaveAttribute("aria-pressed", "true");
  await slowly(p.getByText("Marked: Brawl is rated 6; the rules allow at most 5.")).toBeVisible();
  await expect(broken.getByRole("listitem")).toHaveText(["Brawl is rated 6; the rules allow at most 5."]);

  // A merit no Brujah may take: the drop-down says why, and staff take it all the same.
  await p.getByRole("combobox", { name: "Search Merits & flaws" }).fill("Calm Heart");
  const calm = p.getByRole("option", { name: "Calm Heart", exact: true });
  await slowly(calm).toHaveAccessibleDescription(/Brujah cannot take Calm Heart/);
  await calm.hover();
  await expect(p.getByText("Staff can give it all the same.")).toBeVisible();
  await calm.click();
  await slowly(p.getByRole("checkbox", { name: "Calm Heart" })).toBeChecked();
  await slowly(p.getByText("Marked: Brujah cannot take Calm Heart (True Brujah can). (p. 249)")).toBeVisible();
  await expect(broken.getByRole("listitem")).toHaveText(["Brujah cannot take Calm Heart (True Brujah can). (p. 249)", "Brawl is rated 6; the rules allow at most 5."]);
  await p.screenshot(shots("npc-rules-broken"));

  // Brawl back to 5 clears its mark; the merit's stays, after a reload too.
  await p.getByRole("button", { name: "Brawl 5", exact: true }).click();
  await slowly(p.getByText("Marked: Brawl is rated 6")).toHaveCount(0);
  await p.reload();
  await slowly(p.getByRole("checkbox", { name: "Calm Heart" })).toBeChecked();
  await slowly(broken.getByRole("listitem")).toHaveText(["Brujah cannot take Calm Heart (True Brujah can). (p. 249)"]);
});

test("staff fill in an NPC's flaw held without its detail, which the narrator it's assigned to is told is theirs to do (#1433)", async ({ browser }) => {
  const custodian = await person(browser, "npcdetail-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "npcdetail-lead");
  const narrator = await person(browser, "npcdetail-narr");
  await custodian.page.reload();
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Restless Dead", "Ottilie Brand");
  const headers = { "X-Horatio": "1" };
  // Haunted from before the sheet asked whose ghost, as an imported NPC has it.
  const rated = await custodian.page.request.put(`/api/characters/${npcId}/npc/ratings`, { headers, data: { category: "flaws", name: "Haunted", rating: 1 } });
  expect(rated.status(), await rated.text()).toBe(200);
  const staffed = await lead.page.request.put(`/api/troupes/${troupeId}/staff`, { headers, data: { handle: narrator.handle, role: "narrator" } });
  expect(staffed.status(), await staffed.text()).toBe(200);
  const me: { id: string } = await (await narrator.page.request.get("/api/auth/me")).json();
  const assigned = await lead.page.request.post(`/api/troupes/${troupeId}/npc-assignments`, { headers, data: { character_id: npcId, user_id: me.id } });
  expect(assigned.status(), await assigned.text()).toBe(201);
  const missing = "Haunted needs its detail: whom or what it is about. The staff who run it can fill it in.";

  // The narrator reads it: told who fills it in, with no box of their own.
  const n = narrator.page;
  await n.goto(`/characters/${npcId}`);
  const rules = n.locator("section").filter({ has: n.getByRole("heading", { name: "Against the rules" }) });
  await expect(rules.getByText(missing)).toBeVisible();
  await expect(n.getByLabel("Haunted detail")).toHaveCount(0);

  // Its running staff fill it in from its sheet, and the sheet stops asking.
  const p = lead.page;
  await p.goto(`/characters/${npcId}/sheet`);
  const flaw = p.locator('[data-trait="Haunted"]');
  await expect(flaw.getByText("Haunted needs its detail. Whose ghost?")).toBeVisible();
  await expect(p.getByText("Haunted needs its detail: say whom or what it is about.")).toBeVisible();
  await flaw.getByLabel("Haunted detail").fill("Her drowned sister");
  await flaw.getByRole("button", { name: "Set" }).click();
  await expect(flaw).toContainText("Haunted: Her drowned sister");
  await expect(p.getByText(/Haunted needs its detail/)).toHaveCount(0);

  await n.reload();
  await expect(n.locator('[data-trait="Haunted"]')).toContainText("Haunted: Her drowned sister");
  await expect(n.getByText(/Haunted needs its detail/)).toHaveCount(0);
});

test("staff build a Sabbat NPC in a Camarilla troupe and give it a ritus (#1238)", async ({ browser }) => {
  const custodian = await person(browser, "ritae-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "ritae-lead");
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Diocese of Cinders", "Bishop Alvaro");
  const p = lead.page;
  const limited = await p.request.patch(`/api/troupes/${troupeId}`, { headers: { "X-Horatio": "1" }, data: { allowed_sects: ["Camarilla"] } });
  expect(limited.status(), await limited.text()).toBe(200);
  const slowly = expect.configure({ timeout: 20_000 });
  await p.goto(`/characters/${npcId}`);

  // The troupe takes Camarilla characters only, so its own catalogue has no Sabbat Ritae.
  const rituals = p.getByRole("combobox", { name: "Search Rituals" });
  await slowly(rituals).toBeVisible();
  await rituals.fill("Acceptance");
  await expect(p.getByText("Nothing by that name here.")).toBeVisible();
  await rituals.press("Escape");
  await expect(p.getByRole("button", { name: /^Rituals \d+$/ })).toHaveCount(0);

  // An NPC of the Sabbat has the Sabbat's traits all the same: the Rituals background and the Ritae.
  await choose(p, "Sect", "Sabbat");
  await expect(p.getByLabel("Sect", { exact: true })).toHaveValue("Sabbat");
  await p.getByRole("button", { name: "Rituals 1", exact: true }).click();
  await slowly(p.getByRole("button", { name: "Rituals 1", exact: true })).toHaveAttribute("aria-pressed", "true");
  await rituals.fill("Acceptance");
  await p.getByRole("option", { name: "Acceptance", exact: true }).click();
  await slowly(p.getByRole("checkbox", { name: "Acceptance", exact: true })).toBeChecked();
  await p.screenshot(shots("npc-sabbat-ritae"));

  // It plays with them.
  await p.goto(`/play/characters/${npcId}?tab=sheet`);
  await expect(p.getByText("Acceptance", { exact: true })).toBeVisible();
});

test("staff give Camarilla titles to a sheeted NPC and a Stock NPC in a Camarilla troupe, and the Stock NPC keeps one sect when made a ghoul (#1243, #1291)", async ({ browser }) => {
  const custodian = await person(browser, "nttl-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "nttl-lead");
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Brass", "Marchesa Livia");
  const p = lead.page;
  const headers = { "X-Horatio": "1" };
  const limited = await p.request.patch(`/api/troupes/${troupeId}`, { headers, data: { allowed_sects: ["Camarilla"] } });
  expect(limited.status(), await limited.text()).toBe(200);

  // A sheeted NPC of the troupe's sect: a title from its Status & Titles tab, as a player takes one.
  await p.goto(`/characters/${npcId}`);
  await choose(p, "Sect", "Camarilla");
  await expect(p.getByLabel("Sect", { exact: true })).toHaveValue("Camarilla");
  await characterTab(p, "Status & Titles");
  const titles = p.getByRole("complementary", { name: "Titles" });
  await titles.getByRole("region", { name: "Titles to choose" }).getByRole("button", { name: "Take Prince" }).click();
  await expect(titles.getByRole("region", { name: "Titles held" }).getByRole("listitem", { name: "Prince" }).getByText("Active", { exact: true })).toBeVisible();

  // A Stock NPC had no sheet, so no sect, and a sect's titles go only to its own: it could hold none.
  // Its sect is chosen on its page now, beside its titles.
  const made = await p.request.post(`/api/troupes/${troupeId}/npcs`, { headers, data: { name: "Doorman Krol", npc_form: "stock" } });
  expect(made.status(), await made.text()).toBe(201);
  await p.goto(`/troupes/${troupeId}/npcs/${(await made.json()).id}`);
  await expect(p.getByRole("heading", { name: "Doorman Krol" })).toBeVisible();
  const choices = p.getByRole("region", { name: "Titles to choose" });
  await expect(p.getByText("Doorman Krol holds no title here.")).toBeVisible();
  await expect(choices.getByRole("button", { name: "Take Sheriff" })).toHaveCount(0);
  await p.getByLabel("Sect", { exact: true }).selectOption("Camarilla");
  await choices.getByRole("button", { name: "Take Sheriff" }).click();
  await expect(p.getByRole("region", { name: "Titles held" }).getByRole("listitem", { name: "Sheriff" }).getByText("Active", { exact: true })).toBeVisible();
  await p.screenshot(shots("stock-npc-titles"));

  // Made a ghoul, it keeps its sect, as the ghoul rules' one, and choosing another replaces it (#1291).
  await p.getByLabel("Kind", { exact: true }).selectOption("ghoul");
  await expect(p.getByLabel("Kind", { exact: true })).toHaveValue("ghoul");
  await expect(p.getByLabel("Sect", { exact: true })).toHaveValue("Camarilla");
  await p.getByLabel("Sect", { exact: true }).selectOption("Sabbat");
  await expect(p.getByLabel("Sect", { exact: true })).toHaveValue("Sabbat");
  await p.reload();
  await expect(p.getByLabel("Sect", { exact: true })).toHaveValue("Sabbat");
});

test("a Sabbat NPC in a Camarilla troupe is given Sabbat titles, and its sheet's rules link shows the Sabbat's traits (#1243)", async ({ browser }) => {
  const custodian = await person(browser, "nbish-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "nbish-lead");
  const { troupeId, npcId } = await troupeWithNpc(custodian.page, lead.handle, "Court of Tin", "Bishop Oriol");
  const p = lead.page;
  const headers = { "X-Horatio": "1" };
  const limited = await p.request.patch(`/api/troupes/${troupeId}`, { headers, data: { allowed_sects: ["Camarilla"] } });
  expect(limited.status(), await limited.text()).toBe(200);
  // A Sabbat NPC, with the Sabbat's Rituals background (#1238).
  for (const [category, name, rating] of [
    ["sect", "Sabbat", null],
    ["backgrounds", "Rituals", 1],
  ] as const) {
    const rated = await p.request.put(`/api/characters/${npcId}/npc/ratings`, { headers, data: { category, name, rating } });
    expect(rated.status(), await rated.text()).toBe(200);
  }

  // The troupe gives Camarilla titles only, but an NPC of the Sabbat is offered the Sabbat's.
  await p.goto(`/characters/${npcId}/status`);
  const titles = p.getByRole("complementary", { name: "Titles" });
  const choices = titles.getByRole("region", { name: "Titles to choose" });
  await expect(choices.getByRole("heading", { name: "Sabbat titles" })).toBeVisible();
  await expect(choices.getByRole("button", { name: "Take Prince" })).toHaveCount(0);
  await choices.getByRole("button", { name: "Take Bishop" }).click();
  const bishop = titles.getByRole("region", { name: "Titles held" }).getByRole("listitem", { name: "Bishop" });
  await expect(bishop.getByText("Active", { exact: true })).toBeVisible();
  await expect(bishop.getByText("Out of sect")).toHaveCount(0);
  await p.screenshot(shots("npc-sabbat-title"));

  // The roster's Titles dialog offers it the same.
  await p.goto(`/troupes/${troupeId}/npcs`);
  await p.getByRole("button", { name: "Actions for Bishop Oriol" }).click();
  await p.getByRole("menuitem", { name: "Titles…" }).click();
  const dialog = p.getByRole("dialog", { name: "Bishop Oriol's titles" });
  await dialog.getByRole("button", { name: "Ductus", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Take the title Ductus from Bishop Oriol" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();

  // "See all … in the rules" from its sheet shows what it can take: the Sabbat's Rituals background too.
  await p.goto(`/characters/${npcId}/sheet`);
  await p.getByRole("button", { name: "About Backgrounds" }).click();
  const seeAll = p.getByRole("link", { name: "See all backgrounds in the rules" });
  await expect(seeAll).toHaveAttribute("href", new RegExp(`troupe=${troupeId}&sect=Sabbat`));
  await seeAll.click();
  await expect(p.getByText("With the Sabbat's traits too, as an NPC of the Sabbat here has them.")).toBeVisible();
  await expect(p.getByRole("heading", { name: "Rituals", exact: true })).toBeVisible();
});
