import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import type { TerritoryOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { useClanName } from "../../components/ClanNames";
import { Field, Input, Loading, Select } from "../../components/ui";
import { useLoaded } from "../../loaded";

/*
 * Who a feeding territory is assigned to (#1543), as the domain's Authority proclaims
 * it (Vol. 2, p. 305): a clan, shown on the map in the clan's colour; a character, as a
 * personal domain; the Rack, the domain's best feeding ground (pp. 298–303), open to
 * all; someone named in words, such as a pack; or no one yet. The map's tools and the
 * Feeding territories list both choose it here.
 */

export type HolderKind = NonNullable<TerritoryOut["holder_kind"]>;

/** A holder as the fields hold it. */
export type HolderDraft = { kind: HolderKind; clan: string; character_id: string | null; held_by: string; holder_ids: string[] };

export const NO_HOLDER: HolderDraft = { kind: "unassigned", clan: "", character_id: null, held_by: "", holder_ids: [] };

/** A territory's holder, from the territories' list. */
export function holderOf(t: Pick<TerritoryOut, "holder_kind" | "holder_clan" | "holder_ids" | "held_by">): HolderDraft {
  const kind = t.holder_kind ?? "unassigned";
  return {
    kind,
    clan: t.holder_clan ?? "",
    character_id: kind === "character" ? (t.holder_ids[0] ?? null) : null,
    held_by: kind === "named" ? t.held_by : "",
    holder_ids: kind === "named" ? t.holder_ids : [],
  };
}

/** The same holder, whatever the fields its kind doesn't use hold. */
export function sameHolder(a: HolderDraft, b: HolderDraft): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "clan") return a.clan === b.clan;
  if (a.kind === "character") return a.character_id === b.character_id;
  if (a.kind === "named") return a.held_by === b.held_by && [...a.holder_ids].sort().join() === [...b.holder_ids].sort().join();
  return true;
}

/** Whether the holder says who it is: a clan's names its clan, a personal domain its character. */
export function holderReady(h: HolderDraft): boolean {
  if (h.kind === "clan") return !!h.clan;
  if (h.kind === "character") return !!h.character_id;
  return true;
}

/** The colours of the clans' territories on the troupe's maps (Setup › The world). */
export function useClanColours(troupeId: string) {
  return useQuery({
    queryKey: ["clan-colours", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/clan-colours", { params: { path: { troupe_id: troupeId } } })),
  });
}

/** The colours of the sects' domains on the troupe's maps (Setup › The world, #1628). */
export function useSectColours(troupeId: string) {
  return useQuery({
    queryKey: ["sect-colours", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/sect-colours", { params: { path: { troupe_id: troupeId } } })),
  });
}

/** The troupe's characters at home there, PCs and NPCs: who may hold a personal domain. */
export function useHome(troupeId: string) {
  return useQuery({
    queryKey: ["roster", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/characters", { params: { path: { troupe_id: troupeId } } })),
  });
}

const KINDS: { value: HolderKind; label: string }[] = [
  { value: "unassigned", label: "No one yet" },
  { value: "clan", label: "A clan" },
  { value: "character", label: "A character, as a personal domain" },
  { value: "rack", label: "The Rack, open to all" },
  { value: "named", label: "Someone named in words, such as a pack" },
];

const small = "min-h-11";

/**
 * "Assigned to", then what that needs: the clan, with its colour; the character; or the
 * words and the characters who may feed there. `named` offers someone named in words,
 * which the map's tools leave to the list unless a territory is held so already.
 */
export function HolderFields({
  troupeId,
  value,
  onChange,
  named = true,
  mapId,
}: {
  troupeId: string;
  value: HolderDraft;
  onChange: (h: HolderDraft) => void;
  named?: boolean;
  /** A domain's editor's (#1542): the characters come by name alone, from the map's own list. */
  mapId?: string;
}) {
  const set = (change: Partial<HolderDraft>) => onChange({ ...value, ...change });
  const kinds = KINDS.filter((k) => named || k.value !== "named" || value.kind === "named");
  return (
    <div className="flex flex-col gap-3">
      <Field label="Assigned to" hint={value.kind === "rack" ? "Anyone may feed there; a domain has one Rack." : undefined}>
        <Select className={small} value={value.kind} onChange={(e) => set({ kind: e.target.value as HolderKind })}>
          {kinds.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </Select>
      </Field>
      {value.kind === "clan" && <ClanChoice troupeId={troupeId} value={value.clan} onChange={(clan) => set({ clan })} />}
      {value.kind === "character" && <CharacterChoice troupeId={troupeId} mapId={mapId} value={value.character_id} onChange={(character_id) => set({ character_id })} />}
      {value.kind === "named" && <NamedFields troupeId={troupeId} value={value} set={set} />}
    </div>
  );
}

export function ClanChoice({ troupeId, value, onChange }: { troupeId: string; value: string; onChange: (clan: string) => void }) {
  const colours = useClanColours(troupeId);
  const named = useClanName();
  const colour = colours.data?.clans.find((c) => c.clan === value)?.colour;
  const loaded = useLoaded(colours);
  // The choice shows while its clans load.
  if (loaded.instead && !colours.isPending) return loaded.instead;
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <Field label="Clan" hint="Its territories show in the clan's colour, which staff can change in Setup › The world.">
          <Select required className={small} value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">{colours.isPending ? "Loading…" : "Choose a clan"}</option>
            {(colours.data?.clans ?? []).map((c) => (
              <option key={c.clan} value={c.clan}>
                {named(c.clan)}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {colour && <span aria-hidden className="mb-7 h-8 w-8 shrink-0 rounded border border-ash" style={{ background: colour }} />}
    </div>
  );
}

function CharacterChoice({ troupeId, mapId, value, onChange }: { troupeId: string; mapId?: string; value: string | null; onChange: (id: string | null) => void }) {
  const roster = useQuery({
    queryKey: ["roster", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/characters", { params: { path: { troupe_id: troupeId } } })),
    enabled: !mapId,
  });
  // An editor's: the troupe's characters by name alone (horatio.api.maps.character_names).
  const names = useQuery({
    queryKey: ["map-characters", mapId],
    queryFn: () => unwrap(api.GET("/api/maps/{map_id}/characters", { params: { path: { map_id: mapId! } } })),
    enabled: !!mapId,
  });
  const source = mapId ? names : roster;
  const home = mapId
    ? (names.data ?? []).map((c) => ({ id: c.id, name: c.name, kind: c.kind }))
    : (roster.data ?? []).filter((c) => c.home).map((c) => ({ id: c.character_id, name: c.character_name, kind: c.kind }));
  home.sort((a, b) => a.name.localeCompare(b.name));
  const loaded = useLoaded<unknown>(source);
  if (loaded.instead && !source.isPending) return loaded.instead;
  // One staff chose who isn't on the editor's list keeps their place.
  const kept = value && source.data && !home.some((c) => c.id === value);
  return (
    <Field label="Character" hint="One of the troupe's PCs or NPCs, at home here.">
      <Select required className={small} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{source.isPending ? "Loading…" : "Choose a character"}</option>
        {kept && <option value={value}>The character it's assigned to now</option>}
        {home.map((c) => (
          <option key={c.id} value={c.id}>
            {c.kind === "npc" ? `${c.name} (NPC)` : c.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function NamedFields({ troupeId, value, set }: { troupeId: string; value: HolderDraft; set: (change: Partial<HolderDraft>) => void }) {
  const roster = useHome(troupeId);
  const home = (roster.data ?? []).filter((c) => c.home);
  return (
    <>
      <Field label="Proclaimed for" hint="In the proclamation's words: a pack, an officer, the Authority's own reserve.">
        <Input value={value.held_by} placeholder="Optional" maxLength={200} onChange={(e) => set({ held_by: e.target.value })} />
      </Field>
      <fieldset className="flex flex-col gap-1 text-sm">
        <legend className="mb-1 text-mist">Characters who may feed there</legend>
        {roster.isPending && <Loading compact />}
        <div className="grid gap-x-3 sm:grid-cols-2">
          {home.map((c) => (
            <Checkbox
              key={c.character_id}
              label={c.character_name}
              checked={value.holder_ids.includes(c.character_id)}
              onChange={(on) => set({ holder_ids: on ? [...value.holder_ids, c.character_id] : value.holder_ids.filter((i) => i !== c.character_id) })}
            />
          ))}
        </div>
      </fieldset>
    </>
  );
}
