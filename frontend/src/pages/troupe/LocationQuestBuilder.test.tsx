import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { LocationQuestBuilder } from "./LocationQuestBuilder";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const empathy = { kind: "trait", category: "skills", name: "Empathy", rating: 2, specialization: "" };
const seller = { kind: "text", text: "A willing seller" };
const guards = { kind: "text", text: "A way past the guards" };
let built: { requirements: { options: unknown[] }[] }[] = [];

beforeEach(() => {
  built = [];
  const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
  vi.spyOn(api, "GET").mockImplementation((async (path: string) => {
    if (path.endsWith("/catalogue")) return ok({ qualities: [] });
    if (path.endsWith("/quest-characters")) return ok([{ id: "c1", name: "Agnes" }]);
    return ok({ id: "l1", name: "Ruby's Bar", kind: "standard", rating: 2, qualities: [] });
  }) as never);
  vi.spyOn(api, "POST").mockImplementation((async (path: string, { body }: { body: never }) => {
    if (path.endsWith("/location-quests")) {
      built.push(body);
      return ok({ id: "q1" });
    }
    const kind = (body as { change: { kind: string } }).change.kind;
    return ok({
      category: "complex",
      category_note: "",
      difficulty: 2,
      modifiers: [{ reason: "Rating 2", amount: 2 }],
      suggestions:
        kind === "infiltrate"
          ? [{ source: "Guards", options: [guards], label: "A way past the guards" }]
          : [
              { source: "Hangout", options: [empathy], label: "Empathy 2" },
              { source: "its quest requirements", options: [seller], label: "A willing seller" },
            ],
      fewer: [],
      refusal: null,
      change: "control passes to its leader",
    });
  }) as never);
});

async function show() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/new"]}>
        <Routes>
          <Route path="/new" element={<LocationQuestBuilder troupeId="t1" locationId="l1" />} />
          <Route path="*" element={<p>The quest's page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("checkbox", { name: /Empathy 2/ });
}

const fields = () => within(screen.getByRole("group", { name: "New requirement" }));
const type = (label: string, value: string, n = 0) => fireEvent.change(fields().getAllByLabelText(label)[n]!, { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const build = () => fireEvent.submit(screen.getByRole("form", { name: "Build a location quest" }));

describe("a location quest's own requirements (#1654)", () => {
  it("builds the quest with those ticked and those added, but not one taken out", async () => {
    await show();
    expect(document.querySelector("form form")).toBeNull();
    screen.getByText("The book gives this 4 requirements and 2 scenarios. It has 2 requirements so far.");
    fireEvent.click(screen.getByRole("checkbox", { name: /A willing seller/ }));

    type("Name", "Medicine");
    type("Rating", "3");
    press("Add an alternative");
    type("Name", "Science", 1);
    type("Specialisation", "Biology", 1);
    press("Add requirement");
    type("Kind", "text");
    type("Text", "A key to the cellar");
    press("Add requirement");
    screen.getByText(/It has 3 requirements so far/);
    press("Remove A key to the cellar");
    screen.getByText(/It has 2 requirements so far/);
    expect(document.activeElement).toBe(screen.getByRole("status"));
    screen.getByText("Medicine 3 or Science (Biology)");

    build();
    await screen.findByText("The quest's page");
    expect(built[0]!.requirements).toEqual([
      { options: [empathy] },
      {
        options: [
          { kind: "trait", category: "skills", name: "Medicine", rating: 3, specialization: "" },
          { kind: "trait", category: "skills", name: "Science", rating: 1, specialization: "Biology" },
        ],
      },
    ]);
  });

  it("keeps them, and one begun, when the change, leader or category does", async () => {
    await show();
    type("Name", "Medicine");
    press("Add requirement");
    type("Name", "Half typed");
    fireEvent.change(screen.getByLabelText("What the quest does"), { target: { value: "infiltrate" } });
    await screen.findByRole("checkbox", { name: /A way past the guards/ });
    expect(screen.queryByRole("checkbox", { name: /Empathy/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("Leader"), { target: { value: "c1" } });
    fireEvent.change(await screen.findByLabelText("Category"), { target: { value: "epic" } });
    screen.getByText("Medicine 1");
    screen.getByText("The book gives this 6 requirements and 4 scenarios. It has 2 requirements so far.");
    expect((fields().getByLabelText("Name") as HTMLInputElement).value).toBe("Half typed");
  });

  it("adds on Enter without building, and says what is missing", async () => {
    await show();
    // fireEvent answers false when the key's own act, sending the form, was stopped.
    expect(fireEvent.keyDown(fields().getByLabelText("Name"), { key: "Enter" })).toBe(false);
    expect(screen.getByRole("alert").textContent).toBe("Name the trait.");
    type("Name", "Medicine");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fireEvent.keyDown(fields().getByLabelText("Name"), { key: "Enter" })).toBe(false);
    screen.getByText("Medicine 1");
    expect(document.activeElement).toBe(fields().getByLabelText("Kind"));
    expect(built).toEqual([]);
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
    expect(built[0]!.requirements).toEqual([{ options: [empathy] }, { options: [seller] }]);
  });
});
