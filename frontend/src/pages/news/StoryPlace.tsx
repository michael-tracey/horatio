import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { AgencyOut, MapOut, MapPinOut, MapStoryOut, StoryPlaceIn } from "../../api/types";
import { DateInput } from "../../components/DateInput";
import { RadioList } from "../../components/RadioList";
import { Button, ErrorText, Field, Input, Loading, Notice, Select } from "../../components/ui";
import { useLoaded } from "../../loaded";
import { useTroupeDay } from "../../troupeDay";
import { lazyPart } from "../../staleBuild";
import { ImageMap } from "../maps/ImageMap";
import { withPast } from "../maps/mapEdit";
import { drawable, opening, shown, type LayerKey, type Target } from "../maps/mapLayers";
import { setupLink } from "../troupe/setupRegistry";
import { daysProblem, goneBy, MOST_DAYS } from "./storyFade";

// MapLibre loads only for a real-world map, as on the map screen.
const WorldMap = lazyPart(() => import("../maps/WorldMap"));

type Point = [number, number];
type Fade = "troupe" | "own" | "stays";
const EVERY: ReadonlySet<LayerKey> = new Set();
const NO_NEWS: MapStoryOut[] = [];

/**
 * Where a news story happened (#1639): a point on one of the troupe's maps, tapped there,
 * or an address found on a real-world map; with the day it counts from and how it fades.
 * Optional, and closed until it is wanted. A troupe with no map has no use for it.
 * `value` is the story's place as it will be saved, and null is none.
 */
export function StoryPlace({
  troupeId,
  value,
  title,
  agency,
  writes,
  onChange,
}: {
  troupeId: string;
  value: StoryPlaceIn | null;
  title: string;
  agency?: AgencyOut;
  writes: boolean;
  onChange: (place: StoryPlaceIn | null) => void;
}) {
  const path = { params: { path: { troupe_id: troupeId } } };
  const maps = useQuery({ queryKey: ["maps", troupeId], queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/maps", path)) });
  const troupe = useQuery({ queryKey: ["troupe", troupeId], queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", path)) });
  const today = useTroupeDay(troupeId);
  const [open, setOpen] = useState(!!value);
  const [mapId, setMapId] = useState(value?.map_id ?? null);
  // How it fades and the day it counts from: kept while its point is taken off or moved to another map.
  const [from, setFrom] = useState(value?.counts_from ?? "");
  const [fade, setFade] = useState<Fade>(value && !value.fades ? "stays" : value?.fade_days ? "own" : "troupe");
  const [days, setDays] = useState(value?.fade_days ? String(value.fade_days) : "");
  const current = opening(maps.data ?? [], mapId);
  if (!current) return null;

  const troupeDays = troupe.data?.map_news_days ?? 90;
  const details = (next: { from?: string; fade?: Fade; days?: string } = {}) => {
    const how = { from, fade, days, ...next };
    return { counts_from: how.from || null, fades: how.fade !== "stays", fade_days: how.fade === "own" && !daysProblem(how.days) ? Number(how.days) : null };
  };
  const put = (point: Point, address = "") => onChange({ map_id: current.id, point, address, ...details() });
  const change = (next: { from?: string; fade?: Fade; days?: string }) => {
    if (next.from !== undefined) setFrom(next.from);
    if (next.fade !== undefined) setFade(next.fade);
    if (next.days !== undefined) setDays(next.days);
    if (value) onChange({ ...value, ...details(next) });
  };
  const wrong = fade === "own" ? daysProblem(days) : null;
  const gone = value && value.fades ? goneBy(from, value.fade_days ?? troupeDays, today()) : false;

  return (
    <section aria-label="Where it happened" className="flex flex-col gap-3 rounded-md border border-ash p-3 text-sm">
      <div className="flex flex-col gap-1">
        <h3 className="text-mist">Where it happened (optional)</h3>
        <p className="text-xs text-mist">It shows on the troupe's map there, once it's published. Everyone who can read the story will see the place.</p>
      </div>
      {!open ? (
        <Button type="button" variant="secondary" className="min-h-11 self-start" onClick={() => setOpen(true)}>
          Put it on the map
        </Button>
      ) : (
        <>
          {troupe.data && !troupe.data.map_news && (
            <Notice>
              The troupe's maps don't show news yet, so nobody will see it there until a storyteller switches that on
              {writes ? (
                <>
                  {" "}
                  in{" "}
                  <Link className="underline hover:text-parchment" to={`${setupLink(troupeId, "world")}#setting-map-news`}>
                    Setup › The world
                  </Link>
                </>
              ) : (
                ""
              )}
              .
            </Notice>
          )}
          {(maps.data?.length ?? 0) > 1 && (
            <Field label="Map">
              <Select
                className="min-h-11"
                value={current.id}
                onChange={(e) => {
                  setMapId(e.target.value);
                  // A point is one map's own.
                  if (value) onChange(null);
                }}
              >
                {maps.data?.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <PlaceOnMap key={current.id} mapId={current.id} value={value} title={title} agency={agency} onPut={put} />
          {value && (
            <>
              <Button type="button" variant="ghost" className="min-h-11 self-start" onClick={() => onChange(null)}>
                Take it off the map
              </Button>
              <Field label="Counts from (optional)" hint="The day it's on the map from: the day it's published, unless you give another, such as one in 1994.">
                <DateInput className="min-h-11" value={from} onChange={(e) => change({ from: e.target.value })} />
              </Field>
              <RadioList<Fade>
                label="On the map"
                value={fade}
                onChange={(to) => change({ fade: to })}
                options={[
                  { value: "troupe", label: `Fades over ${troupeDays === 1 ? "1 day" : `${troupeDays} days`}, as the troupe's stories do`, hint: "Then it leaves the map. It stays in the News." },
                  {
                    value: "own",
                    label: "Fades over its own number of days",
                    children: fade === "own" && (
                      <Field label="Days">
                        <Input type="number" min={1} max={MOST_DAYS} className="min-h-11 w-28" value={days} onChange={(e) => change({ days: e.target.value })} />
                      </Field>
                    ),
                  },
                  { value: "stays", label: "Doesn't fade", hint: "It stays on the map until you change this, take it off the map or take the story down." },
                ]}
              />
              {wrong && <p className="text-blood-bright">{wrong}</p>}
              {gone && <Notice>Counting from that day, it has already faded from the map. For it to show there, choose “Doesn't fade”.</Notice>}
            </>
          )}
        </>
      )}
    </section>
  );
}

/** The map to tap, and on a real-world one the address to find. */
function PlaceOnMap({ mapId, value, title, agency, onPut }: { mapId: string; value: StoryPlaceIn | null; title: string; agency?: AgencyOut; onPut: (point: Point, address?: string) => void }) {
  const map = useQuery({ queryKey: ["map", mapId], queryFn: () => unwrap(api.GET("/api/maps/{map_id}", { params: { path: { map_id: mapId } } })) });
  const worldMaps = useQuery({ queryKey: ["world-maps"], queryFn: () => unwrap(api.GET("/api/world-maps")), enabled: map.data?.kind === "world" });
  const point = value?.map_id === mapId ? (value.point as Point) : null;
  const [going, setGoing] = useState<Target | null>(() => (point ? { points: [point] } : null));
  // Its point unlocked to drag, or to move with the arrow keys, as a pin is (#1627).
  const [moving, setMoving] = useState(false);
  const middle = useRef<(() => Point) | null>(null);

  const loaded = useLoaded(map, { compact: true });
  if (loaded.instead) return loaded.instead;
  if (loaded.data.kind === "world" && worldMaps.isPending) return <Loading compact />;
  const why = drawable(loaded.data, worldMaps.data);
  if (why !== "ready") return <Notice>{why}</Notice>;

  const put = (to: Point, address = "") => {
    setMoving(false);
    onPut(to, address);
  };
  return (
    <div className="flex flex-col gap-2">
      <p id={`where-${mapId}`} aria-live="polite">
        {moving ? "Drag it, or move it with the arrow keys and press Enter to put it there." : point ? "It's on the map. Tap somewhere else to move it." : "Tap the map where it happened."}
      </p>
      <div className="h-72 overflow-hidden rounded-md border border-ash">
        <Canvas map={loaded.data} point={point} title={title} agency={agency} going={going} moving={moving} middle={middle} onPut={put} />
      </div>
      <span className="flex flex-wrap gap-2">
        {!point ? (
          <Button
            type="button"
            variant="ghost"
            className="min-h-11"
            onClick={() => {
              onPut(middle.current?.() ?? [0.5, 0.5]);
              setMoving(true);
            }}
          >
            Put it in the middle, to move from there
          </Button>
        ) : (
          <Button type="button" variant="ghost" className="min-h-11" aria-pressed={moving} onClick={() => setMoving(!moving)}>
            {moving ? "Leave it there" : "Unlock to move"}
          </Button>
        )}
      </span>
      {loaded.data.kind === "world" && worldMaps.data?.address_lookup && (
        <FindAddress
          key={mapId}
          mapId={mapId}
          from={point ? (value?.address ?? "") : ""}
          onFound={(to, address) => {
            put(to, address);
            setGoing({ points: [to] });
          }}
        />
      )}
    </div>
  );
}

/** The map itself, with what the writer sees on it, and the story's mark as readers will see it. */
function Canvas({
  map,
  point,
  title,
  agency,
  going,
  moving,
  middle,
  onPut,
}: {
  map: MapOut;
  point: Point | null;
  title: string;
  agency?: AgencyOut;
  going: Target | null;
  moving: boolean;
  /** Set to what gives the middle of the map. */
  middle: React.RefObject<(() => Point) | null>;
  onPut: (point: Point) => void;
}) {
  const [x, y] = point ?? [];
  const drawn = useMemo(() => shown(withPast(map, false), EVERY), [map]);
  const name = title.trim() || "This story";
  const pins = useMemo(() => (moving && x !== undefined && y !== undefined ? [...drawn.pins, pinAt(name, x, y)] : drawn.pins), [drawn, moving, name, x, y]);
  const stories = useMemo(() => (!moving && x !== undefined && y !== undefined ? [storyAt(name, agency, x, y)] : NO_NEWS), [moving, name, agency, x, y]);
  const shared = {
    name: map.name,
    areas: drawn.areas,
    pins,
    stories,
    chosen: null,
    going,
    onChoose: () => {},
    onPoint: (px: number, py: number) => onPut([px, py]),
    unlocked: moving ? HERE : null,
    onDrag: (_: MapPinOut, px: number, py: number) => onPut([px, py]),
  };
  if (map.kind === "image") {
    middle.current = () => [0.5, 0.5];
    return map.image && <ImageMap {...shared} image={map.image} />;
  }
  const area = map.tile_area;
  if (!area?.style) return null;
  middle.current ??= () => (map.view ? [map.view.lon, map.view.lat] : [(area.west + area.east) / 2, (area.south + area.north) / 2]);
  return (
    <WorldMap
      {...shared}
      style={area.style}
      where={{ view: map.view, bounds: map.bounds, box: [area.west, area.south, area.east, area.north] }}
      onReady={(m) => {
        middle.current = m && (() => [m.getCenter().lng, m.getCenter().lat]);
      }}
    />
  );
}

/** The story's point, as the pin the maps let someone drag or move with the keys. */
const HERE = "the-story";
const pinAt = (name: string, x: number, y: number): MapPinOut => ({
  id: HERE,
  layer: "labels",
  location_id: null,
  name,
  x,
  y,
  venue: false,
  mine: false,
  public: true,
  auto: false,
  placed_from: "",
  locked: false,
  movable: true,
  description: "",
  picture: null,
  pin_type: null,
  details_shown: false,
quests: [],
  notes: "",
  when: "now",
  faded: 0,
});

const storyAt = (title: string, agency: AgencyOut | undefined, x: number, y: number): MapStoryOut => ({
  id: HERE,
  title,
  agency: agency?.name ?? "",
  colour: agency?.colour ?? "#8b1e1e",
  x,
  y,
  starts_on: null,
  ends_on: null,
  when: "now",
  fade_days: null,
  faded: 0,
});

/** An address, looked up by our own server (horatio.address_lookups) and put on the map if it is on it; if not, why, with tapping the map instead. */
function FindAddress({ mapId, from, onFound }: { mapId: string; from: string; onFound: (point: Point, address: string) => void }) {
  const [address, setAddress] = useState(from);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [said, setSaid] = useState<ReactNode>(null);
  const find = async () => {
    const asked = address.trim();
    if (!asked || busy) return;
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      const found = await unwrap(api.POST("/api/maps/{map_id}/story-address", { params: { path: { map_id: mapId } }, body: { address: asked } }));
      if (found.point) {
        onFound(found.point as Point, asked);
        setSaid(
          <>
            Found: {found.place ?? asked}. <span className="text-xs">{found.credit}</span>
          </>,
        );
      } else setError(found.message ?? "That address wasn't found. Tap the map where it happened.");
    } catch (failed) {
      setError(failed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-48 flex-1">
          <Field label="Or find an address">
            <Input
              className="min-h-11"
              maxLength={300}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                void find();
              }}
            />
          </Field>
        </div>
        <Button type="button" variant="secondary" className="min-h-11" disabled={busy || !address.trim()} onClick={() => void find()}>
          {busy ? "Looking…" : "Find it"}
        </Button>
      </div>
      <ErrorText error={error} />
      <p role="status" className="text-mist empty:hidden">
        {said}
      </p>
    </div>
  );
}
