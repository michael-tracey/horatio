import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { TroupeOut } from "../../api/types";
import { ToastProvider } from "../../components/Toast";
import { abbreviationFromName, NameSetting, sameName } from "./RenameTroupe";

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

const TROUPE = {
  id: "t1",
  name: "Court of Ashes",
  abbreviation: "CoA",
  abbreviation_set: null,
  abbreviation_default: "CoA",
  former_names: [],
  archived: false,
  my_role: "lead_storyteller",
} as unknown as TroupeOut;

const OTHERS = [TROUPE, { id: "t2", name: "Lords of the Night" }] as TroupeOut[];

function draw(troupe: TroupeOut = TROUPE) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
  client.setQueryData(["me"], { is_custodian: false });
  client.setQueryData(["troupes", "names"], OTHERS);
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <NameSetting troupe={troupe} />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return screen.getByRole("region", { name: "Name" });
}

describe("renaming a troupe (#1405)", () => {
  it("offers to keep an abbreviation only when it is made from the name", () => {
    expect(abbreviationFromName(TROUPE)).toBe(true);
    expect(abbreviationFromName({ ...TROUPE, abbreviation_set: "Ashes" })).toBe(false);
    // Its initials clash with another troupe's, so it goes by its name.
    expect(abbreviationFromName({ ...TROUPE, abbreviation_default: "Court of Ashes" })).toBe(false);
  });

  it("finds another troupe with the same name, in any case, but not the troupe itself", () => {
    expect(sameName(" lords of the NIGHT ", TROUPE, OTHERS)).toBe("Lords of the Night");
    expect(sameName("Court of Ashes", TROUPE, OTHERS)).toBeNull();
    expect(sameName("Court of Embers", TROUPE, OTHERS)).toBeNull();
    expect(sameName("  ", TROUPE, OTHERS)).toBeNull();
  });

  it("shows other staff the name and its former ones, read-only", () => {
    const card = draw({ ...TROUPE, my_role: "storyteller", former_names: ["Lords of Ash"] });
    expect(within(card).queryByRole("button", { name: "Rename…" })).toBeNull();
    expect(card.textContent).toContain("Court of Ashes");
    expect(card.textContent).toContain("Formerly Lords of Ash.");
    expect(card.textContent).toContain("The troupe's lead storyteller renames it.");
  });

  it("lets the lead rename it, warning of a name another troupe has and keeping the abbreviation when asked", async () => {
    const saved = vi.spyOn(api, "PATCH").mockResolvedValue({ data: TROUPE, response: new Response(null, { status: 200 }) } as never);
    const card = draw();
    fireEvent.click(within(card).getByRole("button", { name: "Rename…" }));
    const dialog = screen.getByRole("dialog", { name: "Rename Court of Ashes" });
    const box = within(dialog).getByRole("textbox", { name: "New name" });
    const rename = within(dialog).getByRole("button", { name: "Rename" }) as HTMLButtonElement;
    // The same name renames nothing.
    expect(rename.disabled).toBe(true);
    expect(dialog.textContent).toContain("says “Formerly Court of Ashes” for 90 days");

    fireEvent.change(box, { target: { value: "lords of the night" } });
    expect(dialog.textContent).toContain("Another troupe is called Lords of the Night already.");
    expect(rename.disabled).toBe(false);

    fireEvent.change(box, { target: { value: " Court of Embers " } });
    expect(dialog.textContent).not.toContain("Another troupe is called");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Keep “CoA” as its abbreviation" }));
    fireEvent.click(rename);
    await waitFor(() =>
      expect(saved).toHaveBeenCalledWith("/api/troupes/{troupe_id}", {
        params: { path: { troupe_id: "t1" } },
        body: { name: "Court of Embers", abbreviation: "CoA" },
      }),
    );
  });

  it("says an abbreviation the lead set stays, and sends the name alone", async () => {
    const saved = vi.spyOn(api, "PATCH").mockResolvedValue({ data: TROUPE, response: new Response(null, { status: 200 }) } as never);
    const card = draw({ ...TROUPE, abbreviation: "Ashes", abbreviation_set: "Ashes" });
    fireEvent.click(within(card).getByRole("button", { name: "Rename…" }));
    const dialog = screen.getByRole("dialog", { name: "Rename Court of Ashes" });
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(dialog.textContent).toContain("Its abbreviation, Ashes, stays as it is.");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "New name" }), { target: { value: "Court of Embers" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(() =>
      expect(saved).toHaveBeenCalledWith("/api/troupes/{troupe_id}", { params: { path: { troupe_id: "t1" } }, body: { name: "Court of Embers" } }),
    );
  });
});
