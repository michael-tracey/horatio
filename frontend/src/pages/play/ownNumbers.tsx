import type { ExpendableOut, PlayView } from "../../api/types";
import { changedNumbers } from "../troupe/npcNumbers";
import { TRACK } from "./tracker";

/** An NPC's extra tracks (#1691), such as armour, with what is left of each: a limited use on the Play View, tapped as its key ("track:<id>"). A group's are on each member. */
export function ownTracks(view: Pick<PlayView, "expendables">): ExpendableOut[] {
  return view.expendables.filter((e) => e.key.startsWith(TRACK));
}

/** What staff noted beside an NPC's health (#1691): how it heals and what it resists, and Horatio's numbers where they set their own. */
export function OwnNumbersNote({ view }: { view: Pick<PlayView, "numbers" | "npc_form"> }) {
  const numbers = view.numbers;
  if (!numbers) return null;
  const changed = changedNumbers(numbers, view.npc_form === "stock" ? "book" : "sheet");
  if (!numbers.heals && !numbers.resists && changed.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5 text-sm">
      {numbers.heals && (
        <p>
          <span className="text-gold">Heals </span>
          {numbers.heals}
        </p>
      )}
      {numbers.resists && (
        <p>
          <span className="text-gold">Resists </span>
          {numbers.resists}
        </p>
      )}
      {changed.length > 0 && <p className="text-xs text-mist">{changed.join(" · ")}</p>}
    </div>
  );
}
