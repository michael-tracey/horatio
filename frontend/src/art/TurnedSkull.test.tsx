import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { NeedsConnection } from "../offline/NeedsConnection";
import { UpdatedMessage } from "../staleBuild";

afterEach(cleanup);

describe("the turned skull (#1231)", () => {
  it("is on the error screen, whether Horatio was updated or the page broke", () => {
    for (const failedToLoad of [true, false]) {
      render(<UpdatedMessage failedToLoad={failedToLoad} />);
      const screenShown = screen.getByRole("alert");
      expect(screenShown.textContent).toContain(failedToLoad ? "Horatio has been updated." : "Something went wrong on this page.");
      // A picture only, the words say what happened.
      expect(screenShown.querySelector("svg.turned-skull")?.getAttribute("aria-hidden")).toBe("true");
      cleanup();
    }
  });

  it("is on a screen that needs a connection", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <NeedsConnection pathname="/characters" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("The Characters page needs a connection.");
    expect(status.querySelector("svg.turned-skull")).toBeTruthy();
  });
});
