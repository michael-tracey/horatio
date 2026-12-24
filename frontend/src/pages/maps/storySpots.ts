import type { MapStoryOut } from "../../api/types";
import { inkOn } from "../news/posts";

/*
 * News stories on the map (#1639): each has a mark over where it happened, and those at
 * one spot share a mark, with how many there are, whose card lists them all. The mark
 * stands above its point, so it hides no pin there and has a tap target of its own. The
 * same on a picture (newsOnMap.tsx) and on a real-world map (worldNews.ts), which draw it
 * from the shapes here.
 */

/** Stories that happened at one spot, the newest first, whose place the mark is at. */
export type Spot = { id: string; stories: MapStoryOut[] };

/** How near stories are to share a mark: on a picture, this much of its width; on a real-world map, so many metres. At the closest zoom, any further apart are clear of each other. */
const NEAR_PICTURE = 0.006;
const NEAR_METRES = 25;
const METRES_A_DEGREE = 111_320;

type At = Pick<MapStoryOut, "x" | "y">;

function near(a: At, b: At, picture?: { width: number; height: number }): boolean {
  if (picture) return Math.hypot(a.x - b.x, ((a.y - b.y) * picture.height) / picture.width) <= NEAR_PICTURE;
  const across = (a.x - b.x) * Math.cos((a.y * Math.PI) / 180);
  return Math.hypot(across, a.y - b.y) * METRES_A_DEGREE <= NEAR_METRES;
}

/** The stories by the spots they happened at; `picture` is a picture map's, whose points are fractions of it. Each is in one spot, the first whose newest story it is near. */
export function storySpots(stories: readonly MapStoryOut[], picture?: { width: number; height: number } | null): Spot[] {
  const spots: Spot[] = [];
  for (const story of stories) {
    const spot = spots.find((s) => near(s.stories[0]!, story, picture ?? undefined));
    if (spot) spot.stories.push(story);
    else spots.push({ id: story.id, stories: [story] });
  }
  return spots;
}

/** The mark of a spot: its newest story's colour and place, and as strong as its strongest story. */
export function spotMark({ stories }: Spot): { x: number; y: number; colour: string; ink: string; count: number; faded: number } {
  const { x, y, colour } = stories[0]!;
  return { x, y, colour, ink: inkOn(colour), count: stories.length, faded: Math.min(...stories.map((s) => s.faded)) };
}

/** The mark in screen pixels from its point: a page on a stem, and the lines on it for a single story. */
export const PAGE = "M-9,-45H9A3,3 0 0 1 12,-42V-26A3,3 0 0 1 9,-23H3L0,0L-3,-23H-9A3,3 0 0 1 -12,-26V-42A3,3 0 0 1 -9,-45Z";
export const PRINT = "M-7,-39.5H7M-7,-34H7M-7,-28.5H2";
/** The page's middle, above the point, and the tap target round it: 44 px across, clear of a pin at the point. */
export const MIDDLE = 34;
export const REACH = 22;
/** How far a story's card is kept above its point, for the mark to be clear of it too. */
export const ROOM_ABOVE = MIDDLE + 12;
export const BOLD = "bold 13px sans-serif";
/** What a count is written as: no more than fits. */
export const countText = (n: number) => (n > 99 ? "99+" : String(n));
