import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { clearDevice } from "../../offline/keep";
import { keepNotepad, notepadSaved, tryAgain, waitingNotepad, waitingNotepads } from "./notepad";

const AGNES = "0193f1c2-7a6b-7c3d-8e9f-0a1b2c3d4e5f";
const ME = "11111111-1111-4111-8111-111111111111";
const BRUNO = "0193f1c2-7a6b-7c3d-8e9f-0a1b2c3d4e60";

afterEach(() => localStorage.clear());

describe("a notepad not yet saved waits on the device (#1410)", () => {
  it("is kept as typed, for each character", () => {
    expect(waitingNotepad(AGNES, ME)).toBeNull();
    keepNotepad(AGNES, ME, { text: "Owes the Sheriff", name: "Someone" });
    keepNotepad(BRUNO, ME, { text: "", name: "Someone" });
    expect(waitingNotepad(AGNES, ME)).toBe("Owes the Sheriff");
    expect(waitingNotepads().sort((a, b) => a.characterId.localeCompare(b.characterId))).toEqual([
      { characterId: AGNES, who: ME, name: "Someone", text: "Owes the Sheriff" },
      { characterId: BRUNO, who: ME, name: "Someone", text: "" },
    ]);
  });

  it("goes once the server has it, but not if it was changed since", () => {
    keepNotepad(AGNES, ME, { text: "Owes the Sheriff", name: "Someone" });
    notepadSaved(AGNES, ME, "Owes the");
    expect(waitingNotepad(AGNES, ME)).toBe("Owes the Sheriff");
    notepadSaved(AGNES, ME, "Owes the Sheriff");
    expect(waitingNotepad(AGNES, ME)).toBeNull();
  });

  it("is read from where it was kept before it said whose it was, and moves from there once changed (#1762)", () => {
    localStorage.setItem(`horatio.play.notepad.${AGNES}`, "Owes the Sheriff");
    expect(waitingNotepads()).toEqual([{ characterId: AGNES, who: null, name: null, text: "Owes the Sheriff" }]);
    expect(waitingNotepad(AGNES, ME)).toBe("Owes the Sheriff");
    keepNotepad(AGNES, ME, { text: "Owes the Sheriff twice", name: "Agnes" });
    expect(waitingNotepads()).toEqual([{ characterId: AGNES, who: ME, name: "Agnes", text: "Owes the Sheriff twice" }]);
  });

  it("is cleared at sign-out", () => {
    keepNotepad(AGNES, ME, { text: "Owes the Sheriff", name: "Someone" });
    clearDevice();
    expect(waitingNotepad(AGNES, ME)).toBeNull();
  });

  it("is tried again when there was no answer, never when the server refused it", () => {
    expect(tryAgain(new TypeError("Failed to fetch"))).toBe(true);
    expect(tryAgain(new ApiError(503, "Busy"))).toBe(true);
    expect(tryAgain(new ApiError(401, "Signed out"))).toBe(true);
    expect(tryAgain(new ApiError(422, "Too long"))).toBe(false);
    expect(tryAgain(new ApiError(403, "Only its player writes the notepad."))).toBe(false);
  });
});
