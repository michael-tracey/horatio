import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import { ErrorText } from "../../components/ui";
import { npcCopyName, takenBoxes, type Taken } from "./npcCopy";

/**
 * What the NPC takes from the character (#1712), all off to start: ticked, it moves to
 * the NPC; unticked, it stays. Each says what players could notice.
 */
export function NpcTakes({ characterId, name, taken, onChange }: { characterId: string; name: string; taken: Taken; onChange: (taken: Taken) => void }) {
  const found = useQuery({
    queryKey: ["npc-copy", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/npc-copy", { params: { path: { character_id: characterId } } })),
  });
  if (!found.data) return <ErrorText error={found.error} />;
  return (
    <fieldset className="flex flex-col gap-2 text-sm">
      <legend className="mb-1 text-mist">What the NPC takes</legend>
      <p className="text-xs text-mist">What you tick moves to the NPC. The rest stays with {name}.</p>
      {takenBoxes(found.data, name).map((box) => (
        <label key={box.key} className={`flex items-start gap-2 ${box.has ? "" : "text-mist"}`}>
          <input type="checkbox" className="mt-1" disabled={!box.has} checked={taken[box.key]} onChange={(e) => onChange({ ...taken, [box.key]: e.target.checked })} />
          <span>
            {box.label}
            <span className="block text-xs text-mist">{box.has ? box.about : "None to take."}</span>
          </span>
        </label>
      ))}
      {npcCopyName(name, taken) === name && (
        <p role="note" className="text-xs text-mist">
          Players see the name of who holds these, so the NPC is named {name}, without “[NPC]”. Its NPC badge tells you them apart.
        </p>
      )}
    </fieldset>
  );
}
