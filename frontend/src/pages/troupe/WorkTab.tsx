import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import { EmptyState } from "../../components/EmptyState";
import { ResponseEditor } from "../../components/ResponseEditor";
import { Badge, Button, Card, Empty, ErrorText, Loading } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction, useMe } from "../../hooks";
import { npcNote } from "./responsesList";
import { cyclePath, cycleStatus, workLine } from "./cycles";

/** The cycles with downtimes for the viewer to answer, narrators included. */
export function useWorkCycles(troupeId: string) {
  return useQuery({
    queryKey: ["work-cycles", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/work-cycles", { params: { path: { troupe_id: troupeId } } })),
  });
}

/** Between games › My work: each cycle with something to answer, opening its My work tab (#789). */
export function WorkTab({ troupeId }: { troupeId: string }) {
  const dates = useDates();
  const cycles = useWorkCycles(troupeId);
  if (cycles.isPending) return <Loading />;
  if (cycles.error) return <ErrorText error={cycles.error} />;
  if (!cycles.data.length)
    return (
      <Card title="Downtimes to answer">
        <EmptyState title="No downtimes to answer yet.">
          A downtime shows here once something in it is yours to answer: assigned to you by the storytellers, or open to any narrator.
        </EmptyState>
      </Card>
    );
  return (
    <Card title="Downtimes to answer">
      <ul className="divide-y divide-ash">
        {cycles.data.map((c) => (
          <li key={c.id}>
            <Link to={cyclePath(troupeId, c.id, "work")} className="group flex items-center justify-between gap-2 py-3">
              <span className="min-w-0">
                <span className="block group-hover:text-gold">{c.name}</span>
                <span className="block text-xs text-mist">
                  {c.status === "open" && `Due ${dates.due(c.closes_at)} · `}
                  {workLine(c)}
                </span>
              </span>
              <Badge tone={c.status === "open" ? "gold" : "mist"}>{cycleStatus(c.status)}</Badge>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** An old `work/:cycleId` link, from a bookmark or an old notice: on to the cycle's
 * own My work tab (#789). */
export function OldWorkLink({ troupeId }: { troupeId: string }) {
  const { cycleId = "" } = useParams();
  const { search, hash } = useLocation();
  return <Navigate to={`${cyclePath(troupeId, cycleId, "work")}${search}${hash}`} replace />;
}

/** A staff member's own work in one cycle: what is assigned to them, and for
 * narrators the any-narrator pool. No character sheets here, by design. */
export function MyWork({ troupeId, canLog = false }: { troupeId: string; canLog?: boolean }) {
  const { cycleId = "" } = useParams();
  const me = useMe();
  const items = useQuery({
    queryKey: ["mine", cycleId],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/responses/mine", { params: { path: { cycle_id: cycleId } } })),
  });
  const accept = useAction((id: string) => unwrap(api.POST("/api/responses/{response_id}/accept", { params: { path: { response_id: id } } })));
  const decline = useAction((id: string) => unwrap(api.POST("/api/responses/{response_id}/decline", { params: { path: { response_id: id } } })));

  if (items.isPending) return <Loading />;
  if (items.error) return <ErrorText error={items.error} />;
  const assigned = items.data.filter((i) => i.assigned_to_user_id === me.data?.id);
  const pool = items.data.filter((i) => i.assigned_to_any_narrator);

  return (
    <div className="flex flex-col gap-6">
      <Card title={`Assigned to you (${assigned.filter((i) => i.status === "written").length}/${assigned.length} written)`}>
        {assigned.length === 0 ? (
          <Empty>Nothing assigned to you.</Empty>
        ) : (
          <div className="flex flex-col gap-3">
            {assigned.map((item) => (
              <ResponseEditor
                key={item.id}
                item={item}
                troupeId={troupeId}
                canLog={canLog}
                extra={
                  item.status !== "written" && (
                    <Button variant="ghost" onClick={() => decline.mutate(item.id)}>
                      Decline
                    </Button>
                  )
                }
              />
            ))}
          </div>
        )}
      </Card>
      {pool.length > 0 && (
        <Card title="Open to any narrator">
          <ul className="flex flex-col gap-3">
            {pool.map((item) => (
              <li key={item.id} className="flex flex-col gap-2 rounded-md border border-ash p-3 sm:flex-row sm:items-center sm:justify-between">
                <span className="text-sm">
                  <strong className="text-gold">{item.character_name}</strong>
                  {npcNote(item) && <span className="text-mist"> ({npcNote(item)})</span>} · {item.question}
                  <span className="mt-1 block text-mist">{item.answer}</span>
                </span>
                <Button variant="secondary" onClick={() => accept.mutate(item.id)}>
                  Take it
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <p className="text-sm text-mist">
        For a random result, roll on the troupe's{" "}
        <Link to={`/troupes/${troupeId}/fill-tables`} className="text-gold hover:underline">
          Fill tables
        </Link>
        .
      </p>
      <ErrorText error={accept.error ?? decline.error} />
    </div>
  );
}
