import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import type { CycleOut } from "../../api/types";
import { EmptyState } from "../../components/EmptyState";
import { Card } from "../../components/ui";
import { useLoaded } from "../../loaded";
import { ProjectItem } from "../character/Projects";

/**
 * The troupe's projects (#507), by character: what the cycle has spent on each so
 * far, and which start over when it completes, so staff can see it coming.
 */
export function CycleProjectsTab({ cycle }: { cycle: CycleOut }) {
  const found = useQuery({
    queryKey: ["cycle-projects", cycle.id],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/projects", { params: { path: { cycle_id: cycle.id } } })),
  });
  const loaded = useLoaded(found);
  if (loaded.instead) return loaded.instead;
  if (loaded.data.length === 0)
    return (
      <Card>
        <EmptyState title="No projects yet.">Start one from a character's Projects tab, or confirm one a player proposes.</EmptyState>
      </Card>
    );
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-mist">When the cycle is marked complete, each project goes up by the actions spent on it in submitted downtimes.</p>
      <ul className="flex flex-col gap-3">
        {loaded.data.map((p) => (
          <ProjectItem key={p.id} project={p} staff characterId={p.character_id} showName questsOn={cycle.quests_enabled} />
        ))}
      </ul>
    </div>
  );
}
