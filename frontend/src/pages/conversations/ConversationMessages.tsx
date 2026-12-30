import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { api, sentFor, unwrap } from "../../api/client";
import type { ConversationMessagesOut, ConversationOut, MessageOut } from "../../api/types";
import { Markdown } from "../../components/Markdown";
import { Badge, Button, Card, Empty, ErrorText, Field, Loading, Select } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction, useLeaveWarning, useOpener } from "../../hooks";
import { useSaves } from "../../savesItself";
import { lazyPart } from "../../staleBuild";
import { ACCEPT, MAX_BYTES } from "../news/PostForm";
import { useLoaded } from "../../loaded";
import type { EditorBox } from "../character/RichEditor";
import { CONVERSATION_REFRESH, SHOWN } from "./conversations";

const RichEditor = lazyPart(() => import("../character/RichEditor"), <Loading compact />);

/** How long after the writer stops before their draft is kept. */
const DRAFT_KEPT_AFTER = 1500;

/**
 * A conversation held in Horatio (#1510), on its page: its messages, asked for again every
 * few seconds while the page is open (there is no live connection), and a message to write
 * as one of the viewer's characters in it. Not sent yet, it is a draft only its writer sees,
 * kept as they write, which they can change or throw away; once sent it is final.
 * The troupe's staff read it, hide a message from its members, or show it again.
 */
export function ConversationMessages({ conversation: c }: { conversation: ConversationOut }) {
  const [shown, setShown] = useState(SHOWN);
  const found = useQuery({
    queryKey: ["conversations", "messages", c.id, shown],
    queryFn: () => unwrap(api.GET("/api/conversations/{conversation_id}/messages", { params: { path: { conversation_id: c.id }, query: { shown } } })),
    refetchInterval: CONVERSATION_REFRESH,
  });
  const loaded = useLoaded(found, { compact: true });
  if (loaded.instead) return loaded.instead;
  const data = loaded.data;
  return (
    <div role="region" aria-label="Messages">
      <Card title="Messages">
        <div className="flex flex-col gap-3">
          {data.earlier && (
            <div>
              <Button type="button" variant="ghost" onClick={() => setShown(shown * 2)}>
                Show earlier messages
              </Button>
            </div>
          )}
          {data.messages.length === 0 ? (
            <Empty>Nobody has written yet.</Empty>
          ) : (
            <ol aria-label="Messages so far" className="flex flex-col gap-3">
              {data.messages.map((m) => (
                <Message key={m.id} conversation={c} message={m} canHide={data.can_hide} />
              ))}
            </ol>
          )}
          {data.why_not ? <p className="text-sm text-mist">{data.why_not}</p> : <Write conversation={c} data={data} />}
        </div>
      </Card>
    </div>
  );
}

function Message({ conversation: c, message: m, canHide }: { conversation: ConversationOut; message: MessageOut; canHide: boolean }) {
  const dates = useDates();
  const hide = useAction((hidden: boolean) =>
    unwrap(api.PUT("/api/conversations/{conversation_id}/messages/{message_id}/hidden", { params: { path: { conversation_id: c.id, message_id: m.id } }, body: { hidden } })),
  );
  const shown = m.text || m.files.length > 0;
  return (
    <li>
      <article aria-label={`${m.character_name}, ${dates.dateTime(m.at)}`} className={`flex flex-col gap-1 rounded-md p-2 ${m.by_horatio ? "border border-ash" : m.mine ? "bg-gold/5" : ""}`}>
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className={`font-semibold ${m.by_horatio ? "text-mist" : "text-parchment"}`}>{m.character_name}</span>
          <span className="text-xs text-mist">{dates.dateTime(m.at)}</span>
          {m.hidden && <Badge tone="blood">Hidden</Badge>}
        </p>
        {m.hidden && !shown ? (
          <p className="text-sm text-mist italic">The troupe's staff hid this message.</p>
        ) : (
          <>
            {m.text && <Markdown text={m.text} />}
            <Pictures files={m.files} />
          </>
        )}
        {canHide && !m.by_horatio && (
          <div>
            <Button type="button" variant="ghost" className="min-h-8 px-2 text-xs" disabled={hide.isPending} onClick={() => hide.mutate(!m.hidden)}>
              {m.hidden ? "Show it again" : "Hide"}
            </Button>
          </div>
        )}
        <ErrorText error={hide.error} />
      </article>
    </li>
  );
}

function Pictures({ files, onRemove }: { files: MessageOut["files"]; onRemove?: (name: string) => void }) {
  if (!files.length) return null;
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {files.map((f, n) => (
        <li key={f.picture ?? n} className="flex flex-col items-start gap-1">
          {f.picture ? (
            <img src={f.picture} alt={f.name} loading="lazy" width={f.width ?? undefined} height={f.height ?? undefined} className="h-auto max-h-96 max-w-full rounded" />
          ) : (
            <span className="text-mist">File: {f.name}</span>
          )}
          {onRemove && f.picture && (
            <Button type="button" variant="ghost" className="min-h-8 px-2 text-xs" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f.picture!.split("/").at(-1)!)}>
              Remove
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The viewer's message, as one of their characters in it: formatted text, as a letter's is,
 * kept as a draft a moment after they stop writing (or as they attach a picture), so it is
 * there when they come back, and sent with Send.
 */
function Write({ conversation: c, data }: { conversation: ConversationOut; data: ConversationMessagesOut }) {
  const path = { params: { path: { conversation_id: c.id } } };
  const draft = data.draft;
  const hintId = useId();
  const [text, setText] = useState(draft?.text ?? "");
  const box = useRef<EditorBox>(null);
  // Sent or thrown away before the editor had loaded: it opens with nothing in it.
  const [blank, setBlank] = useState(false);
  const [as, setAs] = useState(draft?.character_id ?? data.write_as[0]?.id ?? "");
  const [tooBig, setTooBig] = useState(false);
  // The same, up to date at once, and as the server has it.
  const written = useRef(text);
  const saved = useRef(draft?.text ?? "");
  const write = (now: string) => {
    written.current = now;
    setText(now);
  };
  // While the message is being sent or thrown away, no draft of it is kept; then what was typed since is.
  const going = useRef<Promise<unknown> | null>(null);
  const [left, setLeft] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const body = (written = text) => ({ text: written, character_id: as || null });
  // Kept quietly: the messages aren't asked for again for a draft only its writer sees.
  const client = useQueryClient();
  const who = useOpener();
  const keep = useMutation({
    // One at a time, in the order written.
    scope: { id: `conversation-draft-${c.id}` },
    mutationFn: (words: string) => unwrap(api.PUT("/api/conversations/{conversation_id}/draft", { ...path, body: body(words), ...sentFor(who) })),
    onSuccess: (draft, words) => {
      saved.current = words;
      // For when they come back to it: the box opens with what is kept here.
      client.setQueriesData<ConversationMessagesOut>({ queryKey: ["conversations", "messages", c.id] }, (old) => old && { ...old, draft });
    },
  });
  const saves = useSaves<string>();
  const keepNow = () => {
    const words = written.current;
    if (!going.current && words !== saved.current && !saves.onItsWay(words)) saves.sending(words, keep.mutateAsync(words));
  };
  /** Send or throw away what is written: it goes from the box as soon as the server has done so, and what was typed since stays (#1718). */
  const letGo = async (go: () => Promise<unknown>) => {
    const answer = go();
    going.current = answer;
    try {
      await answer;
      saved.current = "";
      if (box.current) box.current.emptyOf(text);
      else {
        write("");
        setBlank(true);
      }
    } finally {
      going.current = null;
      setLeft((n) => n + 1);
    }
  };
  const throwAway = useAction(() => letGo(() => unwrap(api.DELETE("/api/conversations/{conversation_id}/draft", path))));
  const send = useAction(() => letGo(() => unwrap(api.POST("/api/conversations/{conversation_id}/draft/send", { ...path, body: body() }))));
  const attach = useAction(async (file: File) => {
    // What is written so far is kept first, so the draft the picture starts keeps it.
    await unwrap(api.PUT("/api/conversations/{conversation_id}/draft", { ...path, body: body() }));
    saved.current = text;
    const form = new FormData();
    form.append("file", file);
    if (as) form.append("character_id", as);
    return unwrap(
      api.POST("/api/conversations/{conversation_id}/draft/pictures", {
        ...path,
        // The form goes as it is: multipart, with the browser's own boundary.
        body: form as never,
        bodySerializer: (sent: unknown) => sent as FormData,
      }),
    );
  });
  const remove = useAction((name: string) => unwrap(api.DELETE("/api/conversations/{conversation_id}/draft/pictures/{name}", { params: { path: { conversation_id: c.id, name } } })));
  useEffect(() => {
    if (text === saved.current) return;
    const timer = setTimeout(keepNow, DRAFT_KEPT_AFTER);
    return () => clearTimeout(timer);
  }, [text, left]);
  // Leaving keeps it first, and asks when that can't be done (#1748): once it has gone, if it is on its way.
  const beforeLeaving = async () => {
    while (going.current) await going.current.catch(() => undefined);
    return saves.toLeave(() => (written.current === saved.current ? null : written.current), keepNow);
  };
  useLeaveWarning(text !== saved.current, { inApp: true, saved: beforeLeaving });
  const files = draft?.files ?? [];
  const busy = keep.isPending || throwAway.isPending || send.isPending || attach.isPending || remove.isPending;
  const something = text.trim().length > 0 || files.length > 0;
  const label = data.write_as.length === 1 ? `Message, as ${data.write_as[0]!.name}` : "Message";
  return (
    <form
      aria-label="Write a message"
      className="flex flex-col gap-2 border-t border-ash pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (something) send.mutate(undefined);
      }}
    >
      {data.write_as.length > 1 && (
        <Field label="Write as">
          <Select value={as} onChange={(e) => setAs(e.target.value)}>
            {data.write_as.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <RichEditor key={String(blank)} box={box} initial={blank ? "" : (draft?.text ?? "")} label={label} describedBy={hintId} placeholder="Write a message…" short onChange={write} />
      <p id={hintId} className="text-xs text-mist">
        Up to {data.text_limit.toLocaleString("en-GB")} characters{text.length > data.text_limit * 0.8 ? ` (${text.length.toLocaleString("en-GB")} so far)` : ""}. Until you send it, only you see it,
        and you can change it or throw it away. Once sent, it can't be changed or deleted.
      </p>
      <Pictures files={files} onRemove={(name) => remove.mutate(name)} />
      {data.pictures && (
        <input
          ref={fileInput}
          type="file"
          accept={ACCEPT}
          aria-label="Attach a picture"
          className="sr-only"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            setTooBig(file.size > MAX_BYTES);
            if (file.size <= MAX_BYTES) attach.mutate(file);
          }}
        />
      )}
      {tooBig && <ErrorText error="That picture is over 10 MB. Try a smaller one." />}
      <ErrorText error={send.error ?? keep.error ?? throwAway.error ?? attach.error ?? remove.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!something || text.length > data.text_limit || busy}>
          Send
        </Button>
        {data.pictures && files.length < data.most_pictures && (
          <Button type="button" variant="secondary" disabled={busy} onClick={() => fileInput.current?.click()}>
            Attach a picture
          </Button>
        )}
        {(something || draft) && (
          <Button type="button" variant="ghost" disabled={busy} onClick={() => throwAway.mutate(undefined)}>
            Throw it away
          </Button>
        )}
      </div>
    </form>
  );
}
