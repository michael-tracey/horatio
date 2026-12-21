import { describe, expect, it } from "vitest";
import { abilities } from "./roles";
import { findPages } from "./troupeFind";
import { troupeTabGroups, type TabGroup, type TroupeTabsTroupe } from "./troupeTabs";

const groups: TabGroup[] = [
  { label: "Troupe", tabs: [{ to: "/troupes/1", label: "Overview", icon: "home", about: "The troupe’s front page.", end: true }] },
  {
    label: "Court",
    tabs: [
      { to: "/troupes/1/boons", label: "Boons", icon: "coins", about: "The boon ledger, registered with the Harpy." },
      { to: "/troupes/1/web-of-obligation", label: "Web of obligation", icon: "web", about: "Boons and bonds drawn as one web." },
    ],
  },
  {
    label: "Setting up",
    tabs: [
      {
        to: "/troupes/1/setup",
        label: "Setup",
        icon: "gear",
        about: "Every option for the troupe.",
        children: [{ to: "/troupes/1/setup/court", label: "Court", icon: "crown", about: "Status, titles and boons." }],
      },
    ],
  },
];

const found = (q: string) => findPages(groups, q).map((f) => `${f.group} › ${f.tab.label}`);

describe("findPages: the troupe's own search, its pages (#1517)", () => {
  it("finds a page by its name first, then by its line, in the sidebar's order", () => {
    expect(found("boons")).toEqual(["Court › Boons", "Court › Web of obligation", "Setup › Court"]);
  });

  it("finds by a word of what a page is, or of its heading, in any case", () => {
    expect(found("HARPY")).toEqual(["Court › Boons"]);
    expect(found("front")).toEqual(["Troupe › Overview"]);
  });

  it("finds a link nested under another, such as a Setup section (#1515), under the link it is in", () => {
    expect(found("titles")).toEqual(["Setup › Court"]);
  });

  it("needs every word, and finds nothing for nothing typed", () => {
    expect(found("boon ledger")).toEqual(["Court › Boons"]);
    expect(found("boon pigeon")).toEqual([]);
    expect(found("  ")).toEqual([]);
  });

  it("finds the City's pages, Map, Locations and Feeding territories, by their names and by their heading (#1524)", () => {
    const troupe = { id: "1", archived: false, my_npcs: 0, feeding: "book", feeding_territories: true } as TroupeTabsTroupe;
    const city = (q: string) => findPages(troupeTabGroups(troupe, abilities("storyteller", false)), q).map((f) => `${f.group} › ${f.tab.label}`);
    expect(city("map")[0]).toBe("City › Map");
    expect(city("locations")[0]).toBe("City › Locations");
    expect(city("feeding")).toEqual(["City › Feeding territories"]);
    expect(city("city")).toEqual(["City › Map", "City › Locations", "City › Feeding territories"]);
  });
});
