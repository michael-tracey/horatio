import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { StaffConversationsOut } from "../../api/types";
import { RadioList } from "../../components/RadioList";
import { Button, Card, Empty, ErrorText, Field, Input, Loading, Notice, Select, Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { listed } from "./conversations";
import { Refuse } from "./ConversationPage";
import { ConversationRow } from "./TalkPrivately";
import { TroupeHistories } from "./TroupeHistories";

function useStaffConversations(troupeId: string) {
  return useQuery({
    queryKey: ["conversations", "troupe", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/conversations", { params: { path: { troupe_id: troupeId } } })),
  });
}

/**
 * The troupe's private Discord conversations (#1465), under Game night, for its staff:
 * the requests waiting for a storyteller's approval, oldest first, each approved or
 * refused with a reason its asker reads; every conversation not closed, the quietest
 * first; how full each server is, and those closed with their histories (#1466); and the players
 * stopped from asking, with the reason only staff see. Who can ask, and the limits, are
 * set under Connectors › Discord.
 */
export function TroupeConversations({ troupeId }: { troupeId: string }) {
  const found = useStaffConversations(troupeId);
  const dates = useDates();
  if (found.isPending) return <Loading />;
  if (found.error) return <ErrorText error={found.error} />;
  const data = found.data;
  return (
    <div className="flex flex-col gap-4">
      <Card title="Private conversations">
        <p className="text-sm text-mist">
          Private channels on the troupe's Discord between characters, which players ask for from the Play View and the character page. Staff can ask on behalf of any character, whatever the
          setting. Players can ask: <span className="text-parchment">{MODE_SHORT[data.settings.mode]}</span>.{" "}
          <Link to={`/troupes/${troupeId}/connectors`} className="underline hover:text-parchment">
            Change it under Connectors › Discord
          </Link>
          .
        </p>
        {data.unavailable && (
          <div className="mt-2">
            <Notice>{data.unavailable}</Notice>
          </div>
        )}
      </Card>
      <Card title="Waiting for approval">
        {data.waiting.length === 0 ? (
          <Empty>No requests are waiting.</Empty>
        ) : (
          <ul aria-label="Waiting for approval" className="flex flex-col divide-y divide-ash text-sm">
            {data.waiting.map((c) => (
              <WaitingRow key={c.id} conversation={c} canDecide={data.can_decide} />
            ))}
          </ul>
        )}
      </Card>
      <Card title="Conversations">
        {data.conversations.length === 0 ? (
          <Empty>No conversations yet.</Empty>
        ) : (
          <>
            <p className="mb-2 text-sm text-mist">The quietest first, by when anyone last wrote in them, at the last daily check.</p>
            <ul aria-label="Conversations" className="flex flex-col divide-y divide-ash text-sm">
              {data.conversations.map((c) => (
                <ConversationRow key={c.id} conversation={c} dates={dates} activity />
              ))}
            </ul>
          </>
        )}
      </Card>
      <TroupeHistories troupeId={troupeId} />
      <Stopped troupeId={troupeId} data={data} />
    </div>
  );
}

function WaitingRow({ conversation: c, canDecide }: { conversation: StaffConversationsOut["waiting"][number]; canDecide: boolean }) {
  const dates = useDates();
  const approve = useAction(() => unwrap(api.POST("/api/conversations/{conversation_id}/approve", { params: { path: { conversation_id: c.id } } })));
  const names = c.members.filter((m) => !m.left_at).map((m) => m.name);
  return (
    <li className="flex flex-col gap-2 py-3" aria-label={`Request for ${c.title}`}>
      <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
        <Link to={`/conversations/${c.id}`} className="font-semibold break-all text-parchment underline-offset-2 hover:underline">
          {c.title}
        </Link>
        <span className="text-mist sm:flex-1">{listed(names)}</span>
        <span className="text-xs text-mist">
          {c.asked_by}, {dates.date(c.asked_at)}
        </span>
      </div>
      {canDecide && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" className="min-h-8 px-3" onClick={() => approve.mutate(undefined)} disabled={approve.isPending}>
            Approve
          </Button>
          <Refuse conversation={c} />
        </div>
      )}
      <ErrorText error={approve.error} />
    </li>
  );
}

/** The players stopped from asking, and stopping one, with a reason only staff see. */
function Stopped({ troupeId, data }: { troupeId: string; data: StaffConversationsOut }) {
  const dates = useDates();
  const [player, setPlayer] = useState("");
  const [reason, setReason] = useState("");
  const stop = useAction(() =>
    unwrap(api.PUT("/api/troupes/{troupe_id}/conversations/stopped/{user_id}", { params: { path: { troupe_id: troupeId, user_id: player } }, body: { reason } })),
  );
  const allow = useAction((userId: string) => unwrap(api.DELETE("/api/troupes/{troupe_id}/conversations/stopped/{user_id}", { params: { path: { troupe_id: troupeId, user_id: userId } } })));
  const stopped = new Set(data.stopped.map((s) => s.user_id));
  const free = data.players.filter((p) => !stopped.has(p.id));
  return (
    <Card title="Players stopped from asking">
      <p className="mb-2 text-sm text-mist">
        A player stopped from asking is told the storytellers have turned it off for them; the reason is for staff alone. Others can still include their characters, and the conversations they're in
        stay as they are.
      </p>
      {data.stopped.length === 0 ? (
        <Empty>Nobody is stopped from asking.</Empty>
      ) : (
        <ul aria-label="Players stopped from asking" className="flex flex-col divide-y divide-ash text-sm">
          {data.stopped.map((s) => (
            <li key={s.user_id} className="flex flex-col gap-1 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
              <span className="text-parchment">{s.name}</span>
              <span className="min-w-0 text-mist sm:flex-1">
                {s.reason || "No reason given."} ({s.by}, {dates.date(s.at)})
              </span>
              {data.can_decide && (
                <Button type="button" variant="ghost" className="min-h-8 px-2 text-xs" aria-label={`Let ${s.name} ask again`} onClick={() => allow.mutate(s.user_id)} disabled={allow.isPending}>
                  Let them ask again
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ErrorText error={allow.error} />
      {data.can_decide && free.length > 0 && (
        <form
          aria-label="Stop a player asking"
          className="mt-3 flex flex-col gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (player)
              stop.mutate(undefined, {
                onSuccess: () => {
                  setPlayer("");
                  setReason("");
                },
              });
          }}
        >
          <Field label="Player">
            <Select value={player} onChange={(e) => setPlayer(e.target.value)}>
              <option value="">Choose a player</option>
              {free.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (@{p.handle})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Why" hint="Only staff see it.">
            <Textarea value={reason} rows={2} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <ErrorText error={stop.error} />
          <div>
            <Button type="submit" variant="secondary" disabled={!player || stop.isPending}>
              Stop them asking
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

const MODE_SHORT: Record<string, string> = {
  off: "off",
  open: "made at once",
  approval: "with a storyteller's approval",
};

/**
 * Who can ask for private conversations, under the troupe's Discord settings (#1465),
 * saved as each is changed:
 * nobody (the option is hidden; conversations stay as they are), anyone with one made
 * at once, or with a storyteller's approval; and the limits. Its storytellers change it.
 */
export function ConversationSettings({ troupeId, canEdit }: { troupeId: string; canEdit: boolean }) {
  const found = useStaffConversations(troupeId);
  if (!found.data) return <ErrorText error={found.error} />;
  return <SettingsForm troupeId={troupeId} data={found.data} canEdit={canEdit && found.data.can_decide} />;
}

function SettingsForm({ troupeId, data, canEdit }: { troupeId: string; data: StaffConversationsOut; canEdit: boolean }) {
  const [mode, setMode] = useState(data.settings.mode);
  const [most, setMost] = useState(String(data.settings.most_characters));
  const [open, setOpen] = useState(String(data.settings.most_open));
  const [idle, setIdle] = useState(String(data.settings.idle_days));
  type Body = { mode: typeof mode; most_characters: number; most_open: number; idle_days: number };
  const save = useAction((body: Body) => unwrap(api.PUT("/api/troupes/{troupe_id}/conversations/settings", { params: { path: { troupe_id: troupeId } }, body })));
  // Saved as it changes, as the troupe's own channels are: a choice at once, a number once left.
  const saveWith = (changes: Partial<Body>) => save.mutate({ mode, most_characters: Number(most), most_open: Number(open), idle_days: Number(idle), ...changes });
  const saveNumbers = () => {
    if (Number(most) !== data.settings.most_characters || Number(open) !== data.settings.most_open || Number(idle) !== data.settings.idle_days) saveWith({});
  };
  return (
    <section aria-label="Private conversations" className="flex flex-col gap-2 rounded-md border border-ash p-3">
      <h3 className="font-semibold text-parchment">Private conversations</h3>
      <p className="text-xs text-mist">
        Players ask for a private channel between their character and others, which Horatio makes in its <span className="text-parchment">chat-1</span>, <span className="text-parchment">chat-2</span>…
        categories, on the first of the troupe's servers with room. Each choice is saved as you make it.{" "}
        <Link to={`/troupes/${troupeId}/conversations`} className="underline hover:text-parchment">
          The troupe's conversations
        </Link>
      </p>
      <RadioList
        label="Players can ask for conversations"
        value={mode}
        disabled={!canEdit || save.isPending}
        onChange={(chosen) => {
          setMode(chosen);
          saveWith({ mode: chosen });
        }}
        options={[
          { value: "open", label: "Yes, made at once" },
          { value: "approval", label: "Yes, once a storyteller approves" },
          { value: "off", label: "No", hint: "The option is hidden. Conversations already made stay as they are." },
        ]}
      />
      <div className="flex flex-wrap gap-3">
        <Field label="Most characters in one">
          <Input type="number" min={2} max={50} value={most} disabled={!canEdit} onChange={(e) => setMost(e.target.value)} onBlur={saveNumbers} className="w-24" />
        </Field>
        <Field label="Most open for one character">
          <Input type="number" min={1} max={200} value={open} disabled={!canEdit} onChange={(e) => setOpen(e.target.value)} onBlur={saveNumbers} className="w-24" />
        </Field>
        <Field label="Days without a message before one closes" hint="Horatio warns in the channel a week before, and keeps its history.">
          <Input type="number" min={7} max={365} value={idle} disabled={!canEdit} onChange={(e) => setIdle(e.target.value)} onBlur={saveNumbers} className="w-24" />
        </Field>
      </div>
      {data.closing_waits && <Notice>{data.closing_waits}</Notice>}
      {save.isSuccess && !save.isPending && <p className="text-xs text-mist">Saved.</p>}
      <ErrorText error={save.error} />
    </section>
  );
}
