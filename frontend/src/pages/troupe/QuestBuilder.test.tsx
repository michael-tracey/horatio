import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { QuestsTab } from "./QuestsTab";

vi.mock("./QuestPage", () => ({ QuestPage: () => <p>The quest's page</p> }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Built = { request_id: string | null; approval_id: string | null; requirements: { options: unknown[] }[] };
let built: Built[] = [];

beforeEach(() => {
  built = [];
  const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
  vi.spyOn(api, "GET").mockImplementation((async (path: string) => {
    if (path.endsWith("/quest-requests")) return ok([{ id: "r1", kind: "custom", character_name: "Agnes", objective: "Find Miles' journal" }]);
    if (path.endsWith("/approvals"))
      return ok([{ id: "a1", character_id: "c1", character_name: "Agnes", quest_suggestion: { name: "Buy off Dark Fate", objective: "Agnes buys off Dark Fate.", category: "epic", difficulty: 2 } }]);
    return ok([]);
  }) as never);
  vi.spyOn(api, "POST").mockImplementation((async (_path: string, { body }: { body: Built }) => {
    built.push(body);
    return ok({ id: "q1" });
  }) as never);
});

async function show(search = "") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/troupes/t1/quests/new${search}`]}>
        <Routes>
          <Route path="/troupes/:troupeId/quests/*" element={<QuestsTab troupeId="t1" troupeName="Court" running />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("form", { name: "Build a quest" });
}

const fields = () => within(screen.getByRole("group", { name: "New requirement" }));
const type = (label: string, value: string) => fireEvent.change(fields().getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const build = () => fireEvent.submit(screen.getByRole("form", { name: "Build a quest" }));
const medicine = { kind: "trait", category: "skills", name: "Medicine", rating: 1, specialization: "" };

describe("a new quest's requirements (#1663)", () => {
  it.each([
    ["nothing", "", null, null],
    ["a quest request", "?request=r1", "r1", null],
    ["a merit or flaw request", "?approval=a1", null, "a1"],
  ])("builds one from %s with those added, but not one taken out", async (_from, search, request, approval) => {
    await show(search);
    expect(document.querySelector("form form")).toBeNull();
    type("Name", "Medicine");
    press("Add requirement");
    type("Kind", "text");
    type("Text", "A key to the cellar");
    press("Add requirement");
    screen.getByText(/It has 2 requirements so far\./);
    // Nothing is suggested here, so there is nothing to tell them from.
    expect(screen.queryByText(/\(added\)/)).toBeNull();
    press("Remove A key to the cellar");
    expect(document.activeElement).toBe(screen.getByRole("status"));

    build();
    await screen.findByText("The quest's page");
    expect(built).toHaveLength(1);
    expect(built[0]).toMatchObject({ request_id: request, approval_id: approval, requirements: [{ options: [medicine] }] });
  });

  it("counts them beside the book's guide, which follows the category and difficulty", async () => {
    await show();
    const said = () => screen.getByRole("status").textContent;
    expect(said()).toBe("The book gives this 1 requirement and 1 scenario. It has no requirements yet.");
    type("Name", "Medicine");
    press("Add requirement");
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "complex" } });
    fireEvent.change(screen.getByLabelText("Difficulty"), { target: { value: "2" } });
    expect(said()).toBe("The book gives this 4 requirements and 2 scenarios. It has 1 requirement so far.");
  });

  it("won't build without one filled in and not added, until it is added or cleared", async () => {
    await show();
    type("Name", "Medicine");
    build();
    expect(screen.getByRole("alert").textContent).toContain("This requirement isn't on the quest yet.");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add requirement" }));
    expect(built).toEqual([]);
    press("Clear");
    expect(screen.queryByRole("alert")).toBeNull();
    build();
    await waitFor(() => expect(built).toHaveLength(1));
    expect(built[0]!.requirements).toEqual([]);
  });
});
