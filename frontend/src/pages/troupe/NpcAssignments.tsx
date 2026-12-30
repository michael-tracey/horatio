import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { AssigneeOut, RosterEntry } from "../../api/types";
import { Avatar } from "../../components/Avatar";
import { Checkbox } from "../../components/Checkbox";
import { useConfirm } from "../../components/ConfirmDialog";
import { Dialog } from "../../components/Dialog";
import { AtHandle } from "../../components/PersonPicker";
import { useToast } from "../../components/Toast";
import { Badge, Button, Card, Empty, ErrorText, Field, Select } from "../../components/ui";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { asRoleName, playerWarning } from "./npcAssignments";

/**
 * NPCs assigned to narrators and players to view and play (#1341): the troupe's
 * storytellers and assistant storytellers assign them and take them back, here and on
 * the Roster, and the
 * person finds theirs under "NPCs you play".
 */

/**
 * Assigning an NPC to one of the troupe's people: its narrators first, then its players,
 * each under a heading. Choosing a player says what that could mean before it's saved,
 * and Assign then goes ahead. Those it's assigned to already (`holding`) aren't offered.
 */
export function AssignNpc({ troupeId, npcId, npcName, holding = [], onDone }: { troupeId: string; npcId: string; npcName: string; holding?: string[]; onDone: () => void }) {
  const toast = useToast();
  const people = useQuery({
    queryKey: ["npc-assignable", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/npc-assignments/people", { params: { path: { troupe_id: troupeId } } })),
  });
  const [chosen, setChosen] = useState("");
  const assign = useAction(async () => {
    await unwrap(api.POST("/api/troupes/{troupe_id}/npc-assignments", { params: { path: { troupe_id: troupeId } }, body: { character_id: npcId, user_id: chosen } }));
    const who = [...(people.data?.narrators ?? []), ...(people.data?.players ?? [])].find((p) => p.user_id === chosen);
    toast({ message: `Assigned ${npcName} to @${who?.handle ?? "them"}.` });
  }, [["roster", troupeId], ["npc-assignments", troupeId]], { done: onDone });
  const loaded = useLoaded(people);
  if (loaded.instead) return loaded.instead;
  const narrators = loaded.data.narrators.filter((p) => !holding.includes(p.user_id));
  const players = loaded.data.players.filter((p) => !holding.includes(p.user_id));
  if (!narrators.length && !players.length) return <Empty>No narrator or player to assign {npcName} to.</Empty>;
  const player = players.find((p) => p.user_id === chosen);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (chosen) assign.mutate(undefined);
      }}
    >
      <p className="text-sm text-mist">They see {npcName}&apos;s sheet, but not staff&apos;s notes, and play it on the Play View. It stays the troupe&apos;s NPC: only its staff change it.</p>
      <Field label="Assign to">
        <Select value={chosen} onChange={(e) => setChosen(e.target.value)}>
          <option value="">Choose someone…</option>
          {narrators.length > 0 && (
            <optgroup label="Narrators">
              {narrators.map((p) => (
                <option key={p.user_id} value={p.user_id}>
                  {p.display_name} (@{p.handle})
                </option>
              ))}
            </optgroup>
          )}
          {players.length > 0 && (
            <optgroup label="Players">
              {players.map((p) => (
                <option key={p.user_id} value={p.user_id}>
                  {p.display_name} (@{p.handle})
                </option>
              ))}
            </optgroup>
          )}
        </Select>
      </Field>
      {player && (
        <p role="alert" className="rounded-md border border-blood/60 bg-blood/10 px-3 py-2 text-sm text-parchment">
          {playerWarning(player.handle)}
        </p>
      )}
      <ErrorText error={assign.error} />
      <div className="flex justify-end">
        <Button type="submit" disabled={!chosen || assign.isPending}>
          {player ? "Assign to a player" : "Assign"}
        </Button>
      </div>
    </form>
  );
}

/** Who an NPC is assigned to, each telling narrators from players; running staff
 * (`canTakeBack`) take one back with its ×, asked first. */
export function Assignees({ troupeId, npcName, assignees, canTakeBack }: { troupeId: string; npcName: string; assignees: AssigneeOut[]; canTakeBack: boolean }) {
  const toast = useToast();
  const [confirmed, confirming] = useConfirm();
  const takeBack = useAction(async (a: AssigneeOut) => {
    await unwrap(api.POST("/api/troupes/{troupe_id}/npc-assignments/take-back", { params: { path: { troupe_id: troupeId } }, body: { ids: [a.id] } }));
    toast({ message: `Took back ${npcName} from @${a.handle}.` });
  });
  if (!assignees.length) return null;
  return (
    <>
      <ul aria-label={`${npcName} is assigned to`} className="flex flex-wrap gap-1">
        {assignees.map((a) => (
          <li key={a.id} className="inline-flex h-6 items-center gap-1 rounded-full border border-ash px-2 text-xs">
            <AtHandle handle={a.handle} className="text-parchment" />
            <span className={a.as_role === "narrator" ? "text-mist" : "text-blood-bright"}>· {asRoleName(a.as_role)}</span>
            {canTakeBack && (
              <button
                type="button"
                aria-label={`Take back ${npcName} from @${a.handle}`}
                className="text-mist hover:text-parchment"
                disabled={takeBack.isPending}
                onClick={async () => {
                  if (await confirmed({ title: `Take back ${npcName}?`, body: `@${a.handle} will no longer see or play it, and is told so.`, action: "Take back" })) takeBack.mutate(a);
                }}
              >
                ×
              </button>
            )}
          </li>
        ))}
      </ul>
      <ErrorText error={takeBack.error} />
      {confirming}
    </>
  );
}

/** Taking back the assignments of the NPCs ticked on the Roster, several at once: each
 * listed, all ticked to start, so some can be kept. */
export function TakeBackAssignments({ troupeId, entries, onDone }: { troupeId: string; entries: RosterEntry[]; onDone: () => void }) {
  const toast = useToast();
  const all = entries.flatMap((e) => e.assigned_to.map((a) => ({ entry: e, a })));
  const [kept, setKept] = useState<Set<string>>(new Set());
  const chosen = all.filter(({ a }) => !kept.has(a.id));
  const takeBack = useAction(async () => {
    await unwrap(api.POST("/api/troupes/{troupe_id}/npc-assignments/take-back", { params: { path: { troupe_id: troupeId } }, body: { ids: chosen.map(({ a }) => a.id) } }));
    toast({ message: chosen.length === 1 ? "Took back 1 assignment." : `Took back ${chosen.length} assignments.` });
  }, [["roster", troupeId]], { done: onDone });
  if (!all.length) return <Empty>None of the NPCs selected is assigned to anyone.</Empty>;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-mist">Each person no longer sees or plays the NPC, and is told so.</p>
      <ul className="flex flex-col gap-1">
        {all.map(({ entry, a }) => (
          <li key={a.id}>
            <Checkbox
              label={
                <span>
                  {entry.character_name} from <AtHandle handle={a.handle} className="text-parchment" /> <span className="text-mist">({asRoleName(a.as_role).toLowerCase()})</span>
                </span>
              }
              aria-label={`${entry.character_name} from @${a.handle}`}
              className="text-sm"
              checked={!kept.has(a.id)}
              onChange={() => {
                const next = new Set(kept);
                if (!next.delete(a.id)) next.add(a.id);
                setKept(next);
              }}
            />
          </li>
        ))}
      </ul>
      <ErrorText error={takeBack.error} />
      <div className="flex justify-end">
        <Button variant="danger" disabled={!chosen.length || takeBack.isPending} onClick={() => takeBack.mutate(undefined)}>
          Take back {chosen.length}
        </Button>
      </div>
    </div>
  );
}

/** On an NPC's own page, for its troupe's running staff: who it is assigned to, and for
 * those who may (`canAssign`) Assign… and taking each back. Nothing while it's assigned to
 * no one and they can't assign it. */
export function NpcAssignmentsCard({ troupeId, npcId, npcName, canAssign }: { troupeId: string; npcId: string; npcName: string; canAssign: boolean }) {
  const [assigning, setAssigning] = useState(false);
  const found = useQuery({
    queryKey: ["npc-assignments", troupeId, npcId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/npc-assignments", { params: { path: { troupe_id: troupeId }, query: { character_id: npcId } } })),
  });
  const loaded = useLoaded(found);
  if (loaded.instead) return found.isPending ? null : loaded.instead;
  if (!loaded.data.length && !canAssign) return null;
  const assignees: AssigneeOut[] = loaded.data.map((a) => ({ id: a.id, user_id: a.user_id, handle: a.handle, display_name: a.display_name, as_role: a.as_role }));
  return (
    <section aria-label="Assigned to" className="mb-4 flex flex-wrap items-center gap-2 text-sm">
      <span className="text-mist">{assignees.length ? "Assigned to" : "Assigned to no one"}</span>
      <Assignees troupeId={troupeId} npcName={npcName} assignees={assignees} canTakeBack={canAssign} />
      {canAssign && (
        <Button variant="ghost" className="text-sm" onClick={() => setAssigning(true)}>
          Assign…
        </Button>
      )}
      <Dialog title={`Assign ${npcName}`} open={assigning} onClose={() => setAssigning(false)} phoneFull>
        {assigning && <AssignNpc troupeId={troupeId} npcId={npcId} npcName={npcName} holding={assignees.map((a) => a.user_id)} onDone={() => setAssigning(false)} />}
      </Dialog>
    </section>
  );
}

/**
 * "NPCs you play" on the person's Characters page: the NPCs assigned to them, each
 * with the troupe it comes from, apart from their own characters. Nothing while they
 * have none.
 */
export function NpcsYouPlay() {
  const mine = useQuery({ queryKey: ["npc-assignments-mine"], queryFn: () => unwrap(api.GET("/api/npc-assignments/mine")) });
  const loaded = useLoaded(mine);
  if (loaded.instead) return mine.isPending ? null : loaded.instead;
  if (!loaded.data.length) return null;
  return (
    <div role="region" aria-label="NPCs you play">
    <Card title="NPCs you play">
      <p className="mb-3 text-sm text-mist">Assigned to you by their troupes&apos; staff. They stay the troupe&apos;s NPCs: you see their sheets and play them.</p>
      <ul className="flex flex-col gap-2">
        {loaded.data.map((n) => (
          <li key={n.character_id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Avatar name={n.name} picture={n.picture} clan={n.clan} />
            <Link to={`/characters/${n.character_id}`} className="font-medium hover:text-gold">
              {n.name}
            </Link>
            {n.npc_kind_name && <Badge tone="gold">{n.npc_kind_name}</Badge>}
            <span className="text-sm text-mist">
              from{" "}
              <Link to={`/troupes/${n.troupe_id}`} className="hover:text-gold">
                {n.troupe_name}
              </Link>
            </span>
            <Link to={`/play/characters/${n.character_id}`} className="ml-auto text-sm text-gold underline hover:text-parchment">
              Play
            </Link>
          </li>
        ))}
      </ul>
    </Card>
    </div>
  );
}
