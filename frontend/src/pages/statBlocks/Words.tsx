import { fives } from "./copies";
import type { BoxKind, Track, Words } from "./blocks";

/** The boxes' colours on the page's dark or light ground; in print each is outlined in black, and named beside. */
const FILL: Record<BoxKind, string> = {
  health: "bg-blood",
  healthy: "bg-emerald-600",
  injured: "bg-amber-500",
  incapacitated: "bg-blood",
  blood: "bg-blood-bright rounded-full",
  willpower: "bg-sky-600 rounded-full",
  other: "bg-mist",
};

function BoxRow({ track, print }: { track: Track; print: boolean }) {
  return (
    <span className="mr-3 inline-flex flex-wrap items-center gap-x-1.5">
      <b>{track.name}</b>
      <span role="img" aria-label={`${track.name}: ${track.boxes} boxes`} className="inline-flex flex-wrap items-center gap-0.5">
        {fives(track.boxes).map((n, group, all) => (
          // A five stays together where a long row wraps.
          <span key={group} className="inline-flex items-center gap-0.5">
            {Array.from({ length: n }, (_, i) => (
              <span key={i} className={print ? "inline-block h-3 w-3 border border-black bg-white" : `inline-block h-3 w-3 border border-black/40 ${FILL[track.kind]}`} />
            ))}
            {group < all.length - 1 && <span className="px-px">/</span>}
          </span>
        ))}
      </span>
    </span>
  );
}

/** A line of a stat block, as the page and the printed sheet show it; in print its boxes are empty, to tick. */
export function LineWords({ line, print = false }: { line: Words; print?: boolean }) {
  return (
    <>
      {line.label && <b className={line.tracks.length ? "mr-3" : undefined}>{line.tracks.length ? line.label : `${line.label}:`} </b>}
      {line.tracks.map((t) => (
        <BoxRow key={t.name} track={t} print={print} />
      ))}
      <span className="whitespace-pre-wrap">{line.text}</span>
    </>
  );
}
