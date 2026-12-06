import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CurtainsHost, MOVING } from "../../components/Curtains";
import { THEME_NAMES, THEMES, type Theme } from "../../theme";
import { chooseTheme } from "./chooseTheme";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const curtains = () => screen.queryByTestId("curtains");

/** Every change between two themes, each way. */
const PAIRS = THEMES.flatMap((from) => THEMES.filter((to) => to !== from).map((to) => [from, to] as [Theme, Theme]));

describe.each(PAIRS)("from %s to %s", (from, to) => {
  it("draws the curtains, and saves the new theme while they're closed", () => {
    render(<CurtainsHost />);
    const save = vi.fn();
    const refuse = vi.fn();
    act(() => chooseTheme(from, to, { online: true, refuse, save }));
    expect(curtains()!.dataset.phase).toBe("closing");
    expect(screen.getByRole("status").textContent).toBe(`The curtains close, and open on ${THEME_NAMES[to]}.`);
    expect(save).not.toHaveBeenCalled();

    wait(MOVING.close);
    expect(curtains()!.dataset.phase).toBe("closed");
    expect(save).toHaveBeenCalledTimes(1);
    wait(MOVING.hold + MOVING.open);
    expect(curtains()).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
    expect(refuse).not.toHaveBeenCalled();
  });

  it("is refused with no connection: no curtains, nothing saved", () => {
    render(<CurtainsHost />);
    const save = vi.fn();
    const refuse = vi.fn();
    act(() => chooseTheme(from, to, { online: false, refuse, save }));
    expect(refuse).toHaveBeenCalledWith("Changing the theme needs a connection.");
    expect(curtains()).toBeNull();
    wait(MOVING.close + MOVING.hold + MOVING.open);
    expect(save).not.toHaveBeenCalled();
  });
});

it.each(THEMES)("does nothing on choosing %s while it's on, with a connection or none", (theme) => {
  render(<CurtainsHost />);
  const save = vi.fn();
  const refuse = vi.fn();
  for (const online of [true, false]) act(() => chooseTheme(theme, theme, { online, refuse, save }));
  expect(curtains()).toBeNull();
  wait(MOVING.close + MOVING.hold + MOVING.open);
  expect(save).not.toHaveBeenCalled();
  expect(refuse).not.toHaveBeenCalled();
});
