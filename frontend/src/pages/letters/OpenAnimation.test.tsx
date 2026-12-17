import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAnimation, type Opened } from "./OpenAnimation";
import { OPENING_MS } from "./opening";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const letter: Opened = {
  subject: "The masked ball",
  body: "Wear the **silver** mask.",
  seal: { initial: "Y", style: "gothic", wax: "navy" },
};

const dialog = () => screen.getByRole("dialog", { name: "Opening the letter" });

describe("a letter opened for the first time (#1477)", () => {
  it("cracks the seal it came under, in two, and ends by itself after about a second, once", () => {
    const done = vi.fn();
    render(<OpenAnimation opening={{ kind: "open", broken: false }} letter={letter} onDone={done} />);
    expect(dialog().dataset.broken).toBe("false");
    const halves = dialog().querySelectorAll(".opening-half svg[data-initial='Y'][data-wax='navy'][data-style='gothic']");
    expect(halves).toHaveLength(2);
    expect(dialog().textContent).toContain("The masked ball");
    expect(dialog().textContent).toContain("Wear the silver mask.");
    expect(dialog().textContent).not.toContain("The seal was broken");
    expect(OPENING_MS).toBeLessThanOrEqual(1200);
    act(() => vi.advanceTimersByTime(OPENING_MS - 1));
    expect(done).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(done).toHaveBeenCalledTimes(1);
    fireEvent.click(dialog());
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("shows a seal broken before it came as already broken", () => {
    render(<OpenAnimation opening={{ kind: "open", broken: true }} letter={letter} onDone={() => {}} />);
    expect(dialog().dataset.broken).toBe("true");
    expect(dialog().textContent).toContain("The seal was broken");
  });

  it("shows a plain seal, with no initial, where the letter came with one", () => {
    render(<OpenAnimation opening={{ kind: "open", broken: false }} letter={{ ...letter, seal: { initial: null, style: "decorative", wax: "red" } }} onDone={() => {}} />);
    const halves = dialog().querySelectorAll(".opening-half svg");
    expect(halves).toHaveLength(2);
    halves.forEach((svg) => {
      expect(svg.getAttribute("data-initial")).toBe("");
      expect(svg.querySelector("text")).toBeNull();
    });
  });

  it("is skipped with a tap, Skip or Escape", () => {
    const tapped = vi.fn();
    render(<OpenAnimation opening={{ kind: "open", broken: false }} letter={letter} onDone={tapped} />);
    fireEvent.click(dialog());
    expect(tapped).toHaveBeenCalledTimes(1);
    cleanup();

    const skipped = vi.fn();
    render(<OpenAnimation opening={{ kind: "open", broken: false }} letter={letter} onDone={skipped} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Skip" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(skipped).toHaveBeenCalledTimes(1);
    cleanup();

    const escaped = vi.fn();
    render(<OpenAnimation opening={{ kind: "open", broken: false }} letter={letter} onDone={escaped} />);
    fireEvent.keyDown(window, { key: "Escape" });
    act(() => vi.advanceTimersByTime(5000));
    expect(escaped).toHaveBeenCalledTimes(1);
  });
});
