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
  await expect(ivy.page.getByText("Still waiting")).toHaveCount(0);
  const refused = await ivy.page.request.get(`/api/cycles/${cycle.id}/progress`, { headers });
  expect([403, 404]).toContain(refused.status());
});
