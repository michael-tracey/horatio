import { expect, test, type Page } from "@playwright/test";
import { ATTRIBUTES_AND_FOCUSES, builtVampire, choosePick, closeContextsAfterEach, creatingVampire, makeCustodian, PASSWORD, person, run, shots, characterTab, tabSettings } from "./support";

/** A character's backstory: written in the editor or built from the troupe's questions, and approved as part of accepting the character. */

closeContextsAfterEach();

const BRUJAH_NEONATE = {
  ...ATTRIBUTES_AND_FOCUSES,
  backgrounds: [["Fame", 3], ["Herd", 2], ["Generation", 1]] as [string, number][],
  disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]] as [string, number][],
};

async function send(page: Page, method: "POST" | "PUT", url: string, data: object) {
  const response = await page.request.fetch(url, { method, headers: { "X-Horatio": "1" }, data });
  expect(response.status(), await response.text()).toBeLessThan(300);
  return response.json();
}

/** The backstory as the API has it, for its writer: the latest version and the draft. */
async function stored(page: Page, id: string): Promise<{ text: string; version: number; draft: { text: string; behind: boolean } | null }> {
  const response = await page.request.get(`/api/characters/${id}/backstory`);
  expect(response.status()).toBe(200);
  return response.json();
}

/** The formatted editor, as a screen reader finds it. */
const richEditor = (page: Page) => page.getByRole("textbox", { name: "Your backstory", exact: true });

test("a troupe asks its questions only: the lead loads the template and rewords one, and a neonate's player builds a backstory of a section each", async ({ browser }) => {
  const custodian = await person(browser, "quiz-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "quiz-lead");
  const player = await person(browser, "quiz-player");
  const troupeName = `Court of Questions ${run}`;
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  const p = player.page;
  const id = await builtVampire(p, "Wren", "Brujah", BRUJAH_NEONATE);
  await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });

  // Free text only, as a troupe starts: the questions aren't offered.
  await p.goto(`/characters/${id}/backstory`);
  await expect(p.getByText(`${troupeName} needs it approved before accepting the character.`)).toBeVisible();
  await expect(p.getByRole("button", { name: "Write the backstory" })).toBeVisible();
  await expect(p.getByRole("button", { name: "Answer the troupe's questions" })).toHaveCount(0);

  // The lead chooses the questions only, and loads the template.
  const l = lead.page;
  // Backstories are set in Setup › Joining & creation, through Approvals' Settings ›, where they're approved (#785, #909, #1515).
  await l.goto(`/troupes/${troupe.id}/approvals`);
  await tabSettings(l, "Joining & creation");
  await l.getByRole("radio", { name: /The questions only/ }).click();
  await expect(l.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(l.getByRole("radio", { name: /The questions only/ })).toBeChecked();
  // The questions have a page of their own, opened from their card (#1551).
  await l.locator("main").getByRole("link", { name: "Open Backstory questions" }).click();
  await expect(l).toHaveURL(new RegExp(`/troupes/${troupe.id}/setup/joining/questions$`));
  await l.getByRole("button", { name: "Load the template" }).click();
  const shortForm = l.getByRole("list", { name: "Short Form questions" });
  await expect(shortForm.getByRole("listitem")).toHaveCount(24);
  await expect(shortForm.getByRole("listitem").filter({ hasText: "Tell us what it was like being a Neonate (Embraced to 50)" })).toContainText("Elder only");
  await l.screenshot(shots("backstory-questions"));

  // It rewords the sire question and gives it a short title.
  await shortForm.getByRole("button", { name: "Edit “Who was your Sire?”" }).click();
  await l.getByLabel("Question", { exact: true }).fill("Who was your Sire, and why did they choose you?");
  await l.getByLabel("Short title").fill("My sire");
  await shortForm.getByRole("button", { name: "Save", exact: true }).click();
  await expect(shortForm.getByText("Who was your Sire, and why did they choose you?")).toBeVisible();
  await expect(shortForm.getByText("Heading: My sire")).toBeVisible();

  // Wren is a Neonate: the wizard shows the Short Form without the Ancilla and Elder questions.
  await p.reload();
  const wizard = p.locator("form").filter({ has: p.getByRole("button", { name: /Build the backstory from/ }) });
  await p.getByRole("button", { name: "Short Form", exact: true }).click();
  await expect(wizard.getByText("What has your life been like since your Embrace?")).toBeVisible();
  await expect(wizard.getByText("Who was your Sire, and why did they choose you?")).toBeVisible();
  await expect(wizard.getByText(/Ancilla/)).toHaveCount(0);
  await expect(wizard.getByText(/Eldering/)).toHaveCount(0);

  // Required questions first.
  await wizard.getByRole("button", { name: "Build the backstory from Short Form" }).click();
  await expect(p.getByText(/Answer every question that isn't optional first/)).toBeVisible();

  await wizard.getByPlaceholder("YYYY").fill("1971");
  const boxes = wizard.getByRole("textbox");
  const count = await boxes.count();
  for (let i = 0; i < count; i++) {
    const box = boxes.nth(i);
    if ((await box.getAttribute("placeholder")) === "YYYY") continue;
    await box.fill(`Answer ${i + 1}`);
  }
  await wizard.getByRole("radio", { name: "More Love than Loathe" }).check();
  await wizard.getByRole("radio", { name: "More Action than Intrigue" }).check();
  await wizard.getByRole("radio", { name: "Evenly Character driven Plot and Storyteller driven Plot" }).check();
  await p.screenshot(shots("backstory-wizard"));
  await wizard.getByRole("button", { name: "Build the backstory from Short Form" }).click();

  // One section each: 18 answered, with The Pitch heading those after it.
  const main = p.locator("main");
  const text = main.locator("section").filter({ has: p.getByRole("heading", { name: "Backstory", level: 2 }) });
  await expect(main.getByRole("heading", { name: "My sire", level: 4 })).toBeVisible();
  await expect(main.getByRole("heading", { name: "The Pitch", level: 3 })).toBeVisible();
  await expect(text.locator("h4")).toHaveCount(18);
  await expect(main.getByText("More Action than Intrigue")).toBeVisible();
  await p.screenshot(shots("backstory-built"));

  // The player then edits it freely in the formatted editor, where the marks around the built sections show as
  // dividers. Their own words after the sections stay when they answer again.
  await p.getByRole("button", { name: "Edit the backstory" }).click();
  const editor = richEditor(p);
  await expect(editor.getByText("From the troupe's questions")).toBeVisible();
  await expect(editor.getByText("End of the troupe's questions")).toBeVisible();
  await expect(editor.getByRole("heading", { name: "My sire" })).toBeVisible();
  await editor.click();
  await p.keyboard.press("Control+End");
  await p.getByRole("button", { name: "Subheading" }).click();
  await p.keyboard.type("A word of my own");
  await p.keyboard.press("Enter");
  await p.keyboard.type("Wren never forgave him.");
  await expect(p.getByText(/^Saved \d/)).toBeVisible();
  await p.getByRole("button", { name: "Submit the backstory", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(main.getByRole("heading", { name: "A word of my own" })).toBeVisible();
  // The marks came through the edit exactly, once each, with the player's words after them.
  const edited = (await stored(p, id)).text;
  expect(edited.match(/<!-- questions:[\w-]+ -->/g)).toHaveLength(1);
  expect(edited.match(/<!-- \/questions:[\w-]+ -->/g)).toHaveLength(1);
  expect(edited).toMatch(/<!-- \/questions:[\w-]+ -->\n\n## A word of my own\n\nWren never forgave him\.$/);
  await p.getByRole("button", { name: "Answer the troupe's questions" }).click();
  await p.getByRole("group", { name: "Question sets" }).getByRole("button", { name: /^Short Form/ }).click();
  await wizard.getByRole("textbox").first().fill("Answered again");
  await wizard.getByRole("button", { name: "Build the backstory from Short Form" }).click();
  await expect(main.getByText("Answered again")).toBeVisible();
  await expect(main.getByRole("heading", { name: "A word of my own" })).toBeVisible();
  // Built again between its marks, not added a second time at the end.
  await expect(text.locator("h4")).toHaveCount(19);
});

test("a player writes a backstory in the formatted editor: it saves as a draft, comes back after a reload, warns before leaving, and only Submit makes a version", async ({ browser }) => {
  const player = await person(browser, "draft-player");
  const p = player.page;
  const id = await builtVampire(p, "Mireille", "Brujah", BRUJAH_NEONATE);
  await p.goto(`/characters/${id}/backstory`);
  await p.getByRole("button", { name: "Write the backstory" }).click();

  // No Markdown needed: the toolbar formats it.
  const editor = richEditor(p);
  const toolbar = p.getByRole("toolbar", { name: "Formatting" });
  if ((p.viewportSize()?.width ?? 1280) < 640) {
    // Big enough for a thumb on a phone, and all of it on the screen.
    const bold = await toolbar.getByRole("button", { name: "Bold" }).boundingBox();
    expect(bold!.height).toBeGreaterThanOrEqual(40);
    const bar = await toolbar.boundingBox();
    expect(bar!.x + bar!.width).toBeLessThanOrEqual(p.viewportSize()!.width);
  }
  await editor.click();
  await toolbar.getByRole("button", { name: "Subheading" }).click();
  await p.keyboard.type("My sire");
  await p.keyboard.press("Enter");
  await p.keyboard.type("He was ");
  await toolbar.getByRole("button", { name: "Bold" }).click();
  await p.keyboard.type("cruel");
  await toolbar.getByRole("button", { name: "Bold" }).click();
  await p.keyboard.type(".");
  await p.keyboard.press("Enter");
  await toolbar.getByRole("button", { name: "Bulleted list" }).click();
  await p.keyboard.type("I fled");
  await p.keyboard.press("Enter");
  await p.keyboard.type("I hid");

  // It saves itself as a draft a moment after typing stops: kept as Markdown, and not yet a version.
  await expect(p.getByText(/^Saved \d/)).toBeVisible();
  await expect(p.getByText("Draft, not yet submitted")).toBeVisible();
  const markdown = "## My sire\n\nHe was **cruel**.\n\n- I fled\n- I hid";
  await expect.poll(async () => (await stored(p, id)).draft?.text).toBe(markdown);
  expect(await stored(p, id)).toMatchObject({ version: 0, text: "" });
  await p.screenshot(shots("backstory-editor"));

  // Reloading (or coming back on another device) opens the draft where it was left.
  await p.reload();
  await expect(editor.getByRole("heading", { name: "My sire" })).toBeVisible();
  await expect(editor.locator("strong", { hasText: "cruel" })).toBeVisible();
  await expect(p.getByText("Draft, not yet submitted")).toBeVisible();

  // Leaving with writing not yet saved asks first.
  await editor.getByText("I hid").click();
  await p.keyboard.press("End");
  await p.keyboard.type(" in the docks");
  const asked = new Promise<string>((resolve) =>
    p.once("dialog", (dialog) => {
      resolve(dialog.type());
      void dialog.dismiss();
    }),
  );
  await p.close({ runBeforeUnload: true });
  expect(await asked).toBe("beforeunload");
  await expect.poll(async () => (await stored(p, id)).draft?.text).toBe(`${markdown} in the docks`);
  await expect(p.getByText(/^Saved \d/)).toBeVisible();

  // A signal that is lost before the page has heard: the draft is tried as she leaves, so it asks (#1748).
  const drafts = "**/backstory/draft";
  await p.route(drafts, (route) => route.abort("internetdisconnected"));
  await p.keyboard.type("!");
  await p.getByRole("link", { name: "Horatio", exact: true }).click();
  const leaving = p.getByRole("dialog", { name: "Leave this page?" });
  await expect(leaving).toBeVisible();
  await leaving.getByRole("button", { name: "Cancel" }).click();
  await expect(editor).toContainText("I hid in the docks!");
  await p.unroute(drafts);
  await editor.getByText("I hid").click();
  await p.keyboard.press("End");
  await p.keyboard.press("Backspace");
  await expect.poll(async () => (await stored(p, id)).draft?.text).toBe(`${markdown} in the docks`);
  await expect(p.getByText(/^Saved \d/)).toBeVisible();

  // The Markdown view shows the same writing, for those who prefer it.
  await p.getByRole("radio", { name: "Markdown", exact: true }).click();
  await expect(p.getByLabel("Your backstory, in Markdown")).toHaveValue(`${markdown} in the docks`);
  await p.getByRole("radio", { name: "Formatted", exact: true }).click();

  // Autosaves made no version: Submit makes exactly one, and the draft goes.
  await p.getByRole("button", { name: "Submit the backstory", exact: true }).click();
  await expect(p.getByText(/^Last changed /)).toBeVisible();
  await expect(p.getByRole("listitem").filter({ hasText: "I hid in the docks" })).toBeVisible();
  expect(await stored(p, id)).toMatchObject({ version: 1, text: `${markdown} in the docks`, draft: null });
});

test("the cursor stays where the player writes: an autosave coming back never moves it, on the same line or after Enter", async ({ browser }) => {
  const player = await person(browser, "steady-writer");
  const p = player.page;
  const id = await builtVampire(p, "Margit", "Brujah", BRUJAH_NEONATE);
  await send(p, "PUT", `/api/characters/${id}/backstory`, { text: "Born in 1890.", version: 0 });
  await p.goto(`/characters/${id}/backstory`);
  await p.getByRole("button", { name: "Edit the backstory" }).click();
  const editor = richEditor(p);
  await editor.click();
  await p.keyboard.press("Control+End");
  await p.keyboard.type(" In Dublin.");
  await expect.poll(async () => (await stored(p, id)).draft?.text).toBe("Born in 1890. In Dublin.");
  await expect(p.getByText(/^Saved \d/)).toBeVisible();

  // Writing on after the save carries on where it left off, on the same line and after Enter.
  await p.keyboard.type(" Then Cork.");
  await p.keyboard.press("Enter");
  await p.keyboard.type("She fled to Chicago.");
  await expect(p.getByText("Not saved yet")).toBeVisible();
  const written = "Born in 1890. In Dublin. Then Cork.\n\nShe fled to Chicago.";
  await expect.poll(async () => (await stored(p, id)).draft?.text).toBe(written);
  await expect(p.getByText(/^Saved \d/)).toBeVisible();
  await p.keyboard.type(" Then Paris.");
  await expect.poll(async () => (await stored(p, id)).draft?.text).toBe(`${written} Then Paris.`);
  await expect(editor.getByRole("paragraph")).toHaveText(["Born in 1890. In Dublin. Then Cork.", "She fled to Chicago. Then Paris."]);
});

test("a backstory and a wizard step left open never save as whoever signed in since: the words stay, not saved (#1791)", async ({ browser }) => {
  const custodian = await person(browser, "openpage-cust");
  makeCustodian(custodian.email);
  const heir = await person(browser, "openpage-heir");
  const { page: p } = await person(browser, "openpage-play");
  const id = await creatingVampire(p, "Quillon Ashdown", "Brujah", []);
  await p.goto(`/characters/${id}/backstory`);
  await p.getByRole("button", { name: "Write the backstory" }).click();
  const editor = richEditor(p);
  await editor.click();
  await p.keyboard.type("Born in Leith.");
  await expect.poll(async () => (await stored(p, id)).draft?.text).toBe("Born in Leith.");
  const step = await p.context().newPage();
  await step.goto(`/characters/${id}/create/skills`);
  await expect(step.getByRole("heading", { name: "Skills", exact: true }).first()).toBeVisible();

  // It moves to the other player, who may change it now, and signs in on the same browser with both pages open.
  await custodian.page.reload();
  const headers = { "X-Horatio": "1" };
  const moved = await custodian.page.request.post(`/api/characters/${id}/move`, { headers, data: { handle: heir.handle, reason: "The player asked" } });
  expect(moved.status(), await moved.text()).toBe(204);
  expect((await p.request.post("/api/auth/logout", { headers })).ok()).toBe(true);
  const signed = await p.request.post("/api/auth/login", { headers, data: { login: heir.email, password: PASSWORD } });
  expect(signed.status(), await signed.text()).toBeLessThan(300);
  const before = await stored(heir.page, id);

  const pick = step.waitForResponse((r) => r.url().includes("/creation/categories/") && r.request().method() === "PUT");
  await choosePick(step, "Skills", 4, "Brawl");
  expect((await pick).status()).toBe(401);
  await expect(step.getByText("Whoever made this isn't signed in here any more.").first()).toBeVisible();

  await p.bringToFront();
  const draft = p.waitForResponse((r) => r.url().endsWith("/backstory/draft") && r.request().method() === "PUT");
  await editor.click();
  await p.keyboard.press("Control+End");
  await p.keyboard.type(" Drowned there.");
  expect((await draft).status()).toBe(401);
  await expect(p.getByText("Couldn't save")).toBeVisible();
  await expect(editor).toHaveText("Born in Leith. Drowned there.");

  expect(await stored(heir.page, id)).toEqual(before);
  const { traits } = await (await heir.page.request.get(`/api/characters/${id}/sheet`)).json();
  expect(traits.filter((t: { category: string }) => t.category === "skills")).toEqual([]);
});

test("going straight from one character's editor to another's backstory saves the writing to the character it was for (#1666)", async ({ browser }) => {
  const player = await person(browser, "crossing-writer");
  const p = player.page;
  const rosa = await builtVampire(p, "Rosamund", "Brujah", BRUJAH_NEONATE);
  const theo = await builtVampire(p, "Theobald", "Brujah", BRUJAH_NEONATE);
  await send(p, "PUT", `/api/characters/${rosa}/backstory`, { text: "Rosamund was born in 1890.", version: 0 });
  await send(p, "PUT", `/api/characters/${theo}/backstory`, { text: "Theobald was born in 1750.", version: 0 });

  // Theobald's backstory, then Rosamund's by way of the character list, with no reload: both are loaded.
  await p.goto(`/characters/${theo}/backstory`);
  await expect(p.getByText("Theobald was born in 1750.")).toBeVisible();
  await p.getByRole("link", { name: "Horatio", exact: true }).click();
  await p.locator("main").getByRole("link", { name: /Rosamund/ }).click();
  await characterTab(p, "Backstory");
  await p.getByRole("button", { name: "Edit the backstory" }).click();
  const editor = richEditor(p);
  await editor.click();
  await p.keyboard.press("Control+End");
  await p.keyboard.type(" She fled to Cork.");

  // Straight back to Theobald's, as holding the browser's Back button offers, before it has saved.
  await p.evaluate(() => history.go(-3));
  await expect(p).toHaveURL(new RegExp(`/characters/${theo}/backstory$`));
  await expect(p.getByText("Theobald was born in 1750.")).toBeVisible();
  await expect(editor).toHaveCount(0);
  await expect.poll(async () => (await stored(p, rosa)).draft?.text).toBe("Rosamund was born in 1890. She fled to Cork.");
  expect(await stored(p, theo)).toMatchObject({ text: "Theobald was born in 1750.", draft: null });
});

test("an answer to the troupe's questions typed just before leaving is saved: by Back with the cursor still in the box, by a link, by reloading, and to its own character only (#1669)", async ({ browser }) => {
  const custodian = await person(browser, "lastword-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "lastword-lead");
  const player = await person(browser, "lastword-player");
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Court of Last Words ${run}`, lead_handle: lead.handle });
  await send(lead.page, "PUT", `/api/troupes/${troupe.id}/backstory-settings`, { mode: "wizard", required: false });
  const { sets } = await send(lead.page, "POST", `/api/troupes/${troupe.id}/backstory-sets`, { name: "Basics" });
  await send(lead.page, "POST", `/api/backstory-sets/${sets[0].id}/questions`, { kind: "long", text: "What was your mortal life?" });
  const p = player.page;
  const vera = await builtVampire(p, "Verity", "Brujah", BRUJAH_NEONATE);
  const anselm = await builtVampire(p, "Anselm", "Brujah", BRUJAH_NEONATE);
  for (const id of [vera, anselm]) await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupe.id });
  const kept = async (id: string): Promise<string> => {
    const response = await p.request.get(`/api/characters/${id}/backstory/questions`);
    expect(response.status()).toBe(200);
    return (await response.json()).sets[0].questions[0].answer;
  };
  const box = p.getByLabel("What was your mortal life?");

  // Anselm's questions, then Verity's by way of the character list, with no reload: both are loaded.
  await p.goto(`/characters/${anselm}/backstory`);
  await expect(box).toBeVisible();
  await p.getByRole("link", { name: "Horatio", exact: true }).click();
  await p.locator("main").getByRole("link", { name: /Verity/ }).click();
  await characterTab(p, "Backstory");
  await box.click();
  await p.keyboard.type("A weaver");

  // Back, with the cursor still in the box; and it is there on coming back.
  await expect(box).toBeFocused();
  await p.goBack();
  await expect(box).toHaveCount(0);
  await expect.poll(() => kept(vera)).toBe("A weaver");
  await p.goForward();
  await expect(box).toHaveValue("A weaver");

  // A link in the app.
  await box.click();
  await p.keyboard.press("Control+End");
  await p.keyboard.type(" in Cork");
  await characterTab(p, "Log");
  await expect.poll(() => kept(vera)).toBe("A weaver in Cork");
  await characterTab(p, "Backstory");
  await expect(box).toHaveValue("A weaver in Cork");

  // Closing or reloading the tab asks first, and typing that stops is saved without leaving the box.
  await box.click();
  await p.keyboard.press("Control+End");
  await p.keyboard.type(", then Dublin");
  const asked = new Promise<string>((resolve) =>
    p.once("dialog", (dialog) => {
      resolve(dialog.type());
      void dialog.dismiss();
    }),
  );
  await p.close({ runBeforeUnload: true });
  expect(await asked).toBe("beforeunload");
  await expect.poll(() => kept(vera)).toBe("A weaver in Cork, then Dublin");
  await expect(p.getByText("All answers saved.")).toBeVisible();
  await p.reload();
  await expect(box).toHaveValue("A weaver in Cork, then Dublin");

  // A signal that is lost before the page has heard: the answer is tried as she goes Back, so it asks (#1740).
  const answers = "**/backstory/answers/**";
  await p.route(answers, (route) => route.abort("internetdisconnected"));
  await box.click();
  await p.keyboard.press("Control+End");
  await p.keyboard.type(", or Paris");
  await p.evaluate(() => history.back());
  const leaving = p.getByRole("dialog", { name: "Leave this page?" });
  await expect(leaving).toBeVisible();
  await leaving.getByRole("button", { name: "Cancel" }).click();
  await expect(box).toHaveValue("A weaver in Cork, then Dublin, or Paris");
  await p.unroute(answers);
  await box.fill("A weaver in Cork, then Dublin");
  await expect.poll(() => kept(vera)).toBe("A weaver in Cork, then Dublin");
  await expect(p.getByText("All answers saved.")).toBeVisible();

  // With no signal it can't be saved, so Back asks, and Cancel keeps the words, to save once the signal is back.
  await box.click();
  await p.keyboard.press("Control+End");
  await p.context().setOffline(true);
  await p.keyboard.type(". Then Paris");
  await p.evaluate(() => history.back());
  await expect(leaving).toBeVisible();
  await p.screenshot(shots("backstory-answer-unsaved"));
  await leaving.getByRole("button", { name: "Cancel" }).click();
  await expect(box).toHaveValue("A weaver in Cork, then Dublin. Then Paris");
  const again = p.getByRole("button", { name: "try again" });
  await expect(again).toBeVisible();
  await p.context().setOffline(false);
  await again.click();
  await expect.poll(() => kept(vera)).toBe("A weaver in Cork, then Dublin. Then Paris");
  // Nothing of Verity's went to Anselm.
  expect(await kept(anselm)).toBe("");
});

test("a version submitted on another device while the player writes never loses their draft: they compare the two and keep their own", async ({ browser }) => {
  const player = await person(browser, "clash-player");
  const p = player.page;
  const id = await builtVampire(p, "Odile", "Brujah", BRUJAH_NEONATE);
  await send(p, "PUT", `/api/characters/${id}/backstory`, { text: "Born in 1890.", version: 0 });
  await p.goto(`/characters/${id}/backstory`);
  await p.getByRole("button", { name: "Edit the backstory" }).click();
  const editor = richEditor(p);
  await editor.click();
  await p.keyboard.press("Control+End");
  await p.keyboard.press("Enter");
  await p.keyboard.type("She fled to Chicago.");
  await expect.poll(async () => (await stored(p, id)).draft?.text).toBe("Born in 1890.\n\nShe fled to Chicago.");

  // Meanwhile, on another device, the player submits something else.
  await send(p, "PUT", `/api/characters/${id}/backstory`, { text: "Born in 1900, in Cork.", version: 1 });
  expect((await stored(p, id)).draft).toMatchObject({ text: "Born in 1890.\n\nShe fled to Chicago.", behind: true });

  // Writing on here finds the newer version: both are kept, and the player chooses.
  await p.keyboard.type(" Then Paris.");
  const newer = p.getByRole("region", { name: "A newer version" });
  await expect(newer).toBeVisible();
  await expect(p.getByRole("button", { name: "Submit the backstory", exact: true })).toBeDisabled();
  await newer.getByRole("button", { name: "Compare them" }).click();
  const compared = newer.getByLabel("Your draft against the newer version");
  await expect(compared).toContainText("Only in the newer version: Born in 1900, in Cork.");
  await expect(compared).toContainText("Only in your draft: She fled to Chicago. Then Paris.");
  await p.screenshot(shots("backstory-newer-version"));

  await newer.getByRole("button", { name: "Keep mine" }).click();
  await expect(newer).toHaveCount(0);
  await expect(editor).toContainText("She fled to Chicago. Then Paris.");
  await p.getByRole("button", { name: "Submit the backstory", exact: true }).click();
  await expect(p.getByText(/^Last changed /)).toBeVisible();
  expect(await stored(p, id)).toMatchObject({ version: 3, text: "Born in 1890.\n\nShe fled to Chicago. Then Paris.", draft: null });
});

test("asking a troupe that needs a backstory with none written sends the player to write it first, and once written the request goes (#563)", async ({ browser }) => {
  const custodian = await person(browser, "nostory-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "nostory-lead");
  const player = await person(browser, "nostory-player");
  const troupeName = `Lords of the Night ${run}`;
  // A new troupe needs an approved backstory to accept a character.
  await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  const p = player.page;
  const id = await builtVampire(p, "Ottavia", "Brujah", BRUJAH_NEONATE);

  // With nothing written, the form says so, and its button goes to the Backstory tab rather than asking.
  await p.goto(`/characters/${id}/troupes`);
  await p.getByLabel("Troupe", { exact: true }).selectOption({ label: troupeName });
  const home = p.locator("section").filter({ has: p.getByRole("heading", { name: "Home troupe" }) });
  await expect(home.getByText(`${troupeName} needs a backstory to accept Ottavia.`)).toBeVisible();
  await expect(home.getByRole("button", { name: "Write the backstory first" })).toBeVisible();
  await expect(home.getByRole("button", { name: "Ask to join as home troupe" })).toHaveCount(0);
  await p.screenshot(shots("home-troupe-backstory-needed"));
  await home.getByRole("button", { name: "Write the backstory first" }).click();
  await expect(p).toHaveURL(new RegExp(`/characters/${id}/backstory$`));
  await expect(p.getByRole("button", { name: "Write the backstory", exact: true })).toBeVisible();
  // Nothing was asked.
  const sheet = await (await p.request.get(`/api/characters/${id}/sheet`)).json();
  expect(sheet.pending_approvals.filter((a: { kind: string }) => a.kind === "home_troupe_change")).toEqual([]);

  // Once written, the request goes with it, for the troupe to read and approve.
  await p.getByRole("button", { name: "Write the backstory", exact: true }).click();
  await p.getByRole("radio", { name: "Markdown", exact: true }).click();
  await p.getByLabel("Your backstory, in Markdown").fill("Embraced on the Grand Canal, 1797.");
  await p.getByRole("button", { name: "Submit the backstory", exact: true }).click();
  await expect(p.getByText(/^Last changed /)).toBeVisible();
  await characterTab(p, "Troupes");
  await p.getByLabel("Troupe", { exact: true }).selectOption({ label: troupeName });
  await expect(home.getByText(`Ottavia's backstory goes with the request, for ${troupeName}'s storytellers to read and approve.`)).toBeVisible();
  await expect(home.getByText(`${troupeName} needs a backstory`)).toHaveCount(0);
  await p.screenshot(shots("home-troupe-backstory-goes"));
  await home.getByRole("button", { name: "Ask to join as home troupe" }).click();
  await expect(p.getByText(`Waiting for ${troupeName}'s storytellers to accept this character.`)).toBeVisible();
});

test("staff read a joining character's backstory, send it back on one section, and approve it once revised before accepting the character", async ({ browser }) => {
  const custodian = await person(browser, "tale-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "tale-lead");
  const assistant = await person(browser, "tale-assistant");
  const player = await person(browser, "tale-player");
  const troupeName = `Court of Tales ${run}`;
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: troupeName, lead_handle: lead.handle });
  await send(lead.page, "PUT", `/api/troupes/${troupe.id}/staff`, { handle: assistant.handle, role: "assistant_storyteller" });
  const p = player.page;
  const id = await builtVampire(p, "Isolde", "Brujah", BRUJAH_NEONATE);

  // Isolde's player writes her backstory in Markdown, sees it formatted, and submits it.
  await p.goto(`/characters/${id}`);
  await characterTab(p, "Backstory");
  await p.getByRole("button", { name: "Write the backstory" }).click();
  await p.getByRole("radio", { name: "Markdown", exact: true }).click();
  await p.getByLabel("Your backstory, in Markdown").fill("## My sire\n\nHe was **cruel**.\n\n## Since\n\n- I fled\n- I hid");
  await p.getByRole("radio", { name: "Formatted", exact: true }).click();
  await expect(richEditor(p).getByRole("heading", { name: "My sire" })).toBeVisible();
  await expect(richEditor(p).locator("strong", { hasText: "cruel" })).toBeVisible();
  await p.getByRole("button", { name: "Submit the backstory", exact: true }).click();
  await expect(p.getByText(/^Last changed /)).toBeVisible();
  await expect(p.getByRole("listitem").filter({ hasText: "I hid" })).toBeVisible();

  await characterTab(p, "Troupes");
  await p.getByLabel("Troupe", { exact: true }).selectOption({ label: troupeName });
  await p.getByRole("button", { name: "Ask to join as home troupe" }).click();
  await expect(p.getByText(/Waiting for .* storytellers/)).toBeVisible();

  // The lead can't accept Isolde until her backstory is approved: it reads it there, and sends it back on one section.
  const l = lead.page;
  await l.goto(`/troupes/${troupe.id}/approvals`);
  const card = l.locator("section").filter({ hasText: "Isolde" });
  await expect(card.getByText("Not yet approved")).toBeVisible();
  await expect(card.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await card.getByRole("button", { name: "Read the backstory" }).click();
  await expect(card.getByRole("heading", { name: "My sire" })).toBeVisible();
  await card.getByLabel("Feedback on").selectOption("My sire");
  await card.getByLabel("Feedback for the player").fill("More about the sire, please");
  await l.screenshot(shots("backstory-feedback"));
  await card.getByRole("button", { name: "Send back with feedback" }).click();
  await expect(card.getByText("Sent back to the player")).toBeVisible();

  // The player is told, sees the feedback on the Backstory tab, revises and resubmits.
  await p.reload();
  await p.getByRole("button", { name: /Notifications, \d+ waiting/ }).click();
  await p.getByRole("button", { name: /sent Isolde's backstory back \(on “My sire”\)/ }).click();
  await expect(p.getByText(`${troupeName}'s storytellers asked for changes: see their feedback below`)).toBeVisible();
  const thread = p.getByRole("list", { name: "Feedback and replies" });
  await expect(thread).toContainText("on “My sire”");
  await expect(thread).toContainText("More about the sire, please");
  await p.getByRole("button", { name: "Edit the backstory" }).click();
  await p.getByRole("radio", { name: "Markdown", exact: true }).click();
  await p.getByLabel("Your backstory, in Markdown").fill("## My sire\n\nHe was **cruel**, and taught me to hunt the docks.\n\n## Since\n\n- I fled\n- I hid");
  await p.getByRole("button", { name: "Submit the backstory", exact: true }).click();
  await expect(p.getByLabel("Your backstory, in Markdown")).toHaveCount(0);
  await expect(p.getByText("taught me to hunt the docks")).toBeVisible();
  await p.getByLabel("Reply to the storytellers").fill("Added the docks.");
  await p.getByRole("button", { name: "Resubmit the backstory" }).click();
  await expect(p.getByText(`Revised and back with ${troupeName}'s storytellers. Nothing for you to do yet.`)).toBeVisible();
  await p.screenshot(shots("backstory-resubmitted"));

  // An assistant storyteller approves it; then the character can be accepted.
  const a = assistant.page;
  await a.goto(`/troupes/${troupe.id}/approvals`);
  const theirs = a.locator("section").filter({ hasText: "Isolde" });
  await expect(theirs.getByText("Revised and resubmitted")).toBeVisible();
  await theirs.getByRole("button", { name: "Read the backstory" }).click();
  await expect(theirs.getByText("taught me to hunt the docks")).toBeVisible();
  await expect(theirs.getByRole("list", { name: "Feedback and replies" })).toContainText("Added the docks.");
  await theirs.getByRole("button", { name: "Approve the backstory" }).click();
  await expect(theirs.getByText("Approved", { exact: true })).toBeVisible();
  await theirs.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(a.getByText("Nothing pending.")).toBeVisible();

  await p.reload();
  await expect(p.getByText(new RegExp(`Approved by ${troupeName} \\(tale-assistant`))).toBeVisible();
});
