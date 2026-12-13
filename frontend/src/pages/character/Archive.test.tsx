import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeletionPreviewOut } from "../../api/types";
import { DeletionChoices, linkLine } from "./Archive";

afterEach(cleanup);

const links: DeletionPreviewOut["links"] = [
  { outcome: "ended", label: "its assignment to a narrator or a player", count: 1, names: ["Nadia"] },
  { outcome: "removed", label: "its sheet", count: 12, names: [] },
  { outcome: "kept", label: "boons it owes", count: 2, names: ["Agnes", "Bram"] },
  { outcome: "kept", label: "ghouls it is domitor to", count: 1, names: ["Renfield"] },
];

function show(preview: Partial<DeletionPreviewOut>) {
  const calls = { archive: vi.fn(), remove: vi.fn(), cancel: vi.fn() };
  render(
    <DeletionChoices
      name="Archibald"
      preview={{ links, can_delete: true, can_archive: true, ...preview }}
      pending={false}
      error={null}
      onArchive={calls.archive}
      onDelete={calls.remove}
      onCancel={calls.cancel}
    />,
  );
  return calls;
}

describe("the NPC delete dialog", () => {
  it("lists each link under what deleting does to it, in order, leaving out empty groups", () => {
    show({});
    const groups = screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"));
    expect(groups).toEqual(["Removed with it", "Kept, with its name", "Ended, and they're told"]);
    const kept = screen.getByRole("region", { name: "Kept, with its name" });
    expect(kept.textContent).toContain("Boons it owes (2): Agnes, Bram");
    expect(kept.textContent).toContain("Ghouls it is domitor to (1): Renfield");
    expect(screen.getByRole("region", { name: "Removed with it" }).textContent).toContain("Its sheet (12)");
  });

  it("offers Archive instead as the default, beside Delete for good and Cancel", () => {
    const calls = show({});
    const archive = screen.getByRole("button", { name: "Archive instead" });
    expect(document.activeElement).toBe(archive);
    fireEvent.click(archive);
    expect(calls.archive).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Delete Archibald for good" }));
    expect(calls.remove).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(calls.cancel).toHaveBeenCalledOnce();
  });

  it("shows an assistant storyteller only Archive, and who can delete", () => {
    show({ can_delete: false });
    expect(screen.queryByRole("button", { name: /for good/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Archive instead" })).toBeTruthy();
    expect(screen.getByText("Only the troupe's lead storyteller and storytellers can delete an NPC.")).toBeTruthy();
  });

  it("offers no Archive for one already archived", () => {
    show({ can_archive: false });
    expect(screen.queryByRole("button", { name: "Archive instead" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete Archibald for good" })).toBeTruthy();
  });

  it("says when there are more than the names it gives", () => {
    expect(linkLine({ outcome: "kept", label: "boons it holds", count: 5, names: ["A", "B", "C"] })).toBe("Boons it holds (5): A, B, C, …");
    expect(linkLine({ outcome: "kept", label: "boons it holds", count: 3, names: ["A"] })).toBe("Boons it holds (3): A");
  });
});
