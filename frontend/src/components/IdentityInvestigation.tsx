import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../api/client";
import type { InvestigationOut, WorkItemOut } from "../api/types";
import { useAction } from "../hooks";
import { identityChoiceText, investigationText, NO_IDENTITY, testText } from "../identityInvestigations";
import { Badge, Button, ErrorText, Field, Input, Select } from "./ui";

/**
 * Counting an action aimed at a character as investigating one of its Alternate
 * Identities (Vol. II Issue 1 p. 88, #1376), on the action's response. Staff say which
 * identity, or none (nothing to find), and for how many actions; the tally adds up
 * across cycles. Once it meets the identity's dots, both pools show for the
 * Storyteller's secret test, and staff record whether the cover holds or is broken.
 * Only storytellers and assistant storytellers see it: the server sends it to no one
 * else, and what the investigator learns is the response staff write.
 */
export function IdentityInvestigation({ item }: { item: WorkItemOut }) {
  const investigation = item.aim?.investigation ?? null;
  const [editing, setEditing] = useState(false);
  if (editing || !investigation)
    return editing ? (
      <CountForm item={item} investigation={investigation} onDone={() => setEditing(false)} />
    ) : (
      <Button variant="ghost" className="self-start px-0 text-sm text-mist underline hover:text-gold" onClick={() => setEditing(true)}>
        Counts as investigating an identity…
      </Button>
    );
  return <Counted item={item} investigation={investigation} onChange={() => setEditing(true)} />;
}

function Counted({ item, investigation: inv, onChange }: { item: WorkItemOut; investigation: InvestigationOut; onChange: () => void }) {
  const path = { params: { path: { response_id: item.id } } };
  const remove = useAction(() => unwrap(api.DELETE("/api/responses/{response_id}/investigation", path)));
  const test = useAction((result: "holds" | "broken") =>
    unwrap(
      api.POST("/api/responses/{response_id}/identity-test", {
        ...path,
        body: { result },
      }),
    ),
  );
  const undo = useAction(() => unwrap(api.DELETE("/api/responses/{response_id}/identity-test", path)));
  const busy = remove.isPending || test.isPending || undo.isPending;
  return (
    <section aria-label="Investigating an identity" className="flex flex-col gap-1 rounded-md border border-ash p-2 text-sm">
      <p>
        <span className="text-mist">Investigating </span>
        {investigationText(inv)}
        <span className="text-mist"> · Vol. II Issue 1 p. {inv.page}</span>
      </p>
      {inv.broken && !inv.broken.here && (
        <p className="text-gold">
          Its cover was broken by {inv.broken.investigator_name}
          {inv.broken.cycle_name ? ` in ${inv.broken.cycle_name}` : ""}.
        </p>
      )}
      {inv.test ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={inv.test.result === "broken" ? "gold" : "mist"}>{inv.test.result === "broken" ? "Cover broken" : "Cover held"}</Badge>
          <span className="text-mist">{testText(inv.test)}</span>
          {inv.test.here && (
            <Button variant="ghost" className="min-h-7 px-2 py-0.5 text-xs" disabled={busy} onClick={() => undo.mutate(undefined)}>
              Undo the test
            </Button>
          )}
        </div>
      ) : (
        <>
          {inv.enough && inv.pools && (
            <div className="flex flex-col gap-1 rounded-md border border-gold/60 p-2">
              <p className="text-gold">Enough to test</p>
              <p>
                {item.character_name}: {inv.pools.investigator_parts} = {inv.pools.investigator}, against {inv.target_name}: {inv.pools.target_parts} ={" "}
                {inv.pools.target}. Test in secret; the response is what {item.character_name} learns.
              </p>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {inv.enough && (
              <Button className="min-h-7 px-2 py-0.5 text-xs" disabled={busy} onClick={() => test.mutate("broken")}>
                It's broken
              </Button>
            )}
            <Button variant="secondary" className="min-h-7 px-2 py-0.5 text-xs" disabled={busy} onClick={() => test.mutate("holds")}>
              {inv.enough ? "The cover holds" : "Tested: the cover holds"}
            </Button>
            <Button variant="ghost" className="min-h-7 px-2 py-0.5 text-xs" disabled={busy} onClick={onChange}>
              Change
            </Button>
            <Button variant="ghost" className="min-h-7 px-2 py-0.5 text-xs" disabled={busy} onClick={() => remove.mutate(undefined)}>
              Doesn't count
            </Button>
          </div>
        </>
      )}
      <ErrorText error={remove.error ?? test.error ?? undo.error} />
    </section>
  );
}

function CountForm({ item, investigation, onDone }: { item: WorkItemOut; investigation: InvestigationOut | null; onDone: () => void }) {
  const choices = useQuery({
    queryKey: ["investigation-targets", item.id],
    queryFn: () =>
      unwrap(
        api.GET("/api/responses/{response_id}/investigation/targets", {
          params: { path: { response_id: item.id } },
        }),
      ),
  });
  const [target, setTarget] = useState(investigation?.target_id ?? "");
  const [identity, setIdentity] = useState(investigation ? (investigation.identity ?? NO_IDENTITY) : "");
  const [actions, setActions] = useState(String(investigation?.actions ?? 1));
  const save = useAction(
    () =>
      unwrap(
        api.PUT("/api/responses/{response_id}/investigation", {
          params: { path: { response_id: item.id } },
          body: {
            target_id: chosen,
            identity: identity === NO_IDENTITY ? null : identity,
            actions: Number(actions),
          },
        }),
      ),
    // The cycle's Responses, or the staff member's own work.
    [["responses"], ["mine"]],
    { done: onDone },
  );
  const found = choices.data;
  // With one character aimed at, it is the one.
  const only = found?.length === 1 ? found.at(0) : undefined;
  const chosen = target || only?.character_id || "";
  const identities = found?.find((c) => c.character_id === chosen)?.identities;
  const count = Number(actions);
  const ready = !!chosen && identity !== "" && Number.isInteger(count) && count >= 1 && count <= 10;
  return (
    <form
      aria-label="Count as investigating an identity"
      className="flex flex-col gap-2 rounded-md border border-ash p-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <p className="text-mist">Counts toward investigating an Alternate Identity (Vol. II Issue 1 p. 88). Only storytellers and assistants see this.</p>
      {choices.error && <ErrorText error={choices.error} />}
      {found && found.length > 1 && (
        <Field label="Whose">
          <Select
            value={chosen}
            onChange={(e) => {
              setTarget(e.target.value);
              setIdentity("");
            }}
          >
            <option value="">Choose…</option>
            {found.map((c) => (
              <option key={c.character_id} value={c.character_id}>
                {c.character_name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {found && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label={only ? `${only.character_name}'s identity` : "Which identity"}>
            <Select value={identity} onChange={(e) => setIdentity(e.target.value)} disabled={!chosen}>
              <option value="">Choose…</option>
              {identities?.map((i) => (
                <option key={i.name} value={i.name}>
                  {identityChoiceText(i)}
                </option>
              ))}
              <option value={NO_IDENTITY}>No identity: nothing to find</option>
            </Select>
          </Field>
          <Field label="Counts for">
            <Input
              type="number"
              min={1}
              max={10}
              value={actions}
              onChange={(e) => setActions(e.target.value)}
              className="w-20"
              aria-label="Actions it counts for"
            />
          </Field>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-7 px-2 py-0.5 text-xs" disabled={!ready || save.isPending}>
          Count it
        </Button>
        <Button type="button" variant="ghost" className="min-h-7 px-2 py-0.5 text-xs" onClick={onDone}>
          Cancel
        </Button>
      </div>
      <ErrorText error={save.error} />
    </form>
  );
}
