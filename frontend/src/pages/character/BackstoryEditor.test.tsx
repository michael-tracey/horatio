import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { BackstoryOut } from "../../api/types";
import { LazyPages } from "../../staleBuild";
import { BackstoryEditor } from "./BackstoryEditor";

// jsdom can't type in the formatted editor.
vi.mock("./RichEditor", () => ({
  default: ({ initial, onChange, label }: { initial: string; onChange: (text: string) => void; label: string }) => (
    <textarea aria-label={label} defaultValue={initial} onChange={(e) => onChange(e.target.value)} />
  ),
}));

// While `lost`, its file doesn't load.
const editor = vi.hoisted(() => ({ lost: false }));
vi.mock("../../staleBuild", async (original) => {
  const actual = await original<typeof import("../../staleBuild")>();
  const lost = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: http://localhost/assets/RichEditor.js"));
  const lazyPart: typeof actual.lazyPart = (load, loading) => actual.lazyPart(() => (editor.lost ? lost() : load()), loading);
  return { ...actual, lazyPart };
});

const backstory = { text: "Born in Hull.", version: 1, draft: null, edited_sets: [] } as unknown as BackstoryOut;

beforeEach(() => {
  editor.lost = true;
  localStorage.clear();
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  // The draft's save never answers: what is typed is only here.
  vi.spyOn(api, "PUT").mockImplementation((() => new Promise(() => {})) as never);
  // React says what it caught.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const click = (name: string, role = "button") => act(async () => void fireEvent.click(screen.getByRole(role, { name })));
const words = (label: string) => (screen.getByLabelText(label) as HTMLTextAreaElement).value;

it("keeps the page, and what was typed, when the text editor's file is lost (#1687)", async () => {
  localStorage.setItem("horatio.backstory.view", "markdown");
  const page = (
    <LazyPages>
      <BackstoryEditor characterId="mara" backstory={backstory} onDone={() => {}} />
    </LazyPages>
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={createMemoryRouter([{ path: "/", element: page }])} />
    </QueryClientProvider>,
  );
  const MARKDOWN = "Your backstory, in Markdown";
  const typed = "Born in Hull, and drowned there.";
  fireEvent.change(screen.getByLabelText(new RegExp(MARKDOWN)), { target: { value: typed } });
  await click("Formatted", "radio");
  expect((await screen.findByRole("alert")).textContent).toContain("This part of the page couldn't load. Check your connection, then try again.");
  // The rest of the page is there, and the words, in Markdown.
  expect(screen.getByRole("button", { name: "Submit the backstory" })).toBeTruthy();
  await click("Markdown", "radio");
  expect((screen.getByLabelText(new RegExp(MARKDOWN)) as HTMLTextAreaElement).value).toBe(typed);
  await click("Formatted", "radio");
  await screen.findByRole("alert");
  editor.lost = false;
  await click("Try again");
  await screen.findByLabelText("Your backstory");
  expect(words("Your backstory")).toBe(typed);
  expect(screen.queryByRole("alert")).toBeNull();
});
