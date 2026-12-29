import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import { Badge, Button, ErrorText } from "../../components/ui";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";

/**
 * The troupe's Quick NPCs (#1299), folded under the roster's NPCs: Stock NPCs staff
 * made straight from a scene, which the troupe's other lists leave out. Each opens its
 * own page, says which scene it goes with, and can be kept as one of the troupe's NPCs.
 * Those retired with their scene stay here, so nothing that names them is lost.
 */
export function QuickNpcs({ troupeId }: { troupeId: string }) {
  const path = { params: { path: { troupe_id: troupeId } } };
  const found = useQuery({ queryKey: ["quick-npcs", troupeId], queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/quick-npcs", path)) });
  const keep = useAction(
    (id: string) => unwrap(api.POST("/api/troupes/{troupe_id}/quick-npcs/{character_id}/keep", { params: { path: { troupe_id: troupeId, character_id: id } } })),
    [["quick-npcs", troupeId], ["roster", troupeId]],
  );
  const loaded = useLoaded(found);
  if (loaded.instead) return found.isPending ? null : loaded.instead;
  const npcs = loaded.data;
  if (npcs.length === 0) return null;
  const active = npcs.filter((n) => n.status === "active").length;
  return (
    <details className="group mt-3 rounded-md border border-ash">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
        <span aria-hidden className="text-mist transition-transform group-open:rotate-90">
          ›
        </span>
        <span className="text-gold">Quick NPCs</span>
        <span className="text-mist">
          {active} in scenes{npcs.length > active && `, ${npcs.length - active} retired`}
        </span>
      </summary>
      <div className="flex flex-col gap-2 px-3 pb-3">
        <p className="text-xs text-mist">Made straight from a scene, and left out of the troupe's other lists. Keep one to make it one of the troupe's NPCs; the rest retire when their scene is removed.</p>
        <ErrorText error={keep.error} />
        <ul className="flex flex-col divide-y divide-ash/60" aria-label="Quick NPCs">
          {npcs.map((n) => (
            <li key={n.character_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <div className="min-w-0 flex-1">
                <Link to={`/troupes/${troupeId}/npcs/${n.character_id}`} className="text-gold underline hover:text-parchment">
                  {n.name}
                </Link>
                <span className="block text-xs text-mist">
                  {n.npc_kind_name} · rating {n.rating}
                  {n.count > 1 && ` · a group of ${n.count}`}
                  {n.scene_id && n.scene_name ? (
                    <>
                      {" · in "}
                      <Link to={`/play/troupes/${troupeId}/scenes/${n.scene_id}`} className="underline hover:text-parchment">
                        {n.scene_name}
                      </Link>
                    </>
                  ) : null}
                </span>
              </div>
              {n.status === "retired" && <Badge>Retired with its scene</Badge>}
              <Button variant="secondary" aria-label={`Keep ${n.name}`} disabled={keep.isPending} onClick={() => keep.mutate(n.character_id)}>
                Keep
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
