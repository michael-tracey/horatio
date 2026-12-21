import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { api, unwrap } from "../../api/client";
import type { MapOut, MapSummaryOut } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { EmptyState } from "../../components/EmptyState";
import { LinkButton } from "../../components/LinkButton";
import { Segmented } from "../../components/Segmented";
import { useSideBySide } from "../../components/SidePanel";
import { Button, Card, ErrorText, Loading, Notice, Select } from "../../components/ui";
import { useWidePage } from "../../components/widePage";
import { useSearchParamsUpdate } from "../../useSearchParamsUpdate";
import { ImageMap } from "./ImageMap";
import { LayerSwitches, MapList } from "./MapList";
import { drawable, find, opening, shown, switched, type Chosen, type LayerKey } from "./mapLayers";
import { PlaceCard } from "./mapParts";
import { OwnPlaces, PinActions, PlacingBar, usePinPlacing } from "./pinPlacing";

// MapLibre GL and pmtiles, about a megabyte, load only with a real-world map.
const WorldMap = lazy(() => import("./WorldMap"));

type View = "map" | "list";

/**
 * A troupe's maps (#1521), read-only, phone first: the main map, or the one chosen
 * when there are several, as a map or as a List. The layers switch from a panel
 * beside it on a wide screen and a sheet from below on a phone. Each member sees
 * what the API gives them (horatio.maps.seen); `running` staff are pointed to
 * Settings when there is no map yet.
 */
export function MapPage({ troupeId, running }: { troupeId: string; running: boolean }) {
  useWidePage();
  const [params, update] = useSearchParamsUpdate();
  const list = useQuery({
    queryKey: ["maps", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/maps", { params: { path: { troupe_id: troupeId } } })),
  });
  const summary = opening(list.data ?? [], params.get("map"));
  const one = useQuery({
    queryKey: ["map", summary?.id],
    queryFn: () => unwrap(api.GET("/api/maps/{map_id}", { params: { path: { map_id: summary!.id } } })),
    enabled: !!summary,
  });

  if (list.isPending) return <Loading />;
  if (list.error) return <ErrorText error={list.error} />;
  if (!summary)
    return (
      <Card title="Map">
        {running ? (
          <EmptyState title="This troupe has no map yet." action={<LinkButton variant="secondary" className="min-h-11" to={`/troupes/${troupeId}/settings`}>Go to Settings</LinkButton>}>
            A map of the city, a picture or a real-world one, is added in Setting up.
          </EmptyState>
        ) : (
          <EmptyState title="There's no map of the domain yet." />
        )}
      </Card>
    );

  const choose = (id: string) =>
    update((now) => {
      now.set("map", id);
      return now;
    });
  return (
    <div className="flex flex-col gap-3">
      <MapHeader maps={list.data} current={summary} onChoose={choose} />
      {one.isPending ? <Loading /> : one.error ? <ErrorText error={one.error} /> : <OneMap key={one.data.id} map={one.data} troupeId={troupeId} />}
    </div>
  );
}

/** The map's name, or a choice of the troupe's maps when it has several. */
function MapHeader({ maps, current, onChoose }: { maps: MapSummaryOut[]; current: MapSummaryOut; onChoose: (id: string) => void }) {
  if (maps.length < 2) return <h2 className="font-display text-lg text-gold">{current.name}</h2>;
  return (
    <Select aria-label="Map" className="min-h-11 sm:max-w-xs" value={current.id} onChange={(e) => onChoose(e.target.value)}>
      {maps.map((m) => (
        <option key={m.id} value={m.id}>
          {m.main ? `${m.name} (main map)` : m.name}
        </option>
      ))}
    </Select>
  );
}

function OneMap({ map, troupeId }: { map: MapOut; troupeId: string }) {
  const [params, update] = useSearchParamsUpdate();
  const view: View = params.get("view") === "list" ? "list" : "map";
  const setView = (to: View) =>
    update(
      (now) => {
        if (to === "list") now.set("view", "list");
        else now.delete("view");
        return now;
      },
      { replace: true },
    );
  const [hidden, setHidden] = useState<Set<LayerKey>>(() => new Set());
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [sheet, setSheet] = useState(false);
  const side = useSideBySide();
  // Players' own pins, and staff's any (#1523): placed with a tap, dragged, locked.
  const pins = usePinPlacing(map);
  const worldMaps = useQuery({
    queryKey: ["world-maps"],
    queryFn: () => unwrap(api.GET("/api/world-maps")),
    enabled: map.kind === "world",
  });

  const drawn = shown(map, hidden);
  const place = find(map, hidden, chosen);
  const canvas = drawable(map, worldMaps.data);
  const onSwitch = (key: LayerKey, on: boolean) => setHidden((h) => switched(h, key, on));

  const layers = <LayerSwitches map={map} hidden={hidden} onSwitch={onSwitch} />;
  let body: ReactNode;
  if (view === "list") {
    body = (
      <MapList
        map={map}
        hidden={hidden}
        troupeId={troupeId}
        onShow={
          canvas === "ready"
            ? (c) => {
                setChosen(c);
                setView("map");
              }
            : undefined
        }
      />
    );
  } else if (map.kind === "world" && worldMaps.isPending) {
    body = <Loading />;
  } else if (canvas !== "ready") {
    body = <Notice>{canvas} Its places are in the List.</Notice>;
  } else {
    body = (
      <div className="relative h-[60dvh] min-h-72 overflow-hidden rounded-lg border border-ash lg:h-[70vh]">
        {map.kind === "image" && map.image ? (
          <ImageMap
            name={map.name}
            image={map.image}
            areas={drawn.areas}
            pins={drawn.pins}
            chosen={chosen}
            onChoose={setChosen}
            onPoint={pins.onPoint}
            onDrag={pins.onDrag}
          />
        ) : (
          map.tile_area?.style && (
            <Suspense fallback={<Loading />}>
              <WorldMap
                name={map.name}
                style={map.tile_area.style}
                where={{ view: map.view, bounds: map.bounds, box: [map.tile_area.west, map.tile_area.south, map.tile_area.east, map.tile_area.north] }}
                areas={drawn.areas}
                pins={drawn.pins}
                chosen={chosen}
                onChoose={setChosen}
                onPoint={pins.onPoint}
                onDrag={pins.onDrag}
              />
            </Suspense>
          )
        )}
        {place && (
          <div aria-live="polite" className="absolute top-2 right-16 left-2 sm:right-auto sm:w-80">
            <PlaceCard place={place} troupeId={troupeId} staff={map.can_edit} onClose={() => setChosen(null)}>
              {place.what === "pin" && (
                <PinActions
                  map={map}
                  pin={place.pin}
                  onMove={(p) => {
                    setChosen(null);
                    pins.start(p);
                  }}
                />
              )}
            </PlaceCard>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Show as"
          value={view}
          options={[
            { value: "map", label: "Map" },
            { value: "list", label: "List" },
          ]}
          onChange={setView}
          className="[&>button]:min-h-11 [&>button]:px-4"
        />
        {!side && (
          <Button variant="secondary" className="ml-auto min-h-11" aria-haspopup="dialog" onClick={() => setSheet(true)}>
            Layers
          </Button>
        )}
      </div>
      {view === "map" && canvas === "ready" && (pins.placing ? <PlacingBar placing={pins.placing} onCancel={pins.cancel} /> : <OwnPlaces map={map} onPlace={pins.start} />)}
      <ErrorText error={pins.error} />
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start">
        <div className="min-w-0">{body}</div>
        {side && (
          <Card dense title="Layers">
            {layers}
          </Card>
        )}
      </div>
      {!side && (
        <Dialog title="Layers" open={sheet} phoneSheet onClose={() => setSheet(false)}>
          {layers}
        </Dialog>
      )}
    </>
  );
}
