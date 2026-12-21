import { expect, test, type Page } from "@playwright/test";
import { closeContextsAfterEach, makeCustodian, person, run, setupPage, setupSection } from "./support";

/**
 * Searching everything from the top bar (#1046): a character and a boon found and
 * opened, at a phone's 375 px (its button) and a desk's 1280 px (its shortcut), with
 * nothing on the screen wider than it.
 */
closeContextsAfterEach();

const onPhone = () => test.info().project.name === "phone";
const headers = { "X-Horatio": "1" };

async function send(page: Page, method: "POST" | "PUT", url: string, data: object = {}) {
  const response = await page.request.fetch(url, { method, headers, data });
  expect(response.status(), await response.text()).toBeLessThan(300);
  return response.json();
}

test("the top bar finds a character and a boon, each opening its page (#1046)", async ({ browser }) => {
  const custodian = await person(browser, "search-custodian");
  makeCustodian(custodian.email);
  await custodian.page.reload();
  const viewport = onPhone() ? { width: 375, height: 800 } : { width: 1280, height: 720 };
  const lead = await person(browser, "search-lead", { viewport });
  const court = `Court of Searching ${run}`;
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: court, lead_handle: lead.handle });
  const l = lead.page;
  // A word only this test's troupe has.
  const word = `Quillon${run}`;
  const npc = await send(l, "POST", `/api/troupes/${troupe.id}/npcs`, { name: `${word} Marsh`, wizard: false });
  await send(l, "PUT", `/api/troupes/${troupe.id}/boon-ledger`, { on: true });
  const [boon] = await send(l, "POST", `/api/troupes/${troupe.id}/boons`, {
    boons: [{ debtor: { character_id: npc.id }, creditor: { name: "The Harbourmaster" }, kind: "minor", made_on: "2026-10-03", reason: "Passage past the docks" }],
    note: "",
  });

  await l.goto(`/troupes/${troupe.id}`);
  const open = async () => {
    // A tap on its button on a phone; at a desk, the shortcut, once the bar is there.
    const button = l.getByRole("banner").getByRole("button", { name: "Search everything" });
    if (onPhone()) await button.click();
    else {
      await expect(button).toBeVisible();
      await l.keyboard.press("/");
    }
    const box = l.getByRole("searchbox", { name: "Search for" });
    await expect(box).toBeFocused();
    await box.fill(word);
    return l.getByRole("dialog", { name: "Search" });
  };

  const search = await open();
  const characters = search.getByRole("region", { name: "Characters" });
  await expect(characters.getByRole("link", { name: `${word} Marsh` })).toBeVisible();
  await expect(search.getByRole("region", { name: "Boons" }).getByRole("link", { name: new RegExp(`${word} Marsh owes The Harbourmaster a minor boon`) })).toBeVisible();
  // The box fits the screen, a phone's whole screen, with nothing to scroll sideways.
  const width = l.viewportSize()!.width;
  if (onPhone()) expect((await search.boundingBox())!.width).toBe(width);
  expect(await l.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  // Each hit a tap target of its own.
  expect((await characters.getByRole("link").first().boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await characters.getByRole("link", { name: `${word} Marsh` }).click();
  await expect(l).toHaveURL(new RegExp(`/characters/${npc.id}$`));
  await expect(search).toBeHidden();

  // On the character's page its home troupe is the current one (#1147): its hits needn't name it.
  const boons = (await open()).getByRole("region", { name: "Boons" });
  await expect(boons.getByRole("link").first()).toContainText("Passage past the docks");
  await expect(boons.getByRole("link").first()).not.toContainText(court);
  await boons.getByRole("link").first().click();
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupe.id}/boons\\?boon=${boon.id}`));
  const panel = onPhone() ? l.getByRole("dialog", { name: `${word} Marsh owes The Harbourmaster` }) : l.getByRole("complementary", { name: `${word} Marsh owes The Harbourmaster` });
  await expect(panel).toBeVisible();

  // Its lead gives the troupe an abbreviation, beside its name in Setup › Troupe (#1153).
  const abbreviation = `Q${run.slice(-9)}`;
  await setupSection(l, troupe.id, "troupe");
  await expect(l.getByRole("region", { name: "Name", exact: true })).toContainText(court);
  const setting = l.getByRole("region", { name: "Abbreviation" });
  await setting.getByRole("textbox", { name: "Abbreviation" }).fill(abbreviation);
  await setting.getByRole("button", { name: "Save" }).click();
  await expect(setting.getByText("Not saved yet")).toBeHidden();
  await expect(setting.getByRole("textbox", { name: "Abbreviation" })).toHaveValue(abbreviation);
  // The profile on its Overview shows it.
  await l.goto(`/troupes/${troupe.id}`);
  await expect(l.getByRole("region", { name: "Profile" })).toContainText(`Abbreviation: ${abbreviation}`);

  // From a page of no troupe, each hit carries its troupe's pill: the abbreviation, the full name to point at.
  await l.goto("/");
  const hit = (await open()).getByRole("region", { name: "Characters" }).getByRole("link", { name: `${word} Marsh` });
  const pill = hit.getByTitle(court);
  await expect(pill).toContainText(abbreviation);
  await expect(hit).not.toContainText(`from ${court}`);
  // On the title's line, inside the hit, with nothing wider than the screen.
  const [hitBox, pillBox] = [(await hit.boundingBox())!, (await pill.boundingBox())!];
  expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(hitBox.x + hitBox.width);
  expect(pillBox.y - hitBox.y).toBeLessThan(20);
  expect(await l.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
});

test("the troupe's search in the sidebar (on a phone, its top bar) and the site's top bar open a setting where it is in Setup (#1047, #1133, #1517, #1515)", async ({ browser }) => {
  const custodian = await person(browser, "findset-custodian");
  makeCustodian(custodian.email);
  await custodian.page.reload();
  const viewport = onPhone() ? { width: 375, height: 800 } : { width: 1280, height: 720 };
  const lead = await person(browser, "findset-lead", { viewport });
  const narrator = await person(browser, "findset-narrator", { viewport });
  const assistant = await person(browser, "findset-assistant", { viewport });
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Court of Finding ${run}`, lead_handle: lead.handle });
  await send(lead.page, "PUT", `/api/troupes/${troupe.id}/staff`, { handle: narrator.handle, role: "narrator" });
  await send(lead.page, "PUT", `/api/troupes/${troupe.id}/staff`, { handle: assistant.handle, role: "assistant_storyteller" });
  const l = lead.page;
  const base = `/troupes/${troupe.id}`;
  const width = l.viewportSize()!.width;
  // The troupe's search box: in the sidebar, or on a phone under its top bar's search button.
  const troupeFind = async (page: Page) => {
    if (onPhone()) await page.getByRole("button", { name: "Find a page or setting" }).click();
    return page.getByRole("searchbox", { name: "Find a page or setting" });
  };

  // From Setup › At a glance: part of a card's name, and the card is scrolled to and glows in its section of Setup.
  await setupSection(l, troupe.id);
  let find = await troupeFind(l);
  await find.fill("ceiling");
  const found = l.getByRole("list", { name: "Settings found" });
  const hit = found.getByRole("link", { name: /^XP floor and ceiling/ });
  await expect(hit).toBeVisible();
  // Nothing wider than the screen, and each a tap target.
  expect(await l.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  expect((await hit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await hit.click();
  await expect(l).toHaveURL(new RegExp(`${base}/setup/advancement#setting-xp-range$`));
  const card = l.getByRole("region", { name: "XP floor and ceiling" });
  await expect(card).toBeInViewport();
  await expect(card).toHaveAttribute("data-found", "");
  // Emptied, or on a phone put away.
  if (onPhone()) await expect(find).toHaveCount(0);
  else await expect(find).toHaveValue("");

  // From a setting's own page in Setup, a word of what it does: Enter opens the first, at its card in its section.
  await setupPage(l, troupe.id, "world/specialisations", "Specialisation lists");
  // Once it has gone on to its first kind: a change of page puts a phone's search box away.
  await expect(l).toHaveURL(new RegExp(`${base}/setup/world/specialisations/[a-z-]+$`));
  find = await troupeFind(l);
  await find.fill("stickers");
  await expect(found.getByRole("link").first()).toContainText("Badges");
  await find.press("Enter");
  await expect(l).toHaveURL(new RegExp(`${base}/setup/game-nights#setting-badges$`));
  await expect(l.getByRole("region", { name: "Badges", exact: true })).toBeInViewport();

  // The top bar finds them too, on the troupe's pages.
  await l.goto(base);
  if (onPhone()) await l.getByRole("banner").getByRole("button", { name: "Search everything" }).click();
  else {
    await expect(l.getByRole("banner").getByRole("button", { name: "Search everything" })).toBeVisible();
    await l.keyboard.press("/");
  }
  await l.getByRole("searchbox", { name: "Search for" }).fill("throw pictures");
  const settings = l.getByRole("dialog", { name: "Search" }).getByRole("region", { name: "Settings" });
  await settings.getByRole("link", { name: /^Throw pictures/ }).click();
  await expect(l).toHaveURL(new RegExp(`${base}/setup/game-nights#setting-throw-pictures$`));
  await expect(l.getByRole("region", { name: "Throw pictures", exact: true })).toBeInViewport();

  // An assistant storyteller finds a setting in Setup, but not from the top bar (#1133).
  const a = assistant.page;
  await setupSection(a, troupe.id);
  await (await troupeFind(a)).fill("ceiling");
  await expect(a.getByRole("list", { name: "Settings found" }).getByRole("link", { name: /^XP floor and ceiling/ })).toBeVisible();
  await a.goto(base);
  if (onPhone()) await a.getByRole("banner").getByRole("button", { name: "Search everything" }).click();
  else {
    await expect(a.getByRole("banner").getByRole("button", { name: "Search everything" })).toBeVisible();
    await a.keyboard.press("/");
  }
  await a.getByRole("searchbox", { name: "Search for" }).fill("throw pictures");
  const assistantSearch = a.getByRole("dialog", { name: "Search" });
  await expect(assistantSearch.getByRole("region", { name: "Help" })).toBeVisible();
  await expect(assistantSearch.getByRole("region", { name: "Settings" })).toHaveCount(0);

  // A narrator has no Setup, and finds no settings: the troupe's search finds them pages alone.
  const n = narrator.page;
  await n.goto(base);
  await (await troupeFind(n)).fill("work");
  await expect(n.getByRole("list", { name: "Pages found" }).getByRole("link", { name: /^My work/ })).toBeVisible();
  await n.getByRole("searchbox", { name: "Find a page or setting" }).fill("throw pictures");
  await expect(n.getByText("Nothing found for “throw pictures”.")).toBeVisible();
  await expect(n.getByRole("list", { name: "Settings found" })).toHaveCount(0);
  // Typed in the troupe's box, / is a slash: the site search's shortcut works from the page.
  await n.keyboard.press("Escape");
  await n.getByRole("searchbox", { name: "Find a page or setting" }).blur();
  if (onPhone()) await n.getByRole("banner").getByRole("button", { name: "Search everything" }).click();
  else {
    await expect(n.getByRole("banner").getByRole("button", { name: "Search everything" })).toBeVisible();
    await n.keyboard.press("/");
  }
  await n.getByRole("searchbox", { name: "Search for" }).fill("throw pictures");
  const search = n.getByRole("dialog", { name: "Search" });
  await expect(search.getByRole("region", { name: "Help" })).toBeVisible();
  await expect(search.getByRole("region", { name: "Settings" })).toHaveCount(0);
});
