import { useMemo, useState, type ReactNode } from "react";
import { withClanNames } from "../../../clanNames";
import { useClanName } from "../../../components/ClanNames";
import { HouseMark, HouseSummary } from "../../../components/HouseMark";
import type { TraitOut } from "../../../api/types";
import { Badge, Input, Select } from "../../../components/ui";
import { applyFilter, filterChoices } from "../traitFilter";
import { detailAsked, detailNeed, isRepeatable, onceOnly } from "../fields";
import { ChoiceSelect } from "../ChoiceSelect";
import { addCopy, canTapDots, clear, fieldProblems, keysOf, traitOf, nextCopy, pastBudgetText, pointsText, spent, tapDots, togglePoints, type Picks } from "./logic";
import { HouseWording } from "../../../components/TroupeChange";
import { bookSummary } from "../../../houseWording";
import { AboutButton, AboutTrait, hasAbout } from "../../../components/AboutTrait";
import { CardHeading, SectionLabel } from "../../../components/Headings";
import { Copies } from "./Copies";

// Long lists get a search box.
const SEARCH_FROM = 12;

function useFiltered(traits: TraitOut[], picks: Picks) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const picked = new Set(Object.keys(picks).map(traitOf));
    return traits.filter((t) => !q || withClanNames(t.name).toLowerCase().includes(q) || picked.has(t.name));
  }, [traits, picks, query]);
  return { query, setQuery, shown };
}

/** Holds the counters in view while a long list scrolls under them (on a phone, the page). */
const STICKY = "sticky top-safe z-10 -mx-2 bg-dusk/95 px-2 py-2 backdrop-blur";

/** Ratings at which a trait cannot be picked, and why: Generation 2 for a Thin Blooded vampire. */
export type RatingBar = { ratings: number[]; note: ReactNode };

/** A trait a merit gives, held without a pick: the dots it has, and a line saying whose they are. */
export type Held = { rating: number; text: string };

/**
 * Every trait in a category, each with a row of dots, sharing out a budget of
 * dots (a ghoul's 5 discipline dots), as many on a trait as it likes. Tap a dot
 * to set that rating; tap it again, or Clear, to take it back. Picks at set
 * ratings (a vampire's skills) are slots instead (Slots.tsx).
 */
export function DotGrid({
  title,
  traits,
  picks,
  onChange,
  tag,
  showTitle = true,
  sections,
  details = {},
  onDetail,
  unavailable = {},
  marks = {},
  why,
  barredAt = {},
  held = {},
  budget,
  splat,
}: {
  title: string;
  showTitle?: boolean;
  /** The rule set's splat: a discipline's row says what each dot's power is. */
  splat?: string;
  /** Split the rows under headings, such as skills by attribute. Traits no
   * section claims go last, under "Other". */
  sections?: { order: string[]; of: (trait: TraitOut) => string | null | undefined };
  traits: TraitOut[];
  picks: Picks;
  onChange: (picks: Picks) => void;
  tag?: (trait: TraitOut) => string | null;
  /** The field each picked Crafts, Performance or Science is for, by pick (see logic's `copyKey`). */
  details?: Record<string, string>;
  onDetail?: (name: string, detail: string) => void;
  /** Traits the rules do not allow this character, and why. */
  unavailable?: Record<string, string>;
  /** Picks kept where they no longer fit, and what to do (a starting dot on a
   * discipline that is no longer in-clan): marked on their row, never dropped. */
  marks?: Record<string, string>;
  /** More on why a trait is refused: the traits it is because of, and where they are. */
  why?: (name: string) => ReactNode;
  /** Ratings a trait cannot be picked at, by trait: the dots are greyed and the reason shown. */
  barredAt?: Record<string, RatingBar[]>;
  /** Traits merits give, held without a pick (a focus, Diva's Fame 2): shown filled, and no pick goes on them. */
  held?: Record<string, Held>;
  /** The dots to share out, up to `max` on one trait; those left are saved for later. */
  budget: { dots: number; max: number };
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (name: string) => {
    const next = new Set(open);
    if (!next.delete(name)) next.add(name);
    setOpen(next);
  };
  const maxDots = budget.max;
  const pickableAt = (dot: number) => dot <= budget.max;
  const tappable = (key: string, dot: number) => canTapDots(picks, budget.dots, key, dot);
  const { query, setQuery, shown } = useFiltered(traits, picks);
  const named = useClanName();
  const groups: [string | null, TraitOut[]][] = sections
    ? [...sections.order, "Other"]
        .map((h): [string, TraitOut[]] => [
          h,
          shown.filter((t) => (h === "Other" ? !sections.order.includes(sections.of(t) ?? "") : sections.of(t) === h)),
        ])
        .filter(([, ts]) => ts.length > 0)
    : [[null, shown]];
  // Another field of a skill (Performance: Dance beside Singing), added but not yet tapped.
  const [added, setAdded] = useState<string[]>([]);
  // The field box to focus when it appears: the one just tapped or added.
  const [focus, setFocus] = useState<string | null>(null);
  const problems = onDetail ? fieldProblems(picks, details, (name) => detailNeed(traits.find((t) => t.name === name))) : {};

  /** One row of dots, for a trait or for one more field of it (`key` then names that field's pick). */
  const line = (trait: TraitOut, key: string) => {
    const copy = key !== trait.name;
    const rating = picks[key] ?? 0;
    const label = copy ? null : tag?.(trait);
    const barred = rating || copy ? undefined : unavailable[trait.name];
    const gift = rating || copy ? undefined : held[trait.name];
    const bars = copy ? [] : (barredAt[trait.name] ?? []);
    const marked = rating && !copy ? marks[trait.name] : undefined;
    const about = !copy && hasAbout(trait, splat) ? `about-${title}-${trait.name}`.replace(/\W+/g, "-") : undefined;
    const shown = open.has(trait.name);
    const need = detailNeed(trait);
    const fielded = need && onDetail && (rating > 0 || copy);
    const remove = () => {
      onChange(clear(picks, key));
      setAdded(added.filter((k) => k !== key));
    };
    return (
      <div key={key} className={copy ? "mt-1.5" : undefined}>
        {/* Wraps when the dots don't fit beside the name (a touch screen's bigger dots), keeping them to the right. */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            {about ? (
              <AboutButton name={named(trait.name)} open={shown} controls={about} onToggle={() => toggle(trait.name)} className="-ml-1" />
            ) : (
              <span className="w-6 pointer-coarse:w-9" aria-hidden />
            )}
            <span className={rating ? "text-parchment" : barred ? "text-line" : "text-mist"}>{named(trait.name)}</span>
            {label && <span className="text-xs text-gold">{label}</span>}
            {fielded && (
              <Input
                aria-label={`${key} ${need.kind}`}
                placeholder={need.placeholder}
                autoFocus={focus === key}
                value={details[key] ?? ""}
                onChange={(e) => onDetail(key, e.target.value)}
                className="h-8 w-40 py-0"
              />
            )}
          </span>
          <span className="ml-auto flex flex-wrap items-center justify-end gap-0.5 pointer-coarse:gap-1.5">
            {Array.from({ length: maxDots }, (_, i) => i + 1).map((dot) => {
              const pickable = pickableAt(dot);
              const clashes = picks[key] !== dot && bars.some((b) => b.ratings.includes(dot));
              const enabled = pickable && !barred && !gift && !clashes && tappable(key, dot);
              const filled = dot <= (rating || gift?.rating || 0);
              return (
                <button
                  key={dot}
                  type="button"
                  aria-label={`${key} ${dot}`}
                  aria-pressed={rating === dot}
                  disabled={!enabled}
                  onClick={() => {
                    if (!rating && need) setFocus(key);
                    onChange(tapDots(picks, budget.dots, key, dot));
                  }}
                  className={[
                    "grid h-8 w-7 place-items-center rounded text-lg leading-none pointer-coarse:h-10 pointer-coarse:w-10",
                    pickable ? "hover:bg-ash" : "cursor-default",
                    // Greyed, but still seen: line is 3:1 on the card, where ash would all but vanish.
                    filled ? "text-blood-bright" : !pickable ? "text-ash" : enabled ? "text-mist" : "text-line",
                  ].join(" ")}
                >
                  {filled ? "●" : pickable ? "○" : "·"}
                </button>
              );
            })}
            {/* Kept in place when hidden, so every row's dots line up. */}
            <button
              type="button"
              aria-label={`Clear ${key}`}
              disabled={!rating && !copy}
              onClick={remove}
              className={`ml-1 h-8 rounded px-2 text-xs text-mist hover:bg-ash hover:text-parchment pointer-coarse:ml-3 pointer-coarse:h-10 ${rating || copy ? "" : "invisible"}`}
            >
              Clear
            </button>
          </span>
        </div>
        {barred && (
          <p className="mt-0.5 pl-6 text-xs text-blood-bright">
            {named(barred)}
            {why?.(trait.name)}
          </p>
        )}
        {gift && <p className="mt-0.5 pl-6 text-xs text-gold">{gift.text}</p>}
        {bars.map((bar) => (
          <p key={bar.ratings.join(",")} className="mt-0.5 pl-6 text-xs text-blood-bright">
            Not at {bar.ratings.length > 1 ? `${bar.ratings.slice(0, -1).join(", ")} or ${bar.ratings.at(-1)}` : bar.ratings[0]}: {bar.note}
          </p>
        ))}
        {marked && <p className="mt-0.5 pl-6 text-xs text-blood-bright">{named(marked)} Clear it and place it on another.</p>}
        {problems[key] && <p className="mt-0.5 pl-6 text-xs text-blood-bright">{problems[key].message}</p>}
        {/* For a discipline, what each dot it can take here gives. */}
        {about && shown && <AboutTrait id={about} trait={trait} splat={splat} to={budget.max} className="mt-1 pl-6" />}
      </div>
    );
  };

  const row = (trait: TraitOut) => {
    const need = detailNeed(trait);
    const fields = need && onDetail;
    const copies = fields
      ? [...new Set([...keysOf(picks, trait.name), ...added.filter((k) => traitOf(k) === trait.name)])].filter((k) => k !== trait.name)
      : [];
    const more = () => {
      const key = nextCopy([...Object.keys(picks), ...added], trait.name);
      setAdded([...added, key]);
      setFocus(key);
    };
    return (
      <li key={trait.name} className="py-1.5">
        {line(trait, trait.name)}
        {copies.map((key) => line(trait, key))}
        {fields && keysOf(picks, trait.name).length > 0 && (
          <button type="button" onClick={more} className="mt-1 ml-6 text-xs text-gold underline hover:text-parchment">
            {need.another}
          </button>
        )}
      </li>
    );
  };

  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <div className={`flex flex-wrap items-center justify-between gap-2 ${STICKY}`}>
        {showTitle ? <CardHeading>{title}</CardHeading> : <span />}
        <DotsLeft title={title} budget={budget.dots} used={spent(picks)} />
      </div>
      {traits.length >= SEARCH_FROM && (
        <Input aria-label={`Search ${title}`} placeholder="Search…" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {groups.map(([heading, traitsIn]) => (
        <div key={heading ?? "all"}>
          {heading && <SectionLabel as="h4" className="mt-2 mb-1">{heading}</SectionLabel>}
          <ul className="divide-y divide-ash/60">{traitsIn.map(row)}</ul>
        </div>
      ))}
    </section>
  );
}

/** How much of a budget of dots is placed, and what is saved for later. */
function DotsLeft({ title, budget, used }: { title: string; budget: number; used: number }) {
  const saved = budget - used;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={`${title} dots placed`}>
      <li>
        <Badge tone={saved < 0 ? "blood" : "mist"}>
          {used} of {budget} placed
        </Badge>
      </li>
      {saved > 0 && (
        <li>
          <Badge tone="gold">{saved} saved for later</Badge>
        </li>
      )}
    </ul>
  );
}

/** Merits or flaws: tick traits against a budget of points. */
const NO_FIELDS = new Set<string>();

export function PointsList({
  title,
  traits,
  budget,
  picks,
  onChange,
  unavailable = {},
  barred,
  quick = [],
  details = {},
  onDetail,
  why,
  under,
  given,
  givenPoints = 0,
  fields = NO_FIELDS,
  pastBudget = false,
}: {
  title: string;
  traits: TraitOut[];
  budget: number;
  /** Picks may go past the budget (flaws, with the Storyteller's OK), giving nothing more. */
  pastBudget?: boolean;
  picks: Picks;
  onChange: (picks: Picks) => void;
  /** Traits the rules do not allow this character with these picks, and why. */
  unavailable?: Record<string, string>;
  /** What no choice here could allow: left out of "What this character can take". */
  barred?: Record<string, string>;
  /** One-tap filters: the character's clan and sect. */
  quick?: { value: string; label: string }[];
  /** The choice made for picks that grant something chosen (Personal Cult: which background). */
  details?: Record<string, string>;
  onDetail?: (name: string, detail: string) => void;
  /** More on why a trait is refused: the earlier pick it is refused for. */
  why?: (name: string) => ReactNode;
  /** What a ticked one asks for next, shown under it (Vestiges of Greatness: its in-clan choice). */
  under?: (name: string) => ReactNode;
  /** Merits held from the budget that are not picks (the clan's), shown first, and their points. */
  given?: ReactNode;
  givenPoints?: number;
  /** Skills bought once per field: a choice of one asks for the field too (Artist's Blessing). */
  fields?: Set<string>;
}) {
  const filterable = traits.some((t) => t.kind || t.requirement);
  const [filter, setFilter] = useState("can");
  // Ticked, under its own name or as another copy of it ("Thaumaturgic Expertise #2").
  const picked = (name: string) => keysOf(picks, name).length > 0;
  // Picks stay listed whatever the filter, so they can be unticked.
  const filtered = filterable ? applyFilter(traits, filter, barred ?? unavailable) : traits;
  const listed = filtered.concat(traits.filter((t) => picked(t.name) && !filtered.includes(t)));
  const { query, setQuery, shown } = useFiltered(listed, picks);
  const named = useClanName();
  const used = spent(picks) + givenPoints;
  // Every one is listed, picks first: the filter, quick picks and search narrow it (#310).
  const visible = query.trim() ? shown : shown.filter((t) => picked(t.name)).concat(shown.filter((t) => !picked(t.name)));

  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <div className={`flex flex-col gap-2 ${STICKY}`}>
        <div className="flex items-center justify-between gap-2">
          <CardHeading>{title}</CardHeading>
          <Badge tone={used < budget ? "gold" : "mist"}>{pointsText(used, budget, pastBudget)}</Badge>
        </div>
        <div className="h-1.5 overflow-hidden rounded bg-ash">
          <div className="h-full bg-gold" style={{ width: `${Math.min(100, (100 * used) / budget)}%` }} />
        </div>
        {pastBudget && <p className="text-xs text-mist">{pastBudgetText(title, budget)}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {filterable && <QuickPicks picks={quick} filter={filter} onFilter={setFilter} title={title} />}
        {filterable && (
          <Select aria-label={`Show ${title}`} value={filter} onChange={(e) => setFilter(e.target.value)} className="w-auto">
            {filterChoices(traits, true).map((choice) => (
              <option key={choice.value} value={choice.value}>
                {named(choice.label)}
              </option>
            ))}
          </Select>
        )}
        <Input
          aria-label={`Search ${title}`}
          placeholder={`Search ${listed.length} ${title.toLowerCase()}…`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="min-w-40 flex-1"
        />
      </div>
      {given}
      <ul className="flex flex-col gap-1">
        {visible.map((t) => {
          const points = t.fixed_rating ?? 1;
          const copies = keysOf(picks, t.name);
          const chosen = copies.length > 0;
          const barred = chosen ? undefined : unavailable[t.name];
          const affordable = chosen || ((pastBudget || used + points <= budget) && !barred);
          const taken = (key: string) =>
            copies
              .filter((k) => k !== key)
              .map((k) => (details[k] ?? "").trim())
              .filter(Boolean);
          const twice = (key: string, n: number) => !!(details[key] ?? "").trim() && copies.slice(0, n).some((k) => (details[k] ?? "").trim() === (details[key] ?? "").trim());
          const once = chosen ? onceOnly(t) : null;
          // Taken, and the rules let it be taken again, each copy for another path or skill
          // (#1434): each copy on its own line, as on every step's "From merits" (#1452).
          if (chosen && isRepeatable(t) && onDetail)
            return (
              <li key={t.name} className="rounded bg-ash/60 px-2 py-1.5">
                <Copies
                  name={named(t.name)}
                  about={
                    <>
                      <span className="text-gold">({points})</span>
                      {t.requirement && <span className="ml-2 text-xs text-mist">{named(t.requirement)}</span>}
                      {t.house && <HouseMark label={t.house.label} />}
                    </>
                  }
                  points={points}
                  copies={copies.map((key) => ({ key, detail: details[key] ?? "" }))}
                  choices={t.choices}
                  fields={fields}
                  asks={t.detail_asks}
                  placeholder={(detailNeed(t) ?? detailAsked(t))?.placeholder}
                  left={pastBudget ? null : budget - used}
                  refused={unavailable[t.name] && named(unavailable[t.name])}
                  onAdd={(detail) => {
                    const added = addCopy(picks, pastBudget ? Infinity : budget - givenPoints, t.name, points);
                    if (!added.key) return;
                    onChange(added.picks);
                    onDetail(added.key, detail);
                  }}
                  onRemove={(copy) => onChange(clear(picks, copy.key))}
                  detail={({ key }, n) =>
                    t.choices ? (
                      <ChoiceSelect
                        label={n === 0 ? `${named(t.name)}: which?` : `${named(t.name)} ${n + 1}: which?`}
                        placeholder="Which?"
                        className="h-8 py-0"
                        choices={t.choices}
                        fields={fields}
                        value={details[key] ?? ""}
                        onChange={(detail) => onDetail(key, detail)}
                        taken={taken(key)}
                      />
                    ) : (
                      <Input
                        aria-label={n === 0 ? `${named(t.name)}: ${t.detail_asks ?? "detail"}` : `${named(t.name)} ${n + 1}: ${t.detail_asks ?? "detail"}`}
                        placeholder={(detailNeed(t) ?? detailAsked(t))?.placeholder}
                        value={details[key] ?? ""}
                        onChange={(e) => onDetail(key, e.target.value)}
                        className="h-8 w-48 py-0"
                      />
                    )
                  }
                  under={({ key }, n) => twice(key, n) && <p className="pl-4 text-xs text-blood-bright">Picked already for that; give this one another.</p>}
                />
                {under?.(t.name)}
              </li>
            );
          return (
            <li key={t.name}>
              <label className={`flex items-start gap-2 rounded px-2 py-1.5 text-sm ${chosen ? "bg-ash/60" : "hover:bg-ash/40"} ${affordable ? "" : "opacity-40"}`}>
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={chosen}
                  disabled={!affordable}
                  onChange={() => onChange(togglePoints(picks, pastBudget ? Infinity : budget - givenPoints, t.name, points))}
                />
                <span className="min-w-0">
                  <span className="text-parchment">{named(t.name)}</span> <span className="text-gold">({points})</span>
                  {t.requirement && <span className="ml-2 text-xs text-mist">{named(t.requirement)}</span>}
                  {t.house && <HouseMark label={t.house.label} />}
                  {barred && <span className="mt-0.5 block text-xs text-blood-bright">{named(barred)}</span>}
                  {barred && why?.(t.name) && <span className="mt-0.5 block text-xs text-mist">{why(t.name)}</span>}
                  {/* Each copy of one taken more than once names its own (#1434). */}
                  {chosen &&
                    t.choices &&
                    onDetail &&
                    copies.map((key, n) => (
                      <span key={key} className="mt-1 flex flex-wrap items-center gap-2">
                        <ChoiceSelect
                          label={n === 0 ? `${named(t.name)}: which?` : `${named(t.name)} ${n + 1}: which?`}
                          placeholder="Which?"
                          className="h-8 py-0"
                          choices={t.choices!}
                          fields={fields}
                          value={details[key] ?? ""}
                          onChange={(detail) => onDetail(key, detail)}
                          taken={taken(key)}
                        />
                      </span>
                    ))}
                  {/* One whose effect turns on a particular names it as it is ticked: whom Intolerance is of.
                      One that asks without needing it (Infernal Power's gift) may (#1412). */}
                  {chosen &&
                    !t.choices &&
                    t.detail_asks &&
                    onDetail &&
                    copies.map((key, n) => (
                      <span key={key} className="mt-1 flex flex-wrap items-center gap-2 text-xs text-mist">
                        {t.detail_asks}
                        <Input
                          aria-label={n === 0 ? `${named(t.name)}: ${t.detail_asks ?? "detail"}` : `${named(t.name)} ${n + 1}: ${t.detail_asks ?? "detail"}`}
                          placeholder={(detailNeed(t) ?? detailAsked(t))?.placeholder}
                          value={details[key] ?? ""}
                          onChange={(e) => onDetail(key, e.target.value)}
                          className="h-8 w-48 py-0"
                        />
                        {twice(key, n) && <span className="text-blood-bright">Picked already for that; give this one another.</span>}
                      </span>
                    ))}
                  {once && <span className="mt-0.5 block text-xs text-mist">{once}</span>}
                  {bookSummary(t.description, t.changed) && <span className="mt-0.5 block text-xs text-mist">{named(t.description)}</span>}
                  <HouseWording change={t.changed} className="mt-1 text-xs" />
                  <HouseSummary summary={t.house?.summary} />
                </span>
              </label>
              {chosen && under?.(t.name)}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Buttons for the character's own clan and sect; tapping the one in use goes back to "can take". */
export function QuickPicks({
  picks,
  filter,
  onFilter,
  title,
}: {
  picks: { value: string; label: string }[];
  filter: string;
  onFilter: (filter: string) => void;
  title: string;
}) {
  const named = useClanName();
  if (!picks.length) return null;
  return (
    <div role="group" aria-label={`Quick picks for ${title}`} className="flex flex-wrap items-center gap-1.5">
      {picks.map((p) => {
        const on = filter === p.value;
        return (
          <button
            key={p.value}
            type="button"
            aria-pressed={on}
            onClick={() => onFilter(on ? "can" : p.value)}
            className={`h-10 rounded-full border px-3 text-sm ${on ? "border-gold bg-gold/15 text-gold" : "border-ash text-mist hover:border-mist hover:text-parchment"}`}
          >
            {named(p.label)} {title.toLowerCase()}
          </button>
        );
      })}
    </div>
  );
}
