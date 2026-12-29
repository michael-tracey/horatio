import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { StatBlockSourceOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { useClanName } from "../../components/ClanNames";
import { Dialog } from "../../components/Dialog";
import { LinkButton } from "../../components/LinkButton";
import { Button } from "../../components/ui";
import { useLoaded } from "../../loaded";
import { BlockCard } from "./BlockCard";
import { blockOf } from "./blocks";
import { htmlBlocks, plainBlocks } from "./copies";
import { CopyButton } from "./CopyButton";

/** On an NPC's page, for its troupe's running staff: its stat block to change for good, copy or print (#1692). */
export function StatBlockButton({ troupeId, characterId, name }: { troupeId: string; characterId: string; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Copy stat block…
      </Button>
      <Dialog title={`${name}'s stat block`} open={open} onClose={() => setOpen(false)} wide phoneFull>
        {open && <NpcStatBlock troupeId={troupeId} characterId={characterId} />}
      </Dialog>
    </>
  );
}

function NpcStatBlock({ troupeId, characterId }: { troupeId: string; characterId: string }) {
  const client = useQueryClient();
  const named = useClanName();
  const [notes, setNotes] = useState(false);
  const key = ["stat-blocks", troupeId, characterId];
  const source = useQuery({
    queryKey: key,
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/stat-blocks", { params: { path: { troupe_id: troupeId }, query: { characters: [characterId] } } })),
  });
  // A refresh that fails leaves a line being typed.
  const loaded = useLoaded(source, { compact: true });
  if (loaded.instead) return loaded.instead;
  const found = loaded.data[0];
  if (!found) return null;
  const block = blockOf(found, named);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <CopyButton label="Copy" copy={() => ({ html: htmlBlocks([block], notes), plain: plainBlocks([block], notes) })} />
        <LinkButton to={`/print/troupes/${troupeId}/stat-blocks?characters=${characterId}${notes ? "&notes=1" : ""}`} target="_blank" rel="noopener" variant="secondary">
          Print
        </LinkButton>
        {!!found.stock?.notes.trim() && <Checkbox label="Include staff notes" checked={notes} onChange={setNotes} />}
      </div>
      <BlockCard block={block} notes={notes} place={{ troupeId, characterId, onSaved: (saved) => client.setQueryData<StatBlockSourceOut[]>(key, [saved]) }} />
    </div>
  );
}
