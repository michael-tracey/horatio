import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { api, unwrap } from "../../api/client";
import type { TerritoryOut } from "../../api/types";
import { EmptyState } from "../../components/EmptyState";
import { useToast } from "../../components/Toast";
import { SettingCard, showFound } from "../../components/SettingCard";
import { Button, ErrorText, Field, Input, Loading, Select } from "../../components/ui";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import { HolderFields, holderOf, holderReady, NO_HOLDER, type HolderDraft } from "../maps/TerritoryHolder";
import { territoryRow } from "../maps/territoryLinks";
import { TerritoryHolders } from "./PastHolders";
import { TerritoryOnMap } from "./TerritoryOnMap";

type Size = TerritoryOut["size"];
/** A territory as the fields hold it. */
export type TerritoryDraft = { name: string; size: Size; area: string; holder: HolderDraft };

export const SIZES: { value: Size; label: string; vessels: number; usual: string }[] = [
  { value: "small", label: "Small", vessels: 2, usual: "1 to 2" },
  { value: "moderate", label: "Moderate", vessels: 4, usual: "2 to 3" },
  { value: "notable", label: "Notable", vessels: 6, usual: "4 to 5" },
  { value: "significant", label: "Significant", vessels: 8, usual: "5 to 7" },
  { value: "large", label: "Large", vessels: 10, usual: "6 to 8" },
];

const EMPTY: TerritoryDraft = { name: "", size: "small", area: "", holder: NO_HOLDER };

/** The territory as the API takes it: who holds it by its kind (#1543). */
function bodyOf({ name, size, area, holder }: TerritoryDraft) {
  return {
    name,
    size,
    area,
    holder_kind: holder.kind,
    holder_clan: holder.kind === "clan" ? holder.clan : "",
    held_by: holder.kind === "named" ? holder.held_by : "",
    holder_ids: holder.kind === "character" ? (holder.character_id ? [holder.character_id] : []) : holder.kind === "named" ? holder.holder_ids : [],
  };
}

/** Who holds it, in a line: "Held by the Toreador: Agnes, Dora", "The Rack: anyone may feed there". */
function heldText(t: TerritoryOut): string {
  if (t.holder_kind === "rack") return "The Rack: anyone may feed there";
  if (t.holder_kind === "clan") return t.holders.length ? `Held by ${t.holder_words}: ${t.holders.join(", ")}` : `Held by ${t.holder_words}, none at home here yet`;
  if (t.holder_kind === "character") return `Personal domain of ${t.holder_words}`;
  if (!t.holders.length && !t.held_by) return "Unassigned";
  return `Held by ${t.holders.join(", ") || t.held_by}${t.holders.length && t.held_by ? ` (${t.held_by})` : ""}`;
}

/** Whether the fields say enough to save: its name, and who holds it. */
export const territoryReady = (t: TerritoryDraft) => !!t.name.trim() && holderReady(t.holder);

/** A territory's name, size, where it is and who holds it: the form of the list and of the map's tools (#1622). */
export function TerritoryFields({ troupeId, value, onChange }: { troupeId: string; value: TerritoryDraft; onChange: (change: Partial<TerritoryDraft>) => void }) {
  const size = SIZES.find((s) => s.value === value.size);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          <Input className="min-h-11" maxLength={120} value={value.name} onChange={(e) => onChange({ name: e.target.value })} />
        </Field>
        <Field label="Size" hint={size && `${size.vessels} vessels; usually ${size.usual} vampires (p. 304).`}>
          <Select className="min-h-11" value={value.size} onChange={(e) => onChange({ size: e.target.value as Size })}>
            {SIZES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Where it is">
          <Input className="min-h-11" maxLength={300} value={value.area} placeholder="Optional" onChange={(e) => onChange({ area: e.target.value })} />
        </Field>
      </div>
      <HolderFields troupeId={troupeId} value={value.holder} onChange={(holder) => onChange({ holder })} />
    </>
  );
}

/**
 * The troupe's feeding territories (Vol. 2, pp. 304-305): areas only the vampires the
 * domain's Authority names may feed in, rated Small to Large. Running staff keep the
 * list as the Authority proclaims it; a territory revoked or lost leaves the list.
 */
export function FeedingTerritories({ troupeId, canManage }: { troupeId: string; canManage: boolean }) {
  const path = { params: { path: { troupe_id: troupeId } } };
  const list = useQuery({ queryKey: ["feeding-territories", troupeId], queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/feeding-territories", path)) });
  const [editing, setEditing] = useState<{ id: string | null; draft: TerritoryDraft } | null>(null);
  // The territory whose holders through time are shown (#1638).
  const [past, setPast] = useState<string | null>(null);
  const toast = useToast();
  const save = useAction(
    async ({ id, draft }: { id: string | null; draft: TerritoryDraft }) => {
      const body = bodyOf(draft);
      const saved = id
        ? await unwrap(api.PUT("/api/troupes/{troupe_id}/feeding-territories/{territory_id}", { params: { path: { troupe_id: troupeId, territory_id: id } }, body }))
        : await unwrap(api.POST("/api/troupes/{troupe_id}/feeding-territories", { ...path, body }));
      toast({ message: id ? `Saved ${draft.name}.` : `Added ${draft.name}.` });
      return saved;
    },
    [["feeding-territories", troupeId]],
    {
      done: (saved, sent) =>
        // Changed since: it stays open, on the one just saved.
        setEditing((now) => now && kept(now, sent, null) && { ...now, id: saved.id }),
    },
  );
  const remove = useAction(async (t: TerritoryOut) => {
    await unwrap(api.DELETE("/api/troupes/{troupe_id}/feeding-territories/{territory_id}", { params: { path: { troupe_id: troupeId, territory_id: t.id } } }));
    restore.reset();
    toast({ message: `${t.name} is off the list.`, action: { label: "Undo", onClick: () => restore.mutate(t) } });
  }, [["feeding-territories", troupeId]], { done: () => setEditing(null) });
  const restore = useAction(async (t: TerritoryOut) => {
    await unwrap(api.POST("/api/troupes/{troupe_id}/feeding-territories/{territory_id}/restore", { params: { path: { troupe_id: troupeId, territory_id: t.id } } }));
    toast({ message: `${t.name} is back on the list.` });
  });
  // A link to one territory's row (from the map, #1623) brings it into view once it is there.
  const { hash, key } = useLocation();
  const loaded = !!list.data;
  useEffect(() => {
    const row = loaded && hash ? document.getElementById(hash.slice(1)) : null;
    if (!row) return;
    row.scrollIntoView?.({ block: "center" });
    showFound(row);
  }, [loaded, hash, key]);
  const set = (change: Partial<TerritoryDraft>) => editing && setEditing({ ...editing, draft: { ...editing.draft, ...change } });

  return (
    <SettingCard
      title="Feeding territories"
      about="Areas where only the characters the domain's Authority names may feed. Everyone in the troupe can see them, as the domain knows them. Feeding in one stands in for a feeding action, or with the Rack, it has cards of its own; feeding in another's is poaching."
      readOnly={!canManage && "The troupe's storytellers and assistant storytellers keep this list."}
      actions={
        canManage &&
        editing === null && (
          <Button variant="secondary" className="min-h-8 px-3" onClick={() => setEditing({ id: null, draft: EMPTY })}>
            Add a territory
          </Button>
        )
      }
    >
      {list.isPending && <Loading />}
      {list.data?.length === 0 && editing === null && <EmptyState title="No feeding territories yet.">{canManage && "Add one as the Authority proclaims it."}</EmptyState>}
      <ul className="flex flex-col divide-y divide-ash text-sm">
        {(list.data ?? []).map((t) => (
          <li key={t.id} id={territoryRow(t.id)} className="flex flex-wrap items-start justify-between gap-2 py-2">
            <span className="min-w-0 flex-1 basis-60">
              <strong>{t.name}</strong>
              <span className="text-mist">
                {" "}
                · {t.size_name}, {t.vessels} vessels{t.area && ` · ${t.area}`}
              </span>
              <span className="block text-mist">{heldText(t)}</span>
              {editing === null && <TerritoryOnMap territory={t} troupeId={troupeId} />}
            </span>
            {canManage && editing === null && (
              <span className="flex">
                <Button variant="ghost" aria-label={`Past holders of ${t.name}`} aria-expanded={past === t.id} onClick={() => setPast(past === t.id ? null : t.id)}>
                  Past holders
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Edit ${t.name}`}
                  onClick={() => setEditing({ id: t.id, draft: { name: t.name, size: t.size, area: t.area, holder: holderOf(t) } })}
                >
                  Edit
                </Button>
              </span>
            )}
            {canManage && editing === null && past === t.id && (
              <div className="w-full">
                <p className="mb-2 text-xs text-mist">Only staff see this list. Horatio keeps each holder as they change. If players may look back through the map (Setup › The world), they see there who held it.</p>
                <TerritoryHolders territory={t} troupeId={troupeId} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {editing && (
        <form
          className="mt-3 flex flex-col gap-3 border-t border-ash pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(editing);
          }}
        >
          <TerritoryFields troupeId={troupeId} value={editing.draft} onChange={set} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={save.isPending || !territoryReady(editing.draft)}>
              {editing.id ? "Save" : "Add"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            {editing.id && (
              <Button type="button" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate(list.data!.find((t) => t.id === editing.id)!)}>
                Revoke it
              </Button>
            )}
          </div>
          <ErrorText error={save.error ?? remove.error} />
        </form>
      )}
      <ErrorText error={list.error ?? restore.error} />
    </SettingCard>
  );
}
