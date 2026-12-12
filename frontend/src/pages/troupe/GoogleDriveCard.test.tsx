import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { DriveOut } from "../../api/types";
import { page } from "../../navigate";
import { savedWords } from "./CycleExport";
import { GoogleDriveCard, googleOutcome } from "./GoogleDriveCard";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CONNECTED: DriveOut = {
  unavailable: null,
  needs: [],
  connected: true,
  account_email: "st@example.org",
  folder_name: "Horatio – Court of Ashes",
  folder_url: "https://drive.example/folder",
  connected_by: "Mara",
  connected_at: "2026-12-01T12:00:00Z",
  can_manage: false,
};

function draw(drive: DriveOut) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  client.setQueryData(["google-drive", "t1"], drive);
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <GoogleDriveCard troupeId="t1" />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("the troupe's Google Drive (#1430)", () => {
  it("shows an assistant storyteller the account and folder, with nothing to change", () => {
    draw(CONNECTED);
    expect(screen.getByText("st@example.org")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Horatio – Court of Ashes" }).getAttribute("href")).toBe("https://drive.example/folder");
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Connect/ })).toBeNull();
    expect(screen.getByText("Only storytellers change the connection or the folder.")).toBeTruthy();
  });

  it("lets a storyteller connect, going to Google's page", async () => {
    const post = vi.spyOn(api, "POST").mockResolvedValue({ data: { url: "https://accounts.google.com/o/oauth2/v2/auth?state=x" }, response: new Response(null, { status: 200 }) } as never);
    const load = vi.spyOn(page, "load").mockImplementation(() => {});
    draw({ ...CONNECTED, connected: false, account_email: null, folder_name: null, folder_url: null, connected_by: null, connected_at: null, can_manage: true });
    fireEvent.click(screen.getByRole("button", { name: "Connect Google Drive" }));
    await waitFor(() => expect(load).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?state=x"));
    expect(post).toHaveBeenCalledWith("/api/troupes/{troupe_id}/google-drive/connect", { params: { path: { troupe_id: "t1" } } });
  });

  it("asks a storyteller before disconnecting", () => {
    draw({ ...CONNECTED, can_manage: true });
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(screen.getByRole("region", { name: "Disconnect Google Drive?" }).textContent).toContain("The folder and its docs stay in Drive.");
  });

  it("says when the server isn't set up for it", () => {
    draw({ ...CONNECTED, connected: false, unavailable: "Google Drive isn't set up on this server.", can_manage: true });
    expect(screen.getByText(/Ask the custodian/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect Google Drive" })).toBeNull();
  });

  it("has words for what Google's page sent back", () => {
    expect(googleOutcome(null)).toBeNull();
    expect(googleOutcome("connected")).toContain("Google Drive is connected.");
    expect(googleOutcome("cancelled")).toBe("Connecting Google Drive was cancelled.");
    expect(googleOutcome("Horatio wasn't allowed to make files in that Google Drive.")).toBe(
      "Google Drive could not be connected: Horatio wasn't allowed to make files in that Google Drive.",
    );
  });

  it("says whether saving made a new doc, and why", () => {
    expect(savedWords({ created: false, notes: [] })).toBe("Saved to Google Drive: the same doc, updated. Drive keeps the old version in its history.");
    expect(savedWords({ created: true, notes: ["The doc from the last export was deleted."] })).toBe("Saved to Google Drive as a new doc. The doc from the last export was deleted.");
  });
});
