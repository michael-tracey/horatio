import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { ConversationRequestOut, RequestAnswerOut } from "../../api/types";
import { Badge, Button, Empty, ErrorText, Field, Select, Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { answerLabel, listed, requestStateLabel } from "./conversations";

/** The longest word an asker leaves with a request turned away. */
const WORD_LIMIT = 500;

/**
 * A request for a conversation waiting for its busy characters (#1508), on the
 * conversation's page: whom it waits for and until when; for a busy character's player,
 * join now (putting one of its conversations on hold, when it is at its limit), keep it
 * waiting, or turn it away; for its asker, withdraw it.
 */
export function WaitingRequest({ request: r }: { request: ConversationRequestOut }) {
  const dates = useDates();
  const waitingFor = r.answers.filter((a) => a.answer === "waiting").map((a) => a.name);
  const withdraw = useAction(() => unwrap(api.POST("/api/conversation-requests/{request_id}/withdraw", { params: { path: { request_id: r.id } } })));
  return (
    <div role="group" aria-label="Waiting to be joined" className="flex flex-col gap-2 rounded-md border border-ash p-3">
      <p>
        {r.asked_as} asked for it on {dates.dateTime(r.asked_at)}. {listed(waitingFor)} {waitingFor.length === 1 ? "is" : "are"} busy, so it waits for{" "}
        {waitingFor.length === 1 ? "them" : "each of them"} to join it. It lapses on {dates.dateTime(r.lapses_at)} unless {waitingFor.length === 1 ? "they join" : "each joins"} by then.
      </p>
      <ul aria-label="Who it waits for" className="flex flex-col gap-1">
        {r.answers.map((a) => (
          <li key={a.character_id ?? a.name} className="flex flex-wrap items-center gap-2">
            <span className="text-parchment">{a.name}</span>
            <Badge tone={a.answer === "joined" ? "gold" : "mist"}>{answerLabel(a, r.state)}</Badge>
            {a.held && <span className="text-xs text-mist">put {a.held} on hold</span>}
          </li>
        ))}
      </ul>
      {r.answers
        .filter((a) => a.mine)
        .map((a) => (
          <Answer key={a.character_id ?? a.name} request={r} answer={a} />
        ))}
      {r.can_withdraw && (
        <div>
          <Button type="button" variant="ghost" onClick={() => withdraw.mutate(undefined)} disabled={withdraw.isPending}>
            Withdraw the request
          </Button>
        </div>
      )}
      <ErrorText error={withdraw.error} />
    </div>
  );
}

/** A busy character's player answers a request: join now, keep it waiting, or turn it away. */
function Answer({ request: r, answer: a }: { request: ConversationRequestOut; answer: RequestAnswerOut }) {
  const [hold, setHold] = useState(a.needs_hold ? (a.hold_choices[0]?.id ?? "") : "");
  const body = { character_id: a.character_id };
  const path = { params: { path: { request_id: r.id } } };
  const join = useAction(() => unwrap(api.POST("/api/conversation-requests/{request_id}/join", { ...path, body: { ...body, hold_id: hold || null } })));
  const keep = useAction(() => unwrap(api.POST("/api/conversation-requests/{request_id}/keep", { ...path, body })));
  const turnAway = useAction(() => unwrap(api.POST("/api/conversation-requests/{request_id}/turn-away", { ...path, body })));
  const busy = join.isPending || keep.isPending || turnAway.isPending;
  const cannot = a.needs_hold && a.hold_choices.length === 0;
  return (
    <form
      aria-label={`Answer for ${a.name}`}
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        join.mutate(undefined);
      }}
    >
      <p className="text-mist">
        {a.why_not_join
          ? `${a.why_not_join} Keep it waiting, and join once that is over, or turn it away.`
          : a.needs_hold
            ? cannot
              ? `${a.name} is in as many open conversations as the troupe allows, and none of them can go on hold: end one first, or turn it away.`
              : `${a.name} is in as many open conversations as the troupe allows: joining now puts one of them on hold. Nobody writes in it until you take it off hold.`
            : `Join now, and it opens once everyone it waits for has joined.`}
      </p>
      {!a.why_not_join && a.hold_choices.length > 0 && (
        <Field label="Put on hold" hint={a.needs_hold ? undefined : "Optional: you have room for it."}>
          <Select value={hold} onChange={(e) => setHold(e.target.value)}>
            {!a.needs_hold && <option value="">None</option>}
            {a.hold_choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <div className="flex flex-wrap gap-2">
        {!a.why_not_join && !cannot && (
          <Button type="submit" disabled={busy}>
            Join now
          </Button>
        )}
        {!a.kept_at && (
          <Button type="button" variant="secondary" onClick={() => keep.mutate(undefined)} disabled={busy}>
            Keep it waiting
          </Button>
        )}
        <Button type="button" variant="danger" onClick={() => turnAway.mutate(undefined)} disabled={busy}>
          Turn it away
        </Button>
      </div>
      {a.kept_at && <p className="text-xs text-mist">You're keeping it waiting: join it here when you're ready.</p>}
      <ErrorText error={join.error ?? keep.error ?? turnAway.error} />
    </form>
  );
}

/** A character's requests (#1508), for its player and the troupe's staff: who asked whom, when, and what happened. */
export function CharacterRequests({ characterId, characterName }: { characterId: string; characterName: string }) {
  const found = useQuery({
    queryKey: ["conversations", "requests", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/conversation-requests", { params: { path: { character_id: characterId } } })),
  });
  if (!found.data?.length) return null;
  return (
    <section aria-label="Requests" className="flex flex-col gap-2 border-t border-ash pt-3 text-sm">
      <h3 className="font-semibold text-parchment">Requests</h3>
      <p className="text-mist">Who asked {characterName}, or was asked by them, for a conversation while busy, and what happened.</p>
      <RequestsLog requests={found.data} label={`${characterName}'s requests`} />
    </section>
  );
}

/** Requests for busy characters (#1508), newest first, as the requests log lists them. */
export function RequestsLog({ requests, label }: { requests: ConversationRequestOut[]; label: string }) {
  if (!requests.length) return <Empty>No requests yet.</Empty>;
  return (
    <ul aria-label={label} className="flex flex-col divide-y divide-ash">
      {requests.map((r) => (
        <RequestRow key={r.id} request={r} />
      ))}
    </ul>
  );
}

function RequestRow({ request: r }: { request: ConversationRequestOut }) {
  const dates = useDates();
  const asked = listed(r.answers.map((a) => a.name));
  return (
    <li aria-label={`${r.asked_as} asked ${asked}`} className="flex flex-col gap-1 py-2">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-parchment">
          {r.asked_as} asked {asked}
        </span>
        <span className="text-xs text-mist">
          {dates.dateTime(r.asked_at)}, {r.troupe_name}
        </span>
        <Badge tone={r.state === "joined" ? "gold" : r.state === "waiting" ? "mist" : "blood"}>{requestStateLabel(r.state)}</Badge>
        {r.conversation_id && (
          <Link to={`/conversations/${r.conversation_id}`} className="underline hover:text-parchment">
            {r.title}
          </Link>
        )}
      </p>
      {r.answers.length > 1 || r.state !== "waiting" ? (
        <p className="text-xs text-mist">{r.answers.map((a) => `${a.name}: ${answerLabel(a, r.state).toLowerCase()}`).join(" · ")}</p>
      ) : null}
      {r.word && (
        <blockquote aria-label="Word left" className="border-l-2 border-ash pl-2 whitespace-pre-line text-parchment">
          {r.word}
        </blockquote>
      )}
      {r.can_leave_word && <LeaveWord request={r} />}
    </li>
  );
}

/** Its asker leaves word once it was turned away: a short message of the request's own, never a letter. */
function LeaveWord({ request: r }: { request: ConversationRequestOut }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const leave = useAction(() => unwrap(api.PUT("/api/conversation-requests/{request_id}/word", { params: { path: { request_id: r.id } }, body: { text } })));
  if (!open)
    return (
      <div>
        <Button type="button" variant="secondary" className="min-h-8 px-3 text-xs" onClick={() => setOpen(true)}>
          Leave word…
        </Button>
      </div>
    );
  return (
    <form
      aria-label="Leave word"
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) leave.mutate(undefined);
      }}
    >
      <Field label="Word to leave" hint={`A few words, which ${listed(r.answers.filter((a) => a.answer === "turned_away").map((a) => a.name))}'s player reads with the request. It isn't a letter.`}>
        <Textarea value={text} rows={2} maxLength={WORD_LIMIT} onChange={(e) => setText(e.target.value)} />
      </Field>
      <ErrorText error={leave.error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={!text.trim() || leave.isPending}>
          Leave word
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
