import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { useModifiers } from "./useModifiers";

const ROSA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WREN = "11111111-1111-4111-8111-111111111111";
const ROOK = "22222222-2222-4222-8222-222222222222";
const fame = { id: "m1", label: "Fame", amount: 1, pools: "social", when: "", on: true };

/** The modifiers as whoever is signed in opens them. */
function opened(who: string) {
  const client = new QueryClient();
  client.setQueryData(["me"], { id: who });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, ...renderHook(() => useModifiers(ROSA), { wrapper }) };
}

const noAnswer = () => vi.spyOn(api, "GET").mockImplementation((() => new Promise(() => {})) as never);

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows the modifiers kept on the device to whoever they were kept for, and to no one else (#1789)", async () => {
  vi.spyOn(api, "GET").mockImplementation((async () => ({ data: [fame], response: new Response(null, { status: 200 }) })) as never);
  const first = opened(WREN);
  await waitFor(() => expect(first.result.current.modifiers).toEqual([fame]));
  first.unmount();

  noAnswer();
  const other = opened(ROOK);
  expect(other.result.current.modifiers).toEqual([]);
  other.unmount();
  expect(opened(WREN).result.current.modifiers).toEqual([fame]);
});

it("doesn't keep an answer that comes once someone else is signed in (#1789)", async () => {
  let answer = (_: unknown) => {};
  vi.spyOn(api, "GET").mockImplementation((() => new Promise((done) => (answer = done))) as never);
  const { client, result } = opened(WREN);
  act(() => void client.setQueryData(["me"], { id: ROOK }));
  await act(async () => answer({ data: [fame], response: new Response(null, { status: 200 }) }));
  await waitFor(() => expect(result.current.modifiers).toEqual([fame]));
  expect(localStorage.length).toBe(0);
});

it("still shows modifiers kept before they said whose they are (#1789)", () => {
  localStorage.setItem(`horatio.play.modifiers.${ROSA}`, JSON.stringify([fame]));
  noAnswer();
  expect(opened(WREN).result.current.modifiers).toEqual([fame]);
});
