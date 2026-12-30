import { useQuery, type QueryKey } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { CharacterChoice, LocationCatalogueOut } from "../../api/types";
import { DateInput } from "../../components/DateInput";
import { useToast } from "../../components/Toast";
import { Button, ErrorText, Field, Select } from "../../components/ui";
import { useDates } from "../../dates";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { ClanChoice, useHome } from "../maps/TerritoryHolder";
import { PersonField } from "./LocationForm";
import { bodyOf, draftOf, NEW_HOLDER, periodText, ready, type HolderDraft, type HolderPeriodIn, type HolderPeriodOut, type Its } from "./periods";

/*
 * Who has held a location or a feeding territory through time (#1638), for its staff
 * alone: Horatio keeps each holder as they change, and staff add older ones, correct
 * them and take a wrong one out. Each change says so with Undo.
 */

/** A place's holders, by the API: each change answers with all of them. */
type Holders = {
  key: QueryKey;
  list: () => Promise<HolderPeriodOut[]>;
  add: (body: HolderPeriodIn) => Promise<HolderPeriodOut[]>;
  change: (id: string, body: HolderPeriodIn) => Promise<HolderPeriodOut[]>;
  remove: (id: string) => Promise<HolderPeriodOut[]>;
};

function ofLocation(location_id: string): Holders {
  const path = { location_id };
  return {
    key: ["location-holders", location_id],
    list: () => unwrap(api.GET("/api/locations/{location_id}/holders", { params: { path } })),
    add: (body) => unwrap(api.POST("/api/locations/{location_id}/holders", { params: { path }, body })),
    change: (period_id, body) => unwrap(api.PUT("/api/locations/{location_id}/holders/{period_id}", { params: { path: { ...path, period_id } }, body })),
    remove: (period_id) => unwrap(api.DELETE("/api/locations/{location_id}/holders/{period_id}", { params: { path: { ...path, period_id } } })),
  };
}

function ofTerritory(troupe_id: string, territory_id: string): Holders {
  const path = { troupe_id, territory_id };
  return {
    key: ["territory-holders", territory_id],
    list: () => unwrap(api.GET("/api/troupes/{troupe_id}/feeding-territories/{territory_id}/holders", { params: { path } })),
    add: (body) => unwrap(api.POST("/api/troupes/{troupe_id}/feeding-territories/{territory_id}/holders", { params: { path }, body })),
    change: (period_id, body) =>
      unwrap(api.PUT("/api/troupes/{troupe_id}/feeding-territories/{territory_id}/holders/{period_id}", { params: { path: { ...path, period_id } }, body })),
    remove: (period_id) => unwrap(api.DELETE("/api/troupes/{troupe_id}/feeding-territories/{territory_id}/holders/{period_id}", { params: { path: { ...path, period_id } } })),
  };
}

/** Who has controlled a location, one after another. */
export function LocationHolders({ location, characters }: { location: { id: string; name: string } & Its; characters: LocationCatalogueOut["characters"] }) {
  return <PastHolders name={location.name} its={location} holders={ofLocation(location.id)} characters={characters.map((c) => ({ id: c.id, name: c.name, kind: c.kind, in_troupe: true }))} />;
}

/** Who has held a feeding territory: a clan and the Rack too. */
export function TerritoryHolders({ territory, troupeId }: { territory: { id: string; name: string }; troupeId: string }) {
  const home = useHome(troupeId);
  const characters = (home.data ?? []).map((c) => ({ id: c.character_id, name: c.character_name, kind: c.kind, in_troupe: true }));
  return <PastHolders name={territory.name} holders={ofTerritory(troupeId, territory.id)} characters={characters} clansOf={troupeId} />;
}

function PastHolders({ name, its, holders, characters, clansOf }: { name: string; its?: Its; holders: Holders; characters: CharacterChoice[]; clansOf?: string }) {
  const { day } = useDates();
  const toast = useToast();
  const list = useQuery({ queryKey: holders.key, queryFn: holders.list });
  const [draft, setDraft] = useState<HolderDraft | null>(null);
  const undo = useAction(async (back: () => Promise<unknown>) => {
    await back();
    toast({ message: "Undone." });
  });
  const said = (message: string, back: () => Promise<unknown>) => toast({ message, action: { label: "Undo", onClick: () => undo.mutate(back) } });
  const save = useAction(
    async (d: HolderDraft) => {
      const before = list.data!;
      const was = before.find((p) => p.id === d.id);
      const after = was ? await holders.change(was.id, bodyOf(d)) : await holders.add(bodyOf(d));
      const added = after.find((p) => !before.some((b) => b.id === p.id));
      if (was) said(`Changed when ${was.words} held ${name}.`, () => holders.change(was.id, bodyOf(draftOf(was))));
      else if (added) said(`Added ${added.words} to who has held ${name}.`, () => holders.remove(added.id));
      return was?.id ?? added?.id;
    },
    [holders.key],
    {
      done: (id, d) =>
        // Changed since: it stays open, on the one just saved.
        setDraft((now) => now && kept(now, d, null) && { ...now, id: id ?? now.id }),
    },
  );
  const remove = useAction(async (p: HolderPeriodOut) => {
    await holders.remove(p.id);
    said(`Took ${p.words} out of who has held ${name}.`, () => holders.add(bodyOf(draftOf(p))));
  });
  const loaded = useLoaded(list, { compact: true });
  if (loaded.instead) return loaded.instead;
  return (
    <div className="flex flex-col gap-3 text-sm">
      {loaded.data.length === 0 ? (
        <p className="text-mist">No one is recorded yet.</p>
      ) : (
        <ul aria-label={`Who has held ${name}`} className="flex flex-col divide-y divide-ash/60">
          {loaded.data.map((p) => (
            <li key={p.id} aria-label={p.words} className="flex flex-wrap items-center gap-x-2 py-1">
              <span className="min-w-0 flex-1 basis-48">
                <strong className="wrap-anywhere">{p.words}</strong>
                <span className="block text-mist">{periodText(p, day, its)}</span>
              </span>
              {!draft && (
                <span className="flex">
                  <Button variant="ghost" className="min-h-11" aria-label={p.current ? `Say when ${p.words} began to hold it` : `Correct ${p.words}`} onClick={() => setDraft(draftOf(p))}>
                    {p.current ? "When it began" : "Correct"}
                  </Button>
                  {!p.current && (
                    <Button variant="ghost" className="min-h-11" aria-label={`Take out ${p.words}`} disabled={remove.isPending} onClick={() => remove.mutate(p)}>
                      Take out
                    </Button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {draft ? (
        <HolderForm key={draft.id} draft={draft} set={(c) => setDraft({ ...draft, ...c })} characters={characters} clansOf={clansOf} saving={save.isPending} onSave={() => save.mutate(draft)} onCancel={() => setDraft(null)} />
      ) : (
        <Button variant="secondary" className="min-h-11 self-start" onClick={() => setDraft(NEW_HOLDER)}>
          Add an older holder
        </Button>
      )}
      <ErrorText error={save.error ?? remove.error ?? undo.error} />
    </div>
  );
}

function HolderForm({
  draft: d,
  set,
  characters,
  clansOf,
  saving,
  onSave,
  onCancel,
}: {
  draft: HolderDraft;
  set: (change: Partial<HolderDraft>) => void;
  characters: CharacterChoice[];
  clansOf?: string;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  // One who has left the troupe since can still be shown, and kept.
  const known = [...characters, ...d.gone.filter((g) => !characters.some((c) => c.id === g.id))];
  return (
    <form
      aria-label={d.id ? "Correct a holder" : "Add an older holder"}
      className="flex flex-col gap-3 rounded-md border border-ash p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      {!d.current && clansOf && (
        <Field label="Held by">
          <Select className="min-h-11" value={d.kind} onChange={(e) => set({ kind: e.target.value as HolderDraft["kind"] })}>
            <option value="clan">A clan</option>
            <option value="people">A character, or someone named</option>
            <option value="rack">The Rack, open to all</option>
          </Select>
        </Field>
      )}
      {!d.current && d.kind === "clan" && clansOf && <ClanChoice troupeId={clansOf} value={d.clan} onChange={(clan) => set({ clan })} />}
      {!d.current && d.kind === "people" && (
        <>
          <PersonField label="Who held it" characters={known} value={d.holder} onChange={(holder) => set({ holder })} />
          {clansOf && d.joint.who && <p className="text-mist">Together with {[d.joint, ...d.others].map((w) => w.name || known.find((c) => `c:${c.id}` === w.who)?.name).join(", ")}.</p>}
          {!clansOf && <PersonField label="Held jointly with (optional)" characters={known} value={d.joint} onChange={(joint) => set({ joint })} />}
        </>
      )}
      <PeriodDates value={d} current={d.current} set={set} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={saving || !ready(d)}>
          {d.id ? "Save" : "Add"}
        </Button>
        <Button type="button" variant="ghost" className="min-h-11" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** When something was so: from a day, or one not known, until the day the next began. */
export function PeriodDates({ value, current, set }: { value: { starts_on: string; ends_on: string }; current: boolean; set: (change: { starts_on?: string; ends_on?: string }) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="From" hint="Leave it empty if the day isn't known.">
        <DateInput className="min-h-11" value={value.starts_on} onChange={(e) => set({ starts_on: e.target.value })} />
      </Field>
      {!current && (
        <Field label="Until" hint="The day it ended, when another could begin.">
          <DateInput required className="min-h-11" value={value.ends_on} onChange={(e) => set({ ends_on: e.target.value })} />
        </Field>
      )}
    </div>
  );
}
