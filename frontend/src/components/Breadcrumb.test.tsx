import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { rosterLevelCrumbs } from "../pages/troupe/roster";
import { atGameCrumbs, Breadcrumb, SubPageTrail, tabCrumbs, troupeCrumbs } from "./Breadcrumb";

afterEach(cleanup);

describe("Breadcrumb", () => {
  it("links back to the troupe and its At game tab, in order", () => {
    render(
      <MemoryRouter>
        <Breadcrumb crumbs={[...atGameCrumbs("t1", "The Night Court"), { label: "Scenes", to: "/play/troupes/t1/scenes" }]} />
      </MemoryRouter>,
    );
    const links = within(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("list")).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["The Night Court", "/troupes/t1"],
      ["At game", "/troupes/t1/at-game"],
      ["Scenes", "/play/troupes/t1/scenes"],
    ]);
  });

  // jsdom has no stylesheet, so both are in its tree: which one shows is the classes' doing.
  it("on a phone, shows only the way to the page just above, as a chip; from sm up, the whole trail", () => {
    render(
      <MemoryRouter>
        <Breadcrumb crumbs={[...atGameCrumbs("t1", "The Night Court"), { label: "Scenes", to: "/play/troupes/t1/scenes" }]} />
      </MemoryRouter>,
    );
    const nav = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    const chip = nav.getByRole("link", { name: "← Scenes" });
    expect(chip.getAttribute("href")).toBe("/play/troupes/t1/scenes");
    expect(chip.className.split(" ")).toEqual(expect.arrayContaining(["sm:hidden", "max-sm:border", "max-sm:text-base", "max-sm:text-parchment", "min-h-10"]));
    expect(chip.closest("ol")).toBeNull();
    expect(nav.getByRole("list").className.split(" ")).toContain("max-sm:hidden");
    expect(nav.getAllByRole("link").filter((l) => !l.closest("ol"))).toEqual([chip]);
  });

  it("takes a trail of any depth, each level built on the one above, the chip going one level up (#1342)", () => {
    render(
      <MemoryRouter>
        <Breadcrumb crumbs={rosterLevelCrumbs("t1", "The Night Court", "npcs")} />
      </MemoryRouter>,
    );
    const nav = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(within(nav.getByRole("list")).getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["The Night Court", "/troupes/t1"],
      ["Roster", "/troupes/t1/roster"],
      ["NPCs", "/troupes/t1/roster/npcs"],
    ]);
    expect(nav.getByRole("link", { name: "← NPCs" }).getAttribute("href")).toBe("/troupes/t1/roster/npcs");
  });

  it("on a print page, black on grey with underlined links and no chip, as BackLink's there (#1345)", () => {
    render(
      <MemoryRouter>
        <Breadcrumb print crumbs={[...rosterLevelCrumbs("t1", "The Night Court", "npcs"), { label: "Ottaviano", to: "/characters/n1" }]} />
      </MemoryRouter>,
    );
    const nav = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    const back = nav.getByRole("link", { name: "← Ottaviano" });
    expect(back.className.split(" ")).toEqual(expect.arrayContaining(["sm:hidden", "underline"]));
    expect(back.className).not.toContain("max-sm:border");
    const list = nav.getByRole("list");
    expect(list.className.split(" ")).not.toContain("text-mist");
    expect(within(list).getAllByRole("link").map((l) => l.className.split(" ").includes("underline"))).toEqual([true, true, true, true]);
  });

  it("names the troupe plainly until its name has loaded", () => {
    render(
      <MemoryRouter>
        <Breadcrumb crumbs={atGameCrumbs("t1", undefined)} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Troupe" }).getAttribute("href")).toBe("/troupes/t1");
  });
});

describe("a tab's sub-pages (#1344)", () => {
  it("lead back to the troupe, then the tab, built on the troupe's trail", () => {
    expect(tabCrumbs("t1", "The Night Court", "Bonds", "bonds")).toEqual([...troupeCrumbs("t1", "The Night Court"), { label: "Bonds", to: "/troupes/t1/bonds" }]);
  });

  const trailAt = (at: string) => {
    render(
      <MemoryRouter initialEntries={[at]}>
        <SubPageTrail crumbs={tabCrumbs("t1", "The Night Court", "Bonds", "bonds")} />
      </MemoryRouter>,
    );
    return screen.queryByRole("navigation", { name: "Breadcrumb" });
  };

  it("show the trail below the tab's own address, the chip going back to the tab", () => {
    const nav = within(trailAt("/troupes/t1/bonds/web")!);
    expect(within(nav.getByRole("list")).getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["The Night Court", "/troupes/t1"],
      ["Bonds", "/troupes/t1/bonds"],
    ]);
    expect(nav.getByRole("link", { name: "← Bonds" }).getAttribute("href")).toBe("/troupes/t1/bonds");
  });

  it("show none on the tab's landing page, where it opens, with or without a closing slash", () => {
    expect(trailAt("/troupes/t1/bonds")).toBeNull();
    cleanup();
    expect(trailAt("/troupes/t1/bonds/")).toBeNull();
  });
});
