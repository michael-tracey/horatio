import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../api/client";
import { useAction } from "../hooks";
import { ErrorText, Select } from "./ui";

/**
 * Who a player means by someone not listed they aimed an action at (#1362): staff link
 * the words to a character of the troupe, any of them, listed or not. The player never
 * learns which.
 */
export function NamedLink({ cycleId, responseId, words, linked }: { cycleId: string; responseId: string; words: string; linked: string | null }) {
  const linkable = useQuery({
    queryKey: ["aimed-linkable", cycleId],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/aimed/linkable", { params: { path: { cycle_id: cycleId } } })),
  });
  const link = useAction((characterId: string) =>
    unwrap(api.PUT("/api/responses/{response_id}/named-link", { params: { path: { response_id: responseId } }, body: { words, character_id: characterId || null } })),
  );
  return (
    <label className="flex flex-wrap items-center gap-2 text-mist">
      Who they mean by “{words}”
      <Select className="w-auto" value={linked ?? ""} disabled={link.isPending || linkable.isPending} onChange={(e) => link.mutate(e.target.value)}>
        <option value="">Not linked yet</option>
        {(linkable.data ?? []).map((c) => (
          <option key={c.id} value={c.id}>
            {c.npc ? `${c.name} (NPC)` : c.name}
          </option>
        ))}
      </Select>
      <ErrorText error={link.error ?? linkable.error} />
    </label>
  );
}
