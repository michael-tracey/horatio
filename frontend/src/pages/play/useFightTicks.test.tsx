import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { FightOut } from "../../api/types";
import { useFightTicks } from "./useFightTicks";

const fight = { id: "f1", turn: 1, round: 0, cards: [{ character_id: "c1", physical: 0 }] } as unknown as FightOut;

/** Every tick kept on the device, whoever made it. */
const kept = () => Object.keys(localStorage).flatMap((key) => (key.startsWith("horatio.fight.") ? (JSON.parse(localStorage.getItem(key)!) as { id: string }[]) : []));

const WREN = "11111111-1111-4111-8111-111111111111";
const ROOK = "22222222-2222-4222-8222-222222222222";

/** The scene's page, opened by whoever is signed in. */
function opened(who: string) {
  const client = new QueryClient();
  client.setQueryData(["me"], { id: who });
  client.setQueryData(["scene", "s1"], { id: "s1", fight });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, ...renderHook(() => useFightTicks("t1", "s1", true, "fight"), { wrapper }) };
}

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
  expect(kept()).toHaveLength(2);
  expect(result.current.error).toBeNull();

  full = false;
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(sent).toEqual([
    { by: 1, acted: true },
    { by: 1, holding: true },
  ]);
  expect(result.current.ticks).toHaveLength(0);
  expect(kept()).toHaveLength(0);
});

it("leaves the ticks a reload left for whoever made them: no one else sees or sends them (#1789)", async () => {
  // The server never answers, and the page is reloaded.
  const patch = vi.spyOn(api, "PATCH").mockImplementation((() => new Promise(() => {})) as never);
  const first = opened(WREN);
  act(() => first.result.current.tick(fight, "c1", { acted: true }));
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(patch).toHaveBeenCalledTimes(1);
  first.unmount();
  // A page opened afresh has handed none of them on yet.
  for (const key of Object.keys(localStorage)) localStorage.setItem(key, localStorage.getItem(key)!.replaceAll(/"id":"/g, '"id":"again-'));

  const sent: unknown[] = [];
  patch.mockImplementation((async (_url: string, init: { body: unknown }) => {
    sent.push(init.body);
    return { data: { id: "s1", fight }, response: new Response(null, { status: 200 }) };
  }) as never);
  const other = opened(ROOK);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(other.result.current.ticks).toEqual([]);
  expect(sent).toEqual([]);
  // One of their own goes, and leaves the other waiting.
  act(() => other.result.current.tick(fight, "c1", { holding: true }));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(sent).toEqual([{ by: 1, holding: true }]);
  expect(kept()).toHaveLength(1);
  other.unmount();

  opened(WREN);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(sent.slice(1)).toEqual([{ by: 1, acted: true, kept: { fight_id: "f1", turn: 1, round: 0 } }]);
  expect(kept()).toEqual([]);
});

it("doesn't send a page's ticks while someone else is signed in, and does once whoever made them is again (#1789)", async () => {
  let full = true;
  const patch = vi.spyOn(api, "PATCH").mockImplementation((async () =>
    full
      ? { error: { detail: "Too many requests at once." }, response: new Response(null, { status: 429 }) }
      : { data: { id: "s1", fight }, response: new Response(null, { status: 200 }) }) as never);
  const { client, result } = opened(WREN);
  act(() => {
    result.current.tick(fight, "c1", { acted: true });
    result.current.tick(fight, "c1", { holding: true });
  });
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(patch).toHaveBeenCalledTimes(1);

  // In another tab, say.
  full = false;
  act(() => void client.setQueryData(["me"], { id: ROOK }));
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(patch).toHaveBeenCalledTimes(1);
  expect(kept()).toHaveLength(2);
  expect(result.current.error).toBeNull();

  act(() => void client.setQueryData(["me"], { id: WREN }));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(patch).toHaveBeenCalledTimes(3);
  expect(kept()).toEqual([]);
  expect(result.current.ticks).toEqual([]);
});

it("says whose ticks are, and keeps those the server refuses as someone else's until their maker is signed in again (#1789)", async () => {
  // Someone else has signed in on the browser, which the page hasn't heard.
  let refused = true;
  const patch = vi.spyOn(api, "PATCH").mockImplementation((async () =>
    refused
      ? { error: { detail: "Whoever made this isn't signed in here any more." }, response: new Response(null, { status: 401 }) }
      : { data: { id: "s1", fight }, response: new Response(null, { status: 200 }) }) as never);
  const { result } = opened(WREN);
  act(() => {
    result.current.tick(fight, "c1", { attacked: "physical", by: 1 });
    result.current.tick(fight, "c1", { holding: true });
  });
  await act(() => vi.advanceTimersByTimeAsync(1000));
  // The second isn't tried once the first is refused.
  expect(patch).toHaveBeenCalledTimes(1);
  expect((patch.mock.calls[0]![1] as { headers?: object }).headers).toEqual({ "X-Horatio-For": WREN });
  expect(result.current.error).toBeNull();
  expect(result.current.ticks).toHaveLength(2);
  // One made meanwhile waits with them.
  act(() => result.current.tick(fight, "c1", { acted: true }));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(patch).toHaveBeenCalledTimes(1);
  expect(kept()).toHaveLength(3);

  refused = false;
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  // Each for the round it was made in; the attack was never counted, so no count is given for it.
  const round = { fight_id: "f1", turn: 1, round: 0, was: undefined };
  expect(patch.mock.calls.slice(1).map(([, init]) => (init as unknown as { body: unknown }).body)).toEqual([
    { attacked: "physical", by: 1, kept: round },
    { by: 1, holding: true, kept: round },
    { by: 1, acted: true, kept: round },
  ]);
  expect(kept()).toEqual([]);
});
