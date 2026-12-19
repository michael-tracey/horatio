import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { StaffConversationsOut } from "../../api/types";
import { Button, Card, Empty, ErrorText, Loading, Notice } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { listed } from "./conversations";
import { Refuse } from "./ConversationPage";
import { RequestsLog } from "./ConversationRequests";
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
 * first; and how full each server is, and those closed with their histories (#1466). Who can
 * ask, the limits and the players stopped from asking are set under Settings › Between
 * characters (#1473).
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
          {data.settings.place === "horatio" ? "Private conversations in Horatio between characters" : "Private channels on the troupe's Discord between characters"}, which players ask for
          from the Play View and the character page. Staff can ask on behalf of any character, whatever the setting. Players can ask: <span className="text-parchment">{MODE_SHORT[data.settings.mode]}</span>.{" "}
          <Link to={`/troupes/${troupeId}/settings/between-characters`} className="underline hover:text-parchment">
            Change it, and stop a player asking, under Settings › Between characters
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
      <Card title="Requests">
        <p className="mb-2 text-sm text-mist">
          Every request for a busy character, newest first: who asked whom, when, and what happened, with any word left. Its characters' players see their own.
        </p>
        <RequestsLog requests={data.requests} label="Requests" />
      </Card>
      <TroupeHistories troupeId={troupeId} />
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

const MODE_SHORT: Record<string, string> = {
  off: "off",
  open: "made at once",
  approval: "with a storyteller's approval",
};
