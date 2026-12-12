import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { TroupeOut } from "../api/types";
import { CustodianPage } from "../pages/custodian/CustodianPage";
import { WorkAsCustodian } from "../pages/troupe/OverviewTab";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeAll(() => {
  // jsdom has no modal dialogs of its own.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

const CUSTODIAN = { id: "u1", handle: "keeper", is_custodian: true };
const PLAYER = { id: "u2", handle: "player", is_custodian: false };
const OFF = { on: false, second_step: [] };
const ON = { on: true, reason: "Looking", ends_at: null, second_step: [] };
const TROUPE = { id: "t1", name: "Court of Ashes", archived: false, my_role: null } as unknown as TroupeOut;

/** Draws `ui` for `me`, with custodian access as `access` (undefined for anyone but the custodian, who never asks). */
function draw(ui: ReactNode, me: object, access?: object, path = "/") {
  vi.spyOn(api, "GET").mockImplementation((async (url: string) => {
    const data = url === "/api/auth/me" ? me : url === "/api/custodian-access" ? access : null;
    return { data, response: new Response(null, { status: 200 }) };
  }) as never);
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
  client.setQueryData(["me"], me);
  if (access) client.setQueryData(["custodian-access"], access);
  render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </MemoryRouter>,
  );
}

const custodianPage = (
  <Routes>
    <Route path="/custodian/*" element={<CustodianPage />} />
  </Routes>
);

describe("switching on custodian access from the Custodian page's menu (#1445)", () => {
  it("offers it while custodian access is off, opening the regular dialog", () => {
    draw(custodianPage, CUSTODIAN, OFF, "/custodian/nowhere");
    fireEvent.click(screen.getByRole("button", { name: "Switch on custodian access…" }));
    const dialog = screen.getByRole("dialog", { name: "Switch on custodian access" });
    expect(within(dialog).getByLabelText("Reason")).toHaveProperty("value", "");
    expect(within(dialog).getByLabelText("Your password")).toBeTruthy();
  });

  it("hides it while custodian access is on", () => {
    draw(custodianPage, CUSTODIAN, ON, "/custodian/nowhere");
    expect(screen.getByRole("heading", { name: "Custodian" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Switch on custodian access…" })).toBeNull();
  });
});

describe("working on a troupe as custodian, from its Overview (#1445)", () => {
  const button = () => screen.queryByRole("button", { name: "Work on this troupe as custodian…" });

  it("offers the custodian with access off the regular dialog, its reason the troupe", async () => {
    const posted = vi.spyOn(api, "POST").mockResolvedValue({ data: ON, response: new Response(null, { status: 200 }) } as never);
    draw(<WorkAsCustodian troupe={TROUPE} />, CUSTODIAN, OFF);
    expect(screen.getByText(/an hour after you last use it, and if you play in this troupe its lead is told/)).toBeTruthy();
    fireEvent.click(button()!);
    const dialog = screen.getByRole("dialog", { name: "Switch on custodian access" });
    const reason = within(dialog).getByLabelText("Reason");
    expect(reason).toHaveProperty("value", "Working on Court of Ashes");
    // Still theirs to change.
    fireEvent.change(reason, { target: { value: "Working on Court of Ashes: its XP" } });
    fireEvent.change(within(dialog).getByLabelText("Your password"), { target: { value: "hunter2" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Switch on" }));
    await waitFor(() =>
      expect(posted).toHaveBeenCalledWith("/api/custodian-access", { body: { reason: "Working on Court of Ashes: its XP", password: "hunter2" } }),
    );
  });

  it("offers it to the custodian who plays in or staffs the troupe below its lead", () => {
    draw(<WorkAsCustodian troupe={{ ...TROUPE, my_role: "storyteller" } as TroupeOut} />, CUSTODIAN, OFF);
    expect(button()).toBeTruthy();
  });

  it("hides it while custodian access is on", () => {
    draw(<WorkAsCustodian troupe={TROUPE} />, CUSTODIAN, ON);
    expect(button()).toBeNull();
    expect(screen.queryByText(/an hour after you last use it/)).toBeNull();
  });

  it("hides it from the custodian who is already the troupe's lead", () => {
    draw(<WorkAsCustodian troupe={{ ...TROUPE, my_role: "lead_storyteller" } as TroupeOut} />, CUSTODIAN, OFF);
    expect(button()).toBeNull();
  });

  it("hides it from anyone who isn't the custodian, staff or player", () => {
    draw(<WorkAsCustodian troupe={{ ...TROUPE, my_role: "storyteller" } as TroupeOut} />, PLAYER);
    expect(button()).toBeNull();
    cleanup();
    draw(<WorkAsCustodian troupe={TROUPE} />, PLAYER);
    expect(button()).toBeNull();
  });
});
