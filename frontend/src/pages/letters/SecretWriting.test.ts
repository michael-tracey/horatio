import { describe, expect, it } from "vitest";
import { awardsWords } from "./letters";
import { NO_SECRET, readerWords, secretBody, secretMissing, secretOf } from "./SecretWriting";

describe("secret writing (#1496)", () => {
  it("is named among the letter awards a troupe turned on", () => {
    expect(awardsWords({ hidden: false, secret_writing: true })).toBe("may use secret writing");
    expect(awardsWords({ hidden: true, secret_writing: true })).toBe("may hide a letter, may use secret writing");
  });

  it("goes to the API only when on, with the key for those it is still to", () => {
    expect(secretBody(NO_SECRET, ["a"])).toEqual({ secret: null, secret_method: "", secret_keys: [] });
    const on = { on: true, text: "Third stone", method: "Lemon juice", keys: ["a", "b"] };
    expect(secretBody(on, ["a", "c"])).toEqual({ secret: "Third stone", secret_method: "Lemon juice", secret_keys: ["a"] });
  });

  it("comes back from a draft, on even before it's written", () => {
    expect(secretOf(undefined)).toEqual(NO_SECRET);
    expect(secretOf({ secret: null, secret_method: null, secret_keys: [] })).toEqual(NO_SECRET);
    expect(secretOf({ secret: "", secret_method: null, secret_keys: ["a"] })).toEqual({ on: true, text: "", method: "", keys: ["a"] });
  });

  it("must be written and say how it's hidden before the letter goes", () => {
    expect(secretMissing(NO_SECRET)).toBeNull();
    expect(secretMissing({ on: true, text: " ", method: "Ink", keys: [] })).toBe("Write the secret writing.");
    expect(secretMissing({ on: true, text: "Words", method: "", keys: [] })).toBe("Say how the writing is hidden.");
    expect(secretMissing({ on: true, text: "Words", method: "Ink", keys: [] })).toBeNull();
  });

  it("says where each recipient stands, for staff", () => {
    expect(readerWords({ named: true, how: null })).toBe("given the key by the writer: not yet confirmed");
    expect(readerWords({ named: true, how: "key" })).toBe("reads it, holding the key");
    expect(readerWords({ named: false, how: "broke" })).toBe("reads it, having broken it");
    expect(readerWords({ named: false, how: null })).toBe("doesn't read it");
  });
});
