import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { atGameCrumbs, Breadcrumb } from "./Breadcrumb";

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

  it("names the troupe plainly until its name has loaded", () => {
    render(
      <MemoryRouter>
        <Breadcrumb crumbs={atGameCrumbs("t1", undefined)} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Troupe" }).getAttribute("href")).toBe("/troupes/t1");
  });
});
