import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlickeringLogo, HomeLink, TAP_LIT_MS } from "./Logo";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.documentElement.removeAttribute("data-theme");
});

/** Show a theme as index.html or useTheme would, and let the logos see it (they watch <html>). */
const showTheme = (theme: string | null) =>
  act(async () => {
    if (theme) document.documentElement.setAttribute("data-theme", theme);
    else document.documentElement.removeAttribute("data-theme");
    await Promise.resolve();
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

describe("the header's mark in each theme (#1338)", () => {
  const pictures = (link: HTMLElement) => [...link.querySelectorAll("img")].map((img) => img.getAttribute("src"));

  it("is the theme's logo, and follows a change of theme as it shows", async () => {
    const { link } = show();
    expect(pictures(link)).toEqual(["/mark-flames.png", "/mark-skull.png"]);
    await showTheme("raven");
    expect(pictures(link)).toEqual(["/raven-mark-lit.png", "/raven-mark-rest.png"]);
    expect(link.querySelector(".header-mark")!.getAttribute("data-logo")).toBe("raven");
    await showTheme("ultragoth");
    expect(pictures(link)).toEqual(["/mark-flames.png", "/mark-skull.png"]);
    expect(link.querySelector(".header-mark")!.getAttribute("data-logo")).toBe("skull");
    await showTheme(null);
    expect(pictures(link)).toEqual(["/mark-flames.png", "/mark-skull.png"]);
  });

  it("is the theme's from the start, as index.html set it", async () => {
    await showTheme("raven");
    const { link, mark } = show();
    expect(pictures(link)).toEqual(["/raven-mark-lit.png", "/raven-mark-rest.png"]);
    // Its stars come out as the flames do.
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(mark()).toBe("lit");
  });

  it("is the goblet in Goblet, and the candles stand lit beside it (#1339)", async () => {
    await showTheme("goblet");
    const { link, mark } = show();
    expect(pictures(link)).toEqual(["/goblet-mark-lit.png", "/goblet-mark-rest.png"]);
    expect(link.querySelector(".header-mark")!.getAttribute("data-logo")).toBe("goblet");
    expect(mark()).toBe("rest");
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(mark()).toBe("lit");
  });

  it("is Dark's skull for a theme it doesn't know, such as the sunrise's", async () => {
    await showTheme("light");
    const { link } = show();
    expect(pictures(link)).toEqual(["/mark-flames.png", "/mark-skull.png"]);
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

  it("is the raven in Raven, its glints behind it (#1338)", async () => {
    await showTheme("raven");
    const { container } = render(<FlickeringLogo className="w-24" />);
    expect(container.querySelector(".flickering-logo")!.getAttribute("data-logo")).toBe("raven");
    const [glints, raven] = [...container.querySelectorAll("img")] as [HTMLImageElement, HTMLImageElement];
    expect(glints.getAttribute("src")).toBe("/raven-logo-glints.webp");
    expect(glints.className).toBe("logo-flames");
    expect(raven.getAttribute("src")).toBe("/raven-logo-still.webp");
    await showTheme(null);
    expect(container.querySelector("img")!.getAttribute("src")).toBe("/logo-flames.webp");
  });

  it("is the goblet in Goblet, its flames behind it (#1339)", async () => {
    await showTheme("goblet");
    const { container } = render(<FlickeringLogo className="w-24" />);
    expect(container.querySelector(".flickering-logo")!.getAttribute("data-logo")).toBe("goblet");
    const [flames, goblet] = [...container.querySelectorAll("img")] as [HTMLImageElement, HTMLImageElement];
    expect(flames.getAttribute("src")).toBe("/goblet-logo-flames.webp");
    expect(flames.className).toBe("logo-flames");
    expect(goblet.getAttribute("src")).toBe("/goblet-logo-still.webp");
    for (const img of [flames, goblet]) expect(img.getAttribute("alt")).toBe("");
  });
});
