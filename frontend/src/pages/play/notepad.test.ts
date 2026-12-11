import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { clearDevice } from "../../offline/keep";
import { keepNotepad, notepadSaved, tryAgain, waitingNotepad, waitingNotepads } from "./notepad";

const AGNES = "0193f1c2-7a6b-7c3d-8e9f-0a1b2c3d4e5f";
const BRUNO = "0193f1c2-7a6b-7c3d-8e9f-0a1b2c3d4e60";

afterEach(() => localStorage.clear());

describe("a notepad not yet saved waits on the device (#1410)", () => {
  it("is kept as typed, for each character", () => {
    expect(waitingNotepad(AGNES)).toBeNull();
    keepNotepad(AGNES, "Owes the Sheriff");
    keepNotepad(BRUNO, "");
    expect(waitingNotepad(AGNES)).toBe("Owes the Sheriff");
    expect(waitingNotepads().sort((a, b) => a.characterId.localeCompare(b.characterId))).toEqual([
      { characterId: AGNES, text: "Owes the Sheriff" },
      { characterId: BRUNO, text: "" },
    ]);
  });

  it("goes once the server has it, but not if it was changed since", () => {
    keepNotepad(AGNES, "Owes the Sheriff");
    notepadSaved(AGNES, "Owes the");
    expect(waitingNotepad(AGNES)).toBe("Owes the Sheriff");
    notepadSaved(AGNES, "Owes the Sheriff");
    expect(waitingNotepad(AGNES)).toBeNull();
  });

  it("is cleared at sign-out", () => {
    keepNotepad(AGNES, "Owes the Sheriff");
    clearDevice();
    expect(waitingNotepad(AGNES)).toBeNull();
  });

  it("is tried again when there was no answer, never when the server refused it", () => {
    expect(tryAgain(new TypeError("Failed to fetch"))).toBe(true);
    expect(tryAgain(new ApiError(503, "Busy"))).toBe(true);
    expect(tryAgain(new ApiError(401, "Signed out"))).toBe(true);
    expect(tryAgain(new ApiError(422, "Too long"))).toBe(false);
    expect(tryAgain(new ApiError(403, "Only its player writes the notepad."))).toBe(false);
  });
});
