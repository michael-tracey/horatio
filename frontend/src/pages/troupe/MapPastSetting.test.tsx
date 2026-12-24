import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { TroupeOut } from "../../api/types";
import { MapPastSetting } from "./MapPastSetting";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const troupe = { id: "t1", map_past: false } as TroupeOut;
const show = (over: Partial<TroupeOut>, canEdit: boolean) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <MapPastSetting troupe={{ ...troupe, ...over }} canEdit={canEdit} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("looking back through the map, in Setup (#1640)", () => {
  it("is let to players, saying what they will see for the first time", async () => {
    const patch = vi.spyOn(api, "PATCH").mockResolvedValue({ data: troupe, response: new Response(null, { status: 200 }) } as never);
    show({}, true);
    expect(screen.getByText(/They will see, for the first time, public domain claims that have ended/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Let players look back through the map/));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/troupes/{troupe_id}", { params: { path: { troupe_id: "t1" } }, body: { map_past: true } }));
  });

  it("is only read by who can't change it", () => {
    show({}, false);
    expect(screen.getByText("Only staff can look back through the map.")).toBeTruthy();
    cleanup();
    show({ map_past: true }, false);
    expect(screen.getByText("Players can look back through the map.")).toBeTruthy();
  });
});
