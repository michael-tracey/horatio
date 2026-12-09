import { useState } from "react";
import { api, unwrap } from "../api/client";
import type { ProductionOut, WorkItemOut } from "../api/types";
import { useDates } from "../dates";
import { useAction } from "../hooks";
import { usesText } from "../production";
import { Badge, Button, ErrorText, Field, Input, Select } from "./ui";

const itemsText = (n: number) => (n === 1 ? "1 item" : `${n} items`);

/**
 * A Produce action beside its response (#1374): what the book makes of it for the
 * character, worked out from its sheet, and the storytellers' decision. Approving, with
 * the numbers changed if need be, puts the items on the response to go with the results;
 * refusing makes none. Only those who give the troupe's equipment decide.
 */
export function ProductionDecision({ item, production: p }: { item: WorkItemOut; production: ProductionOut }) {
  const dates = useDates();
  const [count, setCount] = useState(String(p.approved_count ?? p.count));
  const [uses, setUses] = useState(String(p.approved_uses ?? p.uses ?? ""));
  const [spoils, setSpoils] = useState(p.approved_spoils_on ?? p.spoils_on ?? "");
  const [whose, setWhose] = useState(() => p.characters?.find((c) => c.name.toLowerCase() === p.whose.toLowerCase())?.id ?? "");
  const decide = useAction((decision: "approved" | "refused") =>
    unwrap(
      api.POST("/api/responses/{response_id}/production", {
        params: { path: { response_id: item.id } },
        body:
          decision === "refused"
            ? { decision, count: 1 }
            : {
                decision,
                count: Number(count),
                uses: p.uses == null ? null : Number(uses),
                spoils_on: p.spoils_on == null ? null : spoils || null,
                blood_of_id: p.blood ? whose || null : null,
              },
      }),
    ),
  );
  const bookUses = p.uses != null ? `, ${usesText(p.uses, p.unit)} each` : "";
  const spoilsText = p.spoils_on ? `, spoiling at the end of ${dates.day(p.spoils_on)}` : "";
  const canDecide = item.can_give && !p.given;
  const countOk = Number(count) >= 1 && Number.isInteger(Number(count));
  const usesOk = p.uses == null || (Number(uses) >= 1 && Number.isInteger(Number(uses)));

  return (
    <section aria-label={`Produce: ${p.made}`} className="flex flex-col gap-1 rounded-md border border-ash p-3 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-gold">{p.made}</span>
        <span className="text-mist">· {p.page}</span>
        {p.decision && <Badge tone={p.decision === "approved" ? "gold" : "mist"}>{p.decision === "approved" ? "Approved" : "Refused"}</Badge>}
      </p>
      <p className="text-mist">
        By the book: {itemsText(p.count)}
        {bookUses}
        {spoilsText}.{p.working.length > 0 && ` (${p.working.join("; ")}.)`}
      </p>
      {p.blood && <p className="text-mist">Whose blood, in the player's words: “{p.whose}”.</p>}
      {p.cap != null && (
        <p className="text-mist">
          Keeps at most {p.cap}; holds {p.held} now, with any approved still to come.
        </p>
      )}
      {p.losing.length > 0 && (
        <p className="text-gold" role="note">
          Making these loses the oldest: {p.losing.join(", ")}.
        </p>
      )}
      {p.blocked && (
        <p className="text-blood-bright" role="note">
          {p.blocked}
        </p>
      )}
      {p.spoils_on && !p.items_expire && (
        <p className="text-mist" role="note">
          Items can't expire in this troupe now, so the spoil date waits until Items can expire is switched on.
        </p>
      )}
      {p.decision === "approved" && (
        <p className="text-gold">
          {itemsText(p.approved_count ?? 0)} approved{p.given ? ", and given with the results." : ": they go with the results."}
        </p>
      )}
      {canDecide && (
        <form
          aria-label="Decide the Produce action"
          className="mt-2 flex flex-col gap-2 border-t border-ash pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            decide.mutate("approved");
          }}
        >
          <div className="flex flex-wrap gap-3">
            <Field label="Items">
              <Input type="number" min={1} className="w-24" value={count} onChange={(e) => setCount(e.target.value)} />
            </Field>
            {p.uses != null && (
              <Field label={`${p.unit ? p.unit[0]!.toUpperCase() + p.unit.slice(1) : "Use"}s each`}>
                <Input type="number" min={1} className="w-24" value={uses} onChange={(e) => setUses(e.target.value)} />
              </Field>
            )}
            {p.spoils_on && (
              <Field label="Spoils at the end of">
                <Input type="date" className="w-auto" value={spoils} onChange={(e) => setSpoils(e.target.value)} />
              </Field>
            )}
            {p.blood && (
              <Field label="Whose blood">
                <Select className="w-auto" value={whose} onChange={(e) => setWhose(e.target.value)}>
                  <option value="">As the player says</option>
                  {p.characters?.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={decide.isPending || !countOk || !usesOk}>
              Approve
            </Button>
            <Button type="button" variant="secondary" disabled={decide.isPending || p.decision === "refused"} onClick={() => decide.mutate("refused")}>
              Refuse
            </Button>
          </div>
          <ErrorText error={decide.error} />
        </form>
      )}
    </section>
  );
}
