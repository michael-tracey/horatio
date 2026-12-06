import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { JOKE, STILL_HOLD, STILL_IN, startSunrise, SunriseHost, TOLD_WAIT, WHITE_FROM, WHITE_TO } from "./Sunrise";

const { signOut } = vi.hoisted(() => ({ signOut: vi.fn<() => Promise<unknown>>() }));
vi.mock(import("../offline/Offline"), () => ({ useSignOut: () => ({ now: signOut }) }) as never);
vi.mock(import("./Toast"), () => ({ useToast: () => () => {} }) as never);

/** The ash's canvas: jsdom draws nothing, so this notes what it was asked to draw. */
const drawn = { text: [] as string[], images: 0 };
const ctx = {
  clearRect: () => {},
  fill: () => {},
  fillText: (text: string) => drawn.text.push(text),
  drawImage: () => drawn.images++,
};

let post: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  drawn.text = [];
  drawn.images = 0;
  signOut.mockReset().mockResolvedValue(null);
  post = vi.spyOn(api, "POST").mockResolvedValue({ response: new Response(null, { status: 204 }) } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
  vi.stubGlobal("Path2D", class { rect() {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const joke = () => screen.queryByTestId("sunrise-joke");
const opacity = (el: HTMLElement | null | undefined) => Number(el!.style.opacity);

function reduceMotion(on: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: on && query.includes("reduce"), media: query }));
}

describe("the sunrise", () => {
  it("tells the log at once, spells out the joke as the white comes, and the ash takes it", async () => {
    reduceMotion(false);
    render(<SunriseHost />);
    act(() => startSunrise());
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/api/preferences/sunrise");
    // Screen readers have the same words.
    expect(screen.getByRole("status").textContent).toContain(JOKE);
    expect(joke()!.textContent).toBe(JOKE);

    await wait(WHITE_FROM - 50);
    expect(opacity(joke())).toBe(0);
    expect(signOut).not.toHaveBeenCalled();
    // Halfway through the white, the joke is half there.
    const half = (WHITE_TO - WHITE_FROM) / 2;
    await wait(half);
    expect(opacity(joke())).toBeGreaterThan(0.2);
    expect(opacity(joke())).toBeLessThan(0.8);
    // Signed out as the white comes, once the log had it.
    expect(signOut).toHaveBeenCalledTimes(1);
    await wait(half + 100);
    // The ash: the joke, drawn word by word, burns with the white.
    expect(joke()!.style.display).toBe("none");
    expect(drawn.text.join(" ")).toBe(JOKE);
    expect(drawn.images).toBeGreaterThan(0);

    await wait(10_000);
    expect(joke()).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("with reduced motion, shows the joke on the white and holds it long enough to read", async () => {
    reduceMotion(true);
    render(<SunriseHost />);
    act(() => startSunrise());
    await wait(50);
    expect(opacity(joke())).toBe(1);
    const root = joke()!.parentElement;
    expect(opacity(root)).toBeLessThan(1);
    await wait(STILL_IN);
    expect(opacity(root)).toBe(1);
    // Signed out at once, but the joke stays to be read.
    expect(signOut).toHaveBeenCalledTimes(1);
    await wait(STILL_HOLD - 200);
    expect(opacity(root)).toBe(1);
    expect(joke()!.textContent).toBe(JOKE);
    await wait(2000);
    expect(joke()).toBeNull();
  });

  it("doesn't hold up signing out for long if the log is slow, or fails", async () => {
    reduceMotion(true);
    post.mockReturnValue(new Promise(() => {}) as never);
    render(<SunriseHost />);
    act(() => startSunrise());
    await wait(STILL_IN + 50);
    expect(signOut).not.toHaveBeenCalled();
    await wait(TOLD_WAIT);
    expect(signOut).toHaveBeenCalledTimes(1);
    await wait(STILL_HOLD + 2000);
    expect(joke()).toBeNull();

    post.mockRejectedValue(new Error("no connection"));
    signOut.mockClear();
    act(() => startSunrise());
    await wait(STILL_IN + 50);
    expect(signOut).toHaveBeenCalledTimes(1);
    await wait(STILL_HOLD + 2000);
    expect(joke()).toBeNull();
  });
});
