import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import { AtHandle, PersonPicker } from "../../components/PersonPicker";
import { useToast } from "../../components/Toast";
import { Button, ErrorText, Field, Input, Notice } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";

type GivePreview = components["schemas"]["GivePreview"];

/** The NPC kinds a player can be given: those players build. */
export const GIVABLE_KINDS = ["vampire", "ghoul"];

/** Whether staff can give this NPC to a player: a finished, sheeted vampire or ghoul. */
export function givable(npc: { kind: string; npc_kind?: string | null; npc_form?: string | null; creation_complete: boolean; status: string }): boolean {
  return npc.kind === "npc" && npc.npc_form === "sheeted" && GIVABLE_KINDS.includes(npc.npc_kind ?? "") && npc.creation_complete && npc.status === "active";
}

/** "Unspent XP to carry over" and its reason, for a gift or a claim link. */
function CarriedFields({ xp, reason, onXp, onReason }: { xp: number; reason: string; onXp: (n: number) => void; onReason: (s: string) => void }) {
  return (
    <>
      <Field label="Unspent XP to carry over" hint="What the player had banked elsewhere, given as its own entry. Leave at 0 for none.">
        <Input type="number" min={0} max={10000} value={xp} onChange={(e) => onXp(Math.max(0, Number(e.target.value) || 0))} />
      </Field>
      {xp > 0 && (
        <Field label="Why" hint="Kept with the XP entry.">
          <Input maxLength={500} value={reason} placeholder="Banked in our old records" onChange={(e) => onReason(e.target.value)} />
        </Field>
      )}
    </>
  );
}

/** What giving the NPC does, as a list, from the server's preview. */
function WhatHappens({ preview: p, carried }: { preview: GivePreview; carried: number }) {
  const to = p.to_player ? `@${p.to_player.handle}` : "Whoever claims it";
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm">
      <li>
        It becomes {p.to_player ? `${to}'s` : "their"} character, at home in {p.troupe_name} and already accepted. Its sheet as it stands is its accepted sheet, so later changes go
        through approvals as any new character's do.
      </li>
      <li>
        {p.own_xp == null ? (
          <>
            Its sheet costs {p.xp} XP at {p.troupe_name}'s prices: it gets an “Imported” award of that, spent on the sheet, so nothing is left unspent.
          </>
        ) : (
          <>
            It was a player's character, so it goes on from its own XP history, with {p.own_xp} XP unspent.
            {p.xp > 0 && <> What staff added to its sheet as an NPC costs {p.xp} XP at {p.troupe_name}'s prices, and it gets an award of that to pay for it.</>}
          </>
        )}
        {carried > 0 && <> Then {carried} XP carried over, as its own entry.</>}
      </li>
      {p.free.length > 0 && <li>Kept as free dots, as the troupe's costs don't price them: {p.free.join(", ")}.</li>}
      {(p.numbers ?? []).length > 0 && <li>It loses the numbers you set on it as an NPC ({p.numbers.join("; ")}): a player's character has what its sheet gives it.</li>}
      {p.retainers.map((r) => (
        <li key={`${r.character_name}/${r.name}`}>
          {r.character_name}'s Retainer {r.name} is no longer linked to it.
        </li>
      ))}
      <li>It leaves the NPCs list, and the Who's Who shows it as a player's character.</li>
    </ul>
  );
}

/**
 * Give a sheeted NPC to someone who has signed up (#481): pick them, add any XP
 * they had banked elsewhere, then confirm what will happen.
 */
export function GiveToPlayer({ npcId, npcName, troupeId, onDone }: { npcId: string; npcName: string; troupeId: string; onDone: () => void }) {
  const [handle, setHandle] = useState("");
  const [xp, setXp] = useState(0);
  const [reason, setReason] = useState("");
  const toast = useToast();
  const path = { params: { path: { character_id: npcId } } };
  const review = useMutation({
    mutationFn: () => unwrap(api.GET("/api/characters/{character_id}/give-to-player", { params: { path: { character_id: npcId }, query: { handle } } })),
  });
  const give = useAction(async () => {
    await unwrap(api.POST("/api/characters/{character_id}/give-to-player", { ...path, body: { handle, carried_xp: xp, carried_reason: reason } }));
    toast({ message: `${npcName} is @${review.data?.to_player?.handle ?? handle}'s now.` });
  }, [["character", npcId], ["roster", troupeId]], { done: onDone });

  if (review.data) {
    const p = review.data;
    return (
      <div className="flex flex-col gap-3 text-sm">
        <p>
          Give <strong>{p.character_name}</strong> to {p.to_player?.display_name} {p.to_player && <AtHandle handle={p.to_player.handle} />}?
        </p>
        <WhatHappens preview={p} carried={xp} />
        <p className="text-mist">They're told, and it's in the troupe's log.</p>
        <ErrorText error={p.refusal} />
        <ErrorText error={give.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => review.reset()}>
            Back
          </Button>
          <Button type="button" disabled={!!p.refusal || give.isPending} onClick={() => give.mutate(undefined)}>
            Give {p.character_name} to @{p.to_player?.handle}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        review.mutate();
      }}
    >
      <p className="text-sm">It becomes their character, at home here and accepted. They must have signed up; if they haven't yet, make a claim link instead.</p>
      <Field label="Player">
        <PersonPicker required value={handle} onChange={setHandle} troupeId={troupeId} staffToo />
      </Field>
      <CarriedFields xp={xp} reason={reason} onXp={setXp} onReason={setReason} />
      <ErrorText error={review.error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={review.isPending || !handle.trim()}>
          Continue
        </Button>
      </div>
    </form>
  );
}

/**
 * The NPC's claim link (#481): a one-off secret link, for 30 days, for whoever
 * opens it to claim the NPC as their own, signing up first if they need to. The
 * link shows only when made; staff see when the open one expires, cancel it, or
 * make a new one in its place.
 */
export function ClaimLink({ npcId }: { npcId: string }) {
  const path = { params: { path: { character_id: npcId } } };
  const dates = useDates();
  const [xp, setXp] = useState(0);
  const [reason, setReason] = useState("");
  const [copied, setCopied] = useState(false);
  const preview = useQuery({
    queryKey: ["give-preview", npcId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/give-to-player", path)),
  });
  const link = useQuery({
    queryKey: ["claim-link", npcId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/claim-link", path)),
  });
  const make = useAction(() => unwrap(api.POST("/api/characters/{character_id}/claim-link", { ...path, body: { carried_xp: xp, carried_reason: reason } })));
  const cancel = useAction(async () => {
    await unwrap(api.DELETE("/api/characters/{character_id}/claim-link", path));
    make.reset();
  });

  const previewLoaded = useLoaded(preview);
  const linkLoaded = useLoaded(link);
  if (previewLoaded.instead) return previewLoaded.instead;
  if (linkLoaded.instead) return linkLoaded.instead;
  const open = linkLoaded.data;
  return (
    <div className="flex flex-col gap-3 text-sm">
      {make.data ? (
        <Notice>
          <span className="block">Send this link to the player. It works once, until {dates.dateTime(make.data.expires_at)}, and shows only now.</span>
          <span className="mt-2 flex flex-wrap items-center gap-2">
            <Input readOnly aria-label="Claim link" value={make.data.url} onFocus={(e) => e.target.select()} className="min-w-0 flex-1" />
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(make.data.url);
                setCopied(true);
              }}
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </span>
        </Notice>
      ) : open ? (
        <p>
          A claim link is out, made by {open.made_by.display_name}, until {dates.dateTime(open.expires_at)}
          {open.carried_xp > 0 && <>, carrying over {open.carried_xp} XP</>}. Making a new one stops it working.
        </p>
      ) : (
        <p>Whoever opens the link is shown {previewLoaded.data.character_name} and asked to claim it, signing up first if they need to.</p>
      )}
      {!previewLoaded.data.refusal && <WhatHappens preview={previewLoaded.data} carried={xp} />}
      <ErrorText error={previewLoaded.data.refusal} />
      {!previewLoaded.data.refusal && !make.data && <CarriedFields xp={xp} reason={reason} onXp={setXp} onReason={setReason} />}
      <ErrorText error={make.error ?? cancel.error} />
      {!previewLoaded.data.refusal && (
        <div className="flex flex-wrap justify-end gap-2">
          {(open || make.data) && (
            <Button type="button" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(undefined)}>
              Cancel the link
            </Button>
          )}
          {!make.data && (
            <Button type="button" disabled={make.isPending} onClick={() => make.mutate(undefined)}>
              {open ? "Make a new link" : "Make a claim link"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
