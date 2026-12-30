import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FONTS_URL, fontsOnLoad, loadFaces, notTooLong, printPage } from "./fonts";
import { withLoadingScreen } from "./loaders/indexHtml";

const link = () => document.querySelector<HTMLLinkElement>("link[data-fonts]")!;
const load = vi.fn(async (_face: string) => [] as FontFace[]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (then: () => void) => setTimeout(then, 16));
  Object.defineProperty(document, "fonts", { configurable: true, value: { load, ready: Promise.resolve(), status: "loaded" } });
  window.print = vi.fn();
  // As index.html runs it.
  new Function(fontsOnLoad())();
});

afterEach(() => {
  document.head.innerHTML = "";
  delete (document as { fonts?: unknown }).fonts;
  load.mockClear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the fonts' stylesheet (#1760)", () => {
  it("is added by a script, never written in index.html, where the page would wait for it", () => {
    expect(link().href).toBe(FONTS_URL);
    expect(link().rel).toBe("stylesheet");
    expect(readFileSync("index.html", "utf8")).not.toMatch(/rel="stylesheet"/);
    // With the theme's script, so the page has no more scripts to let in than it had.
    expect(withLoadingScreen("<head><!-- theme --></head>", "")).toContain(`${fontsOnLoad()}</script>`);
  });

  it("comes before a face is loaded, as the browser doesn't know of it till then", async () => {
    const loaded = loadFaces(["700 20px Cinzel"]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(load).not.toHaveBeenCalled();
    link().dispatchEvent(new Event("load"));
    await loaded;
    expect(load).toHaveBeenCalledWith("700 20px Cinzel");
    // Later, it is known to have come.
    await loadFaces(["400 20px Inter"]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("holds nothing up when it fails, or a face does", async () => {
    link().dispatchEvent(new Event("error"));
    load.mockRejectedValueOnce(new Error("lost"));
    await loadFaces(["700 20px Cinzel"]);
  });

  it("is waited for only so long where something must go on without it", async () => {
    let done = false;
    void notTooLong(loadFaces([])).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(true);
  });
});

describe("printing", () => {
  it("is at once with the fonts here", () => {
    link().dispatchEvent(new Event("load"));
    void printPage();
    expect(window.print).toHaveBeenCalledTimes(1);
  });

  it("waits for the fonts, then prints once", async () => {
    void printPage();
    await vi.advanceTimersByTimeAsync(1000);
    expect(window.print).not.toHaveBeenCalled();
    link().dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(200);
    expect(window.print).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(window.print).toHaveBeenCalledTimes(1);
  });

  it("goes on without fonts that don't come", async () => {
    void printPage();
    await vi.advanceTimersByTimeAsync(3100);
    expect(window.print).toHaveBeenCalledTimes(1);
  });
});
