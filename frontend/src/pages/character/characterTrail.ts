import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import type { CharacterOut, TroupeOut } from "../../api/types";
import type { Crumb } from "../../components/Breadcrumb";
import { useCustodianOn } from "../../custodianAccess";
import { useMe } from "../../hooks";
import { abilities } from "../troupe/roles";
import { rosterLevelCrumbs } from "../troupe/roster";

type TrailCharacter = Pick<CharacterOut, "id" | "name" | "kind" | "player_id" | "home_troupe_id" | "owner_troupe_id">;

/** The troupe a character lives in: a PC's home troupe, the troupe that keeps an NPC.
 * Null for a PC with no home troupe yet. */
export function homeOf(c: Pick<CharacterOut, "home_troupe_id" | "owner_troupe_id">): string | null {
  return c.home_troupe_id ?? c.owner_troupe_id ?? null;
}

/**
 * What the person looking at a character may open on the way to it, which decides its
 * trail (#1345). Each is what the troupe's own pages let them open, so a crumb never
 * leads to a page they can't see.
 */
export type TrailViewer = {
  /** A PC's own player. */
  mine: boolean;
  /** The running staff of the troupe it lives in (or the custodian, access on): they open
   * its Roster and each of the Roster's levels. */
  running: boolean;
  /** An NPC assigned to them to view and play (#1341): they open its troupe's Roster on its
   * NPCs, which shows them their own. */
  assigned: boolean;
};

/** Who `me` is to the character, from `home`, the troupe it lives in, as `me` sees it
 * (its `my_role`). */
export function trailViewer(c: Pick<CharacterOut, "kind" | "player_id">, meId: string | undefined, home: Pick<TroupeOut, "my_role"> | undefined, custodianOn: boolean): TrailViewer {
  return {
    mine: c.kind === "pc" && c.player_id === meId,
    running: !!home && abilities(home.my_role, custodianOn).running,
    // Until NPCs can be assigned (#1341), whose character record says `assigned_to_you`.
    assigned: false,
  };
}

/**
 * The trail above a character's page (#1345): where it lives, not the way the person came,
 * whether from the Roster, Who's Who, a scene or a search. A map, not a history.
 * - An NPC: its troupe › Roster › NPCs.
 * - A PC, to its home troupe's running staff: the troupe › Roster › Characters.
 * - Its own player: none. Players don't see the Roster, so they keep the way back they have.
 * - An NPC assigned to them (#1341): its troupe › Roster › NPCs, which shows them theirs.
 * - Anyone else (a visiting troupe's staff, who see the character and not its home troupe's
 *   court, #1289): none, as the Roster above it isn't theirs to open.
 * Null where there is none, and the page keeps its own way back.
 */
export function characterCrumbs(c: TrailCharacter, viewer: TrailViewer, troupeName: string | undefined): Crumb[] | null {
  const home = homeOf(c);
  if (!home || viewer.mine) return null;
  if (viewer.running) return rosterLevelCrumbs(home, troupeName, c.kind === "npc" ? "npcs" : "pcs");
  if (viewer.assigned && c.kind === "npc") return rosterLevelCrumbs(home, troupeName, "npcs");
  return null;
}

/** The trail on a character's own sub-pages (its printed sheet, badge, Jyhad card): its
 * page's trail, then the character. Null where its page has none. */
export function characterPageCrumbs(c: TrailCharacter, viewer: TrailViewer, troupeName: string | undefined): Crumb[] | null {
  const crumbs = characterCrumbs(c, viewer, troupeName);
  return crumbs && [...crumbs, { label: c.name, to: `/characters/${c.id}` }];
}

/**
 * The trail for the signed-in person on a character's page (`under` false) or one of its
 * sub-pages (`under` true): undefined while it is still being worked out, null where there
 * is none. From the troupe it lives in, as they see it: its name, and their role there.
 */
export function useCharacterTrail(c: TrailCharacter | undefined, under = false): Crumb[] | null | undefined {
  const me = useMe();
  const custodianOn = useCustodianOn();
  const homeId = c ? homeOf(c) : null;
  const mine = !!c && c.kind === "pc" && !!me.data && c.player_id === me.data.id;
  const home = useQuery({
    queryKey: ["troupe", homeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: homeId! } } })),
    enabled: !!homeId && !mine,
  });
  if (!c || me.isPending) return undefined;
  const viewer = trailViewer(c, me.data?.id, home.data, custodianOn);
  if (!viewer.mine && homeId && home.isPending) return undefined;
  return (under ? characterPageCrumbs : characterCrumbs)(c, viewer, home.data?.name);
}
