import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SheetPowers } from "./SheetTab";

afterEach(cleanup);

const powers = [
  { discipline: "Celerity", level: 1, name: "Alacrity", note: "Go first." },
  { discipline: "Celerity", level: 2, name: "Swiftness", note: "Move further." },
  { discipline: "Celerity", level: 3, name: "Rapidity", note: "Act again." },
  { discipline: "Celerity", level: 4, name: "Legerity", note: "Strike twice." },
  { discipline: "Celerity", level: 5, name: "Fleetness", note: "Outpace bullets." },
];

/** A character at Celerity 3, its Play View reference and the power notes already asked for. */
function client() {
  const found = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  found.setQueryData(["me"], null);
  found.setQueryData(["play-reference", "c1"], {
    disciplines: [{ name: "Celerity", focus: null, note: null, pool: null, powers: powers.slice(0, 3).map(({ level, name, note }) => ({ level, name, note, focus: null })) }],
  });
  found.setQueryData(["power-notes", "vampire"], { disciplines: [{ name: "Celerity", pool: null, versus: null }], powers });
  return found;
}

function shown(next: number | null) {
  render(
    <QueryClientProvider client={client()}>
      <SheetPowers characterId="c1" splat="vampire" discipline="Celerity" next={next} />
    </QueryClientProvider>,
  );
  return document.body.textContent ?? "";
}

describe("SheetPowers", () => {
  it("sets the next dot's power apart, headed as not held", () => {
    const text = shown(4);
    for (const power of ["Alacrity", "Swiftness", "Rapidity"]) expect(text).toContain(power);
    const preview = screen.getByTestId("not-yet-held");
    expect(preview.textContent).toContain("Not yet held: dot 4 would give");
    expect(preview.textContent).toContain("Legerity");
    expect(preview.textContent).not.toContain("Rapidity");
    expect(text).not.toContain("Dot 4 gives:");
    expect(text).not.toContain("Fleetness");
  });

  it("shows only the powers held where the sheet can't be changed", () => {
    const text = shown(null);
    for (const power of ["Alacrity", "Swiftness", "Rapidity"]) expect(text).toContain(power);
    expect(text).not.toContain("Not yet held");
    expect(text).not.toContain("Legerity");
    expect(screen.queryByTestId("not-yet-held")).toBeNull();
  });

  it("shows nothing past a discipline's last dot", () => {
    shown(6);
    expect(screen.queryByTestId("not-yet-held")).toBeNull();
  });
});
