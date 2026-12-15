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
  // Spent: the sheet shows the cart's adds before it is, and goes back to reading when it is (#1459).
  await expect(p.getByText("Spent 4 XP.")).toBeVisible();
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
  await expect(p.getByText("Spent 8 XP.")).toBeVisible();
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
  // Ticked, it is the line of its first copy, to say which path it is for.
  await merits.getByRole("checkbox", { name: /^Thaumaturgic Expertise/ }).click();
  await merits.getByLabel("Thaumaturgic Expertise: which?").selectOption(LURE);
  // Another is added from its own row, which leaves out the path the first is for (#1452).
  const another = merits.getByRole("group", { name: "Add another Thaumaturgic Expertise" });
  const which = another.getByLabel("Another Thaumaturgic Expertise: Which path of Thaumaturgy?");
  await expect(which.getByRole("option", { name: LURE })).toHaveCount(0);
  await which.selectOption(MIND);
  await another.getByRole("button", { name: "Add · 1 point" }).click();
  await expect(merits.getByLabel("Thaumaturgic Expertise 2: which?")).toHaveValue(MIND);
  await expect(merits.getByText("×2")).toBeVisible();
  // No one switch for both.
  await expect(merits.getByRole("checkbox", { name: /^Thaumaturgic Expertise/ })).toHaveCount(0);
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
  // Removing the second leaves the first.
  await merits.getByRole("button", { name: `Remove Thaumaturgic Expertise: ${MIND}` }).click();
  await expect(merits.getByLabel("Thaumaturgic Expertise 2: which?")).toHaveCount(0);
  await expect(merits.getByLabel("Thaumaturgic Expertise: which?")).toHaveValue(LURE);
  await expect(p.getByText("1 of 7 points")).toBeVisible();
});

test("Skill Aptitude twice from Skills and Thaumaturgic Expertise twice from Disciplines, each copy on its own line, and one removed (#1452)", async ({ browser }) => {
  const { page: p } = await person(browser, "aptitude-twice");
  const id = await creatingVampire(p, "Karl Schrekt", "Tremere", [], ATTRIBUTES_AND_FOCUSES);
  const detailsOf = async (name: string) => {
    const sheet = await (await p.request.get(`/api/characters/${id}/sheet`)).json();
    return sheet.traits
      .filter((t: { name: string; rating: number | null }) => t.name === name && (t.rating ?? 0) > 0)
      .map((t: { detail: string }) => t.detail)
      .sort();
  };

  // Skills: the first as before, then another for another skill.
  await p.goto(`/characters/${id}/create/skills`);
  await p.getByText("Optional: skills from merits (costs merit points)").click();
  const skillsFold = p.getByRole("region", { name: "From merits" });
  await skillsFold.getByLabel("Skill Aptitude: which?").selectOption("Occult");
  await skillsFold.getByRole("switch", { name: /^Skill Aptitude/ }).click();
  await expect(skillsFold.getByRole("button", { name: "Remove Skill Aptitude: Occult" })).toBeVisible();
  const anotherSkill = skillsFold.getByRole("group", { name: "Add another Skill Aptitude" });
  await expect(anotherSkill.getByLabel("Another Skill Aptitude: Which skill?").getByRole("option", { name: "Occult", exact: true })).toHaveCount(0);
  await anotherSkill.getByLabel("Another Skill Aptitude: Which skill?").selectOption("Melee");
  await anotherSkill.getByRole("button", { name: "Add · 2 points" }).click();
  await expect(skillsFold.getByRole("button", { name: "Remove Skill Aptitude: Melee" })).toBeVisible();
  await expect(skillsFold.getByText("×2")).toBeVisible();
  await expect(skillsFold.getByRole("switch", { name: /^Skill Aptitude/ })).toHaveCount(0);
  // The Skills step says how high each can go now: Melee in its slot, Occult (with no pick) under them.
  await expect(p.getByRole("group", { name: "Skills at 1" }).getByText("Up to 6: Skill Aptitude.")).toBeVisible();
  const raised = p.getByRole("list", { name: "Skills that can go higher" });
  await expect(raised.getByRole("listitem")).toHaveText([/^Occult\s*Up to 6: Skill Aptitude\.$/]);
  await p.screenshot(shots("aptitude-twice-skills"));

  // Disciplines: Thaumaturgic Expertise for two paths.
  await p.goto(`/characters/${id}/create/disciplines`);
  await p.getByText("Optional: disciplines from merits and flaws").click();
  const disciplinesFold = p.getByRole("region", { name: "From merits and flaws" });
  await disciplinesFold.getByLabel("Thaumaturgic Expertise: which?").selectOption(LURE);
  await disciplinesFold.getByRole("switch", { name: /^Thaumaturgic Expertise/ }).click();
  const anotherPath = disciplinesFold.getByRole("group", { name: "Add another Thaumaturgic Expertise" });
  await anotherPath.getByLabel("Another Thaumaturgic Expertise: Which path of Thaumaturgy?").selectOption(MIND);
  await anotherPath.getByRole("button", { name: "Add · 1 point" }).click();
  await expect(disciplinesFold.getByRole("button", { name: `Remove Thaumaturgic Expertise: ${MIND}` })).toBeVisible();
  await expect(disciplinesFold.getByText("×2")).toBeVisible();
  await expect(disciplinesFold.getByText("6 of 7 points")).toBeVisible();
  await expect.poll(() => detailsOf("Skill Aptitude")).toEqual(["Melee", "Occult"]);
  await expect.poll(() => detailsOf("Thaumaturgic Expertise")).toEqual([LURE, MIND]);

  // Merits & flaws shows both copies of each, on the same control.
  await p.goto(`/characters/${id}/create/merits`);
  const merits = p.getByRole("region", { name: "Merits", exact: true });
  await expect(merits.getByText("×2")).toHaveCount(2);
  await expect(merits.getByLabel("Skill Aptitude: which?")).toHaveValue("Melee");
  await expect(merits.getByLabel("Skill Aptitude 2: which?")).toHaveValue("Occult");
  await expect(merits.getByLabel("Thaumaturgic Expertise: which?")).toHaveValue(LURE);
  await expect(merits.getByLabel("Thaumaturgic Expertise 2: which?")).toHaveValue(MIND);

  // And so does the sheet.
  await p.goto(`/characters/${id}/sheet`);
  await expect(p.locator('li[data-trait="Skill Aptitude"]')).toHaveCount(2);
  await expect(p.locator('li[data-trait="Thaumaturgic Expertise"]')).toHaveCount(2);

  // Removing one copy leaves the other: on Merits & flaws, and on the Disciplines step.
  await p.goto(`/characters/${id}/create/merits`);
  await merits.getByRole("button", { name: "Remove Skill Aptitude: Occult" }).click();
  await expect(merits.getByLabel("Skill Aptitude 2: which?")).toHaveCount(0);
  await expect.poll(() => detailsOf("Skill Aptitude")).toEqual(["Melee"]);
  await p.goto(`/characters/${id}/create/disciplines`);
  await disciplinesFold.getByRole("button", { name: `Remove Thaumaturgic Expertise: ${LURE}` }).click();
  await expect(disciplinesFold.getByRole("button", { name: `Remove Thaumaturgic Expertise: ${LURE}` })).toHaveCount(0);
  await expect(disciplinesFold.getByRole("button", { name: `Remove Thaumaturgic Expertise: ${MIND}` })).toBeVisible();
  await expect.poll(() => detailsOf("Thaumaturgic Expertise")).toEqual([MIND]);
});
