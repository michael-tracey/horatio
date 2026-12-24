import type { FedOut, MapAreaOut, TerritoryUseOut } from "../../api/types";
import { ICONS } from "../../components/Icon";
import { andList, centre } from "./mapLayers";

/*
 * A downtime cycle's feeding on the map (#1626), for staff alone: on each feeding territory,
 * how many fed there against its vessels, with a mark if it is overcrowded, was poached in
 * or was patrolled. It is the Feeding tab's own count (horatio.feeding.territory_use), asked
 * for apart from the map, whose own answers never hold it. The same on a picture
 * (CycleFeeding.tsx) and on a real-world map (worldFeeding.ts), drawn from the shapes here.
 */

export type FeedingSign = "crowded" | "poached" | "patrolled";

/** Each sign by its shape, colour and word: never by colour alone. */
export const SIGNS: Record<FeedingSign, { word: string; icon: string; colour: "gold" | "blood-bright" | "parchment" }> = {
  crowded: { word: "Overcrowded", icon: ICONS.users, colour: "gold" },
  poached: { word: "Poached", icon: ICONS.mask, colour: "blood-bright" },
  patrolled: { word: "Patrolled", icon: ICONS.shield, colour: "parchment" },
};

/** What a territory's feeding is on the map: `id` is its shape's, `x` and `y` where the shape's name is. */
export type FeedingMark = { id: string; x: number; y: number; count: string; signs: FeedingSign[]; words: string };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function signsOf(use: TerritoryUseOut): FeedingSign[] {
  const fed = use.fed ?? [];
  return [use.crowded && ("crowded" as const), fed.some((f) => f.poaching) && ("poached" as const), !!use.patrols?.length && ("patrolled" as const)].filter((s) => s !== false);
}

/** "3 fed here, against 2 vessels". */
export function fedText(use: TerritoryUseOut): string {
  const fed = use.fed?.length ?? 0;
  return `${fed || "No one"} fed here, against ${plural(use.room, "vessel")}`;
}

/** What came of a poacher, once staff have answered: "poaching, caught by Agnes". */
export function poacherText(fed: FedOut, patrolled: boolean): string {
  if (fed.caught_by.length) return `poaching, caught by ${andList(fed.caught_by)}`;
  if (!patrolled) return "poaching, not caught: no one patrolled";
  return fed.answered ? "poaching, not caught" : "poaching, not answered yet";
}

/** "Patrolled by Agnes (2 actions)", or "" for no one. */
export function patrolText(use: TerritoryUseOut): string {
  const by = (use.patrols ?? []).map((p) => `${p.character_name} (${plural(p.actions, "action")})`);
  return by.length ? `Patrolled by ${andList(by)}` : "";
}

/** The use of each territory drawn among `areas`, as its shape is marked. */
export function feedingMarks(areas: readonly MapAreaOut[], uses: readonly TerritoryUseOut[]): FeedingMark[] {
  return areas.flatMap((a) => {
    const use = a.kind === "territory" && a.points.length >= 3 ? uses.find((u) => u.id === a.territory_id) : undefined;
    if (!use) return [];
    const [x, y] = centre(a.points);
    const signs = signsOf(use);
    return [{ id: a.id, x, y, count: `${use.fed?.length ?? 0}/${use.room}`, signs, words: [fedText(use), ...signs.map((s) => SIGNS[s].word.toLowerCase())].join(", ") }];
  });
}

/** The territories with no shape among `areas`, so none is missed. */
export function notDrawn(areas: readonly MapAreaOut[], uses: readonly TerritoryUseOut[]): TerritoryUseOut[] {
  const drawn = new Set(areas.map((a) => a.territory_id));
  return uses.filter((u) => !drawn.has(u.id));
}

/*
 * The mark, in screen pixels: a plate under the territory's name and its holder's, with the
 * count and then each sign. A tap on it is one on the territory.
 */
export const PLATE_FONT = "bold 13px sans-serif";
export const PLATE_HEIGHT = 24;
/** How far below the middle of the shape the plate starts, clear of three lines of name. */
export const PLATE_BELOW = 22;
export const SIGN_SIZE = 16;
const PAD = 7;
const GAP = 4;

/** How wide the plate is, where its count is centred, and where each sign starts, from its left edge. */
export function plate({ count, signs }: Pick<FeedingMark, "count" | "signs">): { width: number; text: number; signs: number[] } {
  const text = count.length * 7.6;
  const first = PAD + text + GAP;
  return {
    width: PAD * 2 + text + signs.length * (SIGN_SIZE + GAP),
    text: PAD + text / 2,
    signs: signs.map((_, i) => first + i * (SIGN_SIZE + GAP)),
  };
}
