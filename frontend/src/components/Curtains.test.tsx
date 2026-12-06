import { act, cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEMES, type Theme } from "../theme";
import { CurtainsHost, drawCurtains, MOVING, STILL, VELVET, velvetOf } from "./Curtains";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-theme");
  document.head.querySelectorAll("style[data-velvet]").forEach((style) => style.remove());
});

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const curtains = () => screen.queryByTestId("curtains");

function reduceMotion(on: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: on && query.includes("reduce"), media: query }));
}

describe("the curtains", () => {
  it("close, make the change while closed, then open and go", () => {
    reduceMotion(false);
    render(<CurtainsHost />);
    const change = vi.fn();
    act(() => drawCurtains("ultragoth", change));
    expect(curtains()!.dataset.phase).toBe("closing");
    expect(screen.getByRole("status").textContent).toBe("The curtains close, and open on Ultra goth.");
    expect(curtains()!.querySelectorAll(".curtain")).toHaveLength(2);
    expect(document.body.style.overflow).toBe("hidden");
    // A second ask while they run is the same run.
    act(() => drawCurtains("dark", change));

    wait(MOVING.close - 1);
    expect(change).not.toHaveBeenCalled();
    wait(1);
    expect(change).toHaveBeenCalledTimes(1);
    expect(curtains()!.dataset.phase).toBe("closed");
    wait(MOVING.hold);
    expect(curtains()!.dataset.phase).toBe("opening");
    wait(MOVING.open);
    expect(curtains()).toBeNull();
    expect(change).toHaveBeenCalledTimes(1);
    expect(document.body.style.overflow).toBe("");
  });

  it("fade to velvet and back instead, with reduced motion", () => {
    reduceMotion(true);
    render(<CurtainsHost />);
    const change = vi.fn();
    act(() => drawCurtains("dark", change));
    expect(curtains()!.querySelector(".curtain-fade")).toBeTruthy();
    expect(curtains()!.querySelector(".curtain")).toBeNull();
    wait(STILL.close);
    expect(change).toHaveBeenCalledTimes(1);
    wait(STILL.hold + STILL.open);
    expect(curtains()).toBeNull();
  });
});

const CSS = readFileSync(join(__dirname, "../index.css"), "utf8");
const scope = (theme: Theme) => (theme === "dark" ? ":root" : `html[data-theme="${theme}"]`);

/** A theme's velvet as index.css gives it: the curtain colours under its html[data-theme], Dark's under :root. */
function velvetIn(theme: Theme): Record<string, string> {
  const colours: Record<string, string> = {};
  for (const rule of CSS.matchAll(/^([^{}\n]+?)\s*\{([^}]*)\}/gm)) {
    if (rule[1] !== scope(theme)) continue;
    for (const colour of rule[2]!.matchAll(/(--curtain-[a-z-]+):\s*([^;]+);/g)) colours[colour[1]!] = colour[2]!.trim();
  }
  return colours;
}

/** Each theme's velvet on the page, as index.css has it. */
function addVelvets() {
  const style = document.createElement("style");
  style.dataset.velvet = "";
  style.textContent = THEMES.map((theme) => `${scope(theme)} { ${Object.entries(velvetIn(theme)).map(([name, colour]) => `${name}: ${colour};`).join(" ")} }`).join("\n");
  document.head.append(style);
}

describe("the velvet", () => {
  it.each(THEMES)("of %s is all there in index.css", (theme) => {
    expect(Object.keys(velvetIn(theme)).sort()).toEqual([...VELVET].sort());
  });

  it("is each theme's own", () => {
    const velvets = THEMES.map((theme) => velvetIn(theme)["--curtain-velvet"]);
    expect(new Set(velvets).size).toBe(THEMES.length);
  });

  it("is read from the theme's own colours, leaving the page's theme as it was", () => {
    addVelvets();
    for (const shown of [null, ...THEMES.filter((t) => t !== "dark")]) {
      if (shown) document.documentElement.setAttribute("data-theme", shown);
      for (const theme of THEMES) {
        expect(velvetOf(theme), `${theme}, with ${shown ?? "dark"} shown`).toEqual(velvetIn(theme));
        expect(document.documentElement.getAttribute("data-theme")).toBe(shown);
      }
    }
  });

  it.each(THEMES)("stays %s's while the page changes under the curtains", (to) => {
    reduceMotion(false);
    addVelvets();
    const from = THEMES.find((t) => t !== to)!;
    if (from !== "dark") document.documentElement.setAttribute("data-theme", from);
    render(<CurtainsHost />);
    act(() =>
      drawCurtains(to, () => {
        if (to === "dark") document.documentElement.removeAttribute("data-theme");
        else document.documentElement.setAttribute("data-theme", to);
      }),
    );
    const velvet = () => Object.fromEntries(VELVET.map((name) => [name, curtains()!.style.getPropertyValue(name)]));
    expect(velvet()).toEqual(velvetIn(to));
    wait(MOVING.close + MOVING.hold);
    expect(curtains()!.dataset.phase).toBe("opening");
    expect(velvet()).toEqual(velvetIn(to));
    wait(MOVING.open);
    expect(curtains()).toBeNull();
  });
});
