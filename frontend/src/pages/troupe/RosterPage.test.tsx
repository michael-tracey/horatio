import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { RosterPage } from "./RosterTab";

afterEach(cleanup);

/** Where the page ended up. */
function Landed() {
  const { pathname, search, hash } = useLocation();
  return <p>{`${pathname}${search}${hash}`}</p>;
}

function open(at: string) {
  render(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route path="/troupes/t1/roster" element={<RosterPage troupeId="t1" troupeName="The Night Court" show="everyone" />} />
        <Route path="/troupes/t1/roster/*" element={<Landed />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("an old ?show= address of the Roster (#1342)", () => {
  it("goes to the NPCs level, keeping its other filters and its anchor", () => {
    open("/troupes/t1/roster?show=npcs&kind=mage&form=stock#settings-retainers");
    expect(screen.getByText("/troupes/t1/roster/npcs?kind=mage&form=stock#settings-retainers")).toBeTruthy();
  });

  it("goes to the Everyone level", () => {
    open("/troupes/t1/roster?show=everyone");
    expect(screen.getByText("/troupes/t1/roster/everyone")).toBeTruthy();
  });

  it("goes to the Characters level for player characters", () => {
    open("/troupes/t1/roster?show=pcs&filter=abc");
    expect(screen.getByText("/troupes/t1/roster/characters?filter=abc")).toBeTruthy();
  });
});
