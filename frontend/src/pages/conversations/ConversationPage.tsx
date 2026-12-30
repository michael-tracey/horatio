import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { ConversationOut } from "../../api/types";
import { BackLink } from "../../components/BackLink";
import { Badge, Button, Card, ErrorText, Field, Input, PageTitle, Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import { useTitle } from "../../title";
import { useLoaded } from "../../loaded";
import { ConversationHistory } from "./ConversationHistory";
import { ConversationMessages } from "./ConversationMessages";
import { WaitingRequest } from "./ConversationRequests";
import { channelSlug, closingWhy, leftWhy, stateLabel, waitingLine } from "./conversations";
import { AddToConversation } from "./TalkPrivately";

/**
 * One private conversation (#1465), on Discord or held in Horatio (#1510), for the people
 * in it and the troupe's staff: its messages, when held in Horatio;
 * who is in it and who left, where it stands, its link on Discord, and what each may
 * change: add a character, take their own out (staff any), rename one of three or more
 * (its asker and staff). Storytellers approve or refuse a request here too, and staff
 * put right what the daily check found. Any member ends it here, with a summary (#1507).
 * A request waiting for its busy characters is answered here, and whoever put it on hold
 * takes it off hold (#1508). Once closed, its history is read here (#1466).
 */
export function ConversationPage() {
  const { conversationId = "" } = useParams();
  const found = useQuery({
    queryKey: ["conversations", "one", conversationId],
    queryFn: () => unwrap(api.GET("/api/conversations/{conversation_id}", { params: { path: { conversation_id: conversationId } } })),
  });
  useTitle(found.data ? found.data.title : "Conversation");
  const loaded = useLoaded(found);
  if (loaded.instead) return loaded.instead;
  return <Conversation conversation={loaded.data} />;
}

function Conversation({ conversation: c }: { conversation: ConversationOut }) {
  const dates = useDates();
  const navigate = useNavigate();
  const path = { params: { path: { conversation_id: c.id } } };
  const takeOut = useAction((characterId: string) =>
    unwrap(api.DELETE("/api/conversations/{conversation_id}/characters/{character_id}", { params: { path: { conversation_id: c.id, character_id: characterId } } })),
  );
  const approve = useAction(() => unwrap(api.POST("/api/conversations/{conversation_id}/approve", path)));
  const fix = useAction((how: "fix" | "remake") => unwrap(api.POST("/api/conversations/{conversation_id}/fix", { ...path, body: { how } })));
  const unhold = useAction(() => unwrap(api.POST("/api/conversations/{conversation_id}/unhold", path)));
  const inIt = c.members.filter((m) => !m.left_at);
  const left = c.members.filter((m) => m.left_at);
  const here = c.place === "horatio";
  return (
    <div className="flex flex-col gap-4">
      <BackLink to={`/troupes/${c.troupe_id}`} label={c.troupe_name} />
      <PageTitle subtitle={here ? `A private conversation in ${c.troupe_name}, held in Horatio` : `A private conversation on ${c.troupe_name}'s Discord`}>{c.title}</PageTitle>
      <Card title="Where it stands">
        <div className="flex flex-col gap-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={c.state === "made" && !c.held_at ? "gold" : "mist"}>{stateLabel(c)}</Badge>
            {c.link && (
              <a href={c.link} target="_blank" rel="noreferrer" className="underline hover:text-parchment">
                Open in Discord
              </a>
            )}
          </div>
          <p className="text-mist">
            Asked for by {c.asked_by} on {dates.date(c.asked_at)}
            {c.made_at ? `, ${here ? "opened" : "made"} on ${dates.date(c.made_at)}` : ""}
            {c.closed_at ? `, closed on ${dates.date(c.closed_at)}` : ""}.
          </p>
          {c.state === "waiting" && <p>{here ? "The troupe's storytellers approve it before it opens." : "The troupe's storytellers approve it before Horatio makes it."}</p>}
          {c.request && <WaitingRequest request={c.request} />}
          {c.held_at && (
            <div role="group" aria-label="On hold" className="flex flex-col gap-2">
              <p>
                {c.held_by ?? "Someone"} put it on hold{c.held_as ? `, as ${c.held_as},` : ""} on {dates.dateTime(c.held_at)}: nobody writes in it until they take it off hold.{" "}
                {here ? "Its messages are still here to read." : "Its channel is read-only, and Horatio keeps its history so far below."} Any member can still end it.
              </p>
              {c.can_unhold && (
                <div>
                  <Button type="button" variant="secondary" onClick={() => unhold.mutate(undefined)} disabled={unhold.isPending}>
                    Take it off hold
                  </Button>
                </div>
              )}
              <ErrorText error={unhold.error} />
            </div>
          )}
          {c.state === "queued" && !c.note && <p>Horatio makes its channel on Discord shortly.</p>}
          {c.note && <p className="text-blood-bright">{c.note}</p>}
          {c.waiting_for.map((w) => (
            <p key={w.name}>{waitingLine(w)}</p>
          ))}
          {c.closing_at &&
            (c.ended_by ? (
              <p className="text-blood-bright">{c.ended_by} ended it: Horatio keeps its history and their summary, then closes it.</p>
            ) : (
              <p className="text-blood-bright">
                To close on {dates.dateTime(c.closing_at)}: {closingWhy(c.closing_reason)}. Its history is kept first.
              </p>
            ))}
          {c.merged_into_id && (
            <p>
              Its characters have{" "}
              <Link to={`/conversations/${c.merged_into_id}`} className="underline hover:text-parchment">
                another conversation
              </Link>
              .
            </p>
          )}
          {c.prompts.map((p) => (
            <Departed key={p.id} conversation={c} prompt={p} />
          ))}
          {c.can_decide && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => approve.mutate(undefined)} disabled={approve.isPending}>
                Approve
              </Button>
              <Refuse conversation={c} onDone={() => navigate(`/troupes/${c.troupe_id}/conversations`)} />
            </div>
          )}
          <ErrorText error={approve.error} />
        </div>
      </Card>
      {here && c.state === "made" && <ConversationMessages conversation={c} />}
      <Card title="Who is in it">
        <ul aria-label="Characters in it" className="flex flex-col divide-y divide-ash text-sm">
          {inIt.map((m) => (
            <li key={m.character_id ?? m.name} className="flex flex-wrap items-center gap-2 py-2">
              {m.character_id ? (
                <Link to={`/characters/${m.character_id}`} className="flex-1 text-parchment underline-offset-2 hover:underline">
                  {m.name}
                </Link>
              ) : (
                <span className="flex-1 text-parchment">{m.name}</span>
              )}
              {m.kind === "npc" && <Badge>NPC</Badge>}
              {m.can_take_out && m.character_id && (
                <Button type="button" variant="ghost" className="min-h-8 px-2 text-xs" aria-label={`Take ${m.name} out`} onClick={() => takeOut.mutate(m.character_id!)} disabled={takeOut.isPending}>
                  Take out
                </Button>
              )}
            </li>
          ))}
          {left.map((m) => (
            <li key={`left-${m.character_id ?? m.name}`} className="flex flex-wrap items-center gap-2 py-2 text-mist">
              <span className="flex-1">{m.name}</span>
              <span>Left: {leftWhy(m.left_why)}</span>
            </li>
          ))}
        </ul>
        <ErrorText error={takeOut.error} />
        {c.can_add && (
          <div className="mt-3">
            <AddToConversation conversation={c} />
          </div>
        )}
      </Card>
      {c.can_rename && <Rename conversation={c} />}
      {c.can_end && <End conversation={c} />}
      <ConversationHistory conversation={c} />
      {c.problems.length > 0 && (
        <Card title="Found by the daily check">
          <ul className="flex flex-col gap-2 text-sm">
            {c.problems.map((p) => (
              <li key={p.kind} className="flex flex-wrap items-center gap-2">
                <span className="flex-1">{p.note}</span>
                {c.can_fix && p.fix && (
                  <Button type="button" variant="secondary" className="min-h-8 px-3 text-xs" onClick={() => fix.mutate(p.fix as "fix" | "remake")} disabled={fix.isPending}>
                    {p.fix === "remake" ? "Make it again" : "Fix"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <ErrorText error={fix.error} />
        </Card>
      )}
    </div>
  );
}

/**
 * A character in it died or retired, and it carries on without them (#1465): keep it
 * going, or archive it, which closes it in 24 hours unless someone undoes it. The same
 * choice as the buttons on Discord, whose message follows.
 */
function Departed({ conversation, prompt }: { conversation: ConversationOut; prompt: ConversationOut["prompts"][number] }) {
  const dates = useDates();
  const choose = useAction((choice: "archive" | "keep" | "undo") =>
    unwrap(
      api.POST("/api/conversations/{conversation_id}/prompts/{prompt_id}", {
        params: { path: { conversation_id: conversation.id, prompt_id: prompt.id } },
        body: { choice },
      }),
    ),
  );
  const gone = prompt.why === "final_death" ? "met Final Death" : "retired";
  return (
    <div role="group" aria-label={`After ${prompt.character_name} left`} className="flex flex-col gap-2 rounded-md border border-ash p-3">
      <p>
        {prompt.character_name} has {gone} and has left this conversation.{" "}
        {prompt.choice === "archive"
          ? `${prompt.chosen_by ?? "Someone"} chose to archive it: it closes ${conversation.closing_at ? `on ${dates.dateTime(conversation.closing_at)}` : "soon"}, unless someone undoes it.`
          : "Keep it going, or archive it? Archived, it closes in 24 hours, and Horatio keeps its history first."}
      </p>
      {prompt.can_choose && (
        <div className="flex flex-wrap gap-2">
          {prompt.choice === "archive" ? (
            <Button type="button" variant="secondary" onClick={() => choose.mutate("undo")} disabled={choose.isPending}>
              Undo
            </Button>
          ) : (
            <>
              <Button type="button" variant="danger" onClick={() => choose.mutate("archive")} disabled={choose.isPending}>
                {conversation.place === "horatio" ? "Archive it" : "Archive this channel"}
              </Button>
              <Button type="button" variant="secondary" onClick={() => choose.mutate("keep")} disabled={choose.isPending}>
                Keep it going
              </Button>
            </>
          )}
        </div>
      )}
      <ErrorText error={choose.error} />
    </div>
  );
}

/** Refuse a request, with an optional reason its asker reads. */
export function Refuse({ conversation, onDone }: { conversation: ConversationOut; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const refuse = useAction(() => unwrap(api.POST("/api/conversations/{conversation_id}/refuse", { params: { path: { conversation_id: conversation.id } }, body: { reason } })));
  if (!open)
    return (
      <Button type="button" variant="ghost" onClick={() => setOpen(true)}>
        Refuse…
      </Button>
    );
  return (
    <form
      aria-label={`Refuse ${conversation.title}`}
      className="flex w-full flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        refuse.mutate(undefined, { onSuccess: () => onDone?.() });
      }}
    >
      <Field label="Why (optional)" hint="Its asker reads it.">
        <Textarea value={reason} maxLength={1000} rows={2} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorText error={refuse.error} />
      <div className="flex gap-2">
        <Button type="submit" variant="danger" disabled={refuse.isPending}>
          Refuse
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * End it (#1507): any member, when it's done, with a short summary of what happened,
 * after a confirm. Horatio keeps its history with the summary, then closes it, and its
 * characters are free for another (after the troupe's wait, if it has one).
 */
function End({ conversation }: { conversation: ConversationOut }) {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState("");
  const end = useAction(() => unwrap(api.POST("/api/conversations/{conversation_id}/end", { params: { path: { conversation_id: conversation.id } }, body: { summary } })));
  return (
    <Card title="End the conversation">
      {!open ? (
        <div className="flex flex-col gap-2 text-sm">
          <p className="text-mist">When it's done, any of its members can end it. Horatio keeps its history and your summary, then closes it, and its characters are free for another.</p>
          <div>
            <Button type="button" variant="danger" onClick={() => setOpen(true)}>
              End the conversation…
            </Button>
          </div>
        </div>
      ) : (
        <form
          aria-label="End the conversation"
          className="flex flex-col gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (summary.trim()) end.mutate(undefined);
          }}
        >
          <Field label="What happened, in a few sentences" hint="Its members and the troupe's staff read it with its history. Nobody else has to agree to end it.">
            <Textarea value={summary} rows={3} maxLength={1000} required onChange={(e) => setSummary(e.target.value)} />
          </Field>
          <ErrorText error={end.error} />
          <div className="flex gap-2">
            <Button type="submit" variant="danger" disabled={!summary.trim() || end.isPending}>
              End it
            </Button>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

/** Rename a conversation of three or more: its asker, and staff. */
function Rename({ conversation }: { conversation: ConversationOut }) {
  const [name, setName] = useState("");
  const rename = useAction(async () => {
    await unwrap(api.PUT("/api/conversations/{conversation_id}/name", { params: { path: { conversation_id: conversation.id } }, body: { name } }));
    setName((now) => kept(now, name, ""));
  });
  const slug = channelSlug(name);
  return (
    <Card title="Rename">
      <form
        aria-label="Rename the conversation"
        className="flex flex-col gap-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          rename.mutate(undefined);
        }}
      >
        <Field label="New name" hint={slug && conversation.place !== "horatio" ? `On Discord: #${slug}` : "Horatio never changes a name chosen for a conversation."}>
          <Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        </Field>
        <ErrorText error={rename.error} />
        <div>
          <Button type="submit" variant="secondary" disabled={!slug || rename.isPending}>
            Rename
          </Button>
        </div>
      </form>
    </Card>
  );
}
