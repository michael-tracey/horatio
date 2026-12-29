import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { AimedOut, CycleOut, TargetOut, UnlinkedOut } from "../../api/types";
import { EmptyState } from "../../components/EmptyState";
import { NamedLink } from "../../components/NamedLink";
import { Badge, Card, ErrorText, Select } from "../../components/ui";
import { useAction } from "../../hooks";
import { investigationText, testText } from "../../identityInvestigations";
import { useLoaded } from "../../loaded";
import { COUNTER_NAMES, type Counter } from "../character/aim";
import { cyclePath } from "./cycles";
import { STATUS_NAMES } from "./responsesList";

/**
 * The cycle's actions aimed at characters, by the character they are aimed at
 * (#507): who, which question and the answer, each linking to its response. Where
 * staff resolve spying, cancelling and observing. Players never see it. Actions aimed
 * at someone not listed come first, for staff to say whom they mean (#1362). An action
 * counted toward investigating an Alternate Identity shows its tally (#1376).
 */
export function AimedTab({ cycle }: { cycle: CycleOut }) {
  const aimed = useQuery({
    queryKey: ["aimed", cycle.id],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/aimed", { params: { path: { cycle_id: cycle.id } } })),
  });
  const unlinked = useQuery({
    queryKey: ["aimed", cycle.id, "unlinked"],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/aimed/unlinked", { params: { path: { cycle_id: cycle.id } } })),
  });
  const aimedLoaded = useLoaded(aimed);
  const unlinkedLoaded = useLoaded(unlinked);
  if (aimedLoaded.instead) return aimedLoaded.instead;
  if (unlinkedLoaded.instead) return unlinkedLoaded.instead;
  if (aimedLoaded.data.length === 0 && unlinkedLoaded.data.length === 0)
    return (
      <Card>
        <EmptyState title="No submitted action is aimed at anyone yet.">
          An action aimed at another character shows here once its player submits their downtime, for you to resolve spying, cancelling and observing.
        </EmptyState>
      </Card>
    );
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-mist">Only storytellers and assistant storytellers see this. No player learns who aimed an action at them.</p>
      {unlinkedLoaded.data.length > 0 && (
        <section aria-label="Someone not listed" className="flex flex-col gap-2">
          <h2 className="border-b border-ash pb-1 font-medium text-gold">
            Someone not listed <span className="text-xs font-normal text-mist">named in words: choose whom each means, and it's listed under them</span>
          </h2>
          <ul className="flex flex-col gap-2">
            {unlinkedLoaded.data.map((u) => (
              <UnlinkedAction key={`${u.response_id} ${u.words}`} cycle={cycle} action={u} />
            ))}
          </ul>
        </section>
      )}
      {aimedLoaded.data.map((target) => (
        <section key={target.character_id} aria-label={`Aimed at ${target.character_name}`} className="flex flex-col gap-2">
          <h2 className="border-b border-ash pb-1 font-medium text-gold">
            {target.character_name}{" "}
            <span className="text-xs font-normal text-mist">
              {target.actions.length} {target.actions.length === 1 ? "action" : "actions"} aimed at them
            </span>
          </h2>
          <ul className="flex flex-col gap-2">
            {target.actions.map((a) => (
              <AimedAction key={a.response_id} cycle={cycle} target={target} action={a} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function UnlinkedAction({ cycle, action: a }: { cycle: CycleOut; action: UnlinkedOut }) {
  return (
    <li className="flex flex-col gap-1 rounded-md border border-ash bg-night/50 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <strong className="text-parchment">{a.character_name}</strong> · {a.question} · aimed at “{a.words}”
        </span>
        <Link to={`${cyclePath(cycle.troupe_id, cycle.id, "responses")}#response-${a.response_id}`} className="text-gold underline hover:text-parchment">
          Response ({STATUS_NAMES[a.status as keyof typeof STATUS_NAMES]?.toLowerCase() ?? a.status})
        </Link>
      </div>
      <p className="whitespace-pre-line">{a.answer}</p>
      <NamedLink cycleId={cycle.id} responseId={a.response_id} words={a.words} linked={null} />
    </li>
  );
}

function AimedAction({ cycle, target, action: a }: { cycle: CycleOut; target: TargetOut; action: AimedOut }) {
  const pair = useAction((responseId: string) =>
    unwrap(api.PUT("/api/responses/{response_id}/pairing", { params: { path: { response_id: a.response_id } }, body: { response_id: responseId || null } })),
  );
  const counter = a.counter ? COUNTER_NAMES[a.counter as Counter] : null;
  return (
    <li className="flex flex-col gap-1 rounded-md border border-ash bg-night/50 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <strong className="text-parchment">{a.character_name}</strong> · {a.question}
          {counter && <Badge tone="gold" className="ml-2">{counter}</Badge>}
        </span>
        <Link to={`${cyclePath(cycle.troupe_id, cycle.id, "responses")}#response-${a.response_id}`} className="text-gold underline hover:text-parchment">
          Response ({STATUS_NAMES[a.status as keyof typeof STATUS_NAMES]?.toLowerCase() ?? a.status})
        </Link>
      </div>
      <p className="whitespace-pre-line">{a.answer}</p>
      {a.also.length > 0 && <p className="text-mist">Also aimed at {a.also.join(", ")}.</p>}
      {a.located && (
        <p className="text-mist">
          {a.not_against ? "Not against them, so it costs 1 action." : `${target.character_name}'s Haven has Location: it costs 2 actions.`}
        </p>
      )}
      {counter && (
        <label className="flex flex-col gap-1 text-mist">
          Which of {target.character_name}'s actions it {a.counter === "cancel" ? "cancels" : "observes"}
          <Select value={a.paired?.response_id ?? ""} onChange={(e) => pair.mutate(e.target.value)} disabled={pair.isPending}>
            <option value="">Not paired yet</option>
            {target.own.map((o) => (
              <option key={o.response_id} value={o.response_id}>
                {o.question}: {o.answer.length > 60 ? `${o.answer.slice(0, 60)}…` : o.answer}
              </option>
            ))}
          </Select>
        </label>
      )}
      {a.investigation && (
        <p className={a.investigation.enough ? "text-gold" : "text-mist"}>
          Investigating {investigationText(a.investigation)}
          {a.investigation.enough && " Enough to test: see its response."}
          {a.investigation.test && ` ${testText(a.investigation.test)}`}
        </p>
      )}
      {a.paired && (
        <p className="rounded-md border border-gold/60 p-2">
          <span className="text-mist">Paired with {a.paired.question}: </span>
          {a.paired.answer}
        </p>
      )}
      <ErrorText error={pair.error} />
    </li>
  );
}
