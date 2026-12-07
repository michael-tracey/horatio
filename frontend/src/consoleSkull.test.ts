import { describe, expect, it, vi } from "vitest";
import { greetInConsole, SOURCE } from "./consoleSkull";

describe("greetInConsole", () => {
  it("prints the skull and the source once, styled", () => {
    const log = vi.fn();
    const seen = {};
    expect(greetInConsole({ log, mode: "production", automated: false, seen })).toBe(true);
    expect(log).toHaveBeenCalledTimes(1);
    const [text, ...styles] = log.mock.calls[0]!;
    expect(text).toContain("| () () |");
    expect(text).toContain("Curious, childe? The source is AGPL.");
    expect(text).toContain(SOURCE);
    expect(String(text).match(/%c/g)).toHaveLength(styles.length);
  });

  it("does not print again: a second start, or a hot reload, finds it printed", () => {
    const log = vi.fn();
    const seen = {};
    greetInConsole({ log, mode: "development", automated: false, seen });
    expect(greetInConsole({ log, mode: "development", automated: false, seen })).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("prints nothing under vitest or in a browser a test drives", () => {
    const log = vi.fn();
    expect(greetInConsole({ log, mode: "test", automated: false, seen: {} })).toBe(false);
    expect(greetInConsole({ log, mode: "production", automated: true, seen: {} })).toBe(false);
    // As main.tsx calls it, here: vitest's mode.
    expect(greetInConsole({ log })).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });
});
