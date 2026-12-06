import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HeadingName } from "./HeadingName";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const NAME = "Featherstonehaugh-Cholmondeley";

/** A 320px page with 16px either side, the name starting at its left: 288px of room. Its
 * longest word, unbroken, is `longest` wide. */
function layout(longest: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const box = (left: number, width: number) => ({ left, right: left + width, width, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;
    if (this.tagName === "MAIN") return box(0, 320);
    if (this.hasAttribute("data-name")) return box(0, longest);
    return box(16, 100);
  });
}

function heading(name: string, short: string) {
  render(
    <main style={{ paddingRight: "16px" }}>
      <h1>
        <HeadingName short={short}>{name}</HeadingName>
      </h1>
    </main>,
  );
  return screen.getByRole("heading", { level: 1 });
}

describe("HeadingName", () => {
  it("shows the whole name where its longest word fits", () => {
    layout(200);
    const h1 = heading(NAME, "FC");
    expect(h1.textContent).toBe(NAME);
    expect(screen.getByRole("heading", { name: NAME })).toBe(h1);
    expect(screen.queryByText("FC")).toBeNull();
  });

  it("shows the short name where a word won't fit, the whole name still the heading's name (#1335)", () => {
    layout(380);
    const h1 = heading(NAME, "FC");
    const short = screen.getByText("FC");
    expect(short.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("heading", { name: NAME })).toBe(h1);
    // Read aloud once: the short name is hidden, the whole name only for a screen reader.
    expect(screen.getByText(NAME).classList.contains("sr-only")).toBe(true);
  });

  it("shows the whole name where the short name is the whole name, as a made one that clashes is", () => {
    layout(380);
    const h1 = heading(NAME, NAME);
    expect(h1.textContent).toBe(NAME);
    expect(screen.getByText(NAME).classList.contains("sr-only")).toBe(false);
  });

  it("lets what it shows break inside a word, so even the whole name can't widen the page", () => {
    layout(380);
    heading(NAME, NAME);
    expect(screen.getByText(NAME).classList.contains("wrap-anywhere")).toBe(true);
  });
});
