import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { CharacterOut, IdentityOut } from "../../api/types";
import { Button, ErrorText, Input } from "../../components/ui";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import { actionsText, testText } from "../../identityInvestigations";

export function useIdentities(characterId: string) {
  return useQuery({
    queryKey: ["identities", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/identities", { params: { path: { character_id: characterId } } })),
  });
}

/** What an identity's rating stands up to, and who has Accepted it (MET: VtM core pp. 99, 310). */
export function IdentityNote({ identity, className = "text-xs text-mist" }: { identity: IdentityOut; className?: string }) {
  return (
    <p className={className}>
      {identity.line}
      {identity.accepted_by && <span className="text-parchment"> Accepted by {identity.accepted_by}.</span>}
    </p>
  );
}

/**
 * One Alternate Identity on the sheet, under its row: what its rating means,
 * and the sect or group that has Accepted it, which the player and staff set.
 */
export function IdentityPanel({ character, detail }: { character: CharacterOut; detail: string }) {
  const data = useIdentities(character.id);
  const [accepted, setAccepted] = useState<string | null>(null);
  const save = useAction(
    (by: string) =>
      unwrap(
        api.PUT("/api/characters/{character_id}/identities", {
          params: { path: { character_id: character.id } },
          body: { identities: [{ name: detail, accepted_by: by.trim() }] },
        }),
      ),
    [["identities", character.id]],
    { done: (_, by) => setAccepted((now) => kept(now, by, null)) },
  );
  const identity = data.data?.identities.find((i) => i.name === detail);
  if (!data.data || !identity) return null;
  const label = detail || "Alternate Identity";
  return (
    <div className="mb-1 ml-3 border-l border-ash pl-3 text-xs" aria-label={`About ${label}`}>
      <IdentityNote identity={identity} />
      <Investigations identity={identity} />
      {accepted === null ? (
        data.data.can_edit &&
        detail && (
          <button className="mt-0.5 text-mist underline hover:text-gold" onClick={() => setAccepted(identity.accepted_by)}>
            {identity.accepted_by ? "Edit who Accepts it" : "Accepted by a sect or group?"}
          </button>
        )
      ) : (
        <form
          className="mt-1 flex flex-wrap items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(accepted);
          }}
        >
          <Input aria-label={`Who Accepts ${label}`} value={accepted} onChange={(e) => setAccepted(e.target.value)} placeholder="Such as the Sabbat; empty for none" className="min-h-7 w-56 py-0.5 text-xs" />
          <Button type="submit" className="min-h-7 px-2 py-0.5 text-xs" disabled={save.isPending}>
            Save
          </Button>
          <Button type="button" variant="ghost" className="min-h-7 px-2 py-0.5 text-xs" onClick={() => setAccepted(null)}>
            Cancel
          </Button>
        </form>
      )}
      <ErrorText error={save.error} />
    </div>
  );
}

/**
 * Who is investigating the identity and how far each has got, and whether its cover
 * was broken (#1376): sent only to the storytellers and assistant storytellers of a
 * troupe where it is being investigated, never to its player.
 */
function Investigations({ identity }: { identity: IdentityOut }) {
  const investigations = identity.investigations;
  if (!identity.broken_by && !investigations?.length) return null;
  return (
    <div className="mt-0.5 flex flex-col gap-0.5" aria-label="Investigations">
      {identity.broken_by && (
        <p className="text-gold">
          Its cover was broken by {identity.broken_by}
          {identity.broken_in ? ` in ${identity.broken_in}` : ""}.
        </p>
      )}
      {investigations?.map((i) => (
        <p key={i.character_id} className="text-mist">
          {i.character_name} is investigating it: {actionsText(i.spent)} of {identity.dots} spent toward the next test.
          {i.tests.map((t) => ` ${testText(t)}`).join("")}
        </p>
      ))}
      <p className="text-mist">Only storytellers and assistants see this.</p>
    </div>
  );
}
