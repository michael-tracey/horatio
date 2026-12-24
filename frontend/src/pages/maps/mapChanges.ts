import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { api, unwrap } from "../../api/client";
import type { MapOut } from "../../api/types";
import { useToast } from "../../components/Toast";
import type { MapAreaChange, MapAreaIn, MapPinIn } from "./mapEdit";

type PinChange = Omit<Partial<MapPinIn>, "x" | "y"> & { x?: number; y?: number };

/** Drawing on a map (#1519's API): each change answers with the whole map as staff see it. */
export const drawing = {
  addArea: (mapId: string, body: MapAreaIn) =>
    unwrap(
      api.POST("/api/maps/{map_id}/areas", {
        params: { path: { map_id: mapId } },
        body: { name: "", claimant_name: "", claimant_title: "", claimant_sect: "", public: true, notes: "", borders: [], ...body },
      }),
    ),
  changeArea: (mapId: string, areaId: string, body: MapAreaChange) =>
    unwrap(api.PATCH("/api/maps/{map_id}/areas/{area_id}", { params: { path: { map_id: mapId, area_id: areaId } }, body })),
  removeArea: (mapId: string, areaId: string) => unwrap(api.DELETE("/api/maps/{map_id}/areas/{area_id}", { params: { path: { map_id: mapId, area_id: areaId } } })),
  addPin: (mapId: string, body: MapPinIn) =>
    unwrap(api.POST("/api/maps/{map_id}/pins", { params: { path: { map_id: mapId } }, body: { label: "", public: false, locked: false, notes: "", description: "", ...body } })),
  changePin: (mapId: string, pinId: string, body: PinChange) =>
    unwrap(api.PATCH("/api/maps/{map_id}/pins/{pin_id}", { params: { path: { map_id: mapId, pin_id: pinId } }, body })),
  removePin: (mapId: string, pinId: string) => unwrap(api.DELETE("/api/maps/{map_id}/pins/{pin_id}", { params: { path: { map_id: mapId, pin_id: pinId } } })),
};

export type Change = {
  /** Saves it, answering with the map. */
  save: () => Promise<MapOut>;
  /** What the toast says once it is saved: in words, or from the map as it is now. */
  message: string | ((after: MapOut) => string);
  /** Puts it back, from the map as the change left it: the toast's Undo. */
  undo?: (after: MapOut) => Promise<MapOut>;
  /** The map as it will be, shown at once while the change saves (a point let go of). */
  optimistic?: (now: MapOut) => MapOut;
};

/**
 * Changes to a map, each saved at once (#1522), as the house rules are: the shared toast
 * says what changed, with an Undo that changes it back. The map shown is the one each
 * change answers with. A change that fails shows its error, and the map is asked again.
 */
export function useMapChanges(mapId: string) {
  const client = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(0);
  const key = ["map", mapId];

  const run = useCallback(
    async ({ save, message, undo, optimistic }: Change): Promise<MapOut | null> => {
      setError(null);
      setSaving((n) => n + 1);
      if (optimistic) client.setQueryData<MapOut>(key, (now) => (now ? optimistic(now) : now));
      try {
        const after = await save();
        client.setQueryData(key, after);
        toast({
          message: typeof message === "function" ? message(after) : message,
          action: undo && { label: "Undo", onClick: () => void run({ save: () => undo(after), message: "Undone." }) },
        });
        return after;
      } catch (e) {
        setError(e);
        void client.invalidateQueries({ queryKey: key });
        return null;
      } finally {
        setSaving((n) => n - 1);
      }
    },
    // The key is the map's id.
    [client, toast, mapId],
  );
  return { run, error, saving: saving > 0, clearError: () => setError(null) };
}

export type MapChanges = ReturnType<typeof useMapChanges>;
