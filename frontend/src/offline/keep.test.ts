import { describe, expect, it } from "vitest";
import type { CharacterListOut } from "../api/types";
import { clearDevice, dropSent, keeping, keepsQuery, keepsSceneQuery, keptTroupes, scenesKey, setKeptTroupes, keptCharacters, keptFor, markAsked, mineOf, readOwn, recordKey, setKeeping, setKeptFor, tapsWaiting, waitingTaps, wasAsked, writeOwn } from "./keep";

class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  clear() {
    this.items.clear();
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  setItem(key: string, value: string) {
    this.items.set(key, value);
  }
}

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ROSA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OLD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NEW = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const HOME = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function character(id: string, changes: Partial<CharacterListOut> = {}): CharacterListOut {
  return {
    id,
    name: id.slice(0, 4),
    player_id: ME,
    kind: "pc",
    status: "active",
    creation_complete: true,
    home_troupe_id: HOME,
    building_troupe_id: null,
    play_view: true,
    ...changes,
  } as CharacterListOut;
}

const list = [character(ROSA), character(OLD, { status: "retired" }), character(NEW, { creation_complete: false })];

describe("the device's choice", () => {
  it("is off until the person answers, and is theirs alone", () => {
    const storage = new MemoryStorage();
    expect(keeping(ME, storage)).toBeNull();
    setKeeping(ME, "on", storage);
    expect(keeping(ME, storage)).toBe("on");
    expect(keeping(OTHER, storage)).toBeNull();
  });

  it("asks once per device, whoever answers", () => {
    const storage = new MemoryStorage();
    expect(wasAsked(storage)).toBe(false);
    markAsked(storage);
    expect(wasAsked(storage)).toBe(true);
  });

  it("loads someone's kept answers as the app opens only while their choice is on", () => {
    const storage = new MemoryStorage();
    setKeptFor(ME, storage);
    expect(keptFor(storage)).toBeNull();
    setKeeping(ME, "on", storage);
    expect(keptFor(storage)).toBe(ME);
    setKeeping(ME, "off", storage);
    expect(keptFor(storage)).toBeNull();
  });

  it("keeps each person's answers under their own key", () => {
    expect(recordKey(ME)).not.toBe(recordKey(OTHER));
  });
});

describe("what is kept", () => {
  it("is the person's own characters in play: not retired, not still being made, not someone else's", () => {
    const others = [...list, character(OTHER, { player_id: OTHER })];
    expect(keptCharacters(others, ME).map((c) => c.id)).toEqual([ROSA]);
  });

  const mine = mineOf(list, ME);

  it("keeps who the person is and the rules", () => {
    for (const key of [["me"], ["characters"], ["troupes"], ["splats"], ["catalogue", "vampire", HOME]]) expect(keepsQuery(key, mine)).toBe(true);
  });

  it("keeps the sheet, the Play View and its reference for the person's own kept characters", () => {
    for (const what of ["character", "sheet", "play", "play-reference", "play-boons", "character-equipment"]) {
      expect(keepsQuery([what, ROSA], mine)).toBe(true);
      expect(keepsQuery([what, OLD], mine)).toBe(false);
      expect(keepsQuery([what, OTHER], mine)).toBe(false);
    }
  });

  it("keeps no Play View for a character whose troupe doesn't use it, only its sheet (#673)", () => {
    const sheets = mineOf([character(ROSA, { play_view: false })], ME);
    for (const what of ["play", "play-reference", "play-games", "play-boons"]) expect(keepsQuery([what, ROSA], sheets)).toBe(false);
    for (const what of ["character", "sheet", "character-equipment"]) expect(keepsQuery([what, ROSA], sheets)).toBe(true);
  });

  it("keeps the home troupe of a kept character, and no other troupe", () => {
    expect(keepsQuery(["troupe", HOME], mine)).toBe(true);
    expect(keepsQuery(["troupe", OTHER], mine)).toBe(false);
  });

  it("keeps the latest news of a kept character's troupe, not a filtered or older page, nor the desk", () => {
    for (const key of [["posts", HOME, "news"], ["posts", HOME, "announcement"], ["agencies", HOME], ["posts-glance", HOME]]) expect(keepsQuery(key, mine)).toBe(true);
    for (const key of [["posts", OTHER, "news"], ["posts", HOME, "news", "agency-id"], ["post-desk", HOME, "news"], ["agencies", OTHER]]) expect(keepsQuery(key, mine)).toBe(false);
  });

  it("never keeps staff screens, other characters on the Play View, or anything between games", () => {
    for (const key of [["scenes", HOME, false], ["scene", ROSA], ["roster", HOME], ["npcs", HOME], ["check-in", HOME], ["play-others", ROSA], ["xp", ROSA], ["results", ROSA], ["player", ME], ["notifications"]])
      expect(keepsQuery(key, mine)).toBe(false);
  });
});

describe("taps waiting and signing out", () => {
  const tap = (id: string) => ({ id, kind: "change", tracker: "blood", amount: -1 });

  it("counts the taps waiting for every character", () => {
    const storage = new MemoryStorage();
    storage.setItem(`horatio.play.${ROSA}`, JSON.stringify([tap("a"), tap("b")]));
    storage.setItem(`horatio.play.${NEW}`, JSON.stringify([tap("c")]));
    storage.setItem(`horatio.play.reference.${ROSA}`, JSON.stringify({ traits: [] }));
    expect(tapsWaiting(null, storage)).toBe(3);
    expect(waitingTaps(null, storage).map((q) => q.characterId).sort()).toEqual([ROSA, NEW].sort());
  });

  it("drops the taps sent, keeping any made since", () => {
    const storage = new MemoryStorage();
    storage.setItem(`horatio.play.${ROSA}`, JSON.stringify([tap("a"), tap("b")]));
    dropSent(ROSA, null, ["a"], storage);
    expect(waitingTaps(null, storage)[0]!.taps.map((t) => t.id)).toEqual(["b"]);
    dropSent(ROSA, null, ["b"], storage);
    expect(storage.getItem(`horatio.play.${ROSA}`)).toBeNull();
  });

  it("reads taps kept before each person had their own, with any made since, and keeps them together (#1782)", () => {
    const storage = new MemoryStorage();
    storage.setItem(`horatio.play.${ROSA}`, JSON.stringify([tap("a")]));
    storage.setItem(`horatio.play.taps.${ROSA}`, JSON.stringify({ who: ME, name: "Rosa" }));
    storage.setItem(`horatio.play.${ROSA}.${ME}`, JSON.stringify([tap("b")]));
    expect(waitingTaps(ME, storage)).toEqual([{ characterId: ROSA, name: "Rosa", taps: [tap("a"), tap("b")] }]);
    dropSent(ROSA, ME, ["a"], storage);
    expect(waitingTaps(ME, storage)).toEqual([{ characterId: ROSA, name: "Rosa", taps: [tap("b")] }]);
    expect(storage.getItem(`horatio.play.${ROSA}`)).toBeNull();
    dropSent(ROSA, ME, ["b"], storage);
    expect([...Array(storage.length).keys()].map((i) => storage.key(i))).toEqual([]);
  });

  it("clears the taps and what is kept about characters at sign-out, and leaves the device's own settings", () => {
    const storage = new MemoryStorage();
    storage.setItem(`horatio.play.${ROSA}`, JSON.stringify([tap("a")]));
    storage.setItem(`horatio.play.reference.${ROSA}`, "{}");
    storage.setItem(`horatio.play.equipment.${ROSA}`, "{}");
    storage.setItem(`horatio.play.modifiers.${ROSA}`, "[]");
    storage.setItem(`horatio.feed.${ROSA}`, "{}");
    storage.setItem(`horatio.fight.${NEW}`, "[]");
    storage.setItem("horatio.feed.sound", "1");
    storage.setItem("horatio.text-size", "large");
    setKeeping(ME, "on", storage);
    setKeptFor(ME, storage);
    markAsked(storage);
    clearDevice(storage);
    expect(tapsWaiting(null, storage)).toBe(0);
    expect(storage.getItem(`horatio.play.reference.${ROSA}`)).toBeNull();
    expect(storage.getItem(`horatio.play.equipment.${ROSA}`)).toBeNull();
    expect(storage.getItem(`horatio.play.modifiers.${ROSA}`)).toBeNull();
    expect(storage.getItem(`horatio.feed.${ROSA}`)).toBeNull();
    expect(storage.getItem(`horatio.fight.${NEW}`)).toBeNull();
    expect(storage.getItem("horatio.feed.sound")).toBe("1");
    expect(keptFor(storage)).toBeNull();
    expect(storage.getItem("horatio.text-size")).toBe("large");
    expect(wasAsked(storage)).toBe(true);
  });

  it("clears a person's own modifiers, feeding and fight ticks at sign-out, and leaves someone else's (#1789)", () => {
    const storage = new MemoryStorage();
    const things = [`horatio.play.modifiers.${ROSA}`, `horatio.feed.${ROSA}`, `horatio.fight.${NEW}`];
    for (const key of things) for (const who of [ME, OTHER]) writeOwn(key, who, who, storage);
    clearDevice(storage, ME);
    for (const key of things) {
      expect(readOwn(key, ME, storage)).toBeNull();
      expect(readOwn(key, OTHER, storage)).toBe(OTHER);
    }
    // With nobody known, everything goes.
    clearDevice(storage);
    expect(storage.length).toBe(0);
  });

  it("reads what was kept before it said whose it is, until it is kept again (#1789)", () => {
    const storage = new MemoryStorage();
    const key = `horatio.feed.${ROSA}`;
    storage.setItem(key, "before");
    expect(readOwn(key, ME, storage)).toBe("before");
    writeOwn(key, ME, "mine", storage);
    expect(readOwn(key, ME, storage)).toBe("mine");
    expect(readOwn(key, OTHER, storage)).toBeNull();
    storage.setItem(key, "before");
    writeOwn(key, ME, null, storage);
    expect(storage.length).toBe(0);
  });
});

describe("a troupe's kept scenes", () => {
  const SCENE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const kept = { troupe: HOME, scenes: new Set([SCENE]), cards: new Set([ROSA, OLD]) };

  it("holds the troupe, its scene list, its scenes and every card's Play View, PCs too", () => {
    for (const key of [["troupe", HOME], ["scenes", HOME, false], ["scenes", HOME, true], ["scene", SCENE], ["play", ROSA], ["play-reference", OLD]]) expect(keepsSceneQuery(key, kept)).toBe(true);
  });

  it("holds nothing of another troupe, or any other staff screen", () => {
    for (const key of [["troupe", OTHER], ["scenes", OTHER, true], ["scene", OTHER], ["play", OTHER], ["roster", HOME], ["npcs", HOME], ["check-in", HOME], ["character", ROSA]])
      expect(keepsSceneQuery(key, kept)).toBe(false);
  });

  it("is listed per person, each troupe under a key of its own", () => {
    const storage = new MemoryStorage();
    setKeptTroupes(ME, [HOME, HOME, OTHER], storage);
    expect(keptTroupes(ME, storage)).toEqual([HOME, OTHER]);
    expect(keptTroupes(OTHER, storage)).toEqual([]);
    expect(scenesKey(ME, HOME)).not.toBe(scenesKey(ME, OTHER));
    expect(scenesKey(ME, HOME)).not.toBe(scenesKey(OTHER, HOME));
  });
});
