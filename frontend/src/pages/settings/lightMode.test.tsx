// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { Me } from "../../api/types";
import { ToastProvider } from "../../components/Toast";
import { DEFAULT_PREFERENCES } from "../../hooks";
import { keepTaps } from "../../offline/keep";
import { keepNotepad } from "../play/notepad";
import { PreferencesPage } from "./PreferencesPage";

const startSunrise = vi.hoisted(() => vi.fn());
vi.mock("../../components/Sunrise", () => ({ startSunrise }));

const ROSA = "0193f1c2-7a6b-7c3d-8e9f-0a1b2c3d4e5f";
const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.spyOn(api, "GET").mockReturnValue(new Promise(() => {}) as never);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  startSunrise.mockReset();
  vi.restoreAllMocks();
});

function chooseLight() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["me"], { id: ME, handle: "wren", display_name: "Wren", preferences: DEFAULT_PREFERENCES } as Me);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ToastProvider>
          <PreferencesPage />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("radio", { name: "Light" }));
}

describe("choosing light mode, which signs the person out", () => {
  it("waits for a notepad of theirs not yet saved (#1770)", async () => {
    keepNotepad(ROSA, ME, { text: "Owes Mara", name: "Rosa" });
    chooseLight();
    expect(await screen.findByText("Not yet: what you wrote in Rosa's notepad hasn't been saved.")).toBeTruthy();
    expect(startSunrise).not.toHaveBeenCalled();
  });

  it("waits for taps of theirs", async () => {
    keepTaps(ROSA, ME, [{ id: "a" }, { id: "b" }]);
    chooseLight();
    expect(await screen.findByText("Not yet: 2 taps haven't been sent.")).toBeTruthy();
    expect(startSunrise).not.toHaveBeenCalled();
  });

  it("doesn't wait for someone else's taps or notepad (#1782)", () => {
    keepTaps(ROSA, OTHER, [{ id: "a" }]);
    keepNotepad(ROSA, OTHER, { text: "Owes Mara", name: "Rosa" });
    chooseLight();
    expect(startSunrise).toHaveBeenCalledTimes(1);
  });
});
