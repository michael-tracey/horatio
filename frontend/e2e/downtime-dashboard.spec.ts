import { expect, test, type Page } from "@playwright/test";
import { backstoryOptional, closeContextsAfterEach, makeCustodian, person, run, shots } from "./support";

/** The Downtime dashboard (#1431): how the current cycle is going, as Downtimes opens for staff. */

closeContextsAfterEach();

const headers = { "X-Horatio": "1" };

async function send(page: Page, method: "GET" | "POST" | "PUT", url: string, data?: object) {
  const response = await page.request.fetch(url, { method, headers, data: method === "GET" ? undefined : (data ?? {}) });
  expect(response.status(), await response.text()).toBeLessThan(300);
  return response.json();
}

/** A finished character whose home troupe this is. */
async function member(page: Page, lead: Page, troupeId: string, name: string): Promise<string> {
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
  const asked = await send(page, "POST", `/api/characters/${id}/home-troupe`, { troupe_id: troupeId });
  await send(lead, "POST", `/api/approvals/${asked.id}/approve`);
  return id;
}

/** Nothing on the page reaches past the screen's edge, as on a phone. */
async function expectNoSideways(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test("staff land on the Downtime dashboard: an empty troupe, a draft, an open cycle and a closed one (#1431)", async ({ browser }) => {
  test.setTimeout(120_000);
  const custodian = await person(browser, "dtdash-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dtdash-lead");
  const narrator = await person(browser, "dtdash-narrator");
  const ivy = await person(browser, "dtdash-ivy");
  const wren = await person(browser, "dtdash-wren");
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Dashboard Court ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  await send(lead.page, "PUT", `/api/troupes/${troupe.id}/staff`, { handle: narrator.handle, role: "narrator" });
  const l = lead.page;
  const downtimes = `/troupes/${troupe.id}/downtimes`;

  // A troupe with no cycles: the dashboard says what it will show, and the list of cycles is below it.
  await l.goto(downtimes);
  await expect(l.getByRole("heading", { level: 2, name: "Downtime dashboard" })).toBeVisible();
  await expect(l.getByText("Nothing to follow yet.")).toBeVisible();
  await expect(l.getByRole("heading", { name: "Downtime cycles" })).toBeVisible();
  await expect(l.getByRole("heading", { name: "New cycle" })).toBeVisible();

  // Only a draft: it says so, and goes to it.
  const ivyAgnes = await member(ivy.page, l, troupe.id, "Agnes Dash");
  await member(wren.page, l, troupe.id, "Bram Dash");
  const now = Date.now();
  const cycle = await send(l, "POST", `/api/troupes/${troupe.id}/cycles`, {
    name: "Dash month",
    closes_at: new Date(now + 7.5 * 86400e3).toISOString(),
    grace_ends_at: new Date(now + 9.5 * 86400e3).toISOString(),
  });
  await l.reload();
  await expect(l.getByText("Dash month is a draft.")).toBeVisible();
  await expect(l.getByRole("link", { name: "Go to the draft" })).toHaveAttribute("href", `${downtimes}/${cycle.id}`);

  // Open, with an empty cycle so far: every count is out of its own total.
  await send(l, "POST", `/api/cycles/${cycle.id}/open`);
  await l.reload();
  await expect(l.getByRole("heading", { level: 2, name: "Dash month" })).toBeVisible();
  await expect(l.getByRole("progressbar", { name: "Submitted", exact: true })).toHaveAttribute("aria-valuetext", "0 of 2 (0%)");
  await expect(l.getByRole("progressbar", { name: "Written", exact: true })).toHaveAttribute("aria-valuetext", "0 of 0");
  await expect(l.getByRole("figure", { name: "Responses by kind" }).getByText("No responses yet: they come as players submit their downtimes.")).toBeVisible();

  // Ivy submits two actions and a custom question; Bram doesn't.
  const form = await send(ivy.page, "GET", `/api/characters/${ivyAgnes}/downtime`);
  const general = form.questions.find((q: { action_kind?: string; kind: string }) => q.kind === "action" && q.action_kind === "general").id;
  await send(ivy.page, "PUT", `/api/characters/${ivyAgnes}/downtime/answers`, {
    answers: [
      { question_id: general, slot: 1, body: "Feed at the docks" },
      { question_id: general, slot: 2, body: "Patrol the park" },
    ],
  });
  await send(ivy.page, "POST", `/api/characters/${ivyAgnes}/downtime/submit`);
  const responses = await send(l, "GET", `/api/cycles/${cycle.id}/responses`);
  const feed = responses.find((r: { answer: string }) => r.answer === "Feed at the docks");
  await send(l, "PUT", `/api/responses/${feed.id}/assignment`, { user_id: (await send(narrator.page, "GET", "/api/auth/me")).id });

  await l.reload();
  await expect(l.getByRole("progressbar", { name: "Submitted", exact: true })).toHaveAttribute("aria-valuetext", "1 of 2 (50%)");
  await expect(l.getByRole("progressbar", { name: "Written", exact: true })).toHaveAttribute("aria-valuetext", "0 of 2 (0%)");
  await expect(l.getByRole("progressbar", { name: "Assigned, not written", exact: true })).toHaveAttribute("aria-valuetext", "1 of 2 (50%)");
  await expect(l.getByRole("progressbar", { name: "Unassigned", exact: true })).toHaveAttribute("aria-valuetext", "1 of 2 (50%)");
  const waiting = l.getByRole("region", { name: "Still waiting" });
  await expect(waiting.getByRole("listitem")).toHaveText([
    "1 of 2 (50%) participants haven't submitted.See who",
    "1 response has no one to write it.Assign",
    "dtdash-narrator: 1 response to write, of 1.Open",
  ]);
  await expectNoSideways(l);
  await l.screenshot(shots("downtime-dashboard"));

  // Each breakdown links to its work: who has them, then the kind.
  const byWho = l.getByRole("figure", { name: "Responses by who has them" });
  await byWho.getByRole("link", { name: "Unassigned" }).click();
  await expect(l).toHaveURL(new RegExp(`/downtimes/${cycle.id}/responses\\?assignee=none$`));
  await expect(l.getByLabel("Who has it")).toHaveValue("none");
  await expect(l.getByText("Patrol the park")).toBeVisible();
  await expect(l.getByText("Feed at the docks")).toHaveCount(0);
  await l.goBack();
  await l.getByRole("figure", { name: "Responses by kind" }).getByRole("link", { name: "Downtime action" }).click();
  await expect(l).toHaveURL(new RegExp(`/downtimes/${cycle.id}/responses\\?kind=general$`));
  await expect(l.getByText("Feed at the docks")).toBeVisible();
  await l.goBack();
  await waiting.getByRole("link", { name: "See who" }).click();
  await expect(l).toHaveURL(new RegExp(`/downtimes/${cycle.id}/participants\\?show=not-submitted$`));

  // Closed and still being written: no more chasing submissions, the writing still waits.
  await send(l, "POST", `/api/cycles/${cycle.id}/close`, { add_to_ceiling: false });
  await l.goto(downtimes);
  await expect(l.getByText("Closed to submissions: responses are being written and delivered.")).toBeVisible();
  await expect(waiting.getByRole("listitem")).toHaveText(["1 response has no one to write it.Assign", "dtdash-narrator: 1 response to write, of 1.Open"]);
  // The list of cycles is still below.
  await expect(l.getByRole("link", { name: /^Dash month/ })).toBeVisible();

  // Players never see it, nor its numbers.
  await ivy.page.goto(downtimes);
  await expect(ivy.page.getByText(/isn't open to you, or doesn't exist\.$/)).toBeVisible();
  await expect(ivy.page.getByText("Still waiting")).toHaveCount(0);
  const refused = await ivy.page.request.get(`/api/cycles/${cycle.id}/progress`, { headers });
  expect([403, 404]).toContain(refused.status());
});

test("the dashboard's trends compare a cycle with the baseline chosen, Elite and Underworld apart (#1432)", async ({ browser }) => {
  test.setTimeout(120_000);
  const custodian = await person(browser, "dttrend-custodian");
  makeCustodian(custodian.email);
  const lead = await person(browser, "dttrend-lead");
  const ivy = await person(browser, "dttrend-ivy");
  await custodian.page.reload();
  const troupe = await send(custodian.page, "POST", "/api/troupes", { name: `Trends Court ${run}`, lead_handle: lead.handle });
  await backstoryOptional(custodian.page, troupe.id);
  const l = lead.page;
  const downtimes = `/troupes/${troupe.id}/downtimes`;

  // No cycles yet: the trends say what they will show.
  await l.goto(downtimes);
  await expect(l.getByRole("heading", { level: 2, name: "Trends across cycles" })).toBeVisible();
  await expect(l.getByText("No trends yet.")).toBeVisible();

  // Three cycles, a month apart: Spring and Summer closed, Autumn open.
  await member(ivy.page, l, troupe.id, "Agnes Trend");
  const day = 86400e3;
  const now = Date.now();
  const cycles: Record<string, { id: string }> = {};
  for (const [name, closes, close] of [
    ["Spring", now - 60 * day, true],
    ["Summer", now - 30 * day, true],
    ["Autumn", now + 7 * day, false],
  ] as const) {
    const made = await send(l, "POST", `/api/troupes/${troupe.id}/cycles`, {
      name,
      closes_at: new Date(closes).toISOString(),
      grace_ends_at: new Date(closes + 2 * day).toISOString(),
    });
    await send(l, "POST", `/api/cycles/${made.id}/open`);
    if (close) await send(l, "POST", `/api/cycles/${made.id}/close`, { add_to_ceiling: false });
    cycles[name] = made;
  }

  // Elite: 2, 1 and 4 actions; Underworld: 1, 3 and 1. Together Autumn's would be 5, which never shows.
  const log = (cycle: string, type: "elite" | "underworld", times: number, specialization: string) =>
    send(l, "POST", `/api/troupes/${troupe.id}/influence-log`, {
      type,
      happened_at: new Date(now - day).toISOString(),
      name: "The Prince",
      specialization,
      action_key: type === "elite" ? "bureaucratic_errors" : "lockdown",
      times,
      cycle_id: cycles[cycle]!.id,
    });
  await log("Spring", "elite", 2, "Finance");
  await log("Spring", "underworld", 1, "Street");
  await log("Summer", "elite", 1, "Finance");
  await log("Summer", "underworld", 3, "Street");
  await log("Autumn", "elite", 3, "Finance");
  await log("Autumn", "elite", 1, "High Society");
  await log("Autumn", "underworld", 1, "Street");

  await l.reload();
  const comparison = l.getByRole("group", { name: "Comparison" });
  const elite = l.getByRole("region", { name: "Elite influence", exact: true });
  const underworld = l.getByRole("region", { name: "Underworld influence", exact: true });
  // The previous cycle, by default.
  await expect(comparison).toContainText("Compared with Summer, the previous cycle.");
  await expect(elite.getByLabel("Elite actions in Autumn")).toHaveText("4");
  await expect(elite).toContainText("+3 (+300%) vs previous cycle");
  await expect(underworld.getByLabel("Underworld actions in Autumn")).toHaveText("1");
  await expect(underworld).toContainText("−2 (−67%) vs previous cycle");
  // Each type's breakdown is its own: Elite's specialisations aren't Underworld's.
  await expect(elite.getByRole("table", { name: "Elite by specialisation" })).toContainText("Finance");
  await expect(elite).not.toContainText("Street");
  await expect(underworld).not.toContainText("Finance");
  await expect(l.getByText(/\b5 actions\b/)).toHaveCount(0);
  await expect(elite.getByRole("link", { name: "Finance" })).toHaveAttribute("href", /\/influence-log\?type=elite&specialization=Finance&from=\d{4}-\d\d-\d\d&to=\d{4}-\d\d-\d\d$/);
  await expect(l.getByRole("link", { name: "Influence charts" })).toHaveAttribute("href", `/troupes/${troupe.id}/influence-log/charts`);

  // The average of the cycles before: only two so far, and it says so.
  await l.getByRole("radiogroup", { name: "Compare with" }).getByRole("radio", { name: "Average of last 3" }).click();
  await expect(l).toHaveURL(/baseline=average/);
  await expect(comparison).toContainText("Compared with the average of the 2 cycles before Autumn, as there aren't 3 yet: Spring and Summer.");
  await expect(elite).toContainText("+2.5 (+167%) vs average of last 2");
  await expect(underworld).toContainText("−1 (−50%) vs average of last 2");
  await expect(l.getByRole("list", { name: "Measures compared" })).toContainText("vs average of last 2");

  // The same cycle last year: there is no year of history, so the previous cycle, said plainly.
  await l.getByRole("radiogroup", { name: "Compare with" }).getByRole("radio", { name: "Same cycle last year" }).click();
  await expect(comparison).toContainText("No cycle closed about a year before Autumn, so this compares with the previous cycle, Summer, instead.");
  await expect(elite).toContainText("+3 (+300%) vs previous cycle");
  await expect(underworld).toContainText("−2 (−67%) vs previous cycle");
  await expectNoSideways(l);
  await l.screenshot(shots("downtime-trends"));

  // Another cycle compared, from its summary, which links to its pages.
  const summer = l.getByRole("region", { name: "Cycle summaries" }).getByRole("listitem", { name: "Summer" });
  await expect(summer.getByRole("link", { name: "Delivery" })).toHaveAttribute("href", `${downtimes}/${cycles.Summer!.id}/delivery`);
  await expect(summer.getByRole("link", { name: "Progress" })).toHaveAttribute("href", `${downtimes}/${cycles.Summer!.id}`);
  await summer.getByRole("button", { name: "Compare Summer" }).click();
  await expect(comparison).toContainText("Summer");
  await expect(comparison).toContainText("so this compares with the previous cycle, Spring, instead.");
  await expect(elite.getByLabel("Elite actions in Summer")).toHaveText("1");
  await expect(underworld.getByLabel("Underworld actions in Summer")).toHaveText("3");
  await expect(elite).toContainText("−1 (−50%) vs previous cycle");
  await expect(underworld).toContainText("+2 (+200%) vs previous cycle");

  // Players never get the trends.
  const refused = await ivy.page.request.get(`/api/troupes/${troupe.id}/downtime-trends`, { headers });
  expect([403, 404]).toContain(refused.status());
});
