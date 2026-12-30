import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Feed } from "./Feed";
import type { Shown } from "./tracker";

const ROSA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WREN = "11111111-1111-4111-8111-111111111111";
const ROOK = "22222222-2222-4222-8222-222222222222";
const view = { character_id: ROSA, herd: 0, blood: { value: 5, most: 10 }, log: [], panels: { beast: false }, flaws: null } as unknown as Shown;

beforeEach(() => localStorage.clear());
afterEach(cleanup);

it("keeps a feeding under way for whoever started it: no one else finds it, or loses it (#1789)", () => {
  const tap = vi.fn();
  const open = (who: string, asking = false) => render(<Feed view={view} who={who} asking={asking} onClose={() => {}} tap={tap} />);
  const started = open(WREN, true);
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  expect(screen.getByRole("dialog", { name: "Feeding" })).toBeTruthy();
  started.unmount();

  const other = open(ROOK, true);
  expect(screen.queryByRole("dialog", { name: "Feeding" })).toBeNull();
  // Their own, begun and called off, leaves it be.
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  other.unmount();

  open(WREN);
  expect(screen.getByRole("dialog", { name: "Feeding" })).toBeTruthy();
  expect(tap).not.toHaveBeenCalled();
});
