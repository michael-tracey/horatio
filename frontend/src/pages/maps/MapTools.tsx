import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { MapAreaOut, MapOut, MapPinOut, TerritoryOut } from "../../api/types";
import { useCatalogue } from "../../catalogue";
import { CharacterPicker, type CharacterChoice } from "../../components/CharacterPicker";
import { Segmented } from "../../components/Segmented";
import { Toggle } from "../../components/Toggle";
import { Button, ErrorText, Field, Input, Select, Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { DomainAreaPanel, DomainEditorsSection, NewDomainTerritory, PointActions } from "./DomainEditors";
import { editsDomain, mayEditArea } from "./domainEdit";
import { SIZES, TerritoryFields, territoryReady } from "../troupe/FeedingTerritories";
import { drawing, useMapChanges, type MapChanges } from "./mapChanges";
import { ToolIcon } from "./mapParts";
import { PinDetailsForm, placeAgain } from "./PinDetails";
import { borderIn, bordersApi, NewOldBorder, PastBorders, type BorderPeriodOut } from "./PastBorders";
import { DateFields } from "./PlaceDates";
import { keptPicture } from "./PlacePicture";
import {
  added,
  areaDetails,
  areaIn,
  areaName,
  datesBody,
  datesDraft,
  domainHolding,
  endedNote,
  endsOn,
  FEWEST_POINTS,
  isPast,
  movePoint,
  pastOn,
  pinChoices,
  pinIn,
  sectsUnsaid,
  today,
  type DatesDraft,
  type Editing,
  type MapAreaChange,
  type MapAreaIn,
  type Point,
  type Tool,
  withPast,
} from "./mapEdit";
import { domainName, isDomain, placeDates, placeWhat, recordLink, type Chosen } from "./mapLayers";
import { HolderFields, holderOf, holderReady, NO_HOLDER, sameHolder, type HolderDraft } from "./TerritoryHolder";

/*
 * The staff's tools on the map screen (#1522): an explicit edit mode, so a drag pans
 * and a tap draws only when they ask. In it they draw areas point by point and say what
 * each is (a district, a domain claim or a feeding territory's shape), drag and take out
 * points, place pins for the troupe's locations and Havens or plain labelled ones, unlock
 * one to move it (#1627) and take them off, and end claims. Each change saves at once, with Undo in its toast
 * (useMapChanges). Phone first: every control is 44 px or more, and nothing needs a hover.
 */

/** A point being dragged and not yet let go of: shown where it is, saved once let go. */
type Moving = { what: "point"; id: string; at: number; to: Point };

const small = "min-h-11";
// The toolbar's buttons, a little narrower, so a phone's row holds three with their icons (#1548).
const toolButton = "min-h-11 px-3!";

/**
 * The tools' state for one map: whether staff are editing, what they are doing, the
 * map as it is while a point is dragged (`preview`), what the map's tools draw and are
 * told (`editing`), and the toolbar above the map and the panel below it.
 */
export function useMapTools({
  map,
  troupeId,
  chosen,
  choose,
  past,
  pinActions,
}: {
  map: MapOut;
  troupeId: string;
  chosen: Chosen | null;
  choose: (c: Chosen | null) => void;
  /** What has ended is shown: what's hidden can't be chosen. */
  past: boolean;
  /** A pin's Unlock to move (#1627), on its panel. */
  pinActions?: (pin: MapPinOut) => ReactNode;
}) {
  const [wanted, setOn] = useState(false);
  // Tools for those who keep the map or edit a domain on it; taken away with a grant (#1542).
  const on = wanted && (map.can_edit || map.editing.length > 0);
  const [tool, setTool] = useState<Tool>({ kind: "look" });
  // The territory on the list being drawn, chosen before its shape is (#1623).
  const [territory, setTerritory] = useState<TerritoryOut | null>(null);
  // The claim an older border is being drawn for (#1638).
  const [older, setOlder] = useState<MapAreaOut | null>(null);
  const [vertex, setVertex] = useState<number | null>(null);
  const [moving, setMoving] = useState<Moving | null>(null);
  const changes = useMapChanges(map.id);
  const offered = withPast(map, past);
  const area = on && chosen?.what === "area" ? (offered.areas.find((a) => a.id === chosen.id) ?? null) : null;
  const pin = on && chosen?.what === "pin" ? (offered.pins.find((p) => p.id === chosen.id) ?? null) : null;
  // A domain's editor (#1542): their tools change only what their grant allows.
  const editor = editsDomain(map);
  const editable = area && mayEditArea(map, area) ? area : null;
  useEffect(() => setVertex(null), [chosen?.id]);

  const preview = (m: MapOut): MapOut => {
    if (!moving) return m;
    return { ...m, areas: m.areas.map((a) => (a.id === moving.id ? { ...a, points: movePoint(a.points, moving.at, moving.to) } : a)) };
  };
  const shownArea = editable && preview({ ...map, areas: [editable] }).areas[0]!;

  const begin = (next: Tool) => {
    choose(null);
    changes.clearError();
    setTool(next);
  };
  const look = () => {
    setTool({ kind: "look" });
    setTerritory(null);
    setOlder(null);
  };

  const editing: Editing = {
    tool,
    area: shownArea && { id: shownArea.id, name: shownArea.name, points: shownArea.points, vertex },
    tap: (p) => {
      if (tool.kind === "draw") setTool({ kind: "draw", points: [...tool.points, p] });
      else if (tool.kind === "pin") setTool({ kind: "pin", at: p });
    },
    tapDraft: (i) => {
      if (tool.kind === "draw" && i === 0 && tool.points.length >= FEWEST_POINTS) setTool({ kind: "drawn", points: tool.points });
    },
    dragDraft: (i, p) => {
      if (tool.kind === "draw" || tool.kind === "drawn") setTool({ ...tool, points: movePoint(tool.points, i, p) });
    },
    tapPoint: (i) => setVertex((v) => (v === i ? null : i)),
    dragPoint: (i, p, done) => {
      if (!editable) return;
      if (!done) return setMoving({ what: "point", id: editable.id, at: i, to: p });
      setMoving(null);
      setVertex(i);
      const before = editable.points;
      const points = movePoint(before, i, p);
      void changes.run({
        optimistic: (m) => ({ ...m, areas: m.areas.map((a) => (a.id === editable.id ? { ...a, points } : a)) }),
        save: () => drawing.changeArea(map.id, editable.id, { points }),
        message: `Moved a point of ${areaName(editable)}.`,
        undo: () => drawing.changeArea(map.id, editable.id, { points: before }),
      });
    },
  };

  /** The unlocked pin put somewhere while editing, saved with Undo; not while drawing or placing one. */
  const movePin =
    tool.kind === "look" && !editor
      ? (moved: MapPinOut, x: number, y: number) => {
          const was = { x: moved.x, y: moved.y };
          void changes.run({
            optimistic: (m) => ({ ...m, pins: m.pins.map((q) => (q.id === moved.id ? { ...q, x, y } : q)) }),
            save: () => drawing.changePin(map.id, moved.id, { x, y }),
            message: `Moved ${moved.name}.`,
            undo: () => drawing.changePin(map.id, moved.id, was),
          });
        }
      : undefined;

  const stop = () => {
    setOn(false);
    look();
    setMoving(null);
    changes.clearError();
  };

  const toolbar = on ? (
    <Toolbar
      tool={tool}
      territory={older ? `an older border of ${areaName(older)}` : territory?.name}
      older={!!older}
      editor={editor}
      error={changes.error}
      onDraw={() => begin({ kind: "draw", points: [] })}
      onPin={() => begin({ kind: "pin", at: null })}
      onBack={() => tool.kind === "draw" && setTool({ kind: "draw", points: tool.points.slice(0, -1) })}
      onCancel={look}
      onDone={stop}
    />
  ) : changes.error ? (
    // An Undo refused once they are done: why.
    <ErrorText error={changes.error} />
  ) : null;

  let panel: ReactNode = null;
  if (on) {
    if (tool.kind === "drawn" && editor)
      panel = (
        <NewDomainTerritory
          map={map}
          troupeId={troupeId}
          points={tool.points}
          changes={changes}
          onCancel={look}
          onDone={(id) => {
            look();
            choose({ what: "area", id });
          }}
        />
      );
    else if (tool.kind === "drawn" && older) {
      const drawnFor = () => {
        look();
        choose({ what: "area", id: older.id });
      };
      panel = <NewOldBorder mapId={map.id} area={older} points={tool.points} onCancel={drawnFor} onDone={drawnFor} />;
    } else if (tool.kind === "drawn")
      panel = (
        <NewArea
          map={map}
          troupeId={troupeId}
          points={tool.points}
          territory={territory}
          changes={changes}
          onCancel={look}
          onDone={(id) => {
            look();
            choose({ what: "area", id });
          }}
        />
      );
    else if (tool.kind === "pin" && tool.at) {
      const at = tool.at;
      panel = (
        <NewPin
          map={map}
          at={at}
          changes={changes}
          onDone={(id) => {
            look();
            choose({ what: "pin", id });
          }}
        />
      );
    } else if (editor && tool.kind === "look" && area)
      panel = (
        <DomainAreaPanel
          key={area.id}
          map={map}
          area={area}
          troupeId={troupeId}
          vertex={vertex}
          changes={changes}
          save={(points) => drawing.changeArea(map.id, area.id, { points })}
          onVertex={setVertex}
          onClose={() => choose(null)}
        />
      );
    else if (editor && tool.kind === "look") panel = <p className="text-sm text-mist">Tap your domain on the map to change it. Only staff change the rest.</p>;
    else if (tool.kind === "look" && area)
      panel = <AreaPanel key={area.id} map={map} area={area} troupeId={troupeId} vertex={vertex} changes={changes} onVertex={setVertex} onClose={() => choose(null)} onOlder={() => (begin({ kind: "draw", points: [] }), setOlder(area))} />;
    else if (tool.kind === "look" && pin) panel = <PinPanel key={pin.id} map={map} pin={pin} troupeId={troupeId} changes={changes} actions={pinActions?.(pin)} onClose={() => choose(null)} />;
    else if (tool.kind === "look")
      panel = (
        <>
          <p className="text-sm text-mist">Tap an area or a pin to change it, or draw an area or add a pin with the buttons above.</p>
          <SectsUnsaid map={map} onChoose={(id) => choose({ what: "area", id })} />
        </>
      );
  }

  return {
    on,
    start: () => {
      changes.clearError();
      setOn(true);
      look();
    },
    /** Starts editing, drawing the shape of a territory on the list (#1623). */
    drawTerritory: (t: TerritoryOut) => {
      setOn(true);
      begin({ kind: "draw", points: [] });
      setTerritory(t);
    },
    drawingTerritory: on && !!territory,
    stop,
    /** Taps on places choose them: not while drawing or placing a pin. */
    choosing: !on || tool.kind === "look",
    preview,
    editing,
    movePin,
    toolbar,
    panel: panel && <Panel tool={tool}>{panel}</Panel>,
  };
}

/** The panel under the map, brought into view when a shape is finished or a pin's place chosen. */
function Panel({ tool, children }: { tool: Tool; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const asking = tool.kind === "drawn" || (tool.kind === "pin" && !!tool.at);
  useEffect(() => {
    if (asking) box.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [asking]);
  return (
    <div ref={box} className="scroll-mb-24 rounded-lg border border-ash bg-dusk p-3 text-sm">
      {children}
    </div>
  );
}

/** Which characters' claims have no sect (#1628), each to choose and say it: the sheet's is never taken by itself. */
function SectsUnsaid({ map, onChoose }: { map: MapOut; onChoose: (id: string) => void }) {
  const unsaid = sectsUnsaid(map);
  if (unsaid.length === 0) return null;
  return (
    <div className="mt-3 border-t border-ash pt-3">
      <p className="text-parchment">These characters' claims have no sect yet, so they're grey. Choose one to say its sect.</p>
      <ul aria-label="Claims with no sect" className="mt-1 flex flex-wrap gap-2">
        {unsaid.map((a) => (
          <li key={a.id}>
            <Button variant="secondary" className={small} onClick={() => onChoose(a.id)}>
              {domainName(a)}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The staff's switch for what has ended (#1637), kept as history: off the map until it is on. Named for claims where only claims have. */
export function PastSwitch({ map, on, onChange }: { map: Pick<MapOut, "areas" | "pins">; on: boolean; onChange: (on: boolean) => void }) {
  const { count, claims } = pastOn(map);
  if (count === 0) return null;
  const label = claims ? "Show past claims" : "Show what has ended";
  return (
    <Toggle
      end
      className="min-h-11"
      label={
        <span>
          {label} <span className="text-mist">{count}</span>
        </span>
      }
      aria-label={label}
      checked={on}
      onChange={onChange}
    />
  );
}

function Toolbar({
  tool,
  territory,
  older,
  editor,
  error,
  onDraw,
  onPin,
  onBack,
  onCancel,
  onDone,
}: {
  tool: Tool;
  /** The territory being drawn, by name, when it was chosen beforehand. */
  territory?: string;
  /** What is drawn is a claim's older border (#1638). */
  older: boolean;
  /** A domain's editor (#1542), who neither draws districts or claims nor places pins. */
  editor: boolean;
  error: unknown;
  onDraw: () => void;
  onPin: () => void;
  onBack: () => void;
  onCancel: () => void;
  onDone: () => void;
}) {
  let say: string;
  let buttons: ReactNode;
  if (tool.kind === "draw") {
    const n = tool.points.length;
    say =
      n < FEWEST_POINTS
        ? `Tap the map at each corner of the area: ${n} of at least ${FEWEST_POINTS}.`
        : `${n} points. Tap the first point to finish, or tap on for more.`;
    if (territory) say = `Drawing ${territory}. ${say}`;
    buttons = (
      <>
        <Button variant="secondary" className={toolButton} disabled={n === 0} title={n === 0 ? "No point to take back yet." : undefined} onClick={onBack}>
          <ToolIcon name="undo" />
          Take back a point
        </Button>
        <Button variant="ghost" className={toolButton} onClick={onCancel}>
          <ToolIcon name="close" />
          Cancel
        </Button>
      </>
    );
  } else if (tool.kind === "drawn") {
    say = older ? "Say when it was the border, below." : "Say what the area is, below.";
    buttons = (
      <Button variant="ghost" className={toolButton} onClick={onCancel}>
        <ToolIcon name="close" />
        Cancel
      </Button>
    );
  } else if (tool.kind === "pin") {
    say = tool.at ? "Choose what the pin is, below, or tap the map again to move it." : "Tap the map where the pin goes.";
    buttons = (
      <Button variant="ghost" className={toolButton} onClick={onCancel}>
        <ToolIcon name="close" />
        Cancel
      </Button>
    );
  } else if (editor) {
    say = "";
    buttons = (
      <Button variant="secondary" className={toolButton} onClick={onDraw}>
        <ToolIcon name="shape" />
        Draw a territory
      </Button>
    );
  } else {
    say = "";
    buttons = (
      <>
        <Button variant="secondary" className={toolButton} onClick={onDraw}>
          <ToolIcon name="shape" />
          Draw an area
        </Button>
        <Button variant="secondary" className={toolButton} onClick={onPin}>
          <ToolIcon name="pin" />
          Add a pin
        </Button>
      </>
    );
  }
  return (
    <div role="toolbar" aria-label="Map tools" className="@container flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {buttons}
        {/* Its tick alone where the row is too narrow for its word too, as on most phones. */}
        <Button variant="primary" className={`${toolButton} ml-auto`} title="Done" onClick={onDone}>
          <ToolIcon name="tick" />
          <span className="@max-sm:sr-only">Done</span>
        </Button>
      </div>
      {say && (
        <p role="status" className="text-sm text-parchment">
          {say}
        </p>
      )}
      <ErrorText error={error} />
    </div>
  );
}

// --- areas ------------------------------------------------------------------------------

type AreaKind = MapAreaOut["kind"];
type Claimant = "sect" | "character" | "named" | "unclaimed";

/** An area's details as the fields hold them. */
type AreaDraft = DatesDraft & {
  name: string;
  claimant: Claimant;
  claimant_id: string | null;
  claimant_name: string;
  claimant_title: string;
  /** The sect a character's claim, or one by someone named, is for (#1628). */
  claimant_sect: string;
  public: boolean;
  territory_id: string;
  /** A chosen territory's size and where it is (#1622); its name is `name`. */
  size: TerritorySize;
  area: string;
  /** A territory's (#1543): a new one or one on the list, the new one's name and size, the domain it is in, and who holds it. */
  territory_new: boolean;
  new_name: string;
  new_size: TerritorySize;
  domain_id: string;
  holder: HolderDraft;
  notes: string;
};

type TerritorySize = (typeof SIZES)[number]["value"];

const BLANK: AreaDraft = {
  name: "",
  claimant: "sect",
  claimant_id: null,
  claimant_name: "",
  claimant_title: "",
  claimant_sect: "",
  public: true,
  ...datesDraft({}),
  territory_id: "",
  size: "small",
  area: "",
  territory_new: true,
  new_name: "",
  new_size: "small",
  domain_id: "",
  holder: NO_HOLDER,
  notes: "",
};

function draftOf(area: MapAreaOut): AreaDraft {
  const c = area.claimant;
  return {
    name: area.name,
    claimant: c?.kind ?? "sect",
    claimant_id: c?.character_id ?? null,
    claimant_name: c && c.kind !== "character" && c.kind !== "unclaimed" ? c.name : "",
    claimant_title: c?.title ?? "",
    claimant_sect: c && c.kind !== "sect" ? (c.sect ?? "") : "",
    public: area.public,
    ...datesDraft(area),
    territory_id: area.territory_id ?? "",
    size: area.territory?.size ?? "small",
    area: area.territory?.area ?? "",
    territory_new: false,
    new_name: "",
    new_size: "small",
    domain_id: area.domain_id ?? "",
    holder: area.holder ? holderOf({ holder_kind: area.holder.kind, holder_clan: area.holder.clan, holder_ids: area.holder.kind === "character" && area.holder.character_id ? [area.holder.character_id] : (area.holder.holder_ids ?? []), held_by: area.holder.held_by ?? "" }) : NO_HOLDER,
    notes: area.notes,
  };
}

/** A holder as the API takes it. */
function holderBody(h: HolderDraft) {
  return { kind: h.kind, clan: h.kind === "clan" ? h.clan : "", character_id: h.kind === "character" ? h.character_id : null, held_by: h.kind === "named" ? h.held_by : "", holder_ids: h.kind === "named" ? h.holder_ids : [] };
}

/**
 * The details as the API takes them, for the area's kind: to draw it, or to change it.
 * A territory's holder goes only when it changed (`holderChanged`), as it is its
 * territory's on every map; a new territory takes its name and size.
 */
function detailsOf(kind: AreaKind, d: AreaDraft, holderChanged = true): Omit<MapAreaIn, "kind" | "points"> & MapAreaChange {
  if (kind === "district") return { name: d.name, notes: d.notes, ...datesBody(d) };
  if (kind === "territory")
    return {
      ...(d.territory_new ? { new_territory: { name: d.new_name.trim(), size: d.new_size } } : { territory_id: d.territory_id || null }),
      domain_id: d.domain_id || null,
      ...(holderChanged ? { holder: holderBody(d.holder) } : {}),
      ...datesBody(d),
      notes: d.notes,
    };
  return {
    name: d.name,
    claimant: d.claimant,
    claimant_id: d.claimant === "character" ? d.claimant_id : null,
    claimant_name: d.claimant === "sect" || d.claimant === "named" ? d.claimant_name : "",
    claimant_title: d.claimant === "character" ? d.claimant_title : "",
    claimant_sect: d.claimant === "character" || d.claimant === "named" ? d.claimant_sect : "",
    public: d.public,
    ...datesBody(d),
    notes: d.notes,
  };
}

const KIND_WORDS: Record<AreaKind, string> = { district: "district", claim: "domain claim", territory: "feeding territory" };

/** A shape just drawn: what it is, then saved. */
function NewArea({
  map,
  troupeId,
  points,
  territory: listed,
  changes,
  onCancel,
  onDone,
}: {
  map: MapOut;
  troupeId: string;
  points: Point[];
  /** The territory on the list it was drawn for, chosen to begin with (#1623). */
  territory: TerritoryOut | null;
  changes: MapChanges;
  onCancel: () => void;
  onDone: (id: string) => void;
}) {
  const [kind, setKind] = useState<AreaKind>(listed ? "territory" : "district");
  // A territory is offered first the domain whose border holds it (#1543).
  const [draft, setDraft] = useState<AreaDraft>(() => ({
    ...BLANK,
    domain_id: domainHolding(domainsOf(map), points)?.id ?? "",
    ...(listed && { territory_new: false, territory_id: listed.id, holder: holderOf(listed) }),
  }));
  // Who holds the territory chosen from the list, as it is: sent only if changed.
  const [listedHolder, setListedHolder] = useState<HolderDraft | null>(() => listed && holderOf(listed));
  const territory = kind === "territory";
  const newTerritory = territory && draft.territory_new;
  const holderChanged = newTerritory || !listedHolder || !sameHolder(listedHolder, draft.holder);
  const ready = !territory || ((draft.territory_new ? !!draft.new_name.trim() : !!draft.territory_id) && holderReady(draft.holder));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const before = map.areas;
    const after = await changes.run({
      save: () => drawing.addArea(map.id, { ...detailsOf(kind, draft, holderChanged), kind, points }),
      message: (m) => `Drew ${areaName(added(before, m.areas) ?? { kind, name: draft.name })}.`,
      undo: async (m) => {
        const made = added(before, m.areas)!;
        // A territory made with its shape leaves the list with it.
        if (newTerritory) await drawing.changeArea(map.id, made.id, { revoked: true });
        return drawing.removeArea(map.id, made.id);
      },
    });
    const made = after && added(before, after.areas);
    if (made) onDone(made.id);
  };
  return (
    <form aria-label="The new area" className="flex flex-col gap-3" onSubmit={submit}>
      <h3 className="font-display text-base text-gold">The new area</h3>
      <Segmented
        label="What it is"
        value={kind}
        options={[
          { value: "district", label: "District" },
          { value: "claim", label: "Claim" },
          { value: "territory", label: "Territory" },
        ]}
        onChange={setKind}
        className="[&>button]:min-h-11 [&>button]:px-3"
      />
      <AreaFields
        kind={kind}
        draft={draft}
        set={(c) => setDraft((d) => ({ ...d, ...c }))}
        map={map}
        troupeId={troupeId}
        onListed={(h) => {
          setListedHolder(h);
          setDraft((d) => ({ ...d, holder: h }));
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className={small} disabled={changes.saving || !ready}>
          <ToolIcon name="save" />
          Save the {KIND_WORDS[kind]}
        </Button>
        <Button type="button" variant="ghost" className={small} onClick={onCancel}>
          <ToolIcon name="close" />
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** A chosen area: its details, its points, ending a claim, and rubbing it out. */
function AreaPanel({
  map,
  area,
  troupeId,
  vertex,
  changes,
  onVertex,
  onClose,
  onOlder,
}: {
  map: MapOut;
  area: MapAreaOut;
  troupeId: string;
  vertex: number | null;
  changes: MapChanges;
  onVertex: (v: number | null) => void;
  onClose: () => void;
  /** Draw an older border of the claim (#1638). */
  onOlder: () => void;
}) {
  // What has been typed over the area as it is saved; an Undo or another change shows through the rest.
  const saved = draftOf(area);
  const [edits, setEdits] = useState<Partial<AreaDraft>>({});
  const draft = { ...saved, ...edits };
  const unsaved = (Object.keys(edits) as (keyof AreaDraft)[]).some((k) => (k === "holder" ? !sameHolder(edits.holder!, saved.holder) : edits[k] !== saved[k]));
  const { day } = useDates();
  const name = area.name || "Unnamed";
  const link = recordLink({ what: "area", area }, troupeId, true);
  const dates = placeDates({ what: "area", area }, day);

  // A territory's are its territory's on every map, so each goes, and is put back, only if it changed.
  const territory = area.kind === "territory";
  const holderChanged = territory && !sameHolder(saved.holder, draft.holder);
  const territoryChanged = territory && (["name", "size", "area"] as const).some((k) => draft[k] !== saved[k]);
  const ofTerritory = (d: AreaDraft) => (territoryChanged ? { territory: { name: d.name.trim(), size: d.size, area: d.area.trim() } } : {});
  const save = (e: FormEvent) => {
    e.preventDefault();
    const { holder, ...details } = areaDetails(area);
    const before = { ...details, ...(holderChanged ? { holder } : {}), ...ofTerritory(saved) };
    void changes
      .run({
        save: () => drawing.changeArea(map.id, area.id, { ...detailsOf(area.kind, draft, holderChanged), ...ofTerritory(draft) }),
        message: `Saved ${areaName({ kind: area.kind, name: draft.name.trim() || area.name })}.${draft.ends_on === saved.ends_on ? "" : endedNote(draft.ends_on, today())}`,
        undo: () => drawing.changeArea(map.id, area.id, before),
      })
      .then((after) => after && setEdits({}));
  };
  const end = () => {
    const ends_on = endsOn(area, today());
    void changes.run({
      save: () => drawing.changeArea(map.id, area.id, { ends_on }),
      message: `Ended the claim on ${areaName(area)}. It's kept as the domain's history.`,
      undo: () => drawing.changeArea(map.id, area.id, { ends_on: null }),
    });
  };
  const revoke = (off: boolean) =>
    void changes.run({
      save: () => drawing.changeArea(map.id, area.id, { revoked: off }),
      message: off ? `Revoked ${areaName(area)}: it's off the list of feeding territories and every map.` : `Put ${areaName(area)} back on the list of feeding territories.`,
      undo: () => drawing.changeArea(map.id, area.id, { revoked: !off }),
    });
  const rubOut = () => {
    const again = areaIn(area);
    // A claim's borders go with it: kept here, so Undo can give them back (#1638).
    let borders: BorderPeriodOut[] = [];
    onClose();
    void changes.run({
      save: async () => {
        if (area.kind === "claim") borders = await bordersApi.list(map.id, area.id);
        return drawing.removeArea(map.id, area.id);
      },
      message: `Rubbed out ${areaName(area)}.`,
      undo: () => drawing.addArea(map.id, { ...again, borders: borders.map(borderIn) }),
    });
  };

  return (
    <section aria-label={name} className="flex flex-col gap-3">
      <header className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="font-display text-base text-gold wrap-anywhere">{name}</h3>
          <p className="text-mist">{placeWhat({ what: "area", area })}</p>
          {dates && <p className="text-mist">{dates}</p>}
          {link && (
            <Link to={link.to} className="inline-flex min-h-11 items-center text-gold underline hover:text-parchment">
              {link.label}
            </Link>
          )}
        </div>
        <Button variant="ghost" className="-mt-1 -mr-1 min-h-11 min-w-11 px-0 text-xl" aria-label="Close" title="Close" onClick={onClose}>
          ×
        </Button>
      </header>

      <div className="flex flex-col gap-2">
        <p className="text-mist">
          Drag a point on the map to move it.{" "}
          {vertex === null ? "Tap one to choose it." : `Point ${vertex + 1} of ${area.points.length} is chosen.`}
        </p>
        <PointActions area={area} vertex={vertex} changes={changes} save={(points) => drawing.changeArea(map.id, area.id, { points })} onVertex={onVertex} />
      </div>

      {area.kind === "claim" && !area.ends_on && (
        <div>
          <Button variant="secondary" className={small} disabled={changes.saving} onClick={end}>
            <ToolIcon name="end" />
            End the claim
          </Button>
        </div>
      )}

      <form aria-label={`About ${name}`} className="flex flex-col gap-3 border-t border-ash pt-3" onSubmit={save}>
        <AreaFields kind={area.kind} draft={draft} set={(c) => setEdits((e) => ({ ...e, ...c }))} map={map} troupeId={troupeId} areaId={area.id} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="secondary" className={small} disabled={!unsaved || changes.saving || (territory && !territoryReady(draft))}>
            <ToolIcon name="save" />
            Save
          </Button>
          {unsaved && <span className="text-xs text-mist">Not saved yet</span>}
        </div>
      </form>

      {area.kind === "claim" && <PastBorders mapId={map.id} area={area} onDraw={onOlder} />}
      {isDomain(area) && <DomainEditorsSection map={map} area={area} troupeId={troupeId} changes={changes} />}
      {area.kind === "territory" && area.territory_id && (
        <div className="border-t border-ash pt-3">
          <Button variant="secondary" className={small} disabled={changes.saving} onClick={() => revoke(!area.territory_archived)}>
            <ToolIcon name={area.territory_archived ? "undo" : "ban"} />
            {area.territory_archived ? "Put it back on the list" : "Revoke it"}
          </Button>
          <p className="mt-1 text-xs text-mist">
            {area.territory_archived ? "It's off the list of feeding territories: no one feeds there as its holder." : "The Authority takes it back, or it's lost: it leaves the list of feeding territories and every map. Only staff still see its shape, to put it back."}
          </p>
        </div>
      )}

      <div className="border-t border-ash pt-3">
        <Button variant="danger" className={small} disabled={changes.saving} onClick={rubOut}>
          <ToolIcon name="eraser" />
          {area.kind === "claim" ? "Rub out the claim" : area.kind === "territory" ? "Rub out the shape" : `Rub out the ${KIND_WORDS[area.kind]}`}
        </Button>
        {area.kind === "claim" && <p className="mt-1 text-xs text-mist">For a claim drawn by mistake. A claim that ended is ended, to keep the domain's history.</p>}
        {area.kind === "territory" && <p className="mt-1 text-xs text-mist">The territory stays on the list; only its shape on this map goes.</p>}
      </div>
    </section>
  );
}

/** An area's details by its kind: a district's name; a claim's claimant and whether it's proclaimed; a territory; and its dates (#1637). */
function AreaFields({
  kind,
  draft,
  set,
  map,
  troupeId,
  areaId,
  onListed,
}: {
  kind: AreaKind;
  draft: AreaDraft;
  set: (change: Partial<AreaDraft>) => void;
  map: MapOut;
  troupeId: string;
  areaId?: string;
  /** A territory on the list was chosen for a new shape: who holds it now. */
  onListed?: (holder: HolderDraft) => void;
}) {
  const dates = <DateFields value={draft} onChange={set} claim={kind === "claim"} />;
  const notes = (
    <Field label="Staff notes" hint="Only staff see these.">
      <Textarea rows={2} maxLength={5000} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} />
    </Field>
  );
  if (kind === "district")
    return (
      <>
        <Field label="Name">
          <Input required maxLength={120} placeholder="The Old Town" value={draft.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        {dates}
        {notes}
      </>
    );
  if (kind === "territory")
    return (
      <>
        {!areaId && (
          <Segmented
            label="The territory"
            value={draft.territory_new}
            options={[
              { value: true, label: "A new one" },
              { value: false, label: "One on the list" },
            ]}
            onChange={(territory_new) => set({ territory_new })}
            className="[&>button]:min-h-11 [&>button]:px-4"
          />
        )}
        {!areaId && draft.territory_new ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Territory name">
              <Input required maxLength={120} placeholder="The Rose Quarter" value={draft.new_name} onChange={(e) => set({ new_name: e.target.value })} />
            </Field>
            <Field label="Size" hint="Staff can change it later, here or on the list of feeding territories.">
              <Select className={small} value={draft.new_size} onChange={(e) => set({ new_size: e.target.value as TerritorySize })}>
                {SIZES.map((z) => (
                  <option key={z.value} value={z.value}>
                    {z.label}, {z.vessels} vessels
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        ) : (
          !areaId && <TerritoryChoice map={map} troupeId={troupeId} value={draft.territory_id} onChange={(territory_id, holder) => (set({ territory_id }), onListed?.(holder))} />
        )}
        {areaId && <TerritoryFields troupeId={troupeId} value={draft} onChange={set} />}
        <DomainChoice map={map} value={draft.domain_id} onChange={(domain_id) => set({ domain_id })} />
        {!areaId && <HolderFields troupeId={troupeId} value={draft.holder} onChange={(holder) => set({ holder })} named={false} />}
        {dates}
        {notes}
      </>
    );
  return (
    <>
      <Field label="Name" hint="If the domain has one, such as the Barony of the Docks.">
        <Input maxLength={120} value={draft.name} onChange={(e) => set({ name: e.target.value })} />
      </Field>
      <Field label="Claimed by">
        <Select className={small} value={draft.claimant} onChange={(e) => set({ claimant: e.target.value as Claimant })}>
          <option value="sect">A sect</option>
          <option value="character">A character</option>
          <option value="named">Someone named, such as an NPC group</option>
          <option value="unclaimed">No one: it's declared unclaimed</option>
        </Select>
      </Field>
      {draft.claimant === "sect" && <SectChoice troupeId={troupeId} value={draft.claimant_name} onChange={(claimant_name) => set({ claimant_name })} />}
      {draft.claimant === "named" && (
        <Field label="Who">
          <Input required maxLength={120} placeholder="The Nosferatu of the warrens" value={draft.claimant_name} onChange={(e) => set({ claimant_name: e.target.value })} />
        </Field>
      )}
      {draft.claimant === "named" && <SectChoice troupeId={troupeId} optional value={draft.claimant_sect} onChange={(claimant_sect) => set({ claimant_sect })} />}
      {draft.claimant === "character" && <ClaimantChoice troupeId={troupeId} draft={draft} set={set} />}
      <Segmented
        label="Proclaimed"
        value={draft.public}
        options={[
          { value: true, label: "Public" },
          { value: false, label: "Secret" },
        ]}
        onChange={(v) => set({ public: v })}
        className="[&>button]:min-h-11 [&>button]:px-4"
      />
      <p className="-mt-2 text-xs text-mist">{draft.public ? "Players see it while it holds, if the map shows claims." : "Only staff see it."}</p>
      {dates}
      {notes}
    </>
  );
}

/** The sect that claims it, or (`optional`) the one a character's or someone named's claim is for, or none (#1628). */
function SectChoice({ troupeId, value, onChange, optional = false }: { troupeId: string; value: string; onChange: (sect: string) => void; optional?: boolean }) {
  const catalogue = useCatalogue("vampire", troupeId, { category: "sect" });
  const sects = (catalogue.data?.traits ?? []).filter((t) => t.category === "sect").map((t) => t.name);
  if (value && !sects.includes(value)) sects.unshift(value);
  return (
    <Field label="Sect" hint={optional ? "The map shows the claim in its colour. Whoever sees the claim sees its sect." : undefined}>
      <Select required={!optional} className={small} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{catalogue.isPending ? "Loading…" : optional ? "None said: shown in grey" : "Choose a sect"}</option>
        {sects.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function ClaimantChoice({ troupeId, draft, set }: { troupeId: string; draft: AreaDraft; set: (change: Partial<AreaDraft>) => void }) {
  const roster = useQuery({
    queryKey: ["roster", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/characters", { params: { path: { troupe_id: troupeId } } })),
  });
  const choices: CharacterChoice[] = (roster.data ?? []).map((r) => ({ id: r.character_id, name: r.character_name, kind: r.kind, title: r.active_title ?? r.titles[0] ?? "" }));
  const titleId = useId();
  // The sheet's sect is only offered, and only to staff: it may be a secret from the players, who see the claim's (#1628).
  const sheet = roster.data?.find((r) => r.character_id === draft.claimant_id)?.sect;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <CharacterPicker
        // Anew once the roster is in, as it names who is picked only as it starts.
        key={roster.isPending ? "loading" : "loaded"}
        label="Character"
        listLabel="Characters"
        choices={choices}
        picked={draft.claimant_id}
        loading={roster.isPending}
        onPick={(c) => set({ claimant_id: c?.id ?? null, claimant_title: c?.title || draft.claimant_title, ...(c?.id === draft.claimant_id ? {} : { claimant_sect: "" }) })}
      />
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor={titleId} className="text-mist">
          Claimed as
        </label>
        <Input id={titleId} maxLength={80} placeholder="Baron" value={draft.claimant_title} onChange={(e) => set({ claimant_title: e.target.value })} />
      </div>
      <div className="sm:col-span-2">
        <SectChoice troupeId={troupeId} optional value={draft.claimant_sect} onChange={(claimant_sect) => set({ claimant_sect })} />
      </div>
      {sheet && sheet !== draft.claimant_sect && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:col-span-2">
          <p className="min-w-48 flex-1 text-xs text-mist">The character's sheet says {sheet}. If the players don't know that, choose the sect they're known by.</p>
          <Button type="button" variant="secondary" className={small} onClick={() => set({ claimant_sect: sheet })}>
            Use {sheet}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The domains on the map a territory can be in (#1543): its claims on land someone holds, but past ones. */
function domainsOf(map: MapOut) {
  return map.areas.filter((a) => isDomain(a) && !isPast(a));
}

/** Which domain a territory's shape is in: the server refuses a shape that reaches outside its border. */
function DomainChoice({ map, value, onChange }: { map: MapOut; value: string; onChange: (id: string) => void }) {
  const domains = domainsOf(map);
  const kept = value && !domains.some((d) => d.id === value) ? map.areas.find((a) => a.id === value) : undefined;
  return (
    <Field label="Domain" hint="The domain claim whose border holds it. Its shape must stay inside that border.">
      <Select className={small} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">In no domain</option>
        {[...domains, ...(kept ? [kept] : [])].map((d) => (
          <option key={d.id} value={d.id}>
            {domainName(d)}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Which feeding territory a shape is: those not drawn on this map yet, and its own. */
function TerritoryChoice({ map, troupeId, areaId, value, onChange }: { map: MapOut; troupeId: string; areaId?: string; value: string; onChange: (id: string, holder: HolderDraft) => void }) {
  const list = useQuery({
    queryKey: ["feeding-territories", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/feeding-territories", { params: { path: { troupe_id: troupeId } } })),
  });
  const drawn = new Set(map.areas.filter((a) => a.territory_id && a.id !== areaId).map((a) => a.territory_id));
  const open = (list.data ?? []).filter((t) => !drawn.has(t.id));
  if (list.error) return <ErrorText error={list.error} />;
  if (list.data && open.length === 0)
    return <p className="text-mist">{list.data.length ? "Every feeding territory is drawn on this map already." : "The troupe has no feeding territories yet: they're added under City › Feeding territories."}</p>;
  return (
    <Field label="Feeding territory">
      <Select
        required
        className={small}
        value={value}
        onChange={(e) => {
          const t = open.find((o) => o.id === e.target.value);
          onChange(e.target.value, t ? holderOf(t) : NO_HOLDER);
        }}
      >
        <option value="">{list.isPending ? "Loading…" : "Choose a territory"}</option>
        {open.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

// --- pins -------------------------------------------------------------------------------

/** Where a new pin goes is chosen; now what it is: one of the troupe's locations, or a label. */
function NewPin({ map, at, changes, onDone }: { map: MapOut; at: Point; changes: MapChanges; onDone: (id: string) => void }) {
  const [what, setWhat] = useState<"location" | "label">("location");
  const [typed, setTyped] = useState("");
  const [label, setLabel] = useState("");
  const [shown, setShown] = useState(false);
  const [x, y] = at;
  const choices = pinChoices(map, typed).slice(0, 8);
  const none = map.placeable.length === 0 && !map.pins.some((p) => p.location_id);

  const place = async (body: { location_id?: string; label?: string; public?: boolean }, name: string, ended = false) => {
    const before = map.pins;
    const after = await changes.run({
      save: () => drawing.addPin(map.id, { x, y, ...body }),
      message: `Placed ${name}'s pin.${ended ? " It has ended, so it's off today's map until you show what has ended." : ""}`,
      undo: (m) => drawing.removePin(map.id, added(before, m.pins)!.id),
    });
    const made = after && added(before, after.pins);
    if (made) onDone(made.id);
  };
  const move = async (pin: MapPinOut) => {
    const was = { x: pin.x, y: pin.y };
    const after = await changes.run({
      save: () => drawing.changePin(map.id, pin.id, { x, y }),
      message: `Moved ${pin.name}'s pin here.`,
      undo: () => drawing.changePin(map.id, pin.id, was),
    });
    if (after) onDone(pin.id);
  };

  return (
    <section aria-label="The new pin" className="flex flex-col gap-3">
      <h3 className="font-display text-base text-gold">The new pin</h3>
      <Segmented
        label="The pin is for"
        value={what}
        options={[
          { value: "location", label: "A location" },
          { value: "label", label: "A label" },
        ]}
        onChange={setWhat}
        className="[&>button]:min-h-11 [&>button]:px-4"
      />
      {what === "location" ? (
        <>
          <Field label="Search the troupe's locations and Havens" hint="Those with no pin on this map come first.">
            <Input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="A name" />
          </Field>
          {choices.length === 0 && <p className="text-mist">{none ? "The troupe has no locations yet." : "No location matches."}</p>}
          <ul aria-label="Locations" className="flex flex-col gap-1">
            {choices.map(({ id, name, layer, pin, ended }) => (
              <li key={id}>
                <Button
                  variant="secondary"
                  disabled={changes.saving}
                  className="min-h-11 w-full justify-start gap-2 py-2 text-left"
                  onClick={() => (pin ? void move(pin) : void place({ location_id: id }, name, ended))}
                >
                  <span className="min-w-0 flex-1 text-parchment">
                    {name}
                    {ended && <span className="text-mist"> (ended)</span>}
                  </span>
                  <span className="shrink-0 text-xs text-mist">{pin ? "Has a pin: move it here" : layer === "havens" ? "Haven" : layer === "elysiums" ? "Elysium" : ""}</span>
                </Button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <form
          aria-label="A labelled pin"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void place({ label, public: shown }, label.trim());
          }}
        >
          <Field label="Label">
            <Input required maxLength={120} placeholder="The lighthouse" value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <Toggle end className="min-h-11" label="Players see it" checked={shown} onChange={setShown} />
          <div>
            <Button type="submit" className={small} disabled={changes.saving || !label.trim()}>
              <ToolIcon name="pin" />
              Place the pin
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

/** A chosen pin: unlock it to move; whether a location's player can move it; a labelled one's label and who sees it; its type, description, picture and dates; take it off. */
function PinPanel({
  map,
  pin,
  troupeId,
  changes,
  actions,
  onClose,
}: {
  map: MapOut;
  pin: MapPinOut;
  troupeId: string;
  changes: MapChanges;
  actions?: ReactNode;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(pin.name);
  const plain = !pin.location_id;
  const name = pin.name || "Unnamed";
  const link = recordLink({ what: "pin", pin }, troupeId, true);
  const { day } = useDates();
  const dates = placeDates({ what: "pin", pin }, day);
  const relabel = (e: FormEvent) => {
    e.preventDefault();
    const was = pin.name;
    void changes.run({
      save: () => drawing.changePin(map.id, pin.id, { label }),
      message: `Relabelled the pin ${label.trim()}.`,
      undo: () => drawing.changePin(map.id, pin.id, { label: was }),
    });
  };
  const show = (on: boolean) =>
    void changes.run({
      save: () => drawing.changePin(map.id, pin.id, { public: on }),
      message: on ? `Players see ${pin.name} now.` : `Only staff see ${pin.name} now.`,
      undo: () => drawing.changePin(map.id, pin.id, { public: !on }),
    });
  // Staff's word on the pin's player (#1523), kept with it: not the lock that keeps it still for everyone (#1627).
  const letPlayer = (on: boolean) =>
    void changes.run({
      save: () => drawing.changePin(map.id, pin.id, { locked: !on }),
      message: on ? `${name}'s player can move its pin now.` : `Only staff can move ${name}'s pin now.`,
      undo: () => drawing.changePin(map.id, pin.id, { locked: on }),
    });
  const takeOff = async () => {
    const again = pinIn(pin);
    // A labelled pin's picture goes with it: kept here, so Undo can give it back (#1549).
    const picture = plain ? await keptPicture(pin.picture) : null;
    onClose();
    void changes.run({
      save: () => drawing.removePin(map.id, pin.id),
      message: `Took ${pin.name}'s pin off the map.`,
      undo: placeAgain(map.id, again, picture),
    });
  };
  return (
    <section aria-label={name} className="flex flex-col gap-3">
      <header className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="font-display text-base text-gold wrap-anywhere">{name}</h3>
          <p className="text-mist">{placeWhat({ what: "pin", pin })}</p>
          {dates && <p className="text-mist">{dates}</p>}
          {link && (
            <Link to={link.to} className="inline-flex min-h-11 items-center text-gold underline hover:text-parchment">
              {link.label}
            </Link>
          )}
        </div>
        <Button variant="ghost" className="-mt-1 -mr-1 min-h-11 min-w-11 px-0 text-xl" aria-label="Close" title="Close" onClick={onClose}>
          ×
        </Button>
      </header>
      {actions}
      {!plain && (
        <Toggle
          end
          className="min-h-11"
          label="Its player can move it"
          hint="For a character's Haven, or a location they control. While this is off, its pin also stays put when its address changes."
          checked={!pin.locked}
          disabled={changes.saving}
          onChange={letPlayer}
        />
      )}
      {plain && (
        <>
          <form aria-label={`Label of ${name}`} className="flex flex-wrap items-end gap-2" onSubmit={relabel}>
            <div className="min-w-0 flex-1">
              <Field label="Label">
                <Input required maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} />
              </Field>
            </div>
            <Button type="submit" variant="secondary" className={small} disabled={changes.saving || !label.trim() || label === pin.name}>
              <ToolIcon name="save" />
              Save
            </Button>
          </form>
          <Toggle end className="min-h-11" label="Players see it" checked={pin.public} disabled={changes.saving} onChange={show} />
        </>
      )}
      <PinDetailsForm map={map} pin={pin} changes={changes} />
      <div className="border-t border-ash pt-3">
        <Button variant="danger" className={small} disabled={changes.saving} onClick={() => void takeOff()}>
          <ToolIcon name="trash" />
          Take the pin off
        </Button>
      </div>
    </section>
  );
}
