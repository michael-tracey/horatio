import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, unwrap } from "../../api/client";
import type { MapOut, MapPinOut, MapStoryOut, MapSummaryOut } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { EmptyState } from "../../components/EmptyState";
import { LinkButton } from "../../components/LinkButton";
import { Segmented } from "../../components/Segmented";
import { useSideBySide } from "../../components/SidePanel";
import { Button, Card, ErrorText, Loading, Notice, Select } from "../../components/ui";
import { useWidePage } from "../../components/widePage";
import { useSearchParamsUpdate } from "../../useSearchParamsUpdate";
import { setupLink } from "../troupe/setupRegistry";
import { asPlayer, AsPlayerBar, SeeAsPlayer, useMapAsPlayer } from "./AsPlayer";
import { AreaFeeding, ChooseCycle, FeedingBar, NotOnTheMap, useCycleFeeding } from "./CycleFeeding";
import { feedingMarks } from "./feedingMarks";
import { editsDomain } from "./domainEdit";
import { ImageMap } from "./ImageMap";
import { ImageMapTools } from "./ImageMapTools";
import type { CardBox } from "./inSight";
import { isPast, withPast } from "./mapEdit";
import { controllers, onlyControlledBy, type Controller } from "./controllers";
import { ChooseController, ControllerBar } from "./LocationControl";
import { LayerSwitches, MapList } from "./MapList";
import { drawable, find, layerOf, opening, placeId, shown, switched, target, type Chosen, type LayerKey, type Place, type Target } from "./mapLayers";
import { PlaceCard, ToolIcon } from "./mapParts";
import { StoriesCard } from "./newsOnMap";
import { ROOM_ABOVE, storySpots } from "./storySpots";
import { PastSwitch, useMapTools } from "./MapTools";
import { OwnPlaces, PinActions, PlacingBar, UnlockPin, usePinPlacing } from "./pinPlacing";
import { useTerritoryAddress } from "./territoryAddress";
import { TimeBar, useThroughTime } from "./ThroughTime";

// MapLibre GL and pmtiles, about a megabyte, load only with a real-world map; the tools come with them.
const WorldMap = lazy(() => import("./WorldMap"));

/** Where staff keep the troupe's maps: the Maps card in Setup › The world (#1522). */
const mapsSetup = (troupeId: string) => `${setupLink(troupeId, "world")}#setting-maps`;

type View = "map" | "list";
const NO_NEWS: MapStoryOut[] = [];

/**
 * A troupe's maps (#1521), read-only, phone first: the main map, or the one chosen
 * when there are several, as a map or as a List. The layers switch from a panel
 * beside it on a wide screen and a sheet from below on a phone. Each member sees
 * what the API gives them (horatio.maps.seen); `running` staff are pointed to
 * Setup › The world when there is no map yet, and edit a map here (MapTools, #1522).
 * They can see it as one of the players does, too (AsPlayer, #1625), and a downtime
 * cycle's feeding on it (CycleFeeding, #1626), while the troupe plays `territories`. Who
 * controls each location is on theirs alone (LocationControl, #1655).
 */
export function MapPage({ troupeId, running, territories = false }: { troupeId: string; running: boolean; territories?: boolean }) {
  useWidePage();
  const [params, update] = useSearchParamsUpdate();
  const list = useQuery({
    queryKey: ["maps", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/maps", { params: { path: { troupe_id: troupeId } } })),
  });
  const summary = opening(list.data ?? [], params.get("map"));
  // Whose map staff are looking at, when not their own (#1625).
  const as = running ? params.get("as") : null;
  const own = useQuery({
    queryKey: ["map", summary?.id],
    queryFn: () => unwrap(api.GET("/api/maps/{map_id}", { params: { path: { map_id: summary!.id } } })),
    enabled: !!summary && !as,
  });
  const theirs = useMapAsPlayer(summary?.id, as);
  const one = as ? theirs : own;

  if (list.isPending) return <Loading />;
  if (list.error) return <ErrorText error={list.error} />;
  if (!summary)
    return (
      <Card title="Map">
        {running ? (
          <EmptyState title="This troupe has no map yet." action={<LinkButton variant="secondary" className="min-h-11" to={mapsSetup(troupeId)}>Go to Setup</LinkButton>}>
            A map of the city, a picture or a real-world one, is added in Setup › The world.
          </EmptyState>
        ) : (
          <EmptyState title="There's no map of the domain yet." />
        )}
      </Card>
    );

  const choose = (id: string) =>
    update((now) => {
      now.set("map", id);
      // A territory asked for was asked for on the other map (#1623).
      now.delete("territory");
      now.delete("draw");
      return now;
    });
  return (
    <div className="flex flex-col gap-3">
      <MapHeader maps={list.data} current={summary} onChoose={choose} />
      {as && <AsPlayerBar troupeId={troupeId} userId={as} onBack={() => update(asPlayer(null))} />}
      {one.isPending ? <Loading /> : one.error ? <ErrorText error={one.error} /> : <OneMap key={`${one.data.id} ${as}`} map={one.data} troupeId={troupeId} as={as} feeds={running && territories && !as} />}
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

/** Where the open card ends on the map, as it grows with its picture: for the map to keep the card's pin clear of it (inSight.ts). */
function useCardBox() {
  const card = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<CardBox | null>(null);
  // After every render, as the card comes, goes and changes with what is chosen.
  useLayoutEffect(() => {
    const el = card.current;
    const measure = () => {
      const now = el && { right: el.offsetLeft + el.offsetWidth, bottom: el.offsetTop + el.offsetHeight };
      setBox((was) => (was?.right === now?.right && was?.bottom === now?.bottom ? was : now));
    };
    measure();
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  });
  return { card, box };
}

function OneMap({ map, troupeId, as, feeds }: { map: MapOut; troupeId: string; as: string | null; feeds: boolean }) {
  const [params, update] = useSearchParamsUpdate();
  const view: View = params.get("view") === "list" ? "list" : "map";
  const setView = (to: View) => {
    if (to === "list") {
      tools.stop();
      if (moving) pins.cancel();
      setGoing(null);
    }
    update(
      (now) => {
        if (to === "list") now.set("view", "list");
        else now.delete("view");
        return now;
      },
      { replace: true },
    );
  };
  const [hidden, setHidden] = useState<Set<LayerKey>>(() => new Set());
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [sheet, setSheet] = useState(false);
  // The layers opened to list their places (#1605): kept while a phone's sheet is closed.
  const [open, setOpen] = useState<Set<LayerKey>>(() => new Set());
  // The place the map is being brought to, from the layers or the List.
  const [going, setGoing] = useState<Target | null>(null);
  // Staff's: what has ended, claims and all (#1637), is kept as history, off the map unless shown.
  const [past, setPast] = useState(false);
  // Whose locations staff are shown, when not everyone's (#1655).
  const [holder, setHolder] = useState<Controller | null>(null);
  // A real-world map is edited once it has loaded, with its tools on it from the first tap (#1541).
  const [worldReady, setWorldReady] = useState(false);
  // Players' own pins, and staff's any (#1523): placed with a tap, and unlocked to move (#1627).
  const pins = usePinPlacing(map);
  const moving = pins.placing?.what === "move" ? pins.placing : null;
  const unlocked = moving?.pinId ?? null;
  const unlockPin = (pin: MapPinOut) => <UnlockPin pin={pin} unlocked={pin.id === unlocked} onUnlock={pins.start} onLock={pins.cancel} />;
  const tools = useMapTools({ map, troupeId, chosen, choose: setChosen, past, hidden, pinActions: unlockPin });
  // Looking back (#1640): `then` is the map on a day gone by, which only looks. The tools and
  // whatever moves a pin are for today's map alone.
  const time = useThroughTime(map, as);
  const { then } = time;
  useEffect(() => {
    if (!then) return;
    pins.cancel();
    if (tools.on) tools.stop();
  }, [!then]);
  // A cycle's feeding (#1626), for staff at their own map. It is of today's map, whose holders
  // say who poached, so a day gone by has none; and it is off the map while that is edited.
  const feeding = useCycleFeeding(troupeId, feeds && map.can_edit, params, update);
  const fed = then || tools.on ? undefined : feeding.data;
  // The pin locks again when something else is chosen, or the tools are opened or done with;
  // a new pin's placing ends as the tools open, too.
  const lapsed = moving ? tools.on !== !!moving.editing || (chosen ? chosen.id !== moving.pinId : tools.on) : !!pins.placing && tools.on;
  useEffect(() => {
    if (lapsed) pins.cancel();
  }, [lapsed]);
  // Unlocked from its panel, which is below the map on a phone, with the map in sight.
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (unlocked) frame.current?.scrollIntoView?.({ block: "nearest" });
  }, [unlocked]);
  const side = useSideBySide();
  const worldMaps = useQuery({
    queryKey: ["world-maps"],
    queryFn: () => unwrap(api.GET("/api/world-maps")),
    enabled: map.kind === "world",
  });

  // The map as it is shown: what has ended as switched, and a point being dragged where it is.
  // The news is off it while it is edited (#1639): the desk changes that, and it would be in the way.
  const all = then ?? tools.preview(withPast(tools.on ? { ...map, stories: NO_NEWS } : map, past));
  // Only one controller's locations (#1655), today or on a day gone by; every one while it is edited.
  const only = tools.on ? null : holder;
  const seen = only ? onlyControlledBy(all, only.key) : all;
  // Whoever holds one now, and while looking back, whoever ever did, so the choice stays put as it plays.
  const looked = time.open ? time.past.data?.pins : undefined;
  const everyone = useMemo(() => controllers([...withPast(map, past).pins, ...(looked ?? []).map((s) => s.pin)]), [map, past, looked]);
  const drawn = shown(seen, hidden);
  const place = find(seen, hidden, chosen);
  const plates = useMemo(() => (fed ? feedingMarks(drawn.areas, fed.territories) : undefined), [fed, map, hidden, past]);
  const canvas = drawable(map, worldMaps.data);
  const { card, box } = useCardBox();
  // A story's mark stands above its point, and is kept clear of the card with it.
  const storyBox = useMemo(() => box && { right: box.right, bottom: box.bottom + ROOM_ABOVE }, [box]);
  // The other stories at the chosen one's spot, which its card lists too.
  const spot = place?.what === "story" ? storySpots(drawn.stories, map.image).find((s) => s.stories.some((one) => one.id === place.story.id)) : undefined;
  const cardBox = place?.what === "pin" ? box : place?.what === "story" ? storyBox : null;
  const onSwitch = (key: LayerKey, on: boolean) => setHidden((h) => switched(h, key, on));
  const choose = tools.choosing ? setChosen : () => {};
  // To a place on the map, chosen as a tap on it would: but while drawing, or placing a pin,
  // only the map moves, and what is being done stays.
  const go = (place: Place) => {
    const layer = layerOf(place);
    if (hidden.has(layer)) onSwitch(layer, true);
    if (!pins.placing) choose(placeId(place));
    if (view === "list") setView("map");
    setSheet(false);
    setGoing(target(place));
  };
  const onGo = canvas === "ready" ? go : undefined;
  // A feeding territory asked for from its list (#1623). Its link is a new thing to do: a pin
  // being placed or moved locks where it was (#1627), as it does when the tools open to draw.
  const missing = useTerritoryAddress({
    map,
    troupeId,
    params,
    update,
    ready: canvas === "ready" && view === "map",
    editable: map.kind === "image" || worldReady,
    drawing: tools.drawingTerritory,
    onShow: (territory) => {
      pins.cancel();
      time.today();
      if (!tools.choosing) tools.stop();
      if (territory.what === "area" && isPast(territory.area)) setPast(true);
      go(territory);
      setChosen(placeId(territory));
    },
    onDraw: (territory) => {
      time.close();
      tools.drawTerritory(territory);
    },
  });
  // A pin moved while editing saves with Undo, as the tools' other changes do; either way it locks again.
  const onDrag = (pin: MapPinOut, x: number, y: number) => {
    if (!tools.on) return pins.onDrag(pin, x, y);
    tools.movePin?.(pin, x, y);
    pins.cancel();
  };
  const freed = map.pins.find((p) => p.id === unlocked);
  const onPoint = then ? undefined : freed ? (x: number, y: number) => onDrag(freed, x, y) : pins.onPoint;

  // Editing changes what the past is, so it is put away, and asked for again after.
  const edit = () => {
    time.close();
    tools.start();
  };

  const layers = (
    <>
      <LayerSwitches
        map={seen}
        hidden={hidden}
        onSwitch={onSwitch}
        open={open}
        onOpen={(key, on) => setOpen((o) => switched(o, key, !on))}
        onGo={onGo}
        then={!!then}
      />
      {map.can_edit && !then && <PastSwitch map={map} on={past} onChange={setPast} />}
      {!tools.on && <ChooseController everyone={everyone} chosen={holder} onChoose={setHolder} />}
      {feeding.offered && !then && !tools.on && <ChooseCycle feeding={feeding} />}
    </>
  );
  let body: ReactNode;
  if (view === "list") {
    body = (
      <MapList
        map={seen}
        hidden={hidden}
        troupeId={troupeId}
        onShow={onGo}
        about={fed && ((area) => <AreaFeeding area={area} data={fed} />)}
        then={!!then}
      />
    );
  } else if (map.kind === "world" && worldMaps.isPending) {
    body = <Loading />;
  } else if (canvas !== "ready") {
    body = (
      <div className="flex flex-col gap-2">
        <Notice>{canvas} Its places are in the List.</Notice>
        {map.can_edit && (
          <LinkButton variant="secondary" className="min-h-11 self-start" to={mapsSetup(troupeId)}>
            Set it up in Setup
          </LinkButton>
        )}
      </div>
    );
  } else {
    body = (
      <div ref={frame} className="relative scroll-mt-32 scroll-mb-24 h-[60dvh] min-h-72 overflow-hidden rounded-lg border border-ash lg:h-[70vh]">
        {map.kind === "image" && map.image ? (
          <ImageMap
            name={map.name}
            image={map.image}
            areas={drawn.areas}
            pins={drawn.pins}
            stories={drawn.stories}
            feeding={plates}
            chosen={chosen}
            going={going}
            card={cardBox}
            onChoose={choose}
            onPoint={onPoint}
            unlocked={unlocked}
            onDrag={onDrag}
            editing={tools.on}
            overlay={tools.on ? (o) => <ImageMapTools o={o} editing={tools.editing} /> : undefined}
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
                stories={drawn.stories}
                feeding={plates}
                chosen={chosen}
                going={going}
                card={cardBox}
                onChoose={choose}
                onPoint={onPoint}
                unlocked={unlocked}
                onDrag={onDrag}
                onReady={(m) => setWorldReady(!!m)}
                editing={tools.on ? tools.editing : undefined}
              />
            </Suspense>
          )
        )}
        {place && !tools.on && (
          // On a phone no taller than leaves its pin room below it (#1608); it scrolls.
          <div ref={card} aria-live={time.playing ? "off" : "polite"} className="absolute top-2 right-16 left-2 max-h-[55%] overflow-y-auto rounded-lg sm:right-auto sm:max-h-[calc(100%-1rem)] sm:w-80">
            {place.what === "story" ? (
              <StoriesCard stories={spot?.stories ?? [place.story]} chosen={place.story.id} troupeId={troupeId} staff={map.can_edit} onClose={() => setChosen(null)} />
            ) : (
              <PlaceCard place={place} troupeId={troupeId} staff={map.can_edit} onClose={() => setChosen(null)}>
                {place.what === "area" && fed && <AreaFeeding area={place.area} data={fed} troupeId={troupeId} />}
                {place.what === "pin" && !then && (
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
            )}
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
        {map.can_edit && view === "map" && canvas === "ready" && !tools.on && !then && (
          <Button variant="secondary" className="min-h-11" disabled={map.kind === "world" && !worldReady} title={map.kind === "world" && !worldReady ? "The map is still loading." : undefined} onClick={edit}>
            <ToolIcon name="pencil" />
            Edit the map
          </Button>
        )}
        {map.can_edit && !tools.on && <SeeAsPlayer troupeId={troupeId} onSee={(userId) => update(asPlayer(userId))} />}
        {map.looks_back && !tools.on && (
          <Button variant="secondary" className="min-h-11 max-sm:px-3 max-sm:[&_svg]:hidden" aria-expanded={time.open} onClick={time.open ? time.close : time.start}>
            <ToolIcon name="clock" />
            Through time
          </Button>
        )}
        {editsDomain(map) && view === "map" && canvas === "ready" && !tools.on && !then && (
          <Button variant="secondary" className="min-h-11" disabled={map.kind === "world" && !worldReady} title={map.kind === "world" && !worldReady ? "The map is still loading." : undefined} onClick={edit}>
            <ToolIcon name="pencil" />
            Edit my domain
          </Button>
        )}
        {!side && (
          <Button variant="secondary" className="ml-auto min-h-11" aria-haspopup="dialog" onClick={() => setSheet(true)}>
            Layers
          </Button>
        )}
      </div>
      {time.open && !tools.on && <TimeBar time={time} staff={map.can_edit} />}
      {only && <ControllerBar who={only} map={seen} onClear={() => setHolder(null)} />}
      {!tools.on && <FeedingBar feeding={feeding} troupeId={troupeId} then={!!then} />}
      {view === "map" && tools.toolbar}
      {view === "map" && canvas === "ready" && !then && (pins.placing ? <PlacingBar placing={pins.placing} onCancel={pins.cancel} /> : <OwnPlaces map={map} onPlace={pins.start} />)}
      <ErrorText error={pins.error} />
      {missing && <Notice>{missing}</Notice>}
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start">
        <div className="flex min-w-0 flex-col gap-3">
          {body}
          {view === "map" && tools.panel}
          {fed && <NotOnTheMap data={fed} areas={seen.areas} />}
        </div>
        {side && (
          <Card dense title="Layers">
            {/* No taller than the map beside it, so that stays in sight down a long layer. */}
            <div className="-mx-1 overflow-y-auto px-1 lg:max-h-[calc(70vh-4.5rem)]">{layers}</div>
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
