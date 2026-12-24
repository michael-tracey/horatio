import { Link } from "react-router";
import type { MapStoryOut } from "../../api/types";
import { Button } from "../../components/ui";
import { useDates } from "../../dates";
import { andList, dateWord, placeWhat, recordLink, storyDates, strength, type Chosen } from "./mapLayers";
import { BOLD, countText, MIDDLE, PAGE, PRINT, REACH, spotMark, storySpots, type Spot } from "./storySpots";

/** What a spot's mark is called for a screen reader: the story, or how many there are and which. */
export function spotName({ stories }: Spot): string {
  if (stories.length > 1) return `${stories.length} news stories: ${andList(stories.map((s) => s.title))}`;
  return `${stories[0]!.title}, ${placeWhat({ what: "story", story: stories[0]! })}`;
}

/** The news on a picture map (#1639): a mark for each spot, the newest on top. `px` is a screen pixel in the picture's own; `puts` takes a tap that is placing a pin. */
export function NewsMarks({
  stories,
  image,
  px,
  chosen,
  onChoose,
  puts,
}: {
  stories: readonly MapStoryOut[];
  image: { width: number; height: number };
  px: number;
  chosen: Chosen | null;
  onChoose: (chosen: Chosen) => void;
  puts: (e: React.MouseEvent) => boolean;
}) {
  return storySpots(stories, image)
    .reverse()
    .map((spot) => {
      const { x, y, colour, ink, count, faded } = spotMark(spot);
      const on = chosen?.what === "story" && spot.stories.some((s) => s.id === chosen.id);
      const choose = () => onChoose({ what: "story", id: spot.id });
      return (
        <g
          key={spot.id}
          role="button"
          tabIndex={0}
          aria-label={spotName(spot)}
          aria-pressed={on}
          transform={`translate(${x * image.width},${y * image.height}) scale(${px})`}
          className="cursor-pointer focus:outline-none [&:focus-visible>circle]:stroke-parchment"
          onClick={(e) => {
            e.stopPropagation();
            if (!puts(e)) choose();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            choose();
          }}
        >
          <circle cx={0} cy={-MIDDLE} r={REACH} fill="transparent" stroke="transparent" strokeWidth={2} />
          <g opacity={faded && !on ? strength(faded) : undefined} data-colour={colour} className="pointer-events-none">
            <path d={PAGE} fill={colour} stroke={on ? "var(--color-gold)" : ink} strokeWidth={on ? 3 : 1.5} strokeLinejoin="round" />
            {count > 1 ? (
              <text x={0} y={-MIDDLE} style={{ font: BOLD }} textAnchor="middle" dominantBaseline="central" fill={ink}>
                {countText(count)}
              </text>
            ) : (
              <path d={PRINT} stroke={ink} strokeWidth={2} fill="none" />
            )}
          </g>
        </g>
      );
    });
}

/** The news's mark at the size of a line of text, in an agency's colour where it is one story's. */
export function NewsSwatch({ colour }: { colour?: string | null }) {
  const fill = colour ?? "var(--color-mist)";
  return (
    <svg aria-hidden width="16" height="16" viewBox="0 0 16 16" className="shrink-0">
      <rect x="2" y="2" width="12" height="12" rx="2" fill={fill} stroke="var(--color-parchment)" />
      <path d="M4.5,5.5H11.5M4.5,8H11.5M4.5,10.5H9" stroke={colour ? "var(--color-parchment)" : "var(--color-night)"} strokeWidth="1.2" />
    </svg>
  );
}

/**
 * The card a news mark opens (#1639): every story at that spot, the one chosen first, each
 * with its headline, agency and date, and the way to read it.
 */
export function StoriesCard({ stories, chosen, troupeId, staff, onClose }: { stories: readonly MapStoryOut[]; chosen: string; troupeId: string; staff: boolean; onClose: () => void }) {
  const { day } = useDates();
  const first = stories.filter((s) => s.id === chosen);
  const all = [...first, ...stories.filter((s) => s.id !== chosen)];
  const title = all.length === 1 ? all[0]!.title : `${all.length} news stories here`;
  return (
    <section aria-label={title} className="flex items-start gap-2 rounded-lg border border-ash bg-dusk p-3 text-sm text-parchment shadow-xl">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {all.length > 1 && <h3 className="font-display text-base text-gold">{title}</h3>}
        <ul className="flex flex-col divide-y divide-ash">
          {all.map((s) => {
            const Headline = all.length > 1 ? "h4" : "h3";
            const link = recordLink({ what: "story", story: s }, troupeId, staff)!;
            const state = dateWord(s);
            return (
              <li key={s.id} className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0">
                <Headline className="font-display text-base text-gold wrap-anywhere">{s.title}</Headline>
                <p className="flex items-center gap-1.5 text-mist">
                  <NewsSwatch colour={s.colour} />
                  <span className="min-w-0 wrap-anywhere">{s.agency}</span>
                </p>
                <p className="text-mist">
                  {storyDates(s, day)}
                  {state === "fading" && " (fading)"}
                </p>
                {staff && s.when !== "to_come" && !s.ends_on && <p className="text-mist">Doesn't fade: it stays on the map.</p>}
                <Link to={link.to} aria-label={`${link.label}: ${s.title}`} className="inline-flex min-h-11 items-center self-start text-gold underline hover:text-parchment">
                  {link.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
      <Button variant="ghost" className="-mt-1 -mr-1 min-h-11 min-w-11 px-0 text-xl" aria-label="Close" title="Close" onClick={onClose}>
        ×
      </Button>
    </section>
  );
}
