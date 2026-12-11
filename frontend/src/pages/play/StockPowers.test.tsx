import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlayView } from "../../api/types";
import { hasStockPowers, StockPowers } from "./StockPowers";

// The power reference, as /api/rules/{splat}/powers has it.
vi.mock(import("../../api/client"), async (original) => ({
  ...(await original()),
  api: {
    GET: async (path: string) =>
      path === "/api/rules/{splat}/powers"
        ? {
            data: {
              disciplines: [{ name: "Celerity", pool: null, versus: null, note: null }],
              powers: [
                { discipline: "Celerity", level: 1, name: "Alacrity", note: "Acts first." },
                { discipline: "Celerity", level: 2, name: "Swiftness", note: "Moves faster." },
                { discipline: "Celerity", level: 3, name: "Rapidity", note: "An extra round." },
              ],
            },
            response: new Response(null, { status: 200 }),
          }
        : { error: { detail: "Not here" }, response: new Response(null, { status: 404 }) },
  } as never,
}));

afterEach(cleanup);

type Stock = NonNullable<PlayView["stock"]>;

const stock = (over: Partial<Stock["stats"]>, numina: Stock["kind"]["numina"] = []): Stock =>
  ({
    kind: { name: "Vampire", numina },
    stats: { rating: 2, pool: 4, skill_pools: [], powers: [], built_in: [], health: 2, ...over },
  }) as unknown as Stock;

function shown(s: Stock) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StockPowers stock={s} splat="vampire" />
    </QueryClientProvider>,
  );
}

describe("a Stock NPC's powers on its Scene card", () => {
  it("lists a discipline with its dots and what each dot gives, only up to its dots, and says Celerity works as usual", async () => {
    shown(stock({ powers: [{ name: "Celerity", dots: 2 }] }));
    const celerity = screen.getByRole("listitem", { name: "Celerity" });
    expect(await within(celerity).findByText("Alacrity")).toBeTruthy();
    expect(within(celerity).getByText("Swiftness")).toBeTruthy();
    expect(within(celerity).queryByText("Rapidity")).toBeNull();
    expect(within(celerity).getByText(/Acts in Celerity rounds as usual/)).toBeTruthy();
    expect(screen.getByText(/No attribute focuses/)).toBeTruthy();
  });

  it("lists a numina's levels from its kind, and a single power with its note", () => {
    const faith = [{ name: "True Faith", page: 491, levels: ["Wards off vampires.", "Senses a vampire.", "Immune to Dominate."], dots: "rating" as const }];
    shown(stock({ powers: [{ name: "True Faith", dots: 2 }], built_in: [{ name: "Feral Claws", dots: null, discipline: "Protean", category: null, from_rating: null, note: "Aggravated claws" }] }, faith));
    const numina = screen.getByRole("listitem", { name: "True Faith" });
    expect(within(numina).getByText(/Senses a vampire/)).toBeTruthy();
    expect(within(numina).queryByText(/Immune to Dominate/)).toBeNull();
    expect(screen.getByRole("listitem", { name: "Feral Claws" }).textContent).toContain("Aggravated claws");
  });

  it("has nothing to list for a Stock NPC with only skill specialisations", () => {
    expect(hasStockPowers(stock({ skill_pools: [{ name: "Brawl", pool: 9 }] }))).toBe(false);
    expect(hasStockPowers(stock({ powers: [{ name: "Potence", dots: 2 }] }))).toBe(true);
  });
});
