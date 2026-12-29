import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import { LinkButton } from "../../components/LinkButton";
import { Badge, Button, Card, Empty, ErrorText, Notice } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { closingWhy } from "./conversations";
import { counted, fullness, nearlyFull, size } from "./history";

/**
 * For the troupe's staff (#1466), under Game night › Conversations: how full each of
 * its Discord servers was at the last daily check, the conversations closed with the
 * histories Horatio kept, and every history as one .zip, made at once when it's small
 * and by Horatio, which tells you through the bell, when it's large.
 */
export function TroupeHistories({ troupeId }: { troupeId: string }) {
  const dates = useDates();
  const client = useQueryClient();
  const found = useQuery({
    queryKey: ["conversations", "histories", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/conversations/histories", { params: { path: { troupe_id: troupeId } } })),
  });
  const ask = useAction(() => unwrap(api.POST("/api/troupes/{troupe_id}/conversations/histories/exports", { params: { path: { troupe_id: troupeId } } })));
  const loaded = useLoaded(found, { compact: true });
  if (loaded.instead) return loaded.instead;
  const data = loaded.data;
  const withHistory = data.closed.filter((c) => c.histories > 0);
  const waiting = data.exports.some((e) => e.state === "queued");
  return (
    <>
      <Card title="How full the servers are">
        {data.servers.length === 0 ? (
          <Empty>Not checked yet: the daily check counts each server's channels.</Empty>
        ) : (
          <ul aria-label="Servers" className="flex flex-col gap-1 text-sm">
            {data.servers.map((s) => (
              <li key={s.guild_id} className="flex flex-wrap items-center gap-2">
                <span className="text-parchment">{s.name}</span>
                <span className={nearlyFull(s) ? "text-blood-bright" : "text-mist"}>{fullness(s)}</span>
                <span className="text-xs text-mist">on {dates.date(s.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Closed">
        {data.unavailable && (
          <div className="mb-2">
            <Notice>{data.unavailable}</Notice>
          </div>
        )}
        {data.closed.length === 0 ? (
          <Empty>No conversation has closed yet.</Empty>
        ) : (
          <ul aria-label="Closed conversations" className="flex flex-col divide-y divide-ash text-sm">
            {data.closed.map((c) => (
              <li key={c.id} className="flex flex-col gap-1 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
                <Link to={`/conversations/${c.id}`} className="font-semibold break-all text-parchment underline-offset-2 hover:underline">
                  {c.title}
                </Link>
                <span className="min-w-0 text-mist sm:flex-1">
                  {c.closed_at ? `Closed on ${dates.date(c.closed_at)}` : "Closed"}
                  {c.reason ? `: ${closingWhy(c.reason)}` : ""}
                </span>
                {c.histories > 0 ? <Badge>{counted(c.messages, "message")} kept</Badge> : <Badge>No history</Badge>}
              </li>
            ))}
          </ul>
        )}
        {withHistory.length > 0 && !data.unavailable && (
          <div className="mt-3 flex flex-col gap-2 text-sm">
            <p className="text-mist">
              Every history as one .zip, each as Markdown with its pictures ({size(data.size)} kept).
              {data.large ? " That's large: Horatio makes it, and tells you when it's ready to download." : ""}
            </p>
            <div className="flex flex-wrap gap-2">
              {data.large ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={ask.isPending || waiting}
                  onClick={() => ask.mutate(undefined, { onSuccess: () => client.invalidateQueries({ queryKey: ["conversations", "histories", troupeId] }) })}
                >
                  {waiting ? "Horatio is making it…" : "Make the .zip"}
                </Button>
              ) : (
                <LinkButton variant="secondary" href={`/api/troupes/${troupeId}/conversations/histories/zip`} download>
                  Download every history (.zip)
                </LinkButton>
              )}
            </div>
            <ErrorText error={ask.error} />
            {data.exports.length > 0 && (
              <ul aria-label="Your downloads" className="flex flex-col gap-1">
                {data.exports.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-2">
                    <span className="text-mist">Asked for on {dates.dateTime(e.asked_at)}:</span>
                    {e.state === "ready" ? (
                      <a href={`/api/troupes/${troupeId}/conversations/histories/exports/${e.id}`} download className="underline hover:text-parchment">
                        Download ({size(e.size ?? 0)})
                      </a>
                    ) : e.state === "queued" ? (
                      <span>being made</span>
                    ) : (
                      <span className="text-blood-bright">{e.note ?? "Horatio couldn't make it."}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Card>
    </>
  );
}
