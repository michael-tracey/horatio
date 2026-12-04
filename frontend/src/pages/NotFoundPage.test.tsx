import { existsSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router";
import { NotOpenHere } from "../components/NotOpenHere";
import { NotFoundPage } from "./NotFoundPage";

afterEach(cleanup);

function show(page: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], null);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/nonsense"]}>{page}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const picture = { name: "A stick figure with one foot on a box, declaiming to a skull held up in one hand" };
const line = "Alas, poor page! I knew it, Horatio.";

describe("the drawing on the not-found page (#926)", () => {
  it("shows on an address that leads nowhere, with its line above the ways on", () => {
    show(<NotFoundPage />);
    const drawing = screen.getByRole("img", picture);
    expect(drawing.style.maskImage).toContain("/alas.png");
    expect(existsSync(join(__dirname, "../../public/alas.png"))).toBe(true);
    const figure = screen.getByRole("figure");
    expect(figure.contains(drawing)).toBe(true);
    expect(figure.textContent).toBe(line);
    expect(screen.getByRole("navigation", { name: "Ways on" })).toBeTruthy();
  });

  it("doesn't show on a troupe's or character's tab that isn't open", () => {
    show(<NotOpenHere name="The Night Court" to="/troupes/1" />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText(line)).toBeNull();
  });
});
