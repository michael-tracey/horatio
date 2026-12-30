import type { QueryKey } from "@tanstack/react-query";
import type { CharacterListOut } from "../api/types";

/**
 * What Horatio keeps on a device for a game with no signal (#502), and whose it is.
 *
 * A person chooses, on each device, whether their characters are kept there
 * ("Keep my characters on this device"). Kept, the answers the app has for their
 * own active characters (the sheet, the Play View, its reference and powers), the
 * rules those need, who they are, and their troupes' latest news and
 * announcements (the last 30 days, and those pinned, #510, #511), are stored under their own key, so one
 * person's never shows for another. Staff screens and other players' characters
 * are never kept, whoever the person is, but for one thing: the running staff of a
 * troupe may keep its scenes, each troupe they press it in under a key of its own
 * (#503). Signing out clears it all.
 */

export type Keeping = "on" | "off";

const SETTING = "horatio.offline.keep.";
/** The device has asked its question once (KeepQuestion), whoever answered. */
const ASKED = "horatio.offline.asked";
/** Whose kept answers to load when the app opens, before it can ask who is signed in. */
const WHO = "horatio.offline.who";

function read(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(storage: Storage | undefined, key: string, value: string | null): void {
  try {
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch {
    // A private window keeps nothing: the setting lasts as long as the page.
  }
}

/** This person's choice on this device, or null before they have made one (it is off until then). */
export function keeping(userId: string, storage: Storage | undefined = globalThis.localStorage): Keeping | null {
  const value = read(storage, SETTING + userId);
  return value === "on" || value === "off" ? value : null;
}

export function setKeeping(userId: string, value: Keeping | null, storage: Storage | undefined = globalThis.localStorage): void {
  write(storage, SETTING + userId, value);
}

export function wasAsked(storage: Storage | undefined = globalThis.localStorage): boolean {
  return read(storage, ASKED) === "1";
}

export function markAsked(storage: Storage | undefined = globalThis.localStorage): void {
  write(storage, ASKED, "1");
}

/** The person whose kept answers the app loads as it opens, if they keep them here. */
export function keptFor(storage: Storage | undefined = globalThis.localStorage): string | null {
  const who = read(storage, WHO);
  return who && keeping(who, storage) === "on" ? who : null;
}

export function setKeptFor(userId: string | null, storage: Storage | undefined = globalThis.localStorage): void {
  write(storage, WHO, userId);
}

/** The key a person's kept answers are stored under, in IndexedDB. */
export function recordKey(userId: string): string {
  return `person:${userId}`;
}

/** The characters kept for a person: their own player characters in play, not retired or still being made. */
export function keptCharacters(list: CharacterListOut[] | undefined, userId: string): CharacterListOut[] {
  return (list ?? []).filter((c) => c.player_id === userId && c.kind === "pc" && c.status !== "retired" && c.creation_complete);
}

/** What a person's kept answers may hold: their kept characters, those of them with a Play
 * View (not where the troupe doesn't use one, #673), and those characters' troupes. */
export type Mine = { characters: Set<string>; plays: Set<string>; troupes: Set<string> };

export function mineOf(list: CharacterListOut[] | undefined, userId: string): Mine {
  const kept = keptCharacters(list, userId);
  return {
    characters: new Set(kept.map((c) => c.id)),
    plays: new Set(kept.filter((c) => c.play_view).map((c) => c.id)),
    troupes: new Set(kept.flatMap((c) => [c.home_troupe_id, c.building_troupe_id].filter((t): t is string => !!t))),
  };
}

/** Who the person is, their characters and troupes, and the throw pictures they chose
 * (#671, pages/play/chosenThrows.ts): about them alone. */
const PERSON = new Set(["me", "characters", "troupes", "throw-images"]);
/** The rules: the same for everyone. */
const RULES = new Set(["catalogue", "splats"]);
/** The Play View's own, about one character: kept only for one with a Play View. */
const PLAY = new Set(["play", "play-reference", "play-games", "play-boons"]);
/** About one character, named second in the key: kept for the person's own. The sheet and
 * what it shows, and the Play View and its tabs. Never the Play View's Others tab, which
 * is about other characters, nor anything between games (downtimes, XP, results). */
const CHARACTER = new Set([
  "character",
  "sheet",
  ...PLAY,
  "character-equipment",
  "teaching",
  "power-choices",
  "retainers",
  "specializations",
  "identities",
  "status",
  "character-titles",
  "character-shared",
  "held-locations",
  "haven",
  "character-locations",
  "domitor",
  "picture",
]);

/** Whether a query's answer is kept on the device for the person whose `mine` it is. */
export function keepsQuery(key: QueryKey, mine: Mine): boolean {
  const [what, of] = key;
  if (typeof what !== "string") return false;
  if (PERSON.has(what) || RULES.has(what)) return true;
  if (what === "troupe") return typeof of === "string" && mine.troupes.has(of);
  // A troupe's news: its agencies, and the first page of its list (the last 30 days), not a filtered or older page.
  if (what === "agencies" || what === "posts-glance") return typeof of === "string" && mine.troupes.has(of);
  if (what === "posts") return key.length === 3 && typeof of === "string" && mine.troupes.has(of);
  if (PLAY.has(what)) return typeof of === "string" && mine.plays.has(of);
  if (CHARACTER.has(what)) return typeof of === "string" && mine.characters.has(of);
  return false;
}

/** What only someone the character is still theirs to see is answered: refused one of these, all of it is lost to them. */
const WHOLE = new Set(["character", "sheet", "play", "play-reference"]);
/** About a troupe or one of its scenes, named second in the key. */
const TROUPE = new Set(["troupe", "agencies", "posts", "posts-glance", "scenes", "scene"]);

/** Whether a query is about a character, with the character it is about. */
export function aboutCharacter(key: QueryKey, id: string): boolean {
  return typeof key[0] === "string" && CHARACTER.has(key[0]) && key[1] === id;
}

/** What a refusal of a query's answer says is lost (#1737): the character it is about, only
 * itself, or nothing that is kept (who the person is, the rules). */
export function lostWith(key: QueryKey): "character" | "itself" | null {
  const [what, of] = key;
  if (typeof what !== "string" || typeof of !== "string") return null;
  if (WHOLE.has(what)) return "character";
  return CHARACTER.has(what) || TROUPE.has(what) ? "itself" : null;
}

/** Taps waiting to be sent are kept as `horatio.play.<character id>.<person's id>`, so whoever else signs in
 * on the device never shows, sends or loses them (#1782). Any from before that are under the character
 * alone, with whose they are beside them (#1747), or not: nobody can say, so they are anyone's. */
const QUEUED = "horatio.play.";
const QUEUE = /^horatio\.play\.([0-9a-f-]{36})(?:\.([0-9a-f-]{36}))?$/;
/** What else the Play View has kept about a character on the device: its reference and
 * equipment (before #502), the modifiers set on it, its notepad not yet saved (#1410),
 * and a feeding under way; and the ticks on a scene's fight a reload left to send (#1597), and whose waiting taps are (#1747). */
const CHARACTER_DATA = /^horatio\.(play\.(reference|equipment|modifiers|notepad|taps)\.|(feed|fight)\.[0-9a-f-]{36}(\.|$))/;

function keysOf(storage: Storage | undefined): string[] {
  try {
    return storage ? Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k): k is string => k !== null) : [];
  } catch {
    return [];
  }
}

/** The character's name as whoever made the taps waiting for it knew it (#1747), kept beside them. */
const TAPS_OF = "horatio.play.taps.";

/** What a person's own taps are kept under, and their record: with nobody known, the character alone. */
const under = (key: string, who: string | null) => key + (who ? `.${who}` : "");

/** What is kept on the device under `key` for one person (#1789), or what was kept there before it said whose it is. */
export function readOwn(key: string, who: string | null, storage: Storage | undefined = globalThis.localStorage): string | null {
  return (who ? read(storage, under(key, who)) : null) ?? read(storage, key);
}

/** Keeps it for that person alone, or with null keeps nothing. One from before is what they began from, so it goes. */
export function writeOwn(key: string, who: string | null, value: string | null, storage: Storage | undefined = globalThis.localStorage): void {
  write(storage, under(key, who), value);
  if (who) write(storage, key, null);
}

function tapsIn(storage: Storage | undefined, key: string): { id: string }[] {
  try {
    const parsed: unknown = JSON.parse(read(storage, key) ?? "[]");
    return Array.isArray(parsed) ? (parsed as { id: string }[]).filter((t) => t && typeof t.id === "string") : [];
  } catch {
    return [];
  }
}

function tapsOf(storage: Storage | undefined, key: string): { who: string; name: string } | null {
  try {
    const { who, name } = (JSON.parse(read(storage, TAPS_OF + key) ?? "{}") ?? {}) as { who?: unknown; name?: unknown };
    return typeof who === "string" && typeof name === "string" ? { who, name } : null;
  } catch {
    return null;
  }
}

/** Whether what is kept under the character alone is this person's, or nobody's that is known. */
function theirsBefore(characterId: string, who: string | null, storage: Storage | undefined): boolean {
  const of = tapsOf(storage, characterId);
  return !of || of.who === who;
}

/** The taps this person has waiting for a character, oldest first. */
export function tapsKept(characterId: string, who: string | null, storage: Storage | undefined = globalThis.localStorage): { id: string }[] {
  const before = theirsBefore(characterId, who, storage) ? tapsIn(storage, QUEUED + characterId) : [];
  return who ? [...before, ...tapsIn(storage, QUEUED + under(characterId, who))] : before;
}

/** Keeps them as they are now: none is nothing kept, nor the character's name. */
export function keepTaps(characterId: string, who: string | null, taps: { id: string }[], storage: Storage | undefined = globalThis.localStorage): void {
  const before = theirsBefore(characterId, who, storage);
  if (!who && !before) return;
  if (who && before) {
    const of = tapsOf(storage, characterId);
    write(storage, QUEUED + characterId, null);
    write(storage, TAPS_OF + characterId, null);
    if (of) rememberTaps(characterId, who, of.name, storage);
  }
  write(storage, QUEUED + under(characterId, who), taps.length ? JSON.stringify(taps) : null);
  if (!taps.length) write(storage, TAPS_OF + under(characterId, who), null);
}

/** The character's name, kept beside a person's taps for it while any wait. */
export function rememberTaps(characterId: string, who: string, name: string, storage: Storage | undefined = globalThis.localStorage): void {
  write(storage, TAPS_OF + under(characterId, who), JSON.stringify({ who, name }));
}

/** The taps this person has waiting on this device, by character, with its name where that was kept. */
export function waitingTaps(who: string | null, storage: Storage | undefined = globalThis.localStorage): { characterId: string; name: string | null; taps: { id: string }[] }[] {
  const characters = new Set(keysOf(storage).flatMap((key) => QUEUE.exec(key)?.[1] ?? []));
  return [...characters].flatMap((characterId) => {
    const taps = tapsKept(characterId, who, storage);
    const of = tapsOf(storage, under(characterId, who)) ?? tapsOf(storage, characterId);
    return taps.length ? [{ characterId, name: of && of.who === who ? of.name : null, taps }] : [];
  });
}

/** Taps the server has, or never will, gone from what this person has waiting; any made since stay. */
export function dropSent(characterId: string, who: string | null, sent: string[], storage: Storage | undefined = globalThis.localStorage): void {
  keepTaps(characterId, who, tapsKept(characterId, who, storage).filter((t) => !sent.includes(t.id)), storage);
}

/** How many taps this person has waiting on this device to be sent, for every character. */
export function tapsWaiting(who: string | null, storage: Storage | undefined = globalThis.localStorage): number {
  return waitingTaps(who, storage).reduce((n, q) => n + q.taps.length, 0);
}

/** What is kept on the device for one person: their taps, whose those are, a notepad not yet saved (pages/play/notepad.ts),
 * and their modifiers, a feeding under way and ticks on a scene's fight (#1789). */
const ONE_PERSONS = /^horatio\.(?:play\.(?:(?:notepad|taps|modifiers)\.)?|feed\.|fight\.)[0-9a-f-]{36}\.([0-9a-f-]{36})$/;
/** Taps, or whose they are, from before each person had their own. */
const BEFORE = /^horatio\.play\.(?:taps\.)?([0-9a-f-]{36})$/;

/** At sign-out: the taps waiting and anything kept about a character go, but for what is
 * someone's other than `who`: their taps (#1782), a notepad (#1770) and the rest (#1789) stay for them. The app
 * loads no one's answers as it opens. The person's choice stays, so signing in again
 * on their own phone keeps their characters again; it holds nothing about them. */
export function clearDevice(storage: Storage | undefined = globalThis.localStorage, who: string | null = null): void {
  for (const key of keysOf(storage)) {
    const before = BEFORE.exec(key)?.[1];
    const of = ONE_PERSONS.exec(key)?.[1] ?? (before && tapsOf(storage, before)?.who);
    if (who && of && of !== who) continue;
    if (QUEUE.test(key) || CHARACTER_DATA.test(key)) write(storage, key, null);
  }
  setKeptFor(null, storage);
}

// --- A troupe's scenes, kept by its running staff (#503) -------------------------

const SCENES = "horatio.offline.scenes.";

/** The troupes whose scenes a person keeps on this device. */
export function keptTroupes(userId: string, storage: Storage | undefined = globalThis.localStorage): string[] {
  try {
    const parsed: unknown = JSON.parse(read(storage, SCENES + userId) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export function setKeptTroupes(userId: string, troupes: string[], storage: Storage | undefined = globalThis.localStorage): void {
  write(storage, SCENES + userId, troupes.length ? JSON.stringify([...new Set(troupes)]) : null);
}

/** The key a troupe's kept scenes are stored under: the person's, and that troupe's alone. */
export function scenesKey(userId: string, troupeId: string): string {
  return `scenes:${userId}:${troupeId}`;
}

/** What a troupe's kept scenes may hold: the troupe, its scenes, and the characters on their cards. */
export type SceneSet = { troupe: string; scenes: Set<string>; cards: Set<string> };

/** Whether a query's answer belongs with a troupe's kept scenes. PCs on a card are kept
 * too: a fight is half a scene without them, and its staff see their Play Views anyway. */
export function keepsSceneQuery(key: QueryKey, kept: SceneSet): boolean {
  const [what, of] = key;
  if (typeof of !== "string") return false;
  if (what === "troupe" || what === "scenes") return of === kept.troupe;
  if (what === "scene") return kept.scenes.has(of);
  if (what === "play" || what === "play-reference") return kept.cards.has(of);
  return false;
}
