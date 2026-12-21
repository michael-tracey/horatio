import { expect, test, type Page } from "@playwright/test";
import { ATTRIBUTES_AND_FOCUSES, characterTab, closeContextsAfterEach, creatingVampire, goToStep, makeCustodian, person, run, setupSection, troupeTab } from "./support";

/**
 * A troupe's XP through a stretch of play (#1237), as its players and staff see it: a
 * troupe starting characters at 40 XP, with a game XP chart (8 XP a game up to 20
 * earned in play, 5 after; an absentee game 4, then 2), a Helped +2 adjustment once a month, a
 * monthly cap of 20, and 5 XP for completing a downtime.
 *
 * 1. Ada, Bram and Cora are built for the troupe and start at its floor, 40.
 * 2. The first game: Ada and Bram check in, Ada helped; Cora is absentee. The floor and
 *    ceiling rise by the chart's 8.
 * 3. A downtime cycle: Ada submits on time, Bram late, Cora not at all. Closing it
 *    raises the ceiling by its 5, not the floor.
 * 4. A second game the same month: the downtime's XP counts towards the monthly cap,
 *    so the cap holds back part of Ada's and Bram's 8.
 * 5. Award XP for the whole troupe, 10 each and Ada raised to 13: the ceiling, raised
 *    first by the 10, holds Ada to 11.
 * 6. The New Character Incentive on: Nell starts with 40 and a quarter of the 31 a
 *    character could have earned, 47.
 * 7. Dora moves her home here from another troupe, 36 below the floor, and is topped up.
 * 8. Catch-up XP on, 3 more for a character more than 5 below the ceiling: Nell gets it
 *    with a bulk award, a game's award and a downtime; Ada doesn't. Then Dora's game
 *    award, set by hand, is held back by the XP ceiling (#1258).
 * 9. Staff see everyone's XP side by side on the roster.
 *
 * After each step every character's XP is checked as its player sees it (the sheet's
 * Available and Total XP, and its XP history with each entry's reason), with the troupe's
 * floor and ceiling as staff see them. The monthly cap across a month boundary is in
 * backend/tests/test_xp_journey.py, on a fixed clock.
 */

closeContextsAfterEach();

test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop", "staff-heavy flows: desktop only");
});

const headers = { "X-Horatio": "1" };
const send = async (page: Page, method: "GET" | "POST" | "PUT" | "PATCH", url: string, data: object = {}) => {
  const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : data });
  expect(response.status(), await response.text()).toBeLessThan(300);
  return response.json();
};

const PICKS: Record<string, [string, number][]> = {
  ...ATTRIBUTES_AND_FOCUSES,
  backgrounds: [["Fame", 3], ["Haven", 2], ["Generation", 1]],
  disciplines: [["Celerity", 2], ["Potence", 1], ["Presence", 1]],
};

/** Finishes building a character made already, through the API: a Brujah with the usual picks. */
async function finishBuilding(p: Page, id: string) {
  await send(p, "PUT", `/api/characters/${id}/traits`, { category: "clan", name: "Brujah", rating: null });
  for (const [category, list] of Object.entries(PICKS))
    await send(p, "PUT", `/api/characters/${id}/creation/categories/${category}`, { picks: list.map(([name, rating]) => ({ name, rating })) });
  await send(p, "POST", `/api/characters/${id}/creation/complete`);
}

/** A character built for `troupeId` through the API, finished. */
async function builtFor(p: Page, name: string, troupeId: string): Promise<string> {
  const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name, building_troupe_id: troupeId });
  await finishBuilding(p, id);
  return id as string;
}

/** A character made on the Characters page, built for `troupe`, whose form says what XP it starts with. */
async function madeOnThePage(p: Page, name: string, troupe: string, startsWith: string): Promise<string> {
  await p.goto("/characters");
  await p.getByLabel("Name").fill(name);
  await p.getByLabel("Which troupe will you play in?").selectOption({ label: troupe });
  await expect(p.getByText(startsWith, { exact: false })).toBeVisible();
  await p.getByRole("button", { name: "Create" }).click();
  await expect(p).toHaveURL(/\/characters\/[0-9a-f-]{36}/);
  const id = new URL(p.url()).pathname.split("/")[2]!;
  await finishBuilding(p, id);
  return id;
}

type History = [reason: string, amount: number][];

/**
 * What a character's XP looks like to `p`: the sheet's Available and Total XP, and its
 * XP history, newest first, each entry's reason and amount. Total XP is all the XP it
 * has been given, starting XP included.
 */
async function expectXp(p: Page, id: string, available: number, total: number, history: History) {
  await p.goto(`/characters/${id}`);
  const card = p.locator("#experience");
  await expect(card.locator("div").filter({ has: p.getByText("Available", { exact: true }) }).locator("dd").first()).toHaveText(String(available));
  await expect(card.locator("div").filter({ has: p.getByText("Total XP", { exact: true }) }).locator("dd")).toHaveText(String(total));
  await characterTab(p, "Experience");
  const rows = p.getByRole("table", { name: "Experience history" }).locator("tbody tr");
  await expect(rows).toHaveCount(history.length);
  for (const [n, [reason, amount]] of history.entries()) {
    await expect(rows.nth(n).locator("td").nth(1)).toContainText(reason);
    await expect(rows.nth(n).locator("td").nth(2)).toHaveText(amount > 0 ? `+${amount}` : String(amount));
  }
}

/** The troupe's XP floor and ceiling on its Overview, each with what makes it up. */
async function expectRange(p: Page, troupeId: string, floor: string, ceiling: string) {
  await p.goto(`/troupes/${troupeId}`);
  const card = p.getByRole("region", { name: "XP floor and ceiling" });
  await expect(card.locator('dt:text-is("Floor") + dd')).toHaveText(floor);
  await expect(card.locator('dt:text-is("Ceiling") + dd')).toHaveText(ceiling);
}

test("a troupe's XP through games, downtimes, Award XP, new characters, a move and catch-up XP (#1237)", async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  const custodian = await person(browser, "xpj-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "xpj-lead");
  const ada = await person(browser, "xpj-ada");
  const bram = await person(browser, "xpj-bram");
  const cora = await person(browser, "xpj-cora");
  const nell = await person(browser, "xpj-nell");
  const dora = await person(browser, "xpj-dora");
  const l = lead.page;
  const troupe = `Ledger of Lynn ${run}`;
  const elsewhere = `Court of Kells ${run}`;
  await custodian.page.reload();
  const { id: troupeId } = await send(custodian.page, "POST", "/api/troupes", { name: troupe, lead_handle: lead.handle });
  const { id: elsewhereId } = await send(custodian.page, "POST", "/api/troupes", { name: elsewhere, lead_handle: lead.handle });
  for (const id of [troupeId, elsewhereId]) await send(custodian.page, "PUT", `/api/troupes/${id}/backstory-settings`, { mode: "free", required: false });
  await send(l, "PATCH", `/api/troupes/${troupeId}`, { starting_xp: 40 });
  const chart = await send(l, "PUT", `/api/troupes/${troupeId}/game-xp`, {
    bands: [
      { up_to: 20, attended: 8, absentee: 4 },
      { up_to: null, attended: 5, absentee: 2 },
    ],
    adjustments: [{ name: "Helped", amount: 2, per_month: 1 }],
    cap: "cap",
    monthly_xp: 20,
    absentee: true,
  });
  expect(chart.adjustments[0].name).toBe("Helped");
  const join = async (p: Page, id: string, to: string) => {
    const asked = await send(p, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: to });
    await send(l, "POST", `/api/approvals/${asked.id}/approve`);
  };
  const lost = (name: string, amount: number, where = troupe): [string, number] => [`Creation XP over the 5 that can be kept, lost when ${where} accepted ${name}`, -amount];
  const game = async (hoursAgo: number) => {
    const start = new Date(Date.now() - hoursAgo * 60 * 60_000);
    const made = await send(l, "POST", `/api/troupes/${troupeId}/games`, { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 5 * 60 * 60_000).toISOString() });
    return made.id as string;
  };
  const night = async (gameId: string) => {
    await l.goto(`/troupes/${troupeId}/games/${gameId}`);
    await expect(l.getByRole("heading", { name: "Game night" })).toBeVisible();
  };
  const checkIn = async (name: string, player: string) => {
    await l.getByLabel("Check someone in by hand, or mark them absentee").selectOption({ label: `${name} (${player})` });
    await l.getByRole("button", { name: "Check in", exact: true }).click();
    await expect(l.getByText(`Checked in: ${name}`)).toBeVisible();
  };
  const lineOf = (name: string) => l.getByRole("list", { name: "Each character's XP" }).getByRole("listitem").filter({ hasText: name });
  const gotOf = (name: string) => l.getByRole("list", { name: "What each character got" }).getByRole("listitem").filter({ hasText: name });
  const ids: Record<string, string> = {};

  await test.step("1. Built for the troupe, Ada, Bram and Cora start at its floor: its starting 40, as nothing has added to it yet", async () => {
    await expectRange(l, troupeId, "40 XP (40 starting)", "40 XP (40 starting)");
    ids.ada = await madeOnThePage(ada.page, "Ada", troupe, `It starts with 40 XP, ${troupe}'s XP floor.`);
    ids.bram = await builtFor(bram.page, "Bram", troupeId);
    ids.cora = await builtFor(cora.page, "Cora", troupeId);
    await join(ada.page, ids.ada, troupeId);
    await join(bram.page, ids.bram, troupeId);
    await join(cora.page, ids.cora, troupeId);
    // Accepted, each keeps 5 of its unspent creation XP (MET: VTM p. 107): it has been given 40, and has 5 to spend.
    for (const [p, name] of [[ada.page, "Ada"], [bram.page, "Bram"], [cora.page, "Cora"]] as const)
      await expectXp(p, ids[name.toLowerCase()]!, 5, 40, [lost(name, 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    // Award XP says nothing caps it: nothing has added to the floor and ceiling yet.
    await l.goto(`/troupes/${troupeId}/award-xp`);
    await expect(l.getByText("This troupe has set no XP ceiling, so nothing is capped.", { exact: false })).toBeVisible();
  });

  const first = await game(3);
  await test.step("2. The first game: each character's XP comes from the chart, Ada's with Helped; Cora gets the absentee figure", async () => {
    await night(first);
    await checkIn("Ada", "xpj-ada");
    await checkIn("Bram", "xpj-bram");
    await l.getByLabel("Check someone in by hand, or mark them absentee").selectOption({ label: "Cora (xpj-cora)" });
    await l.getByRole("button", { name: "Mark absentee" }).click();
    await expect(l.getByText("Marked absentee: Cora")).toBeVisible();
    await expect(lineOf("Ada")).toContainText("Attended, 0–20 band (0 earned in play): 8 XP");
    await expect(lineOf("Bram")).toContainText("Attended, 0–20 band (0 earned in play): 8 XP");
    await expect(lineOf("Cora")).toContainText("Absentee, 0–20 band (0 earned in play): 4 XP");
    await lineOf("Ada").getByLabel("Helped +2").check();
    await expect(l.getByLabel("Ada gets 10 XP")).toBeVisible();
    await l.getByLabel("Note everyone gets").fill("Game, first night");
    await l.getByRole("button", { name: "Award…" }).click();
    await l.getByRole("button", { name: "Yes, award 22 XP to 3 characters" }).click();
    await expect(l.getByText("Awarded 22 XP in all to 3 characters.")).toBeVisible();
    await expect(gotOf("Ada")).toContainText("attended, 0–20 band, Helped +2");
    await expect(gotOf("Cora")).toContainText("absentee, 0–20 band");

    // The floor and ceiling rise by the chart's figure for a character at the floor: 8.
    await expectRange(l, troupeId, "48 XP (40 starting + 8 from 1 game)", "48 XP (40 starting + 8 from 1 game)");
    await expectXp(ada.page, ids.ada!, 15, 50, [["Game, first night: attended, 0–20 band, Helped +2", 10], lost("Ada", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    await expectXp(bram.page, ids.bram!, 13, 48, [["Game, first night: attended, 0–20 band", 8], lost("Bram", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    await expectXp(cora.page, ids.cora!, 9, 44, [["Game, first night: absentee, 0–20 band", 4], lost("Cora", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
  });

  await test.step("3. A downtime cycle with 5 XP for completing it: Ada submits on time, Bram late, Cora not at all; closing it raises the ceiling", async () => {
    // Due in 30 seconds, accepted for a week after.
    const due = Date.now() + 30_000;
    const cycle = await send(l, "POST", `/api/troupes/${troupeId}/cycles`, {
      name: "Winter nights",
      closes_at: new Date(due).toISOString(),
      grace_ends_at: new Date(due + 7 * 86400e3).toISOString(),
      completion_xp: 5,
    });
    await send(l, "POST", `/api/cycles/${cycle.id}/open`);
    await send(ada.page, "POST", `/api/characters/${ids.ada}/downtime/submit`);
    await ada.page.goto(`/characters/${ids.ada}/downtime`);
    await expect(ada.page.getByText("You earned 5 XP for completing it.")).toBeVisible();
    await expect(ada.page.getByText("Submitted", { exact: true })).toBeVisible();
    await cora.page.goto(`/characters/${ids.cora}/downtime`);
    await expect(cora.page.getByText("Submitting it earns 5 XP.")).toBeVisible();

    // Bram submits once it is due: late, but accepted, and he still earns its XP.
    await bram.page.waitForTimeout(Math.max(0, due + 1000 - Date.now()));
    await bram.page.goto(`/characters/${ids.bram}/downtime`);
    await bram.page.getByRole("button", { name: "Submit downtime" }).click();
    await expect(bram.page.getByText("Submitted (late)", { exact: true })).toBeVisible();
    await expect(bram.page.getByText("You earned 5 XP for completing it.")).toBeVisible();

    // Staff see who submitted, and close it, adding its 5 to the ceiling.
    await l.goto(`/troupes/${troupeId}/downtimes/${cycle.id}/participants`);
    const standing = (name: string) => l.getByRole("row").filter({ hasText: name });
    await expect(standing("Ada")).toContainText("Submitted");
    await expect(standing("Ada")).not.toContainText("(late)");
    await expect(standing("Bram")).toContainText("Submitted (late)");
    await expect(standing("Cora")).not.toContainText("Submitted");
    await l.getByRole("button", { name: "More for Bram" }).click();
    await expect(l.getByText("earned 5 XP for completing", { exact: false })).toBeVisible();
    await l.goto(`/troupes/${troupeId}/downtimes/${cycle.id}`);
    await expect(l.getByRole("checkbox", { name: "Also add 5 XP to the troupe's ceiling" })).toBeChecked();
    await l.getByRole("button", { name: "Close submissions" }).click();
    await l.getByRole("button", { name: "Yes, close submissions" }).click();
    await expect(l.getByRole("button", { name: "Mark complete" })).toBeVisible();

    await expectRange(l, troupeId, "48 XP (40 starting + 8 from 1 game)", "53 XP (40 starting + 8 from 1 game + 5 from 1 downtime)");
    await expectXp(ada.page, ids.ada!, 20, 55, [["Completed downtime: Winter nights", 5], ["Game, first night: attended, 0–20 band, Helped +2", 10], lost("Ada", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    await expectXp(bram.page, ids.bram!, 18, 53, [["Completed downtime: Winter nights", 5], ["Game, first night: attended, 0–20 band", 8], lost("Bram", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    await expectXp(cora.page, ids.cora!, 9, 44, [["Game, first night: absentee, 0–20 band", 4], lost("Cora", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
  });

  const second = await game(1);
  await test.step("4. A second game the same month: the monthly cap of 20, which the downtime's XP counts towards, holds back part of Ada's and Bram's 8", async () => {
    await night(second);
    await checkIn("Ada", "xpj-ada");
    await checkIn("Bram", "xpj-bram");
    await checkIn("Cora", "xpj-cora");
    await expect(lineOf("Ada")).toContainText("Attended, 0–20 band (15 earned in play): 8 XP");
    await expect(lineOf("Bram")).toContainText("Attended, 0–20 band (13 earned in play): 8 XP");
    await expect(lineOf("Cora")).toContainText("Attended, 0–20 band (4 earned in play): 8 XP");
    await expect(l.getByLabel("Ada gets 5 XP")).toContainText("(3 held back by the cap)");
    await expect(l.getByLabel("Bram gets 7 XP")).toContainText("(1 held back by the cap)");
    await expect(l.getByLabel("Cora gets 8 XP")).not.toContainText("held back");
    // Helped is once a month, and Ada has had it.
    await expect(lineOf("Ada").getByLabel("Helped +2")).toBeDisabled();
    await expect(lineOf("Ada")).toContainText("(had it this month)");
    await l.getByLabel("Note everyone gets").fill("Game, second night");
    await l.getByRole("button", { name: "Award…" }).click();
    await l.getByRole("button", { name: "Yes, award 20 XP to 3 characters" }).click();
    await expect(l.getByText("Awarded 20 XP in all to 3 characters. The monthly cap held some back from Ada and Bram.")).toBeVisible();
    await expect(gotOf("Ada")).toContainText("attended, 0–20 band, 3 held back by the cap");

    // The floor's month had the first game's 8, so the cap leaves this one's 8 for it.
    await expectRange(l, troupeId, "56 XP (40 starting + 16 from 2 games)", "61 XP (40 starting + 16 from 2 games + 5 from 1 downtime)");
    await expectXp(ada.page, ids.ada!, 25, 60, [["Game, second night: attended, 0–20 band, 3 held back by the monthly cap of 20", 5], ["Completed downtime: Winter nights", 5], ["Game, first night: attended, 0–20 band, Helped +2", 10], lost("Ada", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    await expectXp(bram.page, ids.bram!, 25, 60, [["Game, second night: attended, 0–20 band, 1 held back by the monthly cap of 20", 7], ["Completed downtime: Winter nights", 5], ["Game, first night: attended, 0–20 band", 8], lost("Bram", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    await expectXp(cora.page, ids.cora!, 17, 52, [["Game, second night: attended, 0–20 band", 8], ["Game, first night: absentee, 0–20 band", 4], lost("Cora", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
  });

  await test.step("5. Award XP for the whole troupe: 10 each, Ada raised to 13; the 10 raise the ceiling to 71 first, which holds Ada to 11", async () => {
    await l.goto(`/troupes/${troupeId}/award-xp`);
    await l.getByLabel("Everyone gets", { exact: true }).fill("10");
    for (let n = 0; n < 3; n++) await l.getByRole("button", { name: "More XP for Ada" }).click();
    await expect(l.getByRole("checkbox", { name: /Also add to floor and ceiling/ })).toBeChecked();
    await expect(l.getByText("No character's award takes it past the troupe's XP ceiling of 71 (61 now, and the 10 this award adds).")).toBeVisible();
    await expect(l.getByText("11 of 13: at the ceiling")).toBeVisible();
    await expect(l.getByText(/at the ceiling$/)).toHaveCount(1);
    await expect(l.getByText("31 XP to 3 of 3 characters · 2 held back by the ceiling")).toBeVisible();
    await l.getByLabel("Note everyone gets").fill("Prelude weekend");
    await l.getByRole("button", { name: "Award…" }).click();
    await expect(l.getByText("The ceiling holds back 2 XP, and those entries say so.", { exact: false })).toBeVisible();
    await l.getByRole("button", { name: "Yes, award 31 XP" }).click();
    await expect(l.getByText("Awarded 31 XP to 3 characters for “Prelude weekend”. The XP ceiling of 71 held back 2 XP: Ada 2. The floor and ceiling went up by 10.")).toBeVisible();

    await expectRange(l, troupeId, "66 XP (40 starting + 26 from 3 games)", "71 XP (40 starting + 26 from 3 games + 5 from 1 downtime)");
    await expectXp(ada.page, ids.ada!, 36, 71, [["Prelude weekend: 2 held back by the XP ceiling of 71", 11], ["Game, second night: attended, 0–20 band, 3 held back by the monthly cap of 20", 5], ["Completed downtime: Winter nights", 5], ["Game, first night: attended, 0–20 band, Helped +2", 10], lost("Ada", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    await expectXp(bram.page, ids.bram!, 35, 70, [["Prelude weekend", 10], ["Game, second night: attended, 0–20 band, 1 held back by the monthly cap of 20", 7], ["Completed downtime: Winter nights", 5], ["Game, first night: attended, 0–20 band", 8], lost("Bram", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    await expectXp(cora.page, ids.cora!, 27, 62, [["Prelude weekend", 10], ["Game, second night: attended, 0–20 band", 8], ["Game, first night: absentee, 0–20 band", 4], lost("Cora", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    // Staff see the same history as Ada's player.
    await expectXp(l, ids.ada!, 36, 71, [["Prelude weekend: 2 held back by the XP ceiling of 71", 11], ["Game, second night: attended, 0–20 band, 3 held back by the monthly cap of 20", 5], ["Completed downtime: Winter nights", 5], ["Game, first night: attended, 0–20 band, Helped +2", 10], lost("Ada", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
  });

  await test.step("6. With the New Character Incentive, Nell starts with the starting 40 and a quarter of the 31 a character could have earned: 47", async () => {
    await setupSection(l, troupeId, "joining");
    const incentive = l.getByRole("switch", { name: "Use the New Character Incentive" });
    await expect(l.getByText("New characters start with 47 XP: the starting 40 XP and the New Character Incentive.")).toBeVisible();
    await incentive.click();
    await expect(incentive).toBeChecked();
    ids.nell = await madeOnThePage(nell.page, "Nell", troupe, `It starts with 47 XP, ${troupe}'s New Character Incentive.`);
    await expectXp(nell.page, ids.nell, 47, 47, [[`Starting experience: ${troupe}'s New Character Incentive`, 47]]);

    // Asking to join, she is below the floor of 66, and isn't topped up to it: the troupe
    // starts new characters at the Incentive, not the floor (#1254).
    const p = nell.page;
    await characterTab(p, "Troupes");
    await p.getByLabel("Troupe", { exact: true }).selectOption({ label: troupe });
    await expect(p.getByText("This troupe's XP floor is 66 and its ceiling 71. This character has been given 47 XP.")).toBeVisible();
    await expect(p.getByText("It was built for this troupe at its New Character Incentive, so it isn't topped up to the floor.")).toBeVisible();
    await expect(p.getByRole("checkbox", { name: /Top up to the floor/ })).toHaveCount(0);
    await p.getByRole("button", { name: "Ask to join as home troupe" }).click();
    await expect(p.getByText(/Waiting for .* storytellers/)).toBeVisible();
    await troupeTab(l, "Approvals");
    await expect(l.getByText("Given 47 XP. This troupe's floor is 66 and its ceiling 71.")).toBeVisible();
    await expect(l.getByText("Below the floor by 19 XP. It was built for this troupe at its New Character Incentive, so it isn't topped up.")).toBeVisible();
    await expect(l.getByLabel(/Below the floor by/)).toHaveCount(0);
    await expect(l.getByText("After joining it will have been given 47 XP.", { exact: false })).toBeVisible();
    await l.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(l.getByText("Nothing pending.")).toBeVisible();
    await expectXp(p, ids.nell, 5, 47, [lost("Nell", 42), [`Starting experience: ${troupe}'s New Character Incentive`, 47]]);
    await expectRange(l, troupeId, "66 XP (40 starting + 26 from 3 games)", "71 XP (40 starting + 26 from 3 games + 5 from 1 downtime)");
  });

  await test.step("7. Dora moves her home here from another troupe, 36 below the floor, and is topped up to it", async () => {
    ids.dora = await builtFor(dora.page, "Dora", elsewhereId);
    await join(dora.page, ids.dora, elsewhereId);
    const p = dora.page;
    await p.goto(`/characters/${ids.dora}`);
    await characterTab(p, "Troupes");
    await p.getByRole("button", { name: /^Move (or leave|to another troupe)…$/ }).click();
    await p.getByLabel("New home troupe").selectOption({ label: troupe });
    await expect(p.getByText("This troupe's XP floor is 66 and its ceiling 71. This character has been given 30 XP.")).toBeVisible();
    await expect(p.getByRole("checkbox", { name: "Top up to the floor: 36 XP more" })).toBeChecked();
    await p.getByRole("button", { name: "Ask to join as home troupe" }).click();
    await expect(p.getByText(/Waiting for .* storytellers/)).toBeVisible();
    await troupeTab(l, "Approvals");
    await expect(l.getByText("Given 30 XP. This troupe's floor is 66 and its ceiling 71.")).toBeVisible();
    await expect(l.getByLabel("Below the floor by 36 XP")).toHaveValue("true");
    await expect(l.getByText("After joining it will have been given 66 XP.", { exact: false })).toBeVisible();
    await l.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(l.getByText("Nothing pending.")).toBeVisible();
    // Her creation XP was banked when her first troupe accepted her; the top-up is all hers to spend.
    await expectXp(p, ids.dora, 41, 66, [[`Top-up to ${troupe}'s XP floor of 66`, 36], lost("Dora", 25, elsewhere), [`Starting experience: ${elsewhere}'s XP floor`, 30]]);
  });

  await test.step("8. Catch-up XP: 3 more with each award for a character more than 5 below the ceiling", async () => {
    await setupSection(l, troupeId, "advancement");
    const card = l.getByRole("region", { name: "Catch-up XP" });
    await card.getByRole("checkbox", { name: /Give catch-up XP/ }).check();
    await card.getByLabel("Gap below the ceiling").fill("5");
    await card.getByLabel("XP more with each award").fill("3");
    await expect(card.getByText("3 XP more with each award, for a character more than 5 XP below the XP ceiling, until it is within 5.")).toBeVisible();
    await card.getByRole("button", { name: "Save", exact: true }).click();
    await expect(card.getByText("On", { exact: true })).toBeVisible();
    // Nell's sheet says she is catching up; Ada's doesn't.
    await nell.page.goto(`/characters/${ids.nell}`);
    await expect(nell.page.getByText("Catching up: 24 XP below the home troupe's XP ceiling of 71.", { exact: false })).toBeVisible();
    await ada.page.goto(`/characters/${ids.ada}`);
    await expect(ada.page.getByRole("heading", { name: "Experience" })).toBeVisible();
    await expect(ada.page.getByText(/^Catching up:/)).toHaveCount(0);
  });

  await test.step("8a. Award XP, 4 each and to the floor and ceiling (75): Nell and Cora get 3 more; Dora, at 70 after it, is within 5; Ada is at the ceiling", async () => {
    await l.goto(`/troupes/${troupeId}/award-xp`);
    await l.getByLabel("Everyone gets", { exact: true }).fill("4");
    await expect(l.getByText("No character's award takes it past the troupe's XP ceiling of 75 (71 now, and the 4 this award adds).")).toBeVisible();
    await expect(l.getByText("Catch-up XP: a character more than 5 XP below the ceiling gets 3 XP more with its award, as an entry of its own, until it is within 5.")).toBeVisible();
    const row = (name: string) => l.locator("main").getByRole("listitem").filter({ has: l.getByRole("link", { name, exact: true }) });
    await expect(row("Nell")).toContainText("+3 catch-up");
    await expect(row("Cora")).toContainText("+3 catch-up");
    for (const name of ["Ada", "Bram", "Dora"]) await expect(row(name)).not.toContainText("catch-up");
    await expect(l.getByText("20 XP to 5 of 5 characters · 6 catch-up XP to 2")).toBeVisible();
    await l.getByLabel("Note everyone gets").fill("Midwinter feast");
    await l.getByRole("button", { name: "Award…" }).click();
    await expect(l.getByText("Catch-up XP: Cora 3, Nell 3. Each is an entry of its own.", { exact: false })).toBeVisible();
    await l.getByRole("button", { name: "Yes, award 20 XP" }).click();
    await expect(l.getByText("Awarded 20 XP to 5 characters for “Midwinter feast”. Catch-up XP: Cora 3, Nell 3. The floor and ceiling went up by 4.")).toBeVisible();

    await expectRange(l, troupeId, "70 XP (40 starting + 30 from 4 games)", "75 XP (40 starting + 30 from 4 games + 5 from 1 downtime)");
    await expectXp(nell.page, ids.nell!, 12, 54, [["Catch-up XP: Midwinter feast", 3], ["Midwinter feast", 4], lost("Nell", 42), [`Starting experience: ${troupe}'s New Character Incentive`, 47]]);
    await expectXp(cora.page, ids.cora!, 34, 69, [["Catch-up XP: Midwinter feast", 3], ["Midwinter feast", 4], ["Prelude weekend", 10], ["Game, second night: attended, 0–20 band", 8], ["Game, first night: absentee, 0–20 band", 4], lost("Cora", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    await expectXp(ada.page, ids.ada!, 40, 75, [["Midwinter feast", 4], ["Prelude weekend: 2 held back by the XP ceiling of 71", 11], ["Game, second night: attended, 0–20 band, 3 held back by the monthly cap of 20", 5], ["Completed downtime: Winter nights", 5], ["Game, first night: attended, 0–20 band, Helped +2", 10], lost("Ada", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    await expectXp(bram.page, ids.bram!, 39, 74, [["Midwinter feast", 4], ["Prelude weekend", 10], ["Game, second night: attended, 0–20 band, 1 held back by the monthly cap of 20", 7], ["Completed downtime: Winter nights", 5], ["Game, first night: attended, 0–20 band", 8], lost("Bram", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    await expectXp(dora.page, ids.dora!, 45, 70, [["Midwinter feast", 4], [`Top-up to ${troupe}'s XP floor of 66`, 36], lost("Dora", 25, elsewhere), [`Starting experience: ${elsewhere}'s XP floor`, 30]]);
  });

  const third = await game(0.5);
  await test.step("8b. A third game this month: Nell gets her band's 8 and 3 more; Ada is at the monthly cap, so gets nothing and no catch-up", async () => {
    await night(third);
    await checkIn("Ada", "xpj-ada");
    await checkIn("Nell", "xpj-nell");
    // Neither starting XP nor catch-up XP is earned in play: Nell has earned only the feast's 4.
    await expect(lineOf("Nell")).toContainText("Attended, 0–20 band (4 earned in play): 8 XP");
    await expect(lineOf("Ada")).toContainText("Attended, 21+ band (35 earned in play): 5 XP");
    await expect(l.getByLabel("Nell gets 8 XP")).toContainText("(+3 catch-up)");
    await expect(l.getByLabel("Ada gets 0 XP")).toContainText("(5 held back by the cap)");
    await expect(l.getByLabel("Ada gets 0 XP")).not.toContainText("catch-up");
    await expect(l.getByText("Catch-up XP: Nell 3. A character more than 5 XP below the ceiling gets 3 XP more, as an entry of its own, until it is within 5.")).toBeVisible();
    await l.getByLabel("Note everyone gets").fill("Game, third night");
    await l.getByRole("button", { name: "Award…" }).click();
    await l.getByRole("button", { name: "Yes, award 8 XP to 1 character" }).click();
    await expect(l.getByText("Awarded 8 XP in all to 1 character. The monthly cap held some back from Ada. Catch-up XP: Nell 3.")).toBeVisible();
    await expect(gotOf("Nell")).toContainText("attended, 0–20 band, +3 catch-up");
    await expect(gotOf("Ada")).toContainText("attended, 21+ band, 5 held back by the cap");

    // The floor's month is full (30 of game XP), so the game adds nothing to it or the ceiling.
    await expectRange(l, troupeId, "70 XP (40 starting + 30 from 4 games)", "75 XP (40 starting + 30 from 4 games + 5 from 1 downtime)");
    await expectXp(nell.page, ids.nell!, 23, 65, [["Catch-up XP: Game, third night", 3], ["Game, third night: attended, 0–20 band", 8], ["Catch-up XP: Midwinter feast", 3], ["Midwinter feast", 4], lost("Nell", 42), [`Starting experience: ${troupe}'s New Character Incentive`, 47]]);
    await expectXp(ada.page, ids.ada!, 40, 75, [["Midwinter feast", 4], ["Prelude weekend: 2 held back by the XP ceiling of 71", 11], ["Game, second night: attended, 0–20 band, 3 held back by the monthly cap of 20", 5], ["Completed downtime: Winter nights", 5], ["Game, first night: attended, 0–20 band, Helped +2", 10], lost("Ada", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
  });

  await test.step("8c. A second cycle: submitting counts its 5 in the ceiling (80), so Nell, at 70 after it, gets 3 more; Ada, at 80, none", async () => {
    const cycle = await send(l, "POST", `/api/troupes/${troupeId}/cycles`, {
      name: "Long nights",
      closes_at: new Date(Date.now() + 7 * 86400e3).toISOString(),
      grace_ends_at: new Date(Date.now() + 9 * 86400e3).toISOString(),
      completion_xp: 5,
    });
    await send(l, "POST", `/api/cycles/${cycle.id}/open`);
    await nell.page.goto(`/characters/${ids.nell}/downtime`);
    await nell.page.getByRole("button", { name: "Submit downtime" }).click();
    await expect(nell.page.getByText("You earned 5 XP for completing it.")).toBeVisible();
    await send(ada.page, "POST", `/api/characters/${ids.ada}/downtime/submit`);
    await l.goto(`/troupes/${troupeId}/downtimes/${cycle.id}`);
    await l.getByRole("button", { name: "Close submissions" }).click();
    await l.getByRole("button", { name: "Yes, close submissions" }).click();
    await expect(l.getByRole("button", { name: "Mark complete" })).toBeVisible();

    await expectRange(l, troupeId, "70 XP (40 starting + 30 from 4 games)", "80 XP (40 starting + 30 from 4 games + 10 from 2 downtimes)");
    await expectXp(nell.page, ids.nell!, 31, 73, [["Catch-up XP: Completed downtime: Long nights", 3], ["Completed downtime: Long nights", 5], ["Catch-up XP: Game, third night", 3], ["Game, third night: attended, 0–20 band", 8], ["Catch-up XP: Midwinter feast", 3], ["Midwinter feast", 4], lost("Nell", 42), [`Starting experience: ${troupe}'s New Character Incentive`, 47]]);
    // With the cycle's 5 in the ceiling, Nell is 7 below it: catching up again.
    await nell.page.goto(`/characters/${ids.nell}`);
    await expect(nell.page.getByText("Catching up: 7 XP below the home troupe's XP ceiling of 80.", { exact: false })).toBeVisible();
    await expectXp(ada.page, ids.ada!, 45, 80, [["Completed downtime: Long nights", 5], ["Midwinter feast", 4], ["Prelude weekend: 2 held back by the XP ceiling of 71", 11], ["Game, second night: attended, 0–20 band, 3 held back by the monthly cap of 20", 5], ["Completed downtime: Winter nights", 5], ["Game, first night: attended, 0–20 band, Helped +2", 10], lost("Ada", 35), [`Starting experience: ${troupe}'s XP floor`, 40]]);
    // Staff see Nell's catch-up entries as her player does.
    await expectXp(l, ids.nell!, 31, 73, [["Catch-up XP: Completed downtime: Long nights", 3], ["Completed downtime: Long nights", 5], ["Catch-up XP: Game, third night", 3], ["Game, third night: attended, 0–20 band", 8], ["Catch-up XP: Midwinter feast", 3], ["Midwinter feast", 4], lost("Nell", 42), [`Starting experience: ${troupe}'s New Character Incentive`, 47]]);
    // Players see the floor and ceiling on the troupe's page too.
    await expectRange(dora.page, troupeId, "70 XP (40 starting + 30 from 4 games)", "80 XP (40 starting + 30 from 4 games + 10 from 2 downtimes)");
  });

  const fourth = await game(0.25);
  await test.step("8d. A fourth game this month: Dora's XP set by hand to 12 is held to 10 by the XP ceiling of 80 (#1258)", async () => {
    await night(fourth);
    await checkIn("Dora", "xpj-dora");
    await expect(lineOf("Dora")).toContainText("Attended, 0–20 band (4 earned in play): 8 XP");
    // The floor's month is full, so the game adds nothing to the ceiling.
    await expect(l.getByText("No character's award takes it past the troupe's XP ceiling of 80.")).toBeVisible();
    await expect(l.getByLabel("Dora gets 8 XP")).not.toContainText("at the ceiling");
    await l.getByRole("button", { name: "Set Dora's XP by hand" }).click();
    await l.getByLabel("XP for Dora, set by hand").fill("12");
    await l.getByLabel("Why Dora's XP is set by hand").fill("Ran the masquerade");
    await expect(l.getByText("The monthly cap doesn't hold back a figure set by hand, but the XP ceiling of 80 still does.")).toBeVisible();
    await expect(l.getByLabel("Dora gets 10 XP")).toContainText("(10 of 12: at the ceiling)");
    await expect(l.getByLabel("Dora gets 10 XP")).toContainText("(set by hand)");
    // At the ceiling after it, she gets no catch-up.
    await expect(l.getByText("Nobody here is more than 5 XP below the ceiling after the game, so nobody gets catch-up XP.")).toBeVisible();
    await l.getByLabel("Note everyone gets").fill("Game, fourth night");
    await l.getByRole("button", { name: "Award…" }).click();
    await expect(l.getByText("The ceiling holds back 2 XP, and those entries say so.", { exact: false })).toBeVisible();
    await l.getByRole("button", { name: "Yes, award 10 XP to 1 character" }).click();
    await expect(l.getByText("Awarded 10 XP in all to 1 character. The XP ceiling of 80 held back 2 XP: Dora 2.")).toBeVisible();
    await expect(gotOf("Dora")).toContainText("attended, 0–20 band, 2 held back by the ceiling, set by hand: Ran the masquerade");

    await expectRange(l, troupeId, "70 XP (40 starting + 30 from 4 games)", "80 XP (40 starting + 30 from 4 games + 10 from 2 downtimes)");
    await expectXp(dora.page, ids.dora!, 55, 80, [["Game, fourth night: attended, 0–20 band; set by hand to 12: Ran the masquerade; 2 held back by the XP ceiling of 80", 10], ["Midwinter feast", 4], [`Top-up to ${troupe}'s XP floor of 66`, 36], lost("Dora", 25, elsewhere), [`Starting experience: ${elsewhere}'s XP floor`, 30]]);
  });

  await test.step("9. Staff see every character's XP side by side, filtering the roster by total XP", async () => {
    await l.goto(`/troupes/${troupeId}/roster`);
    await l.getByRole("button", { name: "Filter" }).click();
    await l.getByRole("button", { name: "+ Condition", exact: true }).click();
    await l.getByRole("group", { name: "Condition" }).nth(1).getByLabel("What").selectOption({ label: "Experience" });
    await expect(l.getByText("5 of 5 player characters")).toBeVisible();
    const list = l.getByRole("table", { name: "Characters" });
    await expect(list.getByRole("columnheader", { name: "Total XP" })).toBeVisible();
    const totalOf = (name: string) => list.locator("tbody tr").filter({ hasText: name }).getByText(/^(Total XP )?\d+$/).filter({ visible: true });
    for (const [name, total] of [["Ada", 80], ["Bram", 74], ["Cora", 69], ["Dora", 80], ["Nell", 73]] as const) await expect(totalOf(name)).toHaveText(new RegExp(`${total}$`));
  });
});

// With the New Character Incentive on, a new character built for the troupe starts below
// the floor (the Incentive is the starting XP and a quarter of what could have been
// earned). Topping it up to the floor on joining would undo the troupe's choice (#1254).
test("with the New Character Incentive on, a character built for the troupe isn't offered a top-up to the floor on joining", async ({ browser }) => {
  const custodian = await person(browser, "xpj-nci-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "xpj-nci-lead");
  const player = await person(browser, "xpj-nci-player");
  const troupe = `Incentive Hall ${run}`;
  await custodian.page.reload();
  const { id: troupeId } = await send(custodian.page, "POST", "/api/troupes", { name: troupe, lead_handle: lead.handle });
  await send(custodian.page, "PUT", `/api/troupes/${troupeId}/backstory-settings`, { mode: "free", required: false });
  await send(lead.page, "PUT", `/api/troupes/${troupeId}/xp-range`, { floor: 100, ceiling: 130, reason: "Chronicle began in 2019" });
  await send(lead.page, "PATCH", `/api/troupes/${troupeId}`, { new_character_incentive: true });
  // 30 starting and a quarter of 100: 55, below the floor of 100.
  const id = await builtFor(player.page, "Ottoline", troupeId);
  const p = player.page;
  await p.goto(`/characters/${id}`);
  await characterTab(p, "Troupes");
  await p.getByLabel("Troupe", { exact: true }).selectOption({ label: troupe });
  await expect(p.getByText("This troupe's XP floor is 100 and its ceiling 130. This character has been given 55 XP.")).toBeVisible();
  await expect(p.getByRole("checkbox", { name: /Top up to the floor/ })).toHaveCount(0);
  await expect(p.getByText("It was built for this troupe at its New Character Incentive, so it isn't topped up to the floor.")).toBeVisible();
});

// Choosing another troupe in the wizard's "Which troupe will you play in?" while the
// character is being built gives it that troupe's starting XP, or the rule set's with
// none, as an entry of its own (#1255).
test("choosing the troupe in the wizard gives the character that troupe's starting XP", async ({ browser }) => {
  const custodian = await person(browser, "xpj-switch-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "xpj-switch-lead");
  const player = await person(browser, "xpj-switch-plr");
  const troupe = `Switching Yard ${run}`;
  await custodian.page.reload();
  const { id: troupeId } = await send(custodian.page, "POST", "/api/troupes", { name: troupe, lead_handle: lead.handle });
  await send(lead.page, "PUT", `/api/troupes/${troupeId}/xp-range`, { floor: 100, ceiling: 130, reason: "Chronicle began in 2019" });
  const p = player.page;
  const { id } = await send(p, "POST", "/api/characters", { splat: "vampire", name: "Perpetua" });
  await p.goto(`/characters/${id}/create`);
  const [changed] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith(`/api/characters/${id}/building-troupe`) && r.request().method() === "PUT"),
    p.getByLabel("Which troupe will you play in?").selectOption({ label: troupe }),
  ]);
  expect(changed.status()).toBe(200);
  const starting = async () => {
    const history: { reason: string; amount: number }[] = await send(p, "GET", `/api/characters/${id}/xp`);
    return history.filter((e) => e.reason.startsWith("Starting experience")).reduce((sum, e) => sum + e.amount, 0);
  };
  expect(await starting()).toBe(100);
  await expect(p.getByText(`Perpetua's starting XP is now 100, ${troupe}'s XP floor, not 30.`)).toBeVisible();

  // And back to no troupe: the rule set's 30.
  await p.getByLabel("Which troupe will you play in?").selectOption({ label: "No troupe yet (book rules)" });
  await expect(p.getByText("Perpetua's starting XP is now 30, the rule set's, not 100.")).toBeVisible();
  expect(await starting()).toBe(30);
});

// The notice's XP left counts a merit bought after the change, on the same step, and the
// notice is gone once the step is left (#1298).
test("the wizard's starting-XP notice counts a merit bought after it, and goes once Concept is left", async ({ browser }) => {
  const custodian = await person(browser, "xpj-left-cust");
  makeCustodian(custodian.email);
  const lead = await person(browser, "xpj-left-lead");
  const player = await person(browser, "xpj-left-plr");
  const troupe = `Shunting Yard ${run}`;
  await custodian.page.reload();
  const { id: troupeId } = await send(custodian.page, "POST", "/api/troupes", { name: troupe, lead_handle: lead.handle });
  await send(lead.page, "PUT", `/api/troupes/${troupeId}/xp-range`, { floor: 100, ceiling: 130, reason: "Chronicle began in 2019" });
  const p = player.page;
  const id = await creatingVampire(p, "Vespertine", "Caitiff", ["Auspex", "Celerity", "Potence"]);
  await p.goto(`/characters/${id}/create/concept`);
  await p.getByLabel("Which troupe will you play in?").selectOption({ label: troupe });
  const notice = p.getByText(/^Vespertine's starting XP is now 100/);
  await expect(notice).toHaveText(`Vespertine's starting XP is now 100, ${troupe}'s XP floor, not 30.`);

  // A merit taken on the same step, after the change: the notice says what is left now.
  await p.getByText("Optional: in-clan disciplines from merits").click();
  const fromMerits = p.getByRole("region", { name: "From merits" });
  const vestiges = fromMerits.getByRole("switch", { name: /^Vestiges of Greatness/ });
  await vestiges.click();
  await expect(vestiges).toBeChecked();
  await expect(fromMerits.getByText("3 of 7 points")).toBeVisible();
  const { xp } = await send(p, "GET", `/api/characters/${id}/creation`);
  expect(xp.left).toBeLessThan(100);
  await expect(notice).toHaveText(`Vespertine's starting XP is now 100, ${troupe}'s XP floor, not 30. After its merits and flaws, ${xp.left} XP is left.`);

  // Gone on leaving the step, and not back on returning to it.
  await goToStep(p, /Attributes/);
  await expect(p.getByRole("heading", { name: "Attributes & focuses", exact: true })).toBeVisible();
  await goToStep(p, /Concept/);
  await expect(p.getByLabel("Which troupe will you play in?")).toBeVisible();
  await expect(notice).toHaveCount(0);
});
