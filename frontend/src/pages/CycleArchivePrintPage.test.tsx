import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ArchiveCharacterOut, CycleArchiveOut } from "../api/types";
import { Archive } from "./CycleArchivePrintPage";

afterEach(cleanup);

const ARCHIVE: CycleArchiveOut = {
  troupe: "Lords of the Night",
  cycle: "October 2026",
  status: "closed",
  opened_at: "2026-10-01T18:00:00Z",
  closes_at: "2026-10-14T18:00:00Z",
  grace_ends_at: "2026-10-16T18:00:00Z",
  closed_at: null,
  exported_at: "2026-10-20T18:00:00Z",
  include_unanswered: true,
  participants: 2,
  actions: 2,
  written: 1,
  waiting: 1,
  left_out: 0,
  characters: [
    {
      name: "Agnes",
      npc: false,
      submitted: true,
      late: true,
      left_out: 0,
      actions: [
        { question: "Downtime action", label: "Feed", answer: "Feed at the docks", response: "Æthelflæd’s “gift” 🦇\nA second line." },
        { question: "Nominations?", label: "Question", answer: "Vera, for courtesy", response: null },
      ],
    },
    { name: "Zoë", npc: false, submitted: false, late: false, left_out: 0, actions: [] },
  ],
};

function draw(archive: CycleArchiveOut) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Archive archive={archive} />
    </QueryClientProvider>,
  );
}

describe("the print view of a cycle's archive (#1430)", () => {
  it("shows each response, and marks those still waiting", () => {
    draw(ARCHIVE);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Lords of the Night: October 2026");
    expect(screen.getByText("2 participants · 2 actions · 1 written · 1 waiting")).toBeTruthy();
    const agnes = within(screen.getByRole("region", { name: "Agnes" }));
    expect(agnes.getByText("Submitted late.")).toBeTruthy();
    expect(agnes.getByText(/Æthelflæd’s “gift” 🦇/).textContent).toBe("Æthelflæd’s “gift” 🦇\nA second line.");
    expect(agnes.getAllByText("Waiting")).toHaveLength(1);
    expect(agnes.getByText("Not answered yet.")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Zoë" })).getByText("No downtime submitted.")).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("says how many unanswered actions it left out", () => {
    const [agnes, zoe] = ARCHIVE.characters as [ArchiveCharacterOut, ArchiveCharacterOut];
    draw({
      ...ARCHIVE,
      include_unanswered: false,
      left_out: 1,
      characters: [{ ...agnes, actions: agnes.actions.slice(0, 1), left_out: 1 }, zoe],
    });
    expect(screen.getByRole("note").textContent).toBe("1 unanswered action is left out of this export.");
    expect(screen.getByText("1 unanswered action left out.")).toBeTruthy();
    expect(screen.queryByText("Waiting")).toBeNull();
  });
});
