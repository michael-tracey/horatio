import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { FightOut } from "../../api/types";
import { loadTicks } from "./fightTicks";
import { useFightTicks } from "./useFightTicks";

const fight = { id: "f1", turn: 1, round: 0, cards: [{ character_id: "c1", physical: 0 }] } as unknown as FightOut;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps a fight's taps turned away as too many requests, and sends them in order once they fit (#1601)", async () => {
  let full = true;
  const sent: unknown[] = [];
  vi.spyOn(api, "PATCH").mockImplementation((async (_url: string, init: { body: unknown }) => {
    if (full) return { error: { detail: "Too many requests at once." }, response: new Response(null, { status: 429 }) };
    sent.push(init.body);
    return { data: { id: "s1", fight }, response: new Response(null, { status: 200 }) };
  }) as never);
  const client = new QueryClient();
  client.setQueryData(["scene", "s1"], { id: "s1", fight });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useFightTicks("t1", "s1", true, "fight"), { wrapper });

  act(() => {
    result.current.tick(fight, "c1", { acted: true });
    result.current.tick(fight, "c1", { holding: true });
  });
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(result.current.ticks).toHaveLength(2);
  expect(loadTicks("s1")).toHaveLength(2);
  expect(result.current.error).toBeNull();

  full = false;
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(sent).toEqual([
    { by: 1, acted: true },
    { by: 1, holding: true },
  ]);
  expect(result.current.ticks).toHaveLength(0);
  expect(loadTicks("s1")).toHaveLength(0);
});
