import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import type { MapAreaOut, MapOut } from "../../api/types";
import { CharacterPicker, type CharacterChoice } from "../../components/CharacterPicker";
import { Button, Field, Input, Select } from "../../components/ui";
import { useDates } from "../../dates";
import { overlapNote } from "./borders";
import { addPoint, LEVEL_WORDS, levelOf, mayEditArea, type EditorLevel } from "./domainEdit";
import { drawing, type MapChanges } from "./mapChanges";
import { added, areaName, domainHolding, dropPoint, FEWEST_POINTS, type Point } from "./mapEdit";
import { domainName, placeWhat } from "./mapLayers";
import { ToolIcon } from "./mapParts";
import { OverlapWarning } from "./OverlapWarning";
import { kept } from "../../draft";
import { HolderFields, holderOf, holderReady, NO_HOLDER, sameHolder, type HolderDraft } from "./TerritoryHolder";

/*
 * Domain editors (#1542). Staff choose, on a domain's panel in the map's Edit tools,
 * which characters may edit it and how far: its feeding grounds, or its borders too.
 * The player of such a character gets "Edit my domain" on the Map tab, and tools that
 * offer only what their level allows, inside their own domain: drawing feeding
 * territories and assigning them to a clan, a character or the Rack (#1543), and at the
 * borders level, moving the border. Each change saves at once with Undo in its toast,
 * as staff's do (useMapChanges). Removing a territory revokes it: staff still see its
 * shape, and rub it out if they wish.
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
    if (after) setPicked((now) => kept(now, picked, null));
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
                <ToolIcon name="close" />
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
            <ToolIcon name="plus" />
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
      message: (m) => `Took a point out of ${areaName(area)}.${overlapNote(m, area.id)}`,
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
  const fewest = before.length <= FEWEST_POINTS;
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" className={small} disabled={changes.saving} onClick={add}>
        <ToolIcon name="plus" />
        Add a point after it
      </Button>
      <Button variant="secondary" className={small} disabled={fewest || changes.saving} title={fewest ? `An area keeps at least ${FEWEST_POINTS} points.` : undefined} onClick={drop}>
        <ToolIcon name="minus" />
        Take out this point
      </Button>
      {fewest && <span className="self-center text-xs text-mist">An area keeps at least {FEWEST_POINTS} points.</span>}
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
  troupeId,
  vertex,
  changes,
  save,
  onVertex,
  onClose,
}: {
  map: MapOut;
  area: MapAreaOut;
  troupeId: string;
  vertex: number | null;
  changes: MapChanges;
  save: (points: [number, number][]) => Promise<MapOut>;
  onVertex: (v: number | null) => void;
  onClose: () => void;
}) {
  if (area.kind === "territory" && mayEditArea(map, area)) return <DomainTerritoryPanel map={map} area={area} troupeId={troupeId} vertex={vertex} changes={changes} save={save} onVertex={onVertex} onClose={onClose} />;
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
        <Button variant="ghost" className="-mt-1 -mr-1 min-h-11 min-w-11 px-0 text-xl" aria-label="Close" title="Close" onClick={onClose}>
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

/** A holder as the API takes it. */
function holderBody(h: HolderDraft) {
  return { kind: h.kind, clan: h.kind === "clan" ? h.clan : "", character_id: h.kind === "character" ? h.character_id : null, held_by: h.kind === "named" ? h.held_by : "", holder_ids: h.kind === "named" ? h.holder_ids : [] };
}

/** Who holds a territory's shape, as the fields hold it. */
function holderOfArea(area: MapAreaOut): HolderDraft {
  const h = area.holder;
  if (!h) return NO_HOLDER;
  return holderOf({ holder_kind: h.kind, holder_clan: h.clan, holder_ids: h.kind === "character" && h.character_id ? [h.character_id] : (h.holder_ids ?? []), held_by: h.held_by ?? "" });
}

/** The domains on the map the viewer edits, by name. */
function ownDomains(map: MapOut): MapAreaOut[] {
  return map.areas.filter((a) => a.kind === "claim" && levelOf(map, a.id) !== null);
}

/**
 * An editor's new feeding territory, just drawn: its name, the domain it is in (theirs,
 * the one whose border holds it first), and whom it is assigned to. Its size is staff's,
 * on the list of feeding territories. A shape reaching outside the border is refused.
 */
export function NewDomainTerritory({
  map,
  troupeId,
  points,
  changes,
  onCancel,
  onDone,
}: {
  map: MapOut;
  troupeId: string;
  points: Point[];
  changes: MapChanges;
  onCancel: () => void;
  onDone: (id: string) => void;
}) {
  const mine = ownDomains(map);
  const [name, setName] = useState("");
  const [domainId, setDomainId] = useState(() => domainHolding(mine, points)?.id ?? mine[0]?.id ?? "");
  const [holder, setHolder] = useState<HolderDraft>(NO_HOLDER);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const before = map.areas;
    const called = name.trim();
    const after = await changes.run({
      save: () => drawing.addArea(map.id, { kind: "territory", points, domain_id: domainId, new_territory: { name: called, size: "small" }, holder: holderBody(holder) }),
      message: (m) => `Drew ${called}.${overlapNote(m, added(before, m.areas)?.id)}`,
      // Revoked: off the list of feeding territories, its shape left for staff.
      undo: (m) => drawing.changeArea(map.id, added(before, m.areas)!.id, { revoked: true }),
    });
    const made = after && added(before, after.areas);
    if (made) onDone(made.id);
  };
  return (
    <form aria-label="The new territory" className="flex flex-col gap-3" onSubmit={submit}>
      <h3 className="font-display text-base text-gold">The new feeding territory</h3>
      <OverlapWarning map={map} points={points} />
      <Field label="Territory name">
        <Input required maxLength={120} placeholder="The Rose Quarter" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {mine.length > 1 && (
        <Field label="Domain" hint="Its shape must stay inside the domain's border.">
          <Select className={small} value={domainId} onChange={(e) => setDomainId(e.target.value)}>
            {mine.map((d) => (
              <option key={d.id} value={d.id}>
                {domainName(d)}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <HolderFields troupeId={troupeId} mapId={map.id} value={holder} onChange={setHolder} named={false} />
      <p className="text-xs text-mist">Staff set its size on the list of feeding territories.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className={small} disabled={changes.saving || !name.trim() || !domainId || !holderReady(holder)}>
          <ToolIcon name="save" />
          Save the territory
        </Button>
        <Button type="button" variant="ghost" className={small} onClick={onCancel}>
          <ToolIcon name="close" />
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** An editor's feeding territory in their domain: drag its points, assign it, or revoke it. */
function DomainTerritoryPanel({
  map,
  area,
  troupeId,
  vertex,
  changes,
  save,
  onVertex,
  onClose,
}: {
  map: MapOut;
  area: MapAreaOut;
  troupeId: string;
  vertex: number | null;
  changes: MapChanges;
  save: (points: [number, number][]) => Promise<MapOut>;
  onVertex: (v: number | null) => void;
  onClose: () => void;
}) {
  const saved = holderOfArea(area);
  const [edited, setEdited] = useState<HolderDraft | null>(null);
  const holder = edited ?? saved;
  const unsaved = !sameHolder(holder, saved);
  const name = area.name || "Unnamed";
  const assign = (e: FormEvent) => {
    e.preventDefault();
    void changes
      .run({
        save: () => drawing.changeArea(map.id, area.id, { holder: holderBody(holder) }),
        message: `Assigned ${name}.`,
        undo: () => drawing.changeArea(map.id, area.id, { holder: holderBody(saved) }),
      })
      .then((after) => after && setEdited((now) => kept(now, edited, null)));
  };
  const revoke = () => {
    onClose();
    void changes.run({
      save: () => drawing.changeArea(map.id, area.id, { revoked: true }),
      message: `Revoked ${name}: it's off the list of feeding territories.`,
      undo: () => drawing.changeArea(map.id, area.id, { revoked: false }),
    });
  };
  return (
    <section aria-label={name} className="flex flex-col gap-3">
      <header className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="font-display text-base text-gold wrap-anywhere">{name}</h3>
          <p className="text-mist">{placeWhat({ what: "area", area })}</p>
        </div>
        <Button variant="ghost" className="-mt-1 -mr-1 min-h-11 min-w-11 px-0 text-xl" aria-label="Close" title="Close" onClick={onClose}>
          ×
        </Button>
      </header>
      <OverlapWarning map={map} points={area.points} id={area.id} />
      <div className="flex flex-col gap-2">
        <p className="text-mist">
          Drag a point on the map to move it, inside your domain&apos;s border. {vertex === null ? "Tap one to choose it." : `Point ${vertex + 1} of ${area.points.length} is chosen.`}
        </p>
        <PointActions area={area} vertex={vertex} changes={changes} save={save} onVertex={onVertex} />
      </div>
      <form aria-label={`Who holds ${name}`} className="flex flex-col gap-3 border-t border-ash pt-3" onSubmit={assign}>
        <HolderFields troupeId={troupeId} mapId={map.id} value={holder} onChange={setEdited} named={false} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="secondary" className={small} disabled={!unsaved || !holderReady(holder) || changes.saving}>
            <ToolIcon name="save" />
            Save
          </Button>
          {unsaved && <span className="text-xs text-mist">Not saved yet</span>}
        </div>
      </form>
      <div className="border-t border-ash pt-3">
        <Button variant="danger" className={small} disabled={changes.saving} onClick={revoke}>
          <ToolIcon name="ban" />
          Revoke the territory
        </Button>
        <p className="mt-1 text-xs text-mist">It leaves the list of feeding territories. Staff still see its shape.</p>
      </div>
    </section>
  );
}
