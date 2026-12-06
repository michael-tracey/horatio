import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { WhosWhoPage } from "./WhosWhoTab";

afterEach(cleanup);

/** Where the page ended up. */
function Landed() {
  const { pathname, search } = useLocation();
  return <p>{`${pathname}${search}`}</p>;
}

describe("an address under the Who's Who that names no level of it (#1344)", () => {
  it("goes to the Who's Who's own, keeping its filters", () => {
    render(
      <MemoryRouter initialEntries={["/troupes/t1/whos-who/ghosts?clan=Brujah"]}>
        <Routes>
          <Route path="/troupes/t1/whos-who" element={<Landed />} />
          <Route path="/troupes/t1/whos-who/*" element={<WhosWhoPage troupeId="t1" troupeName="The Night Court" />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText("/troupes/t1/whos-who?clan=Brujah")).toBeTruthy();
  });
});
