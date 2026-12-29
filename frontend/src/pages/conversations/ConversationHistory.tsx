import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, unwrap } from "../../api/client";
import type { ConversationOut, HistoryHitOut, HistoryOut } from "../../api/types";
import { LinkButton } from "../../components/LinkButton";
import { Button, Card, Empty, ErrorText, Field, Input, Loading, Select } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { closingWhy } from "./conversations";
import { keptLine } from "./history";
import { HistoryMessages } from "./HistoryMessages";

/**
 * A conversation's history (#1466), on its page, for its members (those who left it
 * too) and the troupe's staff: each time it closed, Horatio kept its channel's messages
 * and its threads'. Read a part of 1,000 at a time, searched, printed or saved as a
 * PDF, or downloaded as Markdown. One a member ended (#1507) shows their summary. Staff
 * can also close it now, keep it open when it is marked to close, or reopen it once
 * closed.
 */
export function ConversationHistory({ conversation: c }: { conversation: ConversationOut }) {
  const found = useQuery({
    queryKey: ["conversations", "history", c.id],
    queryFn: () => unwrap(api.GET("/api/conversations/{conversation_id}/history", { params: { path: { conversation_id: c.id } } })),
  });
  const loaded = useLoaded(found, { compact: true });
  if (loaded.instead) return loaded.instead;
  const data = loaded.data;
  return (
    <>
      {(data.can_close || data.can_keep_open || data.can_reopen) && <ByHand conversation={c} canClose={data.can_close} canKeepOpen={data.can_keep_open} canReopen={data.can_reopen} />}
      {data.histories.length > 0 && (
        <div role="region" aria-label="History">
          <History conversation={c} histories={data.histories} />
        </div>
      )}
    </>
  );
}

/** Close it now, keep it open, or reopen it: the troupe's staff. */
function ByHand({ conversation: c, canClose, canKeepOpen, canReopen }: { conversation: ConversationOut; canClose: boolean; canKeepOpen: boolean; canReopen: boolean }) {
  const client = useQueryClient();
  const path = { params: { path: { conversation_id: c.id } } };
  const after = { onSuccess: () => client.invalidateQueries({ queryKey: ["conversations"] }) };
  const close = useAction(() => unwrap(api.POST("/api/conversations/{conversation_id}/close", path)));
  const keep = useAction(() => unwrap(api.POST("/api/conversations/{conversation_id}/keep-open", path)));
  const reopen = useAction(() => unwrap(api.POST("/api/conversations/{conversation_id}/reopen", path)));
  const busy = close.isPending || keep.isPending || reopen.isPending;
  return (
    <Card title="By hand">
      <div className="flex flex-col gap-2 text-sm">
        <p className="text-mist">
          {c.place === "horatio"
            ? c.state === "closed"
              ? "Reopened, it opens again where the troupe holds conversations now, its history kept on this page."
              : "Closed, Horatio keeps its history here, and nobody can write in it."
            : c.state === "closed"
              ? "Reopened, Horatio makes it a new channel, which starts with a link to its history."
              : "Closed, Horatio keeps its history, then deletes its channel."}
        </p>
        <div className="flex flex-wrap gap-2">
          {canClose && (
            <Button type="button" variant="danger" disabled={busy} onClick={() => close.mutate(undefined, after)}>
              Close it now
            </Button>
          )}
          {canKeepOpen && (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => keep.mutate(undefined, after)}>
              Keep it open
            </Button>
          )}
          {canReopen && (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => reopen.mutate(undefined, after)}>
              Reopen it
            </Button>
          )}
        </div>
        <ErrorText error={close.error ?? keep.error ?? reopen.error} />
      </div>
    </Card>
  );
}

function History({ conversation: c, histories }: { conversation: ConversationOut; histories: HistoryOut[] }) {
  const dates = useDates();
  const [chosen, setChosen] = useState(histories.at(-1)!.id);
  const [part, setPart] = useState(1);
  const [marked, setMarked] = useState<string | null>(null);
  const history = histories.find((h) => h.id === chosen) ?? histories.at(-1)!;
  const shown = useQuery({
    queryKey: ["conversations", "history", c.id, history.id, part],
    queryFn: () =>
      unwrap(
        api.GET("/api/conversations/{conversation_id}/history/{history_id}/parts/{part}", {
          params: { path: { conversation_id: c.id, history_id: history.id, part } },
        }),
      ),
    enabled: history.parts > 0,
  });
  // A search result opens its part and is shown there.
  useEffect(() => {
    if (marked && shown.data) document.getElementById(`message-${marked}`)?.scrollIntoView({ block: "center" });
  }, [marked, shown.data]);
  const open = (hit: HistoryHitOut) => {
    setChosen(hit.history_id);
    setPart(hit.part);
    setMarked(hit.message.id);
  };
  return (
    <Card title="History">
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-mist">
          Horatio kept its {c.place === "horatio" ? "messages" : "channel's messages, and its threads',"} each time it closed or went on hold. Its members, those who left too, and the troupe's staff read
          them here.
        </p>
        {histories.length > 1 && (
          <Field label="Closed on">
            <Select
              value={history.id}
              onChange={(e) => {
                setChosen(e.target.value);
                setPart(1);
                setMarked(null);
              }}
            >
              {histories.map((h) => (
                <option key={h.id} value={h.id}>
                  {dates.date(h.closed_at)}: #{h.channel_name}
                  {h.reason === "held" ? " (on hold)" : ""}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <p>
          #{history.channel_name}, {history.reason === "held" ? "put on hold" : "closed"} on {dates.date(history.closed_at)}
          {history.reason ? ` (${closingWhy(history.reason)})` : ""}: {keptLine(history)}.
        </p>
        {history.summary && (
          <figure role="group" aria-label="Summary" className="flex flex-col gap-1 rounded-md border border-ash p-3">
            <figcaption className="text-mist">{history.ended_by ?? "A member"} ended it, and summed it up:</figcaption>
            <blockquote className="whitespace-pre-line text-parchment">{history.summary}</blockquote>
          </figure>
        )}
        <div className="flex flex-wrap gap-2">
          <LinkButton variant="secondary" to={`/print/conversations/${c.id}`}>
            Print or save as PDF
          </LinkButton>
          <LinkButton variant="secondary" href={`/api/conversations/${c.id}/history/markdown`} download>
            Download as Markdown
          </LinkButton>
        </div>
        <Search conversationId={c.id} onOpen={open} />
        {history.parts === 0 ? (
          <Empty>Nobody wrote in it.</Empty>
        ) : (
          <>
            <Pager part={part} parts={history.parts} onChange={(n) => (setPart(n), setMarked(null))} />
            {shown.isPending ? <Loading compact /> : shown.error ? <ErrorText error={shown.error} /> : <HistoryMessages messages={shown.data.messages} marked={marked} />}
            {history.parts > 1 && <Pager part={part} parts={history.parts} onChange={(n) => (setPart(n), setMarked(null), window.scrollTo({ top: 0 }))} />}
          </>
        )}
      </div>
    </Card>
  );
}

function Pager({ part, parts, onChange }: { part: number; parts: number; onChange: (n: number) => void }) {
  if (parts <= 1) return null;
  return (
    <nav aria-label="Parts of the history" className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="ghost" className="min-h-8 px-2" disabled={part <= 1} onClick={() => onChange(part - 1)}>
        Earlier
      </Button>
      <span className="text-mist">
        Part {part} of {parts}
      </span>
      <Button type="button" variant="ghost" className="min-h-8 px-2" disabled={part >= parts} onClick={() => onChange(part + 1)}>
        Later
      </Button>
    </nav>
  );
}

/** Search the conversation's histories: messages holding every word, at most 50. */
function Search({ conversationId, onOpen }: { conversationId: string; onOpen: (hit: HistoryHitOut) => void }) {
  const dates = useDates();
  const [words, setWords] = useState("");
  const [asked, setAsked] = useState("");
  const hits = useQuery({
    queryKey: ["conversations", "history", conversationId, "search", asked],
    queryFn: () => unwrap(api.GET("/api/conversations/{conversation_id}/history/search", { params: { path: { conversation_id: conversationId }, query: { q: asked } } })),
    enabled: asked.length >= 2,
  });
  return (
    <div className="flex flex-col gap-2">
      <form
        role="search"
        aria-label="Search this conversation"
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setAsked(words.trim());
        }}
      >
        <Field label="Search this conversation">
          <Input value={words} maxLength={200} onChange={(e) => setWords(e.target.value)} className="w-64 max-w-full" />
        </Field>
        <Button type="submit" variant="secondary" disabled={words.trim().length < 2}>
          Search
        </Button>
      </form>
      {asked.length >= 2 &&
        (hits.isPending ? (
          <Loading compact />
        ) : hits.error ? (
          <ErrorText error={hits.error} />
        ) : hits.data.length === 0 ? (
          <Empty>No message holds all of those words.</Empty>
        ) : (
          <ul aria-label="Found" className="flex flex-col divide-y divide-ash">
            {hits.data.map((h) => (
              <li key={`${h.history_id}-${h.message.id}`} className="flex flex-wrap items-baseline gap-2 py-1.5">
                <span className="text-xs text-mist">{dates.dateTime(h.message.at)}</span>
                <span className="min-w-0 flex-1 truncate">
                  {h.message.author.character ?? h.message.author.name}: {h.message.text}
                </span>
                <Button type="button" variant="ghost" className="min-h-8 px-2 text-xs" onClick={() => onOpen(h)}>
                  Show
                </Button>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}
