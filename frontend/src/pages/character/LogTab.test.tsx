import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { TimelineGame } from "../../api/types";
import { CharacterLogTab } from "./LogTab";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const GAME: TimelineGame = {
  id: "g1",
  troupe_id: "t",
  troupe_name: "Long Vigil",
  starts_at: "2026-12-12T15:00:00Z",
  ends_at: "2026-12-12T19:00:00Z",
  venue: null,
};

/** The timeline answers every page alike: one change, after the one game; anything else is a 404. */
function answering() {
  vi.spyOn(api, "GET").mockImplementation((async (path: string) => {
    if (path !== "/api/characters/{character_id}/timeline") return { error: { detail: "No such thing." }, response: new Response(null, { status: 404 }) };
    const data = {
      entries: [
        {
          id: "e1",
          at: "2026-12-12T20:00:00Z",
          action: "trait.bought",
          message: "raised Perpetua's Investigation from 1 to 2 (2 XP).",
          actor_id: null,
          actor_name: null,
          character_id: "c1",
          character_name: "Perpetua",
          player_id: null,
          player_name: null,
          data: {},
          game_id: "g1",
          change: null,
        },
      ],
      kinds: [
        { key: "xp", label: "XP" },
        { key: "troupes", label: "Troupes" },
      ],
      games: [GAME],
      created_at: "2026-12-01T12:00:00Z",
      next: null,
    };
    return { data, response: new Response(null, { status: 200 }) };
  }) as never);
}

describe("the character log's address (#1440)", () => {
  it("keeps Everything when a jump comes before the page has redrawn for it", async () => {
    answering();
    window.history.replaceState(null, "", "/characters/c1/log?kind=xp&kind=troupes");
    const router = createBrowserRouter([{ path: "/characters/:id/log", element: <CharacterLogTab characterId="c1" /> }]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const everything = await screen.findByRole("button", { name: "Everything" });
    const jump = screen.getByLabelText("Jump to");
    // Both before React Router draws the first: it draws a change of address in a transition.
    await act(async () => {
      fireEvent.click(everything);
      fireEvent.change(jump, { target: { value: "game:g1" } });
    });
    const now = new URLSearchParams(window.location.search);
    expect(now.getAll("kind")).toEqual([]);
    expect(now.get("game")).toBe("g1");
  });
});
