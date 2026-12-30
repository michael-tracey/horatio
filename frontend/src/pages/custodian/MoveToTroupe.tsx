import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import { AtHandle } from "../../components/PersonPicker";
import { useToast } from "../../components/Toast";
import { Button, ErrorText, Field, Textarea } from "../../components/ui";
import { useRulesAction } from "../../hooks";
import { useLoaded } from "../../loaded";

type NpcMovePreview = components["schemas"]["NpcMovePreview"];

/** Where its downtime stands: "Winter: sent, and stays for staff to answer". */
export function downtimeLine(d: { cycle: string; sent: boolean }): string {
  return d.sent
    ? `Its downtime for ${d.cycle} is sent: it stays for staff to answer, and its player isn't told the results.`
    : `Its downtime for ${d.cycle} isn't sent. Someone it is assigned to can finish it.`;
}

/** The visit that ends, and the titles it gives up there. */
export function visitLine(v: { troupe: { name: string }; titles: string[] }): string {
  return v.titles.length ? `${v.troupe.name}, where it gives up ${v.titles.join(", ")}` : v.troupe.name;
}

/**
 * The custodian makes a character an NPC of its home troupe (#1711): what will happen,
 * a reason, then the move. The same character moves, so its player keeps nothing.
 */
export function MoveToTroupe({ characterId, characterName, onDone }: { characterId: string; characterName: string; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const toast = useToast();
  const path = { params: { path: { character_id: characterId } } };
  const preview = useQuery({
    queryKey: ["move-to-troupe", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/move-to-troupe", path)),
  });
  const move = useRulesAction(async () => {
    await unwrap(api.POST("/api/characters/{character_id}/move-to-troupe", { ...path, body: { reason } }));
    toast({ message: `${characterName} is an NPC of ${preview.data?.home_troupe?.name ?? "its troupe"} now.` });
  }, [["character", characterId]], { done: onDone });
  const loaded = useLoaded(preview);
  if (loaded.instead) return loaded.instead;
  const p = loaded.data;
  if (p.refusal || !p.home_troupe)
    return (
      <div className="flex flex-col gap-3">
        <ErrorText error={p.refusal} />
        <div className="flex justify-end">
          <Button variant="ghost" onClick={onDone}>
            Close
          </Button>
        </div>
      </div>
    );
  return (
    <form
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        move.mutate(undefined);
      }}
    >
      <p>
        Move <strong>{p.character_name}</strong>
        {p.retired && " (retired)"} from {p.from_player.display_name} <AtHandle handle={p.from_player.handle} /> to {p.home_troupe.name}, as an NPC of the troupe?
      </p>
      <WhatHappens preview={p} troupe={p.home_troupe.name} />
      <Field label="Reason" hint="Kept in the character's log, and told to its player and the troupe's storytellers.">
        <Textarea required rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorText error={move.error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!reason.trim() || move.isPending}>
          Move {p.character_name} to {p.home_troupe.name}
        </Button>
      </div>
    </form>
  );
}

function WhatHappens({ preview: p, troupe }: { preview: NpcMovePreview; troupe: string }) {
  const player = `@${p.from_player.handle}`;
  return (
    <ul className="list-disc space-y-1 pl-5">
      <li>
        The character itself moves, not a copy: {player} keeps nothing, and can no longer open it. To leave them theirs, retired, staff make an NPC of it instead.
      </li>
      <li>Its sheet, name, picture, backstory, titles, status, equipment, boons, blood bonds, sire and history stay with it.</li>
      <li>It leaves the Who's Who, unless it holds a title in {troupe}. Staff can list it there.</li>
      {p.retired && <li>It is active again, as an NPC.</li>}
      {p.visits.length > 0 && <li>It stops visiting {p.visits.map(visitLine).join("; ")}.</li>}
      {p.withdrawn.length > 0 && (
        <li>
          What {player} asked for or hadn't sent is withdrawn:
          <ul className="list-disc space-y-1 pl-5">
            {p.withdrawn.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </li>
      )}
      {p.downtimes.map((d) => (
        <li key={d.cycle}>{downtimeLine(d)}</li>
      ))}
      {p.conversations > 0 && (
        <li>
          It stays in its {p.conversations === 1 ? "private conversation" : `${p.conversations} private conversations`}, and {player} is let out.
        </li>
      )}
      {p.free_changes_open && <li>Its free changes as a new character end.</li>}
      <li>Its XP history is kept, but not shown while it is an NPC. Giving it to a player brings it back, which is how to undo this.</li>
    </ul>
  );
}
