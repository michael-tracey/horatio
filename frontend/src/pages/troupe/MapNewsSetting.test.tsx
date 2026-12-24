import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { TroupeOut } from "../../api/types";
import { MapNewsSetting } from "./MapNewsSetting";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const troupe = { id: "t1", map_news: false, map_news_days: 90 } as TroupeOut;
const show = (over: Partial<TroupeOut>, canEdit: boolean) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <MapNewsSetting troupe={{ ...troupe, ...over }} canEdit={canEdit} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("news on the map, in Setup (#1639)", () => {
  it("is switched on, with the days a story fades over", async () => {
    const patch = vi.spyOn(api, "PATCH").mockResolvedValue({ data: troupe, response: new Response(null, { status: 200 }) } as never);
    show({}, true);
    fireEvent.click(screen.getByLabelText(/Show news stories on the map/));
    fireEvent.change(screen.getByLabelText("Days a story fades over"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/troupes/{troupe_id}", { params: { path: { troupe_id: "t1" } }, body: { map_news: true, map_news_days: 30 } }));
  });

  it("is only read by who can't change it", () => {
    show({}, false);
    expect(screen.getByText("News stories don't show on the map.")).toBeTruthy();
    cleanup();
    show({ map_news: true }, false);
    expect(screen.getByText("News stories show on the map, fading over 90 days.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});
