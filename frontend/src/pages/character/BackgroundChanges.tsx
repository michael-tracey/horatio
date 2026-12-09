import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { LowerIn } from "../../api/types";
import { backgroundName, changedText } from "../../backgroundChanges";
import { LowerBackgroundForm } from "../../components/LowerBackground";
import { Button, Card, ErrorText } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";

/**
 * Backgrounds raised or lowered for now: Crafts, Performance, overtaxed Resources, and
 * any staff have lowered (#1373). Shown only while there are any, except to its home
 * troupe's storytellers and assistants, who lower one here and give one back early.
 */
export function BackgroundChanges({ characterId, characterName, canLower = false }: { characterId: string; characterName: string; canLower?: boolean }) {
  const dates = useDates();
  const client = useQueryClient();
  const key = ["background-changes", characterId];
  const path = { params: { path: { character_id: characterId } } };
  const changes = useQuery({
    queryKey: key,
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/background-changes", path)),
  });
  const [lowering, setLowering] = useState(false);
  const lower = useAction(
    async (body: LowerIn) => {
      client.setQueryData(key, await unwrap(api.POST("/api/characters/{character_id}/background-changes", { ...path, body })));
      setLowering(false);
    },
    [["background-lowering", characterId], ["play", characterId]],
  );
  const giveBack = useAction(
    async (changeId: string) => {
      const path = { params: { path: { character_id: characterId, change_id: changeId } } };
      client.setQueryData(key, await unwrap(api.POST("/api/characters/{character_id}/background-changes/{change_id}/give-back", path)));
    },
    [["background-lowering", characterId], ["play", characterId]],
  );
  if (changes.isPending) return null;
  const list = changes.data ?? [];
  if (!list.length && !canLower) return null;
  return (
    <Card dense title="Backgrounds changed for now">
      {list.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {list.map((b) => (
            <li key={`${b.trait}/${b.detail}`} className="flex flex-col gap-1">
              <span>{changedText(b, dates)}</span>
              {canLower &&
                b.changes
                  .filter((c) => c.source === "lowered")
                  .map((c) => (
                    <span key={c.id} className="flex flex-wrap items-center gap-2 text-xs text-mist">
                      {c.reason && !c.reason_shown && <span>Only staff see why.</span>}
                      <Button variant="ghost" className="min-h-8 px-2" disabled={giveBack.isPending} onClick={() => giveBack.mutate(c.id)}>
                        Give {backgroundName(b)} back now
                      </Button>
                    </span>
                  ))}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-mist">None now.</p>
      )}
      <ErrorText error={giveBack.error} />
      {canLower &&
        (lowering ? (
          <div className="mt-2 flex flex-col gap-2 border-t border-ash pt-2">
            <LowerBackgroundForm characterId={characterId} characterName={characterName} pending={lower.isPending} error={lower.error} onLower={(body) => lower.mutate(body)} />
            <Button variant="ghost" className="self-start px-0" onClick={() => setLowering(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button variant="ghost" className="mt-1 self-start px-0" onClick={() => setLowering(true)}>
            Lower a background…
          </Button>
        ))}
    </Card>
  );
}
