import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { TroupeOut } from "../../api/types";
import { abilities } from "./roles";
import { StaffTroupeFrame, useTroupeBack } from "./TroupeNav";
import type { TabGroup } from "./troupeTabs";

// jsdom has no modal dialogs.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(cleanup);

const troupe = { id: "1", name: "The Night Court" } as unknown as TroupeOut;
const groups: TabGroup[] = [
  { label: "Troupe", tabs: [{ to: "/troupes/1", label: "Overview", icon: "home", about: "The troupe’s front page.", end: true }] },
  {
    label: "Characters",
    tabs: [
      { to: "/troupes/1/approvals", label: "Approvals", icon: "check", about: "What players have asked of the storytellers.", count: 3 },
      { to: "/troupes/1/roster", label: "Roster", icon: "user", about: "The troupe’s player characters." },
    ],
  },
  { label: "Game night", tabs: [{ to: "/troupes/1/at-game", label: "At game", icon: "moon", about: "Check-in." }] },
  { label: "Court", tabs: [] },
  {
    label: "Setting up",
    tabs: [
      {
        to: "/troupes/1/setup",
        label: "Setup",
        icon: "gear",
        about: "Every option for the troupe.",
        children: [
          { to: "/troupes/1/setup/glance", label: "At a glance", icon: "gear", about: "How the troupe is set up." },
          { to: "/troupes/1/setup/court", label: "Court", icon: "crown", about: "Status and titles.", count: 2, countLabel: "set" },
        ],
      },
    ],
  },
];

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function Section() {
  useTroupeBack({ to: "/troupes/1/setup", label: "Setup" });
  return <p>A section</p>;
}

function draw(at: string, page: React.ReactNode = <p>The page</p>) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[at]}>
        <StaffTroupeFrame
          troupe={troupe}
          can={abilities("storyteller", false)}
          role="Storyteller"
          groups={groups}
          recent={[groups[2]!.tabs[0]!]}
          heading={<h1>The Night Court</h1>}
        >
          {page}
        </StaffTroupeFrame>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("the staff's troupe sidebar (#1517)", () => {
  it("lists every group under its heading at once, leaving out a group with none, the open page marked", () => {
    draw("/troupes/1/roster");
    const nav = screen.getByRole("navigation", { name: "Troupe" });
    expect(within(nav).getByRole("list", { name: "Characters" })).toBeTruthy();
    expect(within(nav).getByRole("list", { name: "Game night" })).toBeTruthy();
    expect(within(nav).queryByRole("list", { name: "Court" })).toBeNull();
    expect(within(nav).getByRole("link", { name: "Roster" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Overview" }).getAttribute("aria-current")).toBeNull();
  });

  it("shows each link's count with a label, and what it is as its tooltip", () => {
    draw("/troupes/1");
    const approvals = within(screen.getByRole("navigation", { name: "Troupe" })).getByRole("link", { name: /^Approvals\s*3 waiting$/ });
    expect(approvals.getAttribute("title")).toBe("What players have asked of the storytellers.");
  });

  it("opens a link's own links under it while it is open, as Setup's sections (#1515)", () => {
    draw("/troupes/1/roster");
    const nav = screen.getByRole("navigation", { name: "Troupe" });
    expect(within(nav).queryByRole("list", { name: "Setup" })).toBeNull();
    cleanup();
    draw("/troupes/1/setup/court");
    const sections = within(screen.getByRole("navigation", { name: "Troupe" })).getByRole("list", { name: "Setup" });
    expect(within(sections).getByRole("link", { name: /^Court\s*2 set$/ }).getAttribute("aria-current")).toBe("page");
  });

  it("names the troupe and who they are there, and has the troupe's search, taking no shortcut key", () => {
    draw("/troupes/1");
    expect(within(screen.getByRole("complementary")).getByText("You: Storyteller")).toBeTruthy();
    const find = screen.getAllByRole("searchbox", { name: "Find a page or setting" })[0]!;
    expect(find.getAttribute("aria-keyshortcuts")).toBeNull();
  });
});

describe("the staff's troupe on a phone (#1517)", () => {
  it("names the troupe over the page in the top bar", () => {
    draw("/troupes/1/at-game");
    const button = screen.getByRole("button", { name: "Open the troupe menu" });
    const bar = button.parentElement!;
    expect(within(bar).getByText("The Night Court")).toBeTruthy();
    expect(within(bar).getByText("At game")).toBeTruthy();
  });

  it("has the role's shortcuts in a bottom bar, with their counts, then Menu", () => {
    draw("/troupes/1");
    const bar = screen.getByRole("navigation", { name: "Shortcuts" });
    expect(within(bar).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "Approvals3", "Game"]);
    expect(within(bar).getByLabelText("3 waiting")).toBeTruthy();
    expect(within(bar).getByRole("link", { name: /^Home/ }).getAttribute("aria-current")).toBe("page");
    expect(within(bar).getByRole("button", { name: "Menu" })).toBeTruthy();
  });

  it("opens the menu over the whole screen: the tabs opened last, then every group; choosing one goes there and shuts it", () => {
    draw("/troupes/1");
    fireEvent.click(screen.getByRole("button", { name: "Open the troupe menu" }));
    const menu = screen.getByRole("dialog", { name: "Troupe menu" });
    expect(within(menu).getByRole("list", { name: "Recent" }).textContent).toBe("At game");
    fireEvent.click(within(within(menu).getByRole("list", { name: "Characters" })).getByRole("link", { name: "Roster" }));
    expect(screen.getByTestId("where").textContent).toBe("/troupes/1/roster");
    expect(screen.queryByRole("dialog", { name: "Troupe menu" })).toBeNull();
  });

  it("shuts the menu with its close button", () => {
    draw("/troupes/1");
    fireEvent.click(screen.getByRole("navigation", { name: "Shortcuts" }).querySelector("button")!);
    fireEvent.click(screen.getByRole("button", { name: "Close the menu" }));
    expect(screen.queryByRole("dialog", { name: "Troupe menu" })).toBeNull();
  });

  it("puts a back arrow in place of the menu button on a page that asks for one, as a Setup section (#1515)", () => {
    draw("/troupes/1/setup/court", <Section />);
    expect(screen.queryByRole("button", { name: "Open the troupe menu" })).toBeNull();
    expect(screen.getByRole("link", { name: "Back to Setup" }).getAttribute("href")).toBe("/troupes/1/setup");
  });
});
