import { describe, expect, it } from "vitest";
import { openingFor } from "./opening";

const unread = { id: "l1", unread: true, seal_broken: false };

describe("when a letter's opening plays (#1477)", () => {
  it("plays the first time one it came to opens it", () => {
    expect(openingFor(unread, false, new Set())).toEqual({ kind: "open", broken: false });
  });

  it("never plays for a letter already read: the staff reading the troupe's letters, its sender, or the second time", () => {
    // `unread` is true only for one it came to, the first time they open it.
    expect(openingFor({ ...unread, unread: false }, false, new Set())).toEqual({ kind: "none" });
  });

  it("doesn't play again for a letter opened on this page, whatever an answer still cached says", () => {
    expect(openingFor(unread, false, new Set(["l1"]))).toEqual({ kind: "none" });
    expect(openingFor({ ...unread, id: "l2" }, false, new Set(["l1"]))).toEqual({ kind: "open", broken: false });
  });

  it("doesn't play for someone who asked for less motion", () => {
    expect(openingFor(unread, true, new Set())).toEqual({ kind: "none" });
  });

  it("only unfolds a letter whose seal was broken before it came", () => {
    expect(openingFor({ ...unread, seal_broken: true }, false, new Set())).toEqual({ kind: "open", broken: true });
  });
});
