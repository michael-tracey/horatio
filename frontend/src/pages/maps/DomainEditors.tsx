import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import type { MapAreaOut, MapOut } from "../../api/types";
import { CharacterPicker, type CharacterChoice } from "../../components/CharacterPicker";
import { Button, Field, Select } from "../../components/ui";
import { useDates } from "../../dates";
import { addPoint, LEVEL_WORDS, levelOf, type EditorLevel } from "./domainEdit";
import type { MapChanges } from "./mapChanges";
import { areaName, dropPoint, FEWEST_POINTS } from "./mapEdit";
import { placeWhat } from "./mapLayers";

/*
 * Domain editors (#1542). Staff choose, on a domain's panel in the map's Edit tools,
 * which characters may edit it and how far: its feeding grounds, or its borders too.
 * The player of such a character gets "Edit my domain" on the Map tab, and tools that
 * offer only what their level allows, inside their own domain. Each change saves at
 * once with Undo in its toast, as staff's do (useMapChanges).
 */

type DomainEditorOut = components["schemas"]["DomainEditorOut"];

const small = "min-h-11";

/** Choosing a domain's editors (horatio.api.maps): each answers with the whole map as staff see it. */
export const editorsApi = {
  grant: (mapId: string, areaId: string, characterId: string, level: EditorLevel) =>
    unwrap(
      api.PUT("/api/maps/{map_id}/areas/{area_id}/editors/{character_id}", {
        params: { path: { map_id: mapId, area_id: areaId, character_id: characterId } },
        body: { level },
      }),
    ),
  remove: (mapId: string, areaId: string, characterId: string) =>
    unwrap(
      api.DELETE("/api/maps/{map_id}/areas/{area_id}/editors/{character_id}", {
        params: { path: { map_id: mapId, area_id: areaId, character_id: characterId } },
      }),
    ),
};

/** A domain: a claim held by someone, not land declared unclaimed. */
export function isDomain(area: Pick<MapAreaOut, "kind" | "claimant">): boolean {
  return area.kind === "claim" && !!area.claimant && area.claimant.kind !== "unclaimed";
}

function LevelSelect({ value, onChange, label, disabled }: { value: EditorLevel; onChange: (l: EditorLevel) => void; label: string; disabled?: boolean }) {
  return (
    <Select aria-label={label} className={small} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as EditorLevel)}>
      <option value="feeding">{LEVEL_WORDS.feeding}</option>
      <option value="borders">{LEVEL_WORDS.borders}</option>
    </Select>
  );
}

/** Staff's: the characters who may edit the domain, with their levels; add, change and remove them. */
export function DomainEditorsSection({ map, area, troupeId, changes }: { map: MapOut; area: MapAreaOut; troupeId: string; changes: MapChanges }) {
  const { date } = useDates();
  const [picked, setPicked] = useState<CharacterChoice | null>(null);
  const [level, setLevel] = useState<EditorLevel>("feeding");
  const roster = useQuery({
    queryKey: ["roster", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/characters", { params: { path: { troupe_id: troupeId } } })),
  });
  const editors = area.editors;
  const taken = new Set(editors.filter((e) => !e.ended_at).map((e) => e.character_id));
  const choices: CharacterChoice[] = (roster.data ?? [])
    .filter((r) => !r.retired && !taken.has(r.character_id))
    .map((r) => ({ id: r.character_id, name: r.character_name, kind: r.kind, title: r.active_title ?? r.titles[0] ?? "" }));
  const domain = areaName(area);

  const set = (e: Pick<DomainEditorOut, "character_id" | "name">, to: EditorLevel, was: DomainEditorOut | null) =>
    changes.run({
      save: () => editorsApi.grant(map.id, area.id, e.character_id, to),
      message: `${e.name} can edit ${domain}'s ${LEVEL_WORDS[to].toLowerCase()} now.`,
      undo: () => (was && !was.ended_at ? editorsApi.grant(map.id, area.id, e.character_id, was.level) : editorsApi.remove(map.id, area.id, e.character_id)),
    });
  const add = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!picked) return;
    const was = editors.find((e) => e.character_id === picked.id) ?? null;
    const after = await set({ character_id: picked.id, name: picked.name }, level, was);
    if (after) setPicked(null);
  };
  const remove = (e: DomainEditorOut) =>
    void changes.run({
      save: () => editorsApi.remove(map.id, area.id, e.character_id),
      message: `${e.name} no longer edits ${domain}.`,
      undo: e.ended_at ? undefined : () => editorsApi.grant(map.id, area.id, e.character_id, e.level),
    });

  return (
    <section aria-label="Domain editors" className="flex flex-col gap-2 border-t border-ash pt-3">
      <h4 className="font-display text-base text-gold">Domain editors</h4>
      <p className="text-mist">Characters who may edit this domain on the map. Their players get the tools; an NPC's, those it's assigned to.</p>
      {editors.length === 0 ? (
        <p className="text-mist">No one yet: staff keep the domain.</p>
      ) : (
        <ul aria-label="Editors" className="flex flex-col gap-2">
          {editors.map((e) => (
            <li key={e.character_id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 text-parchment wrap-anywhere">
                {e.kind === "npc" ? `${e.name} (NPC)` : e.name}
                {e.ended_at && (
                  <span className="block text-xs text-mist">
                    Ended {date(e.ended_at)}: {e.ended_why || "left play"}.
                  </span>
                )}
              </span>
              {!e.ended_at && <LevelSelect label={`What ${e.name} edits`} value={e.level} disabled={changes.saving} onChange={(to) => void set(e, to, e)} />}
              <Button variant="ghost" className={small} aria-label={`Remove ${e.name}`} disabled={changes.saving} onClick={() => remove(e)}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form aria-label="Add a domain editor" className="flex flex-col gap-2" onSubmit={add}>
        <CharacterPicker
          label="Add a character"
          listLabel="Characters"
          choices={choices}
          picked={picked?.id ?? null}
          loading={roster.isPending}
          onPick={(c) => setPicked(c)}
        />
        <Field label="May edit">
          <LevelSelect label="May edit" value={level} onChange={setLevel} />
        </Field>
        <div>
          <Button type="submit" variant="secondary" className={small} disabled={!picked || changes.saving}>
            Add the editor
          </Button>
        </div>
      </form>
    </section>
  );
}

/** A chosen point of a shape: take it out, or add one after it. Staff's tools and an editor's border alike. */
export function PointActions({
  area,
  vertex,
  changes,
  save,
  onVertex,
}: {
  area: MapAreaOut;
  vertex: number | null;
  changes: MapChanges;
  /** Saves the shape's points: as staff, or as the domain's editor. */
  save: (points: [number, number][]) => Promise<MapOut>;
  onVertex: (v: number | null) => void;
}) {
  if (vertex === null) return null;
  const before = area.points;
  const drop = () => {
    const points = dropPoint(before, vertex);
    if (!points) return;
    onVertex(null);
    void changes.run({
      save: () => save(points),
      message: `Took a point out of ${areaName(area)}.`,
      undo: () => save(before),
    });
  };
  const add = () => {
    const points = addPoint(before, vertex);
    onVertex(vertex + 1);
    void changes.run({
      save: () => save(points),
      message: `Added a point to ${areaName(area)}. Drag it where it goes.`,
      undo: () => save(before),
    });
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" className={small} disabled={changes.saving} onClick={add}>
        Add a point after it
      </Button>
      <Button variant="secondary" className={small} disabled={before.length <= FEWEST_POINTS || changes.saving} onClick={drop}>
        Take out this point
      </Button>
      {before.length <= FEWEST_POINTS && <span className="self-center text-xs text-mist">An area keeps at least {FEWEST_POINTS} points.</span>}
    </div>
  );
}

/**
 * An editor's panel for a chosen area: their domain's border, at the borders level, to
 * drag, add and take out points; anything else, which is staff's, said so.
 */
export function DomainAreaPanel({
  map,
  area,
  vertex,
  changes,
  save,
  onVertex,
  onClose,
}: {
  map: MapOut;
  area: MapAreaOut;
  vertex: number | null;
  changes: MapChanges;
  save: (points: [number, number][]) => Promise<MapOut>;
  onVertex: (v: number | null) => void;
  onClose: () => void;
}) {
  const name = area.name || "Unnamed";
  const border = area.kind === "claim" && levelOf(map, area.id) === "borders";
  const own = area.kind === "claim" && levelOf(map, area.id) !== null;
  return (
    <section aria-label={name} className="flex flex-col gap-3">
      <header className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="font-display text-base text-gold wrap-anywhere">{name}</h3>
          <p className="text-mist">{placeWhat({ what: "area", area })}</p>
        </div>
        <Button variant="ghost" className="-mt-1 -mr-1 min-h-11 min-w-11 px-0 text-xl" aria-label="Close" onClick={onClose}>
          ×
        </Button>
      </header>
      {border ? (
        <>
          <p className="text-mist">
            This is your domain&apos;s border. Drag a point on the map to move it.{" "}
            {vertex === null ? "Tap one to choose it." : `Point ${vertex + 1} of ${area.points.length} is chosen.`} A border that would leave a feeding territory outside is refused.
          </p>
          <PointActions area={area} vertex={vertex} changes={changes} save={save} onVertex={onVertex} />
        </>
      ) : own ? (
        <p className="text-mist">This is your domain. Its border is staff&apos;s to move.</p>
      ) : (
        <p className="text-mist">Only staff change this.</p>
      )}
    </section>
  );
}
