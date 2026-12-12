import { expect, test } from "@playwright/test";
import { ATTRIBUTES_AND_FOCUSES, addList, builtVampire, closeContextsAfterEach, creatingVampire, makeChanges, person, shots } from "./support";

/** Merits bought more than once, each for another path (#1434): Thaumaturgic Expertise
 * (MET: VTM p. 243). And Thaumaturgically Gifted, once only, and its two more paths. */

closeContextsAfterEach();

const LURE = "Thaumaturgy: Lure of Flames";
const MIND = "Thaumaturgy: Movement of the Mind";
const CONJURING = "Thaumaturgy: Path of Conjuring";

test("a Tremere buys a second Thaumaturgic Expertise for another path, never the same one twice", async ({ browser }) => {
  const { page: p } = await person(browser, "expertise-twice");
  const id = await builtVampire(p, "Etrius", "Tremere", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Herd", 3], ["Fame", 2], ["Generation", 1]],
    disciplines: [["Thaumaturgy: Path of Blood", 2], ["Auspex", 1], ["Dominate", 1]],
  });
  const put = await p.request.fetch(`/api/characters/${id}/traits`, {
    method: "PUT",
    headers: { "X-Horatio": "1" },
    data: { category: "merits", name: "Thaumaturgic Expertise", rating: 1, detail: LURE },
  });
  expect(put.status(), await put.text()).toBe(200);
  await p.goto(`/characters/${id}`);
  const part = (title: string) => p.locator("section").filter({ has: p.getByRole("heading", { name: title, exact: true }) });
  const cart = p.getByRole("list", { name: "Changes in the cart" });
  const expertise = p.locator('li[data-trait="Thaumaturgic Expertise"]');
  await expect(expertise).toHaveCount(1);

  // Held already, it is offered again, for another path: the one it is for is taken.
  await makeChanges(p);
  await part("Merits and Flaws").getByRole("button", { name: "Add" }).click();
  await (await addList(p, "Merits")).getByRole("option", { name: /^Thaumaturgic Expertise/ }).click();
  await expect(p.getByText(`Held already for ${LURE}. Another is for something else.`)).toBeVisible();
  const which = p.getByLabel("Which?");
  await expect(which.getByRole("option", { name: `${LURE} (taken)` })).toBeDisabled();
  await which.selectOption(MIND);
  await p.getByRole("button", { name: "Add to cart" }).click();
  await expect(cart.getByRole("listitem").filter({ hasText: `Add Thaumaturgic Expertise: ${MIND}` })).toContainText("1 XP");

  // Its path is then bought at the in-clan price, with no Thaumaturgic Training.
  await part("Disciplines").getByRole("button", { name: "Add" }).click();
  await (await addList(p, "Disciplines")).getByRole("option", { name: new RegExp(`^${MIND}`) }).click();
  await p.getByRole("button", { name: "Add to cart" }).click();
  await expect(cart.getByRole("listitem").filter({ hasText: `Add ${MIND}` })).toContainText("3 XP");
  await p.screenshot(shots("expertise-twice-cart"));
  await p.getByRole("button", { name: "Spend XP" }).click();
  await expect(expertise).toHaveCount(2);
  await expect(expertise.filter({ hasText: "Movement of the Mind" })).toBeVisible();
  await expect(p.locator(`li[data-trait="${MIND}"]`)).toBeVisible();

  // A third copy can't be for a path either holds.
  await makeChanges(p);
  await part("Merits and Flaws").getByRole("button", { name: "Add" }).click();
  await (await addList(p, "Merits")).getByRole("option", { name: /^Thaumaturgic Expertise/ }).click();
  await expect(p.getByLabel("Which?").getByRole("option", { name: `${MIND} (taken)` })).toBeDisabled();
  await expect(p.getByLabel("Which?").getByRole("option", { name: CONJURING, exact: true })).toBeEnabled();
});

test("an Assamite Sorcerer with Thaumaturgically Gifted buys two more paths, and can't take it twice", async ({ browser }) => {
  const { page: p } = await person(browser, "gifted-sorcerer");
  const id = await builtVampire(p, "Tariq", "Assamite: Sorcerer", {
    ...ATTRIBUTES_AND_FOCUSES,
    backgrounds: [["Herd", 3], ["Fame", 2], ["Generation", 1]],
    disciplines: [[LURE, 2], ["Obfuscate", 1], ["Quietus", 1]],
  });
  const put = await p.request.fetch(`/api/characters/${id}/traits`, {
    method: "PUT",
    headers: { "X-Horatio": "1" },
    data: { category: "merits", name: "Thaumaturgically Gifted", rating: 1, detail: "" },
  });
  expect(put.status(), await put.text()).toBe(200);
  await p.goto(`/characters/${id}`);
  const part = (title: string) => p.locator("section").filter({ has: p.getByRole("heading", { name: title, exact: true }) });
  const cart = p.getByRole("list", { name: "Changes in the cart" });

  // The two paths Gifted opens are there to take, out of clan.
  await makeChanges(p);
  for (const path of [MIND, CONJURING]) {
    await part("Disciplines").getByRole("button", { name: "Add" }).click();
    await (await addList(p, "Disciplines")).getByRole("option", { name: new RegExp(`^${path}`) }).click();
    await p.getByRole("button", { name: "Add to cart" }).click();
    await expect(cart.getByRole("listitem").filter({ hasText: `Add ${path}` })).toContainText("4 XP");
  }
  await p.getByRole("button", { name: "Spend XP" }).click();
  await expect(p.locator(`li[data-trait="${MIND}"]`)).toBeVisible();
  await expect(p.locator(`li[data-trait="${CONJURING}"]`)).toBeVisible();

  // Gifted itself is taken: shown, greyed, with why and its page.
  await makeChanges(p);
  await part("Merits and Flaws").getByRole("button", { name: "Add" }).click();
  await p.getByRole("combobox", { name: "Search Merits", exact: true }).fill("Thaumaturgically Gifted");
  // Judging what Tariq can take is slow work for a busy server.
  await expect(p.getByText("None you can take. 1 you can't:")).toBeVisible({ timeout: 15_000 });
  await p.getByRole("button", { name: "show", exact: true }).click();
  const row = p.locator('[data-choice="Thaumaturgically Gifted"]');
  await expect(row.getByRole("option", { name: /^Thaumaturgically Gifted/ })).toBeDisabled();
  await expect(row).toContainText("Taken already. Thaumaturgically Gifted may only be purchased once (Vol. 2 Issue 1, p. 27).");
  await p.screenshot(shots("gifted-once-only"));
});

test("the wizard's Merits & flaws takes Thaumaturgic Expertise again for another path, kept through a reload", async ({ browser }) => {
  const { page: p } = await person(browser, "expertise-wizard");
  const id = await creatingVampire(p, "Meerlinda", "Tremere", [], ATTRIBUTES_AND_FOCUSES);
  await p.goto(`/characters/${id}/create/merits`);
  const merits = p.getByRole("region", { name: "Merits", exact: true });
  await merits.getByLabel("Search Merits").fill("Thaumaturgic Expertise");
  await merits.getByRole("checkbox", { name: /^Thaumaturgic Expertise/ }).check();
  await merits.getByLabel("Thaumaturgic Expertise: which?").selectOption(LURE);
  await merits.getByRole("button", { name: "Take Thaumaturgic Expertise again (1)" }).click();
  const second = merits.getByLabel("Thaumaturgic Expertise 2: which?");
  // The second can't be for the path the first is (its row is a label, so the option's
  // own attribute says so).
  await expect(second.getByRole("option", { name: `${LURE} (taken)` })).toHaveAttribute("disabled", "");
  await second.selectOption(MIND);
  await expect(p.getByText("2 of 7 points")).toBeVisible();
  await p.screenshot(shots("expertise-twice-wizard"));

  // Saved as two picks, each with its path.
  await expect
    .poll(async () => {
      const sheet = await (await p.request.get(`/api/characters/${id}/sheet`)).json();
      return sheet.traits
        .filter((t: { name: string }) => t.name === "Thaumaturgic Expertise")
        .map((t: { detail: string }) => t.detail)
        .sort();
    })
    .toEqual([LURE, MIND]);
  await p.reload();
  await merits.getByLabel("Search Merits").fill("Thaumaturgic Expertise");
  await expect(merits.getByLabel("Thaumaturgic Expertise: which?")).toHaveValue(LURE);
  await expect(merits.getByLabel("Thaumaturgic Expertise 2: which?")).toHaveValue(MIND);
  // Taking the second back leaves the first.
  await merits.getByRole("button", { name: "Take back Thaumaturgic Expertise 2" }).click();
  await expect(merits.getByLabel("Thaumaturgic Expertise 2: which?")).toHaveCount(0);
  await expect(p.getByText("1 of 7 points")).toBeVisible();
});
