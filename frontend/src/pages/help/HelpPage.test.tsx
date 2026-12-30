import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { HelpPage } from "./HelpPage";

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  // Signed out.
  vi.spyOn(api, "GET").mockImplementation((async () => ({ error: { detail: "Sign in." }, response: new Response(null, { status: 401 }) })) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

function at(address: string) {
  window.history.replaceState(null, "", address);
  const router = createBrowserRouter([{ path: "/help", element: <HelpPage /> }]);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const box = () => screen.getByRole("searchbox", { name: "Search the manual" }) as HTMLInputElement;
const type = (letter: string) => fireEvent.change(box(), { target: { value: box().value + letter } });
const searched = () => new URLSearchParams(window.location.search).get("q");

describe("the manual's search box (#1726)", () => {
  it("keeps every letter typed before the page redraws", async () => {
    at("/help");
    await act(async () => [..."boon"].forEach(type));
    expect(box().value).toBe("boon");
    expect(searched()).toBe("boon");
  });

  it("is emptied, and the address with it", async () => {
    at("/help?q=boon");
    expect(box().value).toBe("boon");
    await act(async () => void fireEvent.change(box(), { target: { value: "" } }));
    expect(box().value).toBe("");
    expect(window.location.search).toBe("");
  });

  it("follows the address when a link or Back changes it", async () => {
    const router = at("/help?q=boon");
    await act(async () => type("s"));
    expect(searched()).toBe("boons");
    await act(async () => router.navigate("/help"));
    expect(box().value).toBe("");
    await act(async () => router.navigate("/help?q=calendar"));
    expect(box().value).toBe("calendar");
  });
});
