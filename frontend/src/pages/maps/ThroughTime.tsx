import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { api, unwrap } from "../../api/client";
import type { MapOut } from "../../api/types";
import { useReducedMotion } from "../../charts/hooks";
import { Button, Input } from "../../components/ui";
import { useDates } from "../../dates";
import { useLoaded } from "../../loaded";
import { ToolIcon } from "./mapParts";
import { mapOn, pace, stopAt, stops } from "./mapPast";

/*
 * Looking back through a map (#1640): a slider from the earliest day anything on it is
 * known of to today, a month at a step, and Play, which runs through the months. The map's
 * whole past comes in one answer as this opens, so no step waits for anything. Staff always
 * have it; players, where the troupe lets them (`looks_back`): the server sends them
 * nothing of it otherwise.
 */

// Page Up and Page Down go a year.
const YEAR = 12;

/** The map's past for this viewer, or for the player staff are looking as (`as`). Asked afresh each time it is opened, as the map may have changed. */
function useMapPast(mapId: string, as: string | null, open: boolean) {
  return useQuery({
    queryKey: ["map-past", mapId, as],
    queryFn: () =>
      as
        ? unwrap(api.GET("/api/maps/{map_id}/as/{user_id}/past", { params: { path: { map_id: mapId, user_id: as } } }))
        : unwrap(api.GET("/api/maps/{map_id}/past", { params: { path: { map_id: mapId } } })),
    enabled: open,
    staleTime: Infinity,
    gcTime: 0,
  });
}

/**
 * The day the map is shown on. `then` is the map on a day gone by, null for today's;
 * `close` goes back to today and puts the slider away.
 */
export function useThroughTime(map: MapOut, as: string | null) {
  const [open, setOpen] = useState(false);
  // Null for today, where the slider ends.
  const [day, setDay] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  // What a screen reader is told: not each month as it plays, nor the slider, which says its own.
  const [said, setSaid] = useState("");
  const past = useMapPast(map.id, as, open);
  const data = open ? past.data : undefined;
  const all = useMemo(() => (data?.earliest ? stops(data.earliest, data.today) : []), [data]);
  const then = useMemo(() => (data && day ? mapOn(map, data, day) : null), [map, data, day]);
  const still = useReducedMotion();

  // A stop of the slider's; the last is today.
  const goTo = (at: number) => setDay(at >= all.length - 1 ? null : all[Math.max(0, at)]!);
  useEffect(() => {
    if (!playing) return;
    const next = setTimeout(() => {
      const at = day ? stopAt(all, day) + 1 : all.length - 1;
      goTo(at);
      if (at < all.length - 1) return;
      setPlaying(false);
      setSaid("Played through to today");
    }, pace(all.length, still));
    return () => clearTimeout(next);
  }, [playing, day, all, still]);

  const today = () => {
    setPlaying(false);
    setDay(null);
  };
  return {
    open,
    start: () => setOpen(true),
    close: () => {
      today();
      setOpen(false);
    },
    today,
    then,
    day,
    playing,
    past,
    all,
    goTo: (at: number) => {
      setPlaying(false);
      goTo(at);
    },
    goToDay: (to: string) => {
      setPlaying(false);
      setDay(to);
    },
    /** From the day shown, or from the beginning when that is today. */
    play: () => {
      if (!day) goTo(0);
      setPlaying(true);
    },
    pause: () => setPlaying(false),
    said,
    setSaid,
  };
}

export type ThroughTime = ReturnType<typeof useThroughTime>;

/** The slider, Play and the day in words, over the map and the List alike. */
export function TimeBar({ time, staff }: { time: ThroughTime; staff: boolean }) {
  const { past, all, day, playing } = time;
  const { longDay } = useDates();
  const dateId = useId();
  const { said, setSaid } = time;

  const loaded = useLoaded(past, { compact: true });
  if (loaded.instead) return loaded.instead;
  const { earliest, today } = loaded.data;
  if (!earliest)
    return (
      <p role="status" className="rounded-lg border border-ash bg-dusk p-3 text-sm text-mist">
        Nothing on this map is known to have changed before today, so there is no past to look back through yet.
        {staff && " Give things dates, or add older holders and borders, and it will have one."}
      </p>
    );
  const last = all.length - 1;
  const at = day ? stopAt(all, day) : last;
  const words = day ? longDay(day) : "Today";
  const step = (by: number) => {
    // From a day between two stops, back is to the stop before it.
    const to = Math.min(last, Math.max(0, by < 0 && day && day !== all[at] ? at : at + by));
    time.goTo(to);
    setSaid(to === last ? "Today" : longDay(all[to]!));
  };
  const keys = (e: KeyboardEvent) => {
    const by = e.key === "PageUp" ? YEAR : e.key === "PageDown" ? -YEAR : 0;
    if (!by) return;
    e.preventDefault();
    time.goTo(Math.min(last, Math.max(0, at + by)));
  };
  return (
    <section aria-label="Through time" className={`flex flex-col gap-1 rounded-lg border bg-dusk p-3 text-sm ${day ? "border-gold" : "border-ash"}`}>
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1">
        <p className="flex-1 text-parchment">
          {day ? "The map on " : "The map "}
          <strong className="font-display text-base text-gold tabular-nums">{day ? words : "today"}</strong>
        </p>
        {day && (
          <Button
            variant="secondary"
            className="min-h-11"
            onClick={() => {
              time.today();
              setSaid("Today");
            }}
          >
            Back to today
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          className="min-h-11 min-w-11 max-sm:px-0! sm:min-w-24"
          onClick={() => {
            if (playing) time.pause();
            else time.play();
            setSaid(playing ? `Paused on ${words}` : "Playing through the months");
          }}
        >
          <ToolIcon name={playing ? "pause" : "play"} />
          <span className="max-sm:sr-only">{playing ? "Pause" : "Play"}</span>
        </Button>
        <Button variant="secondary" className="min-h-11 min-w-11 px-0!" aria-label="A month earlier" title="A month earlier" disabled={at === 0 && (!day || day === all[0])} onClick={() => step(-1)}>
          <ToolIcon name="back" />
        </Button>
        <Button variant="secondary" className="min-h-11 min-w-11 px-0!" aria-label="A month later" title="A month later" disabled={!day} onClick={() => step(1)}>
          <span className="inline-flex -scale-x-100">
            <ToolIcon name="back" />
          </span>
        </Button>
        <div className="min-w-48 flex-1 max-sm:order-last max-sm:basis-full">
          <input
            type="range"
            aria-label="Date"
            aria-valuetext={words}
            min={0}
            max={last}
            step={1}
            value={at}
            onChange={(e) => time.goTo(Number(e.target.value))}
            onKeyDown={keys}
            className="block h-11 w-full cursor-pointer accent-gold"
          />
          <div aria-hidden className="mt-1 flex justify-between text-xs text-mist">
            <span>{longDay(earliest)}</span>
            <span>Today</span>
          </div>
        </div>
        <label htmlFor={dateId} className="text-mist max-sm:sr-only">
          Or go to a day
        </label>
        <DayInput
          id={dateId}
          day={playing ? null : day}
          first={earliest}
          today={today}
          onDay={(to) => {
            if (to === today) time.today();
            else time.goToDay(to);
            setSaid(to === today ? "Today" : longDay(to));
          }}
        />
      </div>
      <p role="status" className="sr-only">
        {said}
      </p>
    </section>
  );
}

/** A day typed or picked, gone to once it is one the map has: a year half typed isn't. */
function DayInput({ id, day, first, today, onDay }: { id: string; day: string | null; first: string; today: string; onDay: (day: string) => void }) {
  const [typed, setTyped] = useState(day ?? "");
  // The slider moves it, too.
  useEffect(() => setTyped(day ?? ""), [day]);
  return (
    <Input
      id={id}
      type="date"
      className="min-h-11 w-44"
      min={first}
      max={today}
      value={typed}
      onChange={(e) => {
        const to = e.target.value;
        setTyped(to);
        if (to >= first && to <= today) onDay(to);
      }}
    />
  );
}
