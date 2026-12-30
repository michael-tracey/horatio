import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import type { PoolModifier } from "../../api/types";
import { readOwn, writeOwn } from "../../offline/keep";
import { someoneElse, useOpener } from "../../hooks";

/** With the character's id, then whose they are (#1789). */
const KEY = "horatio.play.modifiers.";

function stored(characterId: string, who: string | null): PoolModifier[] | undefined {
  try {
    const raw = readOwn(KEY + characterId, who);
    return raw ? (JSON.parse(raw) as PoolModifier[]) : undefined;
  } catch {
    return undefined;
  }
}

export type ModifierFields = { label: string; amount: number; pools: string; when: string };

/**
 * The player's own modifiers to the character's pools: switched on and off at the
 * table, so each change goes to the server and its answer is the list. The last
 * list is kept on the phone for whoever opened the page, to show at a game with no signal.
 */
export function useModifiers(characterId: string) {
  const client = useQueryClient();
  const who = useOpener();
  // An answer that comes once someone else is signed in may be theirs: it isn't kept.
  const keep = (list: PoolModifier[]) => {
    if (!someoneElse(client, who)) writeOwn(KEY + characterId, who, JSON.stringify(list));
  };
  const path = { character_id: characterId };
  const queryKey = ["play-modifiers", characterId];
  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const list = await unwrap(api.GET("/api/characters/{character_id}/play/modifiers", { params: { path } }));
      keep(list);
      return list;
    },
    placeholderData: () => stored(characterId, who),
    retry: 1,
  });
  const saved = (list: PoolModifier[]) => {
    keep(list);
    client.setQueryData(queryKey, list);
  };
  const add = useMutation({
    mutationFn: async (body: ModifierFields) => unwrap(api.POST("/api/characters/{character_id}/play/modifiers", { params: { path }, body: { ...body, on: true } })),
    onSuccess: saved,
  });
  const change = useMutation({
    mutationFn: async ({ id, ...body }: { id: string } & Partial<ModifierFields & { on: boolean }>) =>
      unwrap(api.PATCH("/api/characters/{character_id}/play/modifiers/{modifier_id}", { params: { path: { ...path, modifier_id: id } }, body })),
    onSuccess: saved,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => unwrap(api.DELETE("/api/characters/{character_id}/play/modifiers/{modifier_id}", { params: { path: { ...path, modifier_id: id } } })),
    onSuccess: saved,
  });
  return { modifiers: query.data ?? stored(characterId, who) ?? [], add, change, remove };
}
