import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render as rendered, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlayView, Ritual, RitualKind } from "../../api/types";
import { castTaps, Rituals } from "./Rituals";

afterEach(cleanup);

// Rating reads the reader's preferences, through the query client.
function render(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  return rendered(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const ritual = (over: Partial<Ritual>): Ritual => ({
  name: "Burning Blade",
  trait: "Thaumaturgy: Burning Blade",
  level: 2,
  note: "1 Blood, 10 minutes over a blade.",
  page: "204-205",
  blood: 1,
  time: "10 minutes",
  at_game: true,
  ...over,
});

const thaumaturgy = (rituals: Ritual[]): RitualKind => ({
  name: "Thaumaturgy",
  test: "Mental + Occult against Mental + Willpower",
  pool: "ritual:Thaumaturgy",
  page: "pp. 187, 202; Vol. 2, p. 162",
  rule: "Unless a ritual says otherwise: 1 Blood, and 5 minutes of casting a level.",
  rituals,
});

const view = (blood: number) => ({ blood: { value: blood, max: 10 }, blood_name: "Blood" }) as unknown as Pick<PlayView, "blood" | "blood_name">;

describe("castTaps", () => {
  it("spends the ritual's Blood, naming it", () => {
    expect(castTaps({ name: "Thaumaturgy" }, { name: "Burning Blade", blood: 1 })).toEqual([{ kind: "change", tracker: "blood", amount: -1, note: "Burning Blade (Thaumaturgy ritual)" }]);
    expect(castTaps({ name: "Abyss Mysticism" }, { name: "Dark Hand that Feeds", blood: 2 })[0]).toMatchObject({ amount: -2 });
  });

  it("notes a cast that costs nothing", () => {
    expect(castTaps({ name: "Dark Thaumaturgy" }, { name: "Allies Below", blood: 0 })).toEqual([{ kind: "note", note: "Cast Allies Below (Dark Thaumaturgy ritual)" }]);
  });
});

describe("Rituals", () => {
  it("shows nothing without rituals", () => {
    const { container } = render(<Rituals kinds={[]} pools={[]} poolRow={() => null} />);
    expect(container.textContent).toBe("");
  });

  it("casts a ritual, with its time and test shown", () => {
    const use = vi.fn();
    render(<Rituals kinds={[thaumaturgy([ritual({})])]} pools={[]} poolRow={() => null} view={view(5)} use={use} />);
    const group = screen.getByRole("group", { name: "Thaumaturgy rituals" });
    expect(within(group).getByText(/Mental \+ Occult against Mental \+ Willpower/)).toBeTruthy();
    expect(within(group).getByText("· 10 minutes")).toBeTruthy();
    fireEvent.click(within(group).getByRole("button", { name: "Cast Burning Blade, 1 Blood" }));
    expect(use).toHaveBeenCalledWith([{ kind: "change", tracker: "blood", amount: -1, note: "Burning Blade (Thaumaturgy ritual)" }]);
  });

  it("won't cast without the Blood, nor one made over days", () => {
    render(<Rituals kinds={[thaumaturgy([ritual({ name: "Shaft of Belated Quiescence", trait: "t", blood: 3 }), ritual({ name: "Blood Wine", trait: "w", at_game: false })])]} pools={[]} poolRow={() => null} view={view(2)} use={vi.fn()} />);
    expect((screen.getByRole("button", { name: "Cast Shaft of Belated Quiescence, 3 Blood" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Not enough Blood")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Cast Blood Wine/ })).toBeNull();
    expect(screen.getByText("Not cast at a game")).toBeTruthy();
  });
});
