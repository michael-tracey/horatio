import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeLink, TURN_MS } from "./HeaderMark";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function show() {
  render(
    <MemoryRouter initialEntries={["/troupes"]}>
      <HomeLink className="" />
      <Routes>
        <Route path="/" element={<p>Home</p>} />
        <Route path="/troupes" element={<p>Troupes</p>} />
      </Routes>
    </MemoryRouter>,
  );
  const link = screen.getByRole("link", { name: "Horatio" });
  return { link, mark: () => link.querySelector(".header-mark")!.getAttribute("data-mark") };
}

describe("the header's mark (#1232)", () => {
  it("is the bare skull at rest, in its flames while a mouse points at it", () => {
    const { link, mark } = show();
    expect(mark()).toBe("rest");
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(mark()).toBe("flames");
    fireEvent.pointerLeave(link, { pointerType: "mouse" });
    expect(mark()).toBe("rest");
  });

  it("lights no flames for a touch, which has no hover", () => {
    const { link, mark } = show();
    fireEvent.pointerEnter(link, { pointerType: "touch" });
    expect(mark()).toBe("rest");
  });

  it("turns when clicked, still going home, and turns back once, however often it's clicked", () => {
    const { link, mark } = show();
    expect(link.getAttribute("href")).toBe("/");
    fireEvent.click(link);
    expect(mark()).toBe("turned");
    expect(screen.getByText("Home")).toBeTruthy();
    // A second click during the turn doesn't start it again.
    act(() => vi.advanceTimersByTime(TURN_MS - 500));
    fireEvent.click(link);
    act(() => vi.advanceTimersByTime(500));
    expect(mark()).toBe("rest");
  });

  it("turns back to its flames when the mouse is still on it", () => {
    const { link, mark } = show();
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    fireEvent.click(link);
    expect(mark()).toBe("turned");
    act(() => vi.advanceTimersByTime(TURN_MS));
    expect(mark()).toBe("flames");
  });
});
