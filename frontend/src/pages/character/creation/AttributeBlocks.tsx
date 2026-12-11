import { useState, type ReactNode } from "react";
import type { TraitOut } from "../../../api/types";
import { useClanName } from "../../../components/ClanNames";
import { CardHeading } from "../../../components/Headings";
import { Segmented } from "../../../components/Segmented";
import type { RatingBar } from "./DotGrid";
import { left, rank, type Allowed, type Picks } from "./logic";
import { listed } from "./notices";

/**
 * The Attributes & focuses step (#1422): a block for each attribute, holding its rank and
 * its focus picks, "Physical · 7 · Focus: Dexterity", stacked on a phone. The rank is a
 * `Segmented` row, one for each rating the rules give (7, 5 and 3); choosing a rank
 * another attribute holds swaps the two, or leaves that one without a rank where it
 * can't go (Childlike's Physical at 7), saying so. A rank the rules refuse is greyed,
 * with why under the block. `focus` gives what goes under each attribute: its focus
 * slots, with any focus merits give, or why it has none (Stolen Potential).
 */
export function AttributeBlocks({
  traits,
  allowed,
  picks,
  onChange,
  unavailable = {},
  why,
  barredAt = {},
  marks = {},
  bought = new Set(),
  focus,
}: {
  traits: TraitOut[];
  allowed: Allowed;
  picks: Picks;
  onChange: (picks: Picks) => void;
  /** Attributes the rules do not allow at all, and why. */
  unavailable?: Record<string, string>;
  /** More on why one is refused: the traits it is because of, and where they are. */
  why?: (name: string) => ReactNode;
  /** Ranks an attribute cannot take, and why. */
  barredAt?: Record<string, RatingBar[]>;
  /** Ranks kept where they no longer fit, and what to do. */
  marks?: Record<string, string>;
  /** Attributes with dots bought on top: their rank can't change until those are undone. */
  bought?: Set<string>;
  focus: (attribute: string) => ReactNode;
}) {
  const named = useClanName();
  // What a tap did that wasn't asked for (another attribute left without a rank), in the block tapped.
  const [said, setSaid] = useState<{ name: string; text: string } | null>(null);
  // The ranks the rules give, and any one held that they no longer do.
  const ratings = [...new Set([...Object.keys(allowed).map(Number), ...Object.values(picks)])].sort((a, b) => b - a);
  const fitsAt = (name: string, rating: number) => !unavailable[name] && !(barredAt[name] ?? []).some((b) => b.ratings.includes(rating));
  const open = Object.keys(allowed)
    .map(Number)
    .sort((a, b) => b - a)
    .filter((r) => left(picks, allowed, r) > 0);

  const tap = (name: string, rating: number) => {
    const from = picks[name];
    const done = rank(picks, allowed, name, rating, fitsAt);
    if (done.picks === picks) return;
    const holder = done.holder && named(done.holder);
    setSaid(
      done.how !== "off"
        ? null
        : from !== undefined
          ? { name, text: `${holder} can't go at ${from}, so it is left without a rank, and ${from} is open.` }
          : { name, text: `${holder} gives up ${rating} and is left without a rank: choose one for it.` },
    );
    onChange(done.picks);
  };

  return (
    <div className="flex flex-col gap-3">
      {traits.map((t) => {
        const at = picks[t.name];
        const ranked = at !== undefined;
        const locked = ranked && bought.has(t.name) ? `Undo the dots bought for ${named(t.name)} first.` : undefined;
        const refused = ranked ? undefined : unavailable[t.name];
        const bars = barredAt[t.name] ?? [];
        const stray = ranked && !(at in allowed);
        const mark = ranked ? marks[t.name] : undefined;
        return (
          <section key={t.name} aria-label={t.name} className="flex flex-col gap-2 rounded-md border border-ash bg-night/40 p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <CardHeading>{named(t.name)}</CardHeading>
                {t.description && <p className="mt-0.5 text-xs text-mist">{named(t.description)}</p>}
              </div>
              <Segmented
                label={`${t.name} rank`}
                value={at ?? null}
                className="shrink-0"
                options={ratings.map((r) => ({
                  value: r,
                  // Wide enough for a thumb, as well as tall enough.
                  label: <span className="inline-block min-w-4 text-center font-display text-base">{r}</span>,
                  disabled: at !== r && (!(r in allowed) || !!refused || !!locked || bars.some((b) => b.ratings.includes(r))),
                }))}
                onChange={(r) => tap(t.name, r)}
              />
            </div>
            {refused && (
              <p className="text-xs text-blood-bright">
                {named(refused)}
                {why?.(t.name)}
              </p>
            )}
            {bars.map((bar) => (
              <p key={bar.ratings.join(",")} className="text-xs text-blood-bright">
                Not at {bar.ratings.length > 1 ? `${bar.ratings.slice(0, -1).join(", ")} or ${bar.ratings.at(-1)}` : bar.ratings[0]}: {bar.note}
              </p>
            ))}
            {locked && <p className="text-xs text-mist">{locked}</p>}
            {(mark || stray) && <p className="text-xs text-blood-bright">{mark ? named(mark) : `No rank of ${at} now.`} Choose another rank for it.</p>}
            {said?.name === t.name && (
              <p className="text-xs text-mist" aria-live="polite">
                {said.text}
              </p>
            )}
            {focus(t.name)}
          </section>
        );
      })}
      <p className="text-sm text-mist" aria-live="polite">
        {open.length > 0 ? `Still to rank: ${listed(open.map(String))}.` : null}
      </p>
    </div>
  );
}
