import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SendAnimation, type Outgoing } from "./SendAnimation";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const letter: Outgoing = {
  subject: "The masked ball",
  body: "Wear the silver mask.",
  to: ["Tobiah Crane"],
  seal: { initial: "Y", style: "decorative", wax: "red" },
  ending: "sack",
};

const dialog = () => screen.getByRole("dialog", { name: "Sending the letter" });

describe("the letter going out (#1475)", () => {
  it("seals the envelope with the signet, and ends by itself, once", () => {
    const done = vi.fn();
    render(<SendAnimation sending={{ kind: "envelope" }} letter={letter} onDone={done} />);
    expect(dialog().dataset).toMatchObject({ kind: "envelope", ending: "sack" });
    expect(dialog().querySelector("svg[data-initial='Y'][data-wax='red']")).not.toBeNull();
    act(() => vi.advanceTimersByTime(2599));
    expect(done).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(done).toHaveBeenCalledTimes(1);
    fireEvent.click(dialog());
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("is skipped with a tap, Skip or Escape", () => {
    const tapped = vi.fn();
    render(<SendAnimation sending={{ kind: "envelope" }} letter={letter} onDone={tapped} />);
    fireEvent.click(dialog());
    expect(tapped).toHaveBeenCalledTimes(1);
    cleanup();

    const skipped = vi.fn();
    render(<SendAnimation sending={{ kind: "envelope" }} letter={letter} onDone={skipped} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Skip" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(skipped).toHaveBeenCalledTimes(1);
    cleanup();

    const escaped = vi.fn();
    render(<SendAnimation sending={{ kind: "envelope" }} letter={letter} onDone={escaped} />);
    fireEvent.keyDown(window, { key: "Escape" });
    act(() => vi.advanceTimersByTime(5000));
    expect(escaped).toHaveBeenCalledTimes(1);
  });

  it("types it in a terminal at Computer 3, encrypts it at 4, and sends it through relays under the initial at 5", () => {
    const { unmount } = render(<SendAnimation sending={{ kind: "terminal", level: 3 }} letter={letter} onDone={() => {}} />);
    expect(dialog().dataset).toMatchObject({ kind: "terminal", level: "3" });
    expect(dialog().textContent).toContain('$ send --to "Tobiah Crane" letter.txt');
    expect(dialog().textContent).not.toContain("encrypting");
    unmount();

    const four = render(<SendAnimation sending={{ kind: "terminal", level: 4 }} letter={letter} onDone={() => {}} />);
    expect(dialog().textContent).toContain("encrypting… done");
    expect(dialog().textContent).toContain("letter.txt.sealed");
    expect(dialog().textContent).not.toContain("hop 1");
    four.unmount();

    render(<SendAnimation sending={{ kind: "terminal", level: 5 }} letter={letter} onDone={() => {}} />);
    expect(dialog().textContent).toContain("hop 3");
    expect(dialog().textContent).toContain("203.0.113.9");
    // No canvas in tests: the initial in brackets stands in for its ASCII art.
    expect(dialog().textContent).toContain("[ Y ]");
  });

  it("shows what the writer said the seal looks like, and a courier's name on the hand (#1474)", () => {
    render(<SendAnimation sending={{ kind: "envelope" }} letter={{ ...letter, sealDescription: "a swan in black wax", ending: "courier", courier: "Maria" }} onDone={() => {}} />);
    expect(dialog().dataset.ending).toBe("courier");
    expect(dialog().textContent).toContain("a swan in black wax");
    expect(dialog().textContent).toContain("Maria");
  });

  it("says it was sent, for a screen reader", () => {
    render(<SendAnimation sending={{ kind: "envelope" }} letter={letter} onDone={() => {}} />);
    expect(screen.getByText("“The masked ball” sent.").textContent).toBe("“The masked ball” sent.");
  });
});
