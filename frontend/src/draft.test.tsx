import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useDraft } from "./draft";

afterEach(cleanup);

const lamp = { name: "Lantern", colour: "red", marks: ["a"] };

function form(saved: typeof lamp) {
  const { result, rerender } = renderHook((now: typeof lamp) => useDraft(now), { initialProps: saved });
  return {
    fields: () => result.current[0],
    type: (change: Partial<typeof lamp>) => act(() => result.current[1]((now) => ({ ...now, ...change }))),
    settle: () => act(() => result.current[2](result.current[0])),
    read: (now: typeof lamp) => rerender(now),
  };
}

describe("useDraft (#1706)", () => {
  it("takes in what the server has, but for the fields typed in since", () => {
    const f = form(lamp);
    f.type({ name: "Gilt Lantern" });
    f.read({ name: "Lamp", colour: "blue", marks: ["a", "b"] });
    expect(f.fields()).toEqual({ name: "Gilt Lantern", colour: "blue", marks: ["a", "b"] });
  });

  it("follows the server again once a save is read, so an Undo shows", () => {
    const f = form(lamp);
    f.type({ name: "Gilt Lantern " });
    f.settle();
    // The server trims it.
    f.read({ ...lamp, name: "Gilt Lantern" });
    expect(f.fields().name).toBe("Gilt Lantern");
    f.read(lamp);
    expect(f.fields().name).toBe("Lantern");
  });

  it("counts typing back what was there before the save as typing", () => {
    const f = form(lamp);
    f.type({ name: "Gilt Lantern" });
    f.settle();
    f.type({ name: "Lantern" });
    f.read({ ...lamp, name: "Gilt Lantern" });
    expect(f.fields().name).toBe("Lantern");
  });

  it("leaves the form alone when the same is read again", () => {
    const f = form(lamp);
    f.type({ colour: "green" });
    f.read({ ...lamp });
    expect(f.fields()).toEqual({ ...lamp, colour: "green" });
  });
});
