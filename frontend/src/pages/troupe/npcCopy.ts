import type { components } from "../../api/schema";

export type NpcCopyPreview = components["schemas"]["NpcCopyPreview"];

/** What an NPC made of a character can take with it (horatio.npc_carrying, #1712). */
export type Taken = { titles: boolean; status: boolean; equipment: boolean; boons: boolean; bonds: boolean };

export const NOTHING: Taken = { titles: false, status: false, equipment: false, boons: false, bonds: false };

/** Players read the name of who holds one of these, so the NPC goes without "[NPC]". */
export function npcCopyName(name: string, taken: Taken = NOTHING): string {
  return taken.titles || taken.boons || taken.bonds ? name : `[NPC] ${name}`;
}

export type Box = { key: keyof Taken; label: string; has: boolean; about: string };

/** Each box: what it has to take, and what players could notice if it is ticked. */
export function takenBoxes(found: NpcCopyPreview, name: string): Box[] {
  const counted = (label: string, n: number) => (n ? `${label} (${n})` : label);
  return [
    {
      key: "titles",
      label: found.titles.length ? `Titles (${found.titles.join(", ")})` : "Titles",
      has: found.titles.length > 0,
      about: `Everyone sees ${name} go on holding them, on the Who's Who and in the court history, now with no player named.`,
    },
    { key: "status", label: counted("Status", found.status), has: found.status > 0, about: "Its player can see that it's gone from their character." },
    { key: "equipment", label: counted("Equipment", found.equipment), has: found.equipment > 0, about: "Its player can see that it's gone from their character." },
    {
      key: "boons",
      label: counted("Standing boons", found.boons),
      has: found.boons > 0,
      about: "Its player can see that they're gone. The other side and the Harpy see them stand as before.",
    },
    {
      key: "bonds",
      label: counted("Blood bonds", found.bonds),
      has: found.bonds > 0,
      about: "Its player can see that they're gone. They neither fade nor end at Final Death, and the other side sees no change.",
    },
  ];
}
