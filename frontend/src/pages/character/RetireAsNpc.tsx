import { useState } from "react";
import { useNavigate } from "react-router";
import { api, unwrap } from "../../api/client";
import type { CharacterOut } from "../../api/types";
import { useToast } from "../../components/Toast";
import { useAction } from "../../hooks";
import { NpcTakes } from "../troupe/NpcTakes";
import { NOTHING, npcCopyName, type Taken } from "../troupe/npcCopy";
import { LeavingForm, type LeavingBody } from "./Leaving";

/**
 * Its home troupe's running staff retire a player's character and make an NPC of it, in
 * one step (#1712): why it left, as its player would say, and what the NPC takes.
 */
export function RetireAsNpc({ character, onDone }: { character: CharacterOut; onDone: () => void }) {
  const [taken, setTaken] = useState<Taken>(NOTHING);
  const navigate = useNavigate();
  const toast = useToast();
  const npc = npcCopyName(character.name, taken);
  const retire = useAction(async (body: LeavingBody) => {
    const made = await unwrap(
      api.POST("/api/characters/{character_id}/retire-as-npc", { params: { path: { character_id: character.id } }, body: { ...body, ...taken } }),
    );
    const left = made.left_out.length ? ` Left out: ${made.left_out.join(", ")}.` : "";
    toast({ message: `Retired ${character.name}, and made the NPC ${made.character.name}.${left}` });
    onDone();
    navigate(`/characters/${made.character.id}`);
  });
  return (
    <div className="flex flex-col gap-3">
      <ul className="list-disc space-y-1 pl-5 text-sm">
        <li>{character.name} is retired, and stays with its player.</li>
        <li>
          The troupe gets a new NPC, {npc}: a copy of its sheet as it stands, with its clan, sect, sire, backstory and picture.
        </li>
        <li>Its player is told that you retired it, and why. They aren't told of the NPC.</li>
      </ul>
      <LeavingForm
        character={character}
        initial={{ reason: null, listed: null }}
        submit="Retire and make an NPC"
        noteHint="Goes in the character's log, and is told to its player."
        pending={retire.isPending}
        error={retire.error}
        onSubmit={(body) => retire.mutate(body)}
        onCancel={onDone}
        bondsGo={taken.bonds}
      >
        <NpcTakes characterId={character.id} name={character.name} taken={taken} onChange={setTaken} />
      </LeavingForm>
    </div>
  );
}
