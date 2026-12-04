import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlickeringLogo, HomeLink, TAP_LIT_MS } from "./Logo";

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
  it("is the bare skull at rest, its flames lit while a mouse points at it", () => {
    const { link, mark } = show();
    expect(mark()).toBe("rest");
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(mark()).toBe("lit");
    fireEvent.pointerLeave(link, { pointerType: "mouse" });
    expect(mark()).toBe("rest");
  });

  it("goes home when clicked, as ever, lighting nothing more", () => {
    const { link, mark } = show();
    expect(link.getAttribute("href")).toBe("/");
    fireEvent.pointerDown(link, { pointerType: "mouse" });
    fireEvent.click(link);
    expect(screen.getByText("Home")).toBeTruthy();
    expect(mark()).toBe("rest");
  });

  it("lights its flames for a moment when tapped, as it goes home; a touch alone has no hover", () => {
    const { link, mark } = show();
    fireEvent.pointerEnter(link, { pointerType: "touch" });
    expect(mark()).toBe("rest");
    fireEvent.pointerDown(link, { pointerType: "touch" });
    fireEvent.click(link);
    expect(mark()).toBe("lit");
    expect(screen.getByText("Home")).toBeTruthy();
    act(() => vi.advanceTimersByTime(TAP_LIT_MS));
    expect(mark()).toBe("rest");
  });
});

describe("the sign-in page's logo", () => {
  it("is the skull over its flames, a picture only", () => {
    const { container } = render(<FlickeringLogo className="w-24" />);
    const [flames, skull] = [...container.querySelectorAll("img")] as [HTMLImageElement, HTMLImageElement];
    expect(flames.getAttribute("src")).toBe("/logo-flames.webp");
    expect(flames.className).toBe("logo-flames");
    expect(skull.getAttribute("src")).toBe("/logo-skull.webp");
    for (const img of [flames, skull]) expect(img.getAttribute("alt")).toBe("");
  });
});
