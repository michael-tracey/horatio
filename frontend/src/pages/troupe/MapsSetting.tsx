import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Map as Maplibre } from "maplibre-gl";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { MapOut, MapSummaryOut, TroupeOut } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { Segmented } from "../../components/Segmented";
import { SettingCard } from "../../components/SettingCard";
import { useToast } from "../../components/Toast";
import { Toggle } from "../../components/Toggle";
import { Badge, Button, ErrorText, Field, Input, Loading, Notice } from "../../components/ui";
import { useDates } from "../../dates";
import { lazyPart } from "../../staleBuild";
import { boxAround, viewBox } from "../maps/mapEdit";
import { SETTINGS } from "./setupRegistry";
import { kept } from "../../draft";
import { useLoaded } from "../../loaded";

// MapLibre loads only for a real-world map's view, as on the map screen.
const WorldMap = lazyPart(() => import("../maps/WorldMap"));

type Kind = MapSummaryOut["kind"];
type MapChange = { name?: string; claims_shown?: boolean; main?: true; view?: { lat: number; lon: number; zoom: number }; bounds?: [number, number, number, number] | null; tile_area_id?: string | null };

const small = "min-h-11";
const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif";
const listKey = (troupeId: string) => ["maps", troupeId];

/** Where a real-world map opens when it is made from a place found: a city's middle. */
const FOUND_ZOOM = 12;

/**
 * The troupe's maps (#1522), in Setup › The world: add one, a picture or a real-world
 * map; upload or replace a picture; choose a real-world map's part of the world and
 * where it opens ("Use this view"); rename, reorder and delete them; mark one as the
 * main map; and whether players see its domain claims. What is drawn on each is drawn
 * on the map screen. Each change saves at once, with Undo in its toast where it can be
 * undone; deleting a map, with everything drawn on it, asks first.
 */
export function MapsSetting({ troupe, canEdit }: { troupe: TroupeOut; canEdit: boolean }) {
  const list = useQuery({
    queryKey: listKey(troupe.id),
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/maps", { params: { path: { troupe_id: troupe.id } } })),
  });
  const loaded = useLoaded(list);
  const worldMaps = useQuery({ queryKey: ["world-maps"], queryFn: () => unwrap(api.GET("/api/world-maps")) });
  const keep = useKeeping(troupe.id);
  const maps = loaded.data ?? [];
  return (
    <SettingCard setting={SETTINGS.maps} readOnly={!canEdit && "The troupe's storytellers and assistant storytellers keep its maps."}>
      <div className="flex flex-col gap-4">
        {loaded.instead ? (
          loaded.instead
        ) : maps.length === 0 ? (
          <p className="text-sm text-mist">No maps yet.</p>
        ) : (
          <ul aria-label="The troupe's maps" className="flex flex-col gap-3">
            {maps.map((m, i) => (
              <MapRow key={m.id} troupeId={troupe.id} map={m} maps={maps} at={i} canEdit={canEdit} keep={keep} worldMaps={worldMaps.data?.available} />
            ))}
          </ul>
        )}
        <ErrorText error={keep.error} />
        {canEdit && <AddMap troupeId={troupe.id} keep={keep} worldMaps={worldMaps.data?.available} />}
      </div>
    </SettingCard>
  );
}

/** Each change to the maps, saved at once: the list and the map asked again, and a toast, with Undo where there is one. */
function useKeeping(troupeId: string) {
  const client = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const keep = async <T,>(save: () => Promise<T>, message: string | ((done: T) => string), undo?: (done: T) => Promise<unknown>): Promise<T | null> => {
    setError(null);
    setBusy(true);
    try {
      const done = await save();
      await refresh();
      toast({
        message: typeof message === "function" ? message(done) : message,
        action: undo && { label: "Undo", onClick: () => void keep(() => undo(done), "Undone.") },
      });
      return done;
    } catch (e) {
      setError(e);
      void refresh();
      return null;
    } finally {
      setBusy(false);
    }
  };
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: listKey(troupeId) }), client.invalidateQueries({ queryKey: ["map"] })]);
  return {
    keep,
    error,
    busy,
    change: (id: string, body: MapChange) => unwrap(api.PATCH("/api/maps/{map_id}", { params: { path: { map_id: id } }, body })),
    reorder: (ids: string[]) => unwrap(api.PUT("/api/troupes/{troupe_id}/maps/order", { params: { path: { troupe_id: troupeId } }, body: { ids } })),
    upload: (id: string, file: File) => {
      const form = new FormData();
      form.append("file", file);
      return unwrap(
        api.POST("/api/maps/{map_id}/image", {
          params: { path: { map_id: id } },
          // The form goes as it is: multipart, with the browser's own boundary.
          body: form as never,
          bodySerializer: (body: unknown) => body as FormData,
        }),
      );
    },
    remove: (id: string) => unwrap(api.DELETE("/api/maps/{map_id}", { params: { path: { map_id: id } } })),
    refresh: (areaId: string) => unwrap(api.POST("/api/troupes/{troupe_id}/world-maps/areas/{area_id}/refresh", { params: { path: { troupe_id: troupeId, area_id: areaId } } })),
  };
}

type Keeping = ReturnType<typeof useKeeping>;

/**
 * A real-world map's place, found by its name or address (#1520's lookup, from our own
 * server): where it opens, and the part of the world whose tiles Horatio fetches for it.
 */
async function findPlace(troupeId: string, place: string): Promise<{ view: { lat: number; lon: number; zoom: number }; tile_area_id: string }> {
  const path = { params: { path: { troupe_id: troupeId } } };
  const found = await unwrap(api.POST("/api/troupes/{troupe_id}/address-lookups", { ...path, body: { address: place } }));
  if (found.result !== "found" || found.latitude == null || found.longitude == null) throw new Error(found.message ?? `${place} wasn't found.`);
  const area = await unwrap(api.POST("/api/troupes/{troupe_id}/world-maps/areas", { ...path, body: boxAround(found.latitude, found.longitude) }));
  return { view: { lat: found.latitude, lon: found.longitude, zoom: FOUND_ZOOM }, tile_area_id: area.id };
}

const WORLD_OFF = "Real-world maps aren't switched on on this server, so only picture maps can be made here.";

function AddMap({ troupeId, keep, worldMaps }: { troupeId: string; keep: Keeping; worldMaps: boolean | undefined }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("image");
  const [place, setPlace] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [tooBig, setTooBig] = useState(false);
  const picture = useRef<HTMLInputElement>(null);
  const path = { params: { path: { troupe_id: troupeId } } };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const named = name.trim();
    await keep.keep(
      async () => {
        const body = kind === "world" ? { name: named, kind, ...(await findPlace(troupeId, place)) } : { name: named, kind };
        const out = await unwrap(api.POST("/api/troupes/{troupe_id}/maps", { ...path, body }));
        if (file) await keep.upload(out.id, file);
        setName((now) => kept(now, name, ""));
        setPlace((now) => kept(now, place, ""));
        // Another picture may have been chosen since.
        setFile((now) => (now === file ? null : now));
        if (picture.current && (picture.current.files?.[0] ?? null) === file) picture.current.value = "";
        return out;
      },
      `Added the map ${named}.`,
      (m) => keep.remove(m.id),
    );
  };

  return (
    <form aria-label="Add a map" className="flex flex-col gap-3 border-t border-ash pt-3" onSubmit={submit}>
      <h3 className="font-display text-base text-gold">Add a map</h3>
      <Field label="Name">
        <Input required maxLength={80} placeholder="The city" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Segmented
        label="Kind of map"
        value={kind}
        options={[
          { value: "image", label: "A picture" },
          { value: "world", label: "A real-world map", disabled: worldMaps === false },
        ]}
        onChange={setKind}
        className="[&>button]:min-h-11 [&>button]:px-4"
      />
      {worldMaps === false && <p className="-mt-2 text-xs text-mist">{WORLD_OFF}</p>}
      {kind === "image" ? (
        <Field label="Picture" hint="A period map, a screenshot or one drawn by hand: JPEG, PNG, WebP or HEIC, up to 10 MB. It can be added later.">
          <input
            ref={picture}
            type="file"
            accept={ACCEPT}
            className="min-h-11 text-sm text-parchment file:mr-3 file:min-h-11 file:rounded-md file:border file:border-ash file:bg-night file:px-3 file:text-parchment"
            onChange={(e) => {
              const chosen = e.target.files?.[0] ?? null;
              setTooBig(!!chosen && chosen.size > MAX_BYTES);
              setFile(chosen && chosen.size <= MAX_BYTES ? chosen : null);
            }}
          />
        </Field>
      ) : (
        <Field label="Where" hint="A city, or an address in it: the map opens there, and Horatio fetches the streets around it.">
          <Input required maxLength={200} placeholder="Toronto" value={place} onChange={(e) => setPlace(e.target.value)} />
        </Field>
      )}
      {tooBig && <p className="text-sm text-blood-bright">That picture is over 10 MB.</p>}
      <div>
        <Button type="submit" className={small} disabled={keep.busy || !name.trim() || (kind === "world" && !worldMaps)}>
          Add the map
        </Button>
      </div>
    </form>
  );
}

function MapRow({
  troupeId,
  map,
  maps,
  at,
  canEdit,
  keep,
  worldMaps,
}: {
  troupeId: string;
  map: MapSummaryOut;
  maps: MapSummaryOut[];
  at: number;
  canEdit: boolean;
  keep: Keeping;
  /** Whether world maps are on here; undefined till that's known. */
  worldMaps: boolean | undefined;
}) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(map.name);
  const [tooBig, setTooBig] = useState(false);
  const [confirmed, confirming] = useConfirm();
  const picture = useRef<HTMLInputElement>(null);
  // Whether players see its claims is on the whole map only.
  const full = useQuery({
    queryKey: ["map", map.id],
    queryFn: () => unwrap(api.GET("/api/maps/{map_id}", { params: { path: { map_id: map.id } } })),
    // A real-world map's tiles are fetched in the background, and fetched again for newer data: asked again till they are there.
    refetchInterval: (q) => {
      const area = q.state.data?.tile_area;
      return area?.state === "waiting" || area?.state === "extracting" || area?.refreshing ? 5000 : false;
    },
  });
  const ids = maps.map((m) => m.id);
  const move = (by: number) => {
    const next = [...ids];
    next.splice(at, 1);
    next.splice(at + by, 0, map.id);
    void keep.keep(() => keep.reorder(next), `Moved ${map.name} ${by < 0 ? "up" : "down"}.`, () => keep.reorder(ids));
  };
  const rename = async (e: FormEvent) => {
    e.preventDefault();
    const was = map.name;
    const to = name.trim();
    if (await keep.keep(() => keep.change(map.id, { name: to }), `Renamed ${was} ${to}.`, () => keep.change(map.id, { name: was }))) setRenaming(false);
  };
  const makeMain = () => {
    const was = maps.find((m) => m.main);
    void keep.keep(() => keep.change(map.id, { main: true }), `${map.name} is the main map now.`, was ? () => keep.change(was.id, { main: true }) : undefined);
  };
  const remove = async () => {
    const yes = await confirmed({
      title: `Delete ${map.name}?`,
      body: "Everything drawn on it goes with it: its districts, domain claims, territories' shapes and pins, and where news stories happened. The locations, territories and stories themselves stay.",
      action: "Delete the map",
    });
    if (yes) void keep.keep(() => keep.remove(map.id), `Deleted the map ${map.name}.`);
  };
  const button = `${small} min-w-11`;

  return (
    <li aria-label={map.name} className="flex flex-col gap-3 rounded-md border border-ash p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-display text-base text-parchment wrap-anywhere">{map.name}</h3>
        <Badge>{map.kind === "image" ? "Picture" : "Real-world"}</Badge>
        {map.main && <Badge tone="gold">Main map</Badge>}
        <Link to={`/troupes/${troupeId}/map?map=${map.id}`} className="ml-auto inline-flex min-h-11 items-center text-sm text-gold underline hover:text-parchment">
          Open the map
        </Link>
      </div>

      {map.kind === "image" &&
        (map.image ? (
          <img src={`${map.image.url}/1024.webp`} alt={`The picture of ${map.name}`} className="max-h-40 w-full rounded border border-ash object-contain sm:w-auto" />
        ) : (
          <p className="text-sm text-mist">No picture yet: the map can't be drawn on until it has one.</p>
        ))}
      {map.kind === "world" && <WorldPlace troupeId={troupeId} map={full.data} canEdit={canEdit} worldMaps={worldMaps} keep={keep} />}

      {canEdit && (
        <>
          {renaming ? (
            <form aria-label={`Rename ${map.name}`} className="flex flex-wrap items-end gap-2" onSubmit={rename}>
              <div className="min-w-0 flex-1">
                <Field label="Name">
                  <Input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
              </div>
              <Button type="submit" variant="secondary" className={small} disabled={keep.busy || !name.trim() || name.trim() === map.name}>
                Save
              </Button>
              <Button
                type="button"
                variant="ghost"
                className={small}
                onClick={() => {
                  setRenaming(false);
                  setName(map.name);
                }}
              >
                Cancel
              </Button>
            </form>
          ) : null}
          {full.data && (
            <Toggle
              end
              className="min-h-11"
              label="Players see its public domain claims"
              checked={full.data.claims_shown}
              disabled={keep.busy}
              onChange={(on) =>
                void keep.keep(
                  () => keep.change(map.id, { claims_shown: on }),
                  on ? `Players see the claims on ${map.name} now.` : `Players don't see the claims on ${map.name} now.`,
                  () => keep.change(map.id, { claims_shown: !on }),
                )
              }
            />
          )}
          <div className="flex flex-wrap gap-2">
            {map.kind === "image" && (
              <>
                <input
                  ref={picture}
                  type="file"
                  accept={ACCEPT}
                  aria-label={`Choose a picture for ${map.name}`}
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    setTooBig(file.size > MAX_BYTES);
                    if (file.size <= MAX_BYTES) void keep.keep(() => keep.upload(map.id, file), `New picture for ${map.name} saved.`);
                  }}
                />
                <Button variant="secondary" className={small} disabled={keep.busy} onClick={() => picture.current?.click()}>
                  {map.image ? "Replace the picture" : "Upload a picture"}
                </Button>
              </>
            )}
            {!map.main && (
              <Button variant="secondary" className={small} disabled={keep.busy} onClick={makeMain}>
                Make it the main map
              </Button>
            )}
            {!renaming && (
              <Button variant="secondary" className={small} onClick={() => setRenaming(true)}>
                Rename
              </Button>
            )}
            <Button variant="secondary" className={button} aria-label={`Move ${map.name} up`} disabled={keep.busy || at === 0} onClick={() => move(-1)}>
              ↑
            </Button>
            <Button variant="secondary" className={button} aria-label={`Move ${map.name} down`} disabled={keep.busy || at === maps.length - 1} onClick={() => move(1)}>
              ↓
            </Button>
            <Button variant="danger" className={small} disabled={keep.busy} onClick={() => void remove()}>
              Delete
            </Button>
          </div>
          {tooBig && <p className="text-sm text-blood-bright">That picture is over 10 MB.</p>}
        </>
      )}
      {confirming}
    </li>
  );
}

/**
 * A real-world map's part of the world: found by a place's name, fetched in the
 * background, then shown so staff move it to where the map should open and choose
 * "Use this view". It says when its map data is from, and staff can get newer data,
 * once a day (#1536). With world maps switched off on the server, it says so.
 */
function WorldPlace({ troupeId, map, canEdit, worldMaps, keep }: { troupeId: string; map: MapOut | undefined; canEdit: boolean; worldMaps: boolean | undefined; keep: Keeping }) {
  const [finding, setFinding] = useState(false);
  const [shown, setShown] = useState<Maplibre | null>(null);
  const dates = useDates();
  if (worldMaps === false) return <Notice>Real-world maps aren't switched on on this server, so this map can't be shown or set up here.</Notice>;
  if (!map || worldMaps === undefined) return <Loading compact />;
  const area = map.tile_area;
  let state: ReactNode;
  if (!area) state = <p className="text-sm text-mist">No part of the world chosen yet.</p>;
  else if (area.state === "failed") state = <p className="text-sm text-blood-bright">This part of the world couldn't be fetched{area.error ? `: ${area.error}` : "."}</p>;
  else if (area.state !== "ready" || !area.style) state = <p className="text-sm text-mist">Fetching this part of the world. It takes a minute or two.</p>;
  const ready = area?.state === "ready" && area.style;

  const useView = () => {
    if (!shown || !area || !map.view) return;
    const c = shown.getCenter();
    const b = shown.getBounds();
    const view = { lat: c.lat, lon: c.lng, zoom: Math.round(shown.getZoom() * 100) / 100 };
    const bounds = viewBox({ west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }, area);
    const was = { view: map.view, bounds: map.bounds };
    void keep.keep(() => keep.change(map.id, { view, bounds }), `${map.name} opens on this view now.`, () => keep.change(map.id, was));
  };

  return (
    <div className="flex flex-col gap-2">
      {state}
      {ready && (
        <>
          {/* Drawn afresh when newer data comes: its tiles' address changes with it. */}
          <div key={area.tiles} className="h-64 overflow-hidden rounded-md border border-ash">
            <WorldMap
              name={map.name}
              style={area.style!}
              where={{ view: map.view, bounds: map.bounds, box: [area.west, area.south, area.east, area.north] }}
              areas={map.areas}
              pins={map.pins}
              chosen={null}
              onChoose={() => {}}
              onReady={setShown}
            />
          </div>
          {canEdit && (
            <div>
              <Button variant="secondary" className={small} disabled={!shown || keep.busy} onClick={useView}>
                Use this view
              </Button>
              <p className="mt-1 text-xs text-mist">Move and zoom the map above to where it should open, then use this view.</p>
            </div>
          )}
          <MapData name={map.name} area={area} canEdit={canEdit} keep={keep} month={area.data_from ? dates.month(`${area.data_from}T12:00:00Z`) : null} again={area.ask_again_at ? dates.dateTime(area.ask_again_at) : null} />
        </>
      )}
      {canEdit &&
        (finding || !area || area.state === "failed" ? (
          <FindPlace
            troupeId={troupeId}
            keep={keep}
            onFound={async (found) => {
              const done = await keep.keep(() => keep.change(map.id, { ...found, bounds: null }), `Fetching the streets for ${map.name}.`);
              if (done) setFinding(false);
            }}
            onCancel={area && area.state !== "failed" ? () => setFinding(false) : undefined}
          />
        ) : (
          <div>
            <Button variant="ghost" className={small} onClick={() => setFinding(true)}>
              Choose another place
            </Button>
          </div>
        ))}
    </div>
  );
}

/** When a real-world map's data is from, and "Get newer map data": once a day, as Protomaps makes new data daily. */
function MapData({
  name,
  area,
  canEdit,
  keep,
  month,
  again,
}: {
  name: string;
  area: NonNullable<MapOut["tile_area"]>;
  canEdit: boolean;
  keep: Keeping;
  month: string | null;
  again: string | null;
}) {
  return (
    <div className="flex flex-col gap-1">
      {month && <p className="text-sm text-mist">Map data from {month}.</p>}
      {area.refreshing ? (
        <p className="text-sm text-mist">Getting newer map data. The map shows what it has till then.</p>
      ) : (
        canEdit && (
          <div>
            <Button variant="ghost" className={small} disabled={keep.busy || !!again} onClick={() => void keep.keep(() => keep.refresh(area.id), `Getting newer map data for ${name}.`)}>
              Get newer map data
            </Button>
            {again && <p className="mt-1 text-xs text-mist">Newer map data can be asked for once a day: again from {again}.</p>}
          </div>
        )
      )}
    </div>
  );
}

function FindPlace({
  troupeId,
  keep,
  onFound,
  onCancel,
}: {
  troupeId: string;
  keep: Keeping;
  onFound: (found: Awaited<ReturnType<typeof findPlace>>) => Promise<void>;
  onCancel?: () => void;
}) {
  const [place, setPlace] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await onFound(await findPlace(troupeId, place.trim()));
    } catch (failed) {
      setError(failed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form aria-label="Find the place" className="flex flex-wrap items-end gap-2" onSubmit={submit}>
      <div className="min-w-0 flex-1">
        <Field label="Where" hint="A city, or an address in it.">
          <Input required maxLength={200} placeholder="Toronto" value={place} onChange={(e) => setPlace(e.target.value)} />
        </Field>
      </div>
      <Button type="submit" variant="secondary" className={small} disabled={busy || keep.busy || !place.trim()}>
        Find it
      </Button>
      {onCancel && (
        <Button type="button" variant="ghost" className={small} onClick={onCancel}>
          Cancel
        </Button>
      )}
      <div className="basis-full">
        <ErrorText error={error} />
      </div>
    </form>
  );
}
