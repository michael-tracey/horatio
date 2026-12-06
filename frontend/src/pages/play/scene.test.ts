import { describe, expect, it } from "vitest";
import { byInitiative, deviceScene, findPins, forgetDeviceScene, loadOpen, loadSorted, pin, quickName, saveOpen, saveSorted, stockRank, toggleOpen, unpin, type Rank } from "./scene";

function memory(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

describe("the scene's pins", () => {
  it("reads the scene a browser kept for each troupe, in the order pinned, and forgets it", () => {
    const storage = memory();
    storage.setItem("horatio.scene.a", JSON.stringify(["x", "y"]));
    storage.setItem("horatio.scene.b", JSON.stringify(["z"]));
    expect(deviceScene("a", storage)).toEqual(["x", "y"]);
    expect(deviceScene("c", storage)).toEqual([]);
    forgetDeviceScene("a", storage);
    expect(deviceScene("a", storage)).toEqual([]);
    expect(deviceScene("b", storage)).toEqual(["z"]);
  });

  it("reads nothing from damaged storage, and survives storage that throws", () => {
    const storage = memory();
    storage.setItem("horatio.scene.a", "{nope");
    expect(deviceScene("a", storage)).toEqual([]);
    storage.setItem("horatio.scene.a", JSON.stringify(["x", 3, "x", null, "y"]));
    expect(deviceScene("a", storage)).toEqual(["x", "y"]);
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } } as unknown as Storage;
    expect(deviceScene("a", broken)).toEqual([]);
    expect(() => forgetDeviceScene("a", broken)).not.toThrow();
  });

  it("pins once and unpins", () => {
    expect(pin(["x"], "y")).toEqual(["x", "y"]);
    expect(pin(["x", "y"], "x")).toEqual(["x", "y"]);
    expect(unpin(["x", "y"], "x")).toEqual(["y"]);
  });

  it("finds names with what was typed, those starting with it first", () => {
    const all = [{ character_name: "Sheriff Ilse" }, { character_name: "Ilona" }, { character_name: "Marcus" }];
    expect(findPins(all, "").map((c) => c.character_name)).toEqual(["Sheriff Ilse", "Ilona", "Marcus"]);
    expect(findPins(all, " IL").map((c) => c.character_name)).toEqual(["Ilona", "Sheriff Ilse"]);
    expect(findPins(all, "zzz")).toEqual([]);
  });

  it("offers a Quick NPC by the name typed, unless someone has it already", () => {
    const all = [{ character_name: "Sheriff Ilse" }, { character_name: "Bouncer" }];
    expect(quickName("  Thug   number  two ", all)).toBe("Thug number two");
    expect(quickName("Ilse", all)).toBe("Ilse");
    expect(quickName(" bouncer", all)).toBeNull();
    expect(quickName("   ", all)).toBeNull();
  });

  it("keeps the open sections of each card, several at once", () => {
    const storage = memory();
    saveOpen("a", ["pools", "log"], storage);
    expect(loadOpen("a", storage)).toEqual(["pools", "log"]);
    expect(loadOpen("b", storage)).toEqual([]);
    saveOpen("a", [], storage);
    expect(storage.getItem("horatio.scene.open.a")).toBeNull();
    storage.setItem("horatio.scene.open.a", JSON.stringify(["pools", "bogus", 3]));
    expect(loadOpen("a", storage)).toEqual(["pools"]);
  });

  it("opens a section, or closes it if open", () => {
    expect(toggleOpen(["pools"], "powers")).toEqual(["pools", "powers"]);
    expect(toggleOpen(["pools", "powers"], "pools")).toEqual(["powers"]);
  });
});

describe("sorting the scene by initiative", () => {
  const rank = (initiative: number, mental = 0, physical = 0, social = 0): Rank => ({ initiative, mental, physical, social });

  it("puts the highest initiative first, ties going to Mental, then Physical, then Social, then the first pinned", () => {
    const ranks = { a: rank(6, 3), b: rank(9), c: rank(6, 5), d: rank(6, 5, 2), e: rank(6, 5, 2, 1), f: rank(6, 5, 2, 1) };
    expect(byInitiative(["a", "b", "c", "d", "e", "f"], ranks)).toEqual(["b", "e", "f", "d", "c", "a"]);
  });

  it("puts cards with no initiative yet, still loading, last in the order they were added", () => {
    expect(byInitiative(["late", "a", "loading", "b"], { a: rank(4), b: rank(8) })).toEqual(["b", "a", "late", "loading"]);
  });

  it("ranks a Stock NPC by its test pool, every attribute counting as that pool (#1326)", () => {
    expect(stockRank(6)).toEqual({ initiative: 6, mental: 6, physical: 6, social: 6, focus: false, stock: true });
    expect(byInitiative(["a", "thugs", "b"], { a: rank(4), thugs: stockRank(6), b: rank(8) })).toEqual(["b", "thugs", "a"]);
  });

  it("puts a Stock NPC after a tied character with a focus, before one without, and tied Stock NPCs in the order added", () => {
    const ranks = {
      focused: { ...rank(6, 4, 6), focus: true },
      plain: rank(6, 4, 6),
      first: stockRank(6),
      second: stockRank(6),
    };
    expect(byInitiative(["second", "focused", "plain", "first"], ranks)).toEqual(["focused", "second", "first", "plain"]);
  });

  it("lets the tie-breaks put a character without a focus before a Stock NPC, as they would anyone", () => {
    // Initiative 6 from a weapon's bonus, but Mental 7 beats the Stock NPC's 6.
    const ranks = { sharp: rank(6, 7), focused: { ...rank(6, 5), focus: true }, thugs: stockRank(6) };
    expect(byInitiative(["thugs", "focused", "sharp"], ranks)).toEqual(["sharp", "focused", "thugs"]);
  });

  it("keeps the choice on the device, and nothing when storage throws", () => {
    const storage = memory();
    expect(loadSorted(storage)).toBe(false);
    saveSorted(true, storage);
    expect(loadSorted(storage)).toBe(true);
    saveSorted(false, storage);
    expect(loadSorted(storage)).toBe(false);
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } } as unknown as Storage;
    expect(loadSorted(broken)).toBe(false);
    expect(() => saveSorted(true, broken)).not.toThrow();
  });
});
