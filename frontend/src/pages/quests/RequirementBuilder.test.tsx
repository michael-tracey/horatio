import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RequirementBuilder } from "./RequirementBuilder";

afterEach(cleanup);

/** The builder on a page that also reads something slow, which never answers a second time. */
function Page({ add }: { add: () => Promise<unknown> }) {
  useQuery({
    queryKey: ["slow"],
    queryFn: ({ client }) => (client.getQueryData(["slow"]) ? new Promise<string>(() => undefined) : "read"),
  });
  return <RequirementBuilder add={add} shows={[["quest", "q1"]]} />;
}

async function begin(add: () => Promise<unknown>) {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <Page add={add} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(client.getQueryData(["slow"])).toBe("read"));
  fireEvent.change(screen.getAllByRole("combobox")[0]!, { target: { value: "text" } });
  const words = screen.getAllByRole<HTMLInputElement>("textbox")[0]!;
  fireEvent.change(words, { target: { value: "A favour from the harpy" } });
  fireEvent.click(screen.getByRole("button", { name: "Add requirement" }));
}

const typed = () => screen.queryByDisplayValue("A favour from the harpy");

describe("a requirement added to a quest (#1757)", () => {
  it("empties its fields before the rest of the page is read again", async () => {
    await begin(async () => null);
    await waitFor(() => expect(typed()).toBeNull());
  });

  it("keeps what was typed when it is refused, and says why", async () => {
    await begin(() => Promise.reject(new Error("The quest is closed.")));
    expect(await screen.findByText("The quest is closed.")).toBeTruthy();
    expect(typed()).toBeTruthy();
  });
});
