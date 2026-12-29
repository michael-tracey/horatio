import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { CatalogueOut, CharacterOut, SheetTraitOut, TraitOut } from "../../api/types";
import { withClanNames } from "../../clanNames";
import { useClanName } from "../../components/ClanNames";
import { HouseMark } from "../../components/HouseMark";
import { ChoiceBox, type BoxChoice } from "../../components/ChoiceBox";
import { Button, ErrorText, Field, Input, Loading, Notice, Select } from "../../components/ui";
import { AskStaff } from "./AskStaff";
import type { CartLine, Exception } from "./cart";
import { foundElsewhere, shownChips, useBarred, useChoices, whyNot } from "./choices";
import { QuickPicks } from "./creation/DotGrid";
import { detailAsked, detailNeed, fieldSkills, isInstance, isRepeatable, onceOnly, takenDetails } from "./fields";
import { ChoiceSelect } from "./ChoiceSelect";
import { FreeChoicesFields } from "./FreeChoices";
import { later, sayable, summary, toSend, type FreePick } from "./freeChoices";
import { rulesLink } from "../rules/rulesBrowser";
import { ruleLink } from "../troupe/writtenRules";
import { rulesTroupe } from "./rules";
import { useTeacherOptions } from "./TeacherPicker";
import { applyFilter, byKind, countOf, filterChoices, quickPicks } from "./traitFilter";
import { CategoryMark, HouseWording } from "../../components/TroupeChange";
import { bookSummary } from "../../houseWording";
import { DisciplineDots } from "../../components/AboutTrait";
import { useLoaded } from "../../loaded";

/** A new trait for the cart. */
export type NewTrait = {
  category: string;
  name: string;
  detail: string;
  rating: number;
  teacher: string;
  fixed: boolean;
  exception?: Exception;
  /** The free traits chosen with a merit that gives some (see FreeChoices), and them in words. */
  picks?: FreePick[];
  picked?: string;
};

/**
 * Add a trait to one part of the sheet: pick a category from its chips, then from
 * the explaining drop-down (ChoiceBox) of what the character can take there (or
 * everything), see what it costs (priced as it is chosen), and put it in the cart.
 * Traits the rules would refuse are left out, with the commonest reasons under the
 * list; one searched for is greyed out with its reason, and staff can be asked for it.
 * What the character can take counts the cart.
 */
export function AddTraitPanel({
  character,
  catalogue,
  categories,
  held,
  lines,
  initial,
  pick,
  onAdd,
  onClose,
}: {
  character: CharacterOut;
  catalogue: CatalogueOut;
  /** Category keys this part of the sheet adds to. */
  categories: string[];
  held: SheetTraitOut[];
  /** The cart, which the lists are judged with. */
  lines: CartLine[];
  /** The category to open on; the first if not given. */
  initial?: string;
  /** A trait of it to open on, chosen ("Buy another Retainer"). */
  pick?: string;
  onAdd: (trait: NewTrait) => void;
  onClose: () => void;
}) {
  const [category, setCategory] = useState(initial ?? categories[0] ?? "");
  // What is typed in the search, for what "can take" leaves out and what other categories hold.
  const [query, setQuery] = useState("");
  const leftOutId = useId();
  const named = useClanName();
  const [filter, setFilter] = useState("can");
  const [name, setName] = useState(pick ?? "");
  const [detail, setDetail] = useState("");
  const [rating, setRating] = useState(1);
  const [teacher, setTeacher] = useState("");
  const [picks, setPicks] = useState<FreePick[]>([]);
  // A trait the rules refuse, asked of staff as an exception.
  const [asking, setAsking] = useState<TraitOut | null>(null);
  const cat = catalogue.categories.find((c) => c.key === category);
  const choices = useChoices(character.id, catalogue, categories, held, lines);
  const current = choices.find((c) => c.key === category);
  const all = current?.traits ?? [];
  const filterable = byKind(all);
  // A merit its own words allow once only stays listed once held, greyed with why and
  // its page (Thaumaturgically Gifted, Vol. II Issue 1 p. 27; #1434).
  const once: Record<string, string> = Object.fromEntries(
    all.filter((t) => onceOnly(t) && held.some((h) => h.category === category && h.name === t.name && h.rating !== 0)).map((t) => [t.name, `Taken already. ${onceOnly(t)}`]),
  );
  const unavailable = { ...(current?.refused ?? {}), ...once };
  // Held once, unless each is bought on its own with its own name (Retainers), or it may
  // be taken again for another path or skill (Thaumaturgic Expertise, #1434).
  const repeats = (name: string) => isRepeatable(all.find((t) => t.name === name));
  const mine = new Set(
    held.filter((h) => h.category === category && !h.detail && !isInstance(catalogue, h.category, h.name) && !repeats(h.name) && !(h.name in once)).map((h) => h.name),
  );
  const q = query.trim().toLowerCase();
  const barred = useBarred(character.id, current);
  // The list waits for the checks it is judged by, so no row shows as one to take and
  // then greys or moves under "you can't" as a tap lands on it (#1032).
  const judged = !!current?.ready && (filter !== "can" || barred !== undefined);
  const shown = judged ? applyFilter(all, filter, { ...barred, ...once }).filter((t) => !mine.has(t.name)) : [];
  // Either name finds the clan stored as Assamite (#430).
  const matches = (t: TraitOut) => !q || withClanNames(t.name).toLowerCase().includes(q);
  const matching = shown.filter(matches);
  // What "can take" leaves out: counted with why under the list, and greyed with the
  // reason, after what can be taken, for a search that names one.
  const taking = new Set(shown);
  const cannot = filter === "can" && judged ? all.filter((t) => !mine.has(t.name) && !taking.has(t)) : [];
  const rows = q ? [...shown, ...cannot.filter(matches)] : shown;
  const leftOut = q ? 0 : cannot.length;
  const reasons = leftOut > 0 ? whyNot(cannot.map((t) => t.name), unavailable, { ...current?.general, ...once }) : [];
  const said = reasons.slice(0, REASONS_SAID);
  const unsaid = leftOut - said.reduce((sum, r) => sum + r.count, 0);
  // Nothing here: perhaps it lives in another category.
  const elsewhere = judged && matching.length === 0 ? foundElsewhere(choices, category, query, held).slice(0, 5) : [];
  const switchTo = (key: string, can = true) => {
    setCategory(key);
    setName("");
    setFilter(can ? "can" : "all");
  };
  const trait = all.find((t) => t.name === name);
  // Every one of the category, as the character's troupe plays it, to read about.
  const seeAll = rulesLink([category], rulesTroupe(character), character.splat, character.rules_sect);
  const fixed = trait?.fixed_rating ?? null;
  // Skills bought once per field, such as Performance: Singing (MET: VTM p. 92), and
  // a Retainer or identity, each bought with its own name (pp. 98-99, 104).
  const need = detailNeed(trait);
  // Or one that asks its detail without needing it: Infernal Power's gift (#1412).
  const asked = detailAsked(trait);
  // Another copy of one taken more than once is for something its others aren't for:
  // a second Thaumaturgic Expertise for another path (#1434).
  const taken = trait && isRepeatable(trait) ? takenDetails(category, trait.name, [...held, ...lines.flatMap((l) => (l.kind === "set" && l.to > 0 ? [l] : []))]) : [];
  const twice = !!detail.trim() && taken.includes(detail.trim());
  // After acceptance, discipline dots wait on the home troupe, who will want to know the teacher.
  const asksTeacher = category === "disciplines" && character.home_troupe_id !== null;
  // A merit that gives free traits the player chooses: choose them as it goes in.
  const free = useQuery({
    queryKey: ["free-choices", character.id, category, name],
    enabled: !!trait && !asking,
    queryFn: () =>
      unwrap(api.GET("/api/characters/{character_id}/free-choices", { params: { path: { character_id: character.id }, query: { category, name } } })),
  });
  const loaded = useLoaded(free);
  const offers = loaded.data ?? [];
  // Not added until they are known, or it would go in with none chosen (#576).
  const choicesKnown = loaded.data !== undefined;
  // One the rules ask for is chosen in the cart, where every way of buying dots meets.
  const learned = useTeacherOptions(character.id, asksTeacher && trait && !asking && rating >= 1 ? { category, name, detail: "", rating, current: 0 } : null);
  const body = { category, name, detail, rating: cat?.rated ? (fixed ?? rating) : null, teacher: asksTeacher && learned.data === null ? teacher : "" };
  const priced = !!trait && !!cat?.rated && !asking && (body.rating ?? 0) >= 1;
  const quote = useQuote(character.id, priced, body);
  // The chosen trait's form, under the box, is brought into view: on a phone it can be below the screen.
  const form = useRef<HTMLFormElement>(null);
  // Once it is listed, for one chosen as the panel opens.
  const listed = !!trait;
  useEffect(() => {
    if (name) form.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, [name, listed]);

  const choose = (t: TraitOut) => {
    setAsking(null);
    setName(t.name);
    setPicks([]);
    setDetail("");
    setRating(1);
  };
  const add = () => {
    onAdd({
      category,
      name,
      detail,
      rating: body.rating ?? 1,
      teacher: body.teacher,
      fixed: fixed !== null,
      ...(offers.length > 0 && picks.length > 0 ? { picks: toSend(picks), picked: summary(offers, picks) } : {}),
    });
    onClose();
  };

  // Under the list, in it: that it is still checking, where else a trait typed is, and what "can take" leaves out.
  const footer =
    !judged || elsewhere.length > 0 || rows.length === 0 || leftOut > 0 ? (
      <ul className="flex flex-col">
        {elsewhere.map((found) => (
          <li key={`${found.category.key}/${found.trait.name}`}>
            <button
              type="button"
              onClick={() => switchTo(found.category.key, found.canTake)}
              className="w-full rounded px-2 py-1.5 text-left text-sm text-mist hover:bg-ash/40 hover:text-parchment pointer-coarse:min-h-10"
            >
              Found in {found.category.name}: <span className="text-parchment">{named(found.trait.name)}</span>
            </button>
          </li>
        ))}
        {!judged && (
          <li>
            <Loading compact label={`Checking what ${character.name} can take…`} />
          </li>
        )}
        {judged && rows.length === 0 && elsewhere.length === 0 && leftOut === 0 && <li className="px-2 py-1.5 text-sm text-mist">Nothing matches.</li>}
        {leftOut > 0 && (
          <li id={leftOutId} className="px-2 py-1.5 text-xs text-mist">
            {matching.length > 0 ? `${leftOut} more you can't take: ` : `None you can take. ${leftOut} you can't: `}
            <button type="button" onClick={() => setFilter("all")} className="text-gold underline hover:text-parchment pointer-coarse:min-h-10">
              show
            </button>
            {/* Under the list and its button, so nothing to tap moves as they come. */}
            <ul aria-label="Why not" className="mt-1 flex flex-col gap-1">
              {said.map((r) => (
                <li key={r.reason} className="wrap-anywhere">
                  {reasons.length > 1 && <span className="text-parchment">{r.count}: </span>}
                  {named(r.reason)}
                </li>
              ))}
              {unsaid > 0 && (
                <li>
                  <span className="text-parchment">{unsaid}: </span>
                  for other reasons.
                </li>
              )}
            </ul>
          </li>
        )}
      </ul>
    ) : null;

  return (
    <div className="mb-4 flex flex-col gap-3 rounded-md border border-ash bg-night/40 p-3">
      {categories.length > 1 && (
        <CategoryChips
          label="Categories"
          tabs={shownChips(choices, category).map((c) => ({ key: c.key, label: c.name, count: c.ready ? c.canTake.length : undefined }))}
          value={category}
          onChange={(key) => switchTo(key)}
        />
      )}
      <div className="flex flex-wrap gap-2">
        {filterable && <QuickPicks picks={quickPicks(all, held)} filter={filter} onFilter={setFilter} title={cat?.name ?? ""} />}
        <Select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value)} className="w-auto">
          {filterChoices(all, true).map((choice) => (
            <option key={choice.value} value={choice.value}>
              {named(choice.label)}
            </option>
          ))}
        </Select>
        <ChoiceBox
          label={`Search ${cat?.name ?? ""}`}
          placeholder={judged ? `Search ${countOf(shown.length, cat?.name ?? "")}${filter === "can" ? " you can take" : ""}…` : `Search ${cat?.name ?? ""}…`}
          value={trait?.name}
          choices={rows.map(
            (t): BoxChoice => ({
              value: t.name,
              label: t.name,
              trait: t,
              disabled: !!unavailable[t.name],
              note: unavailable[t.name],
              offer: unavailable[t.name] ? undefined : current?.opened?.[t.name],
              hint: (
                <>
                  {t.fixed_rating ? <span className="text-gold">({t.fixed_rating})</span> : null}
                  {t.requirement && <span className={t.fixed_rating ? "ml-2" : undefined}>{named(t.requirement)}</span>}
                  {t.house && <HouseMark label={t.house.label} />}
                </>
              ),
              action:
                unavailable[t.name] && character.home_troupe_id && !(t.name in once)
                  ? {
                      label: "Ask staff",
                      run: () => {
                        setName("");
                        setAsking(t);
                      },
                    }
                  : undefined,
              // For a discipline, the power its next dot gives.
              dots: { from: (held.find((h) => h.category === t.category && h.name === t.name)?.rating ?? 0) + 1 },
            }),
          )}
          onChoose={(chosen) => {
            const t = all.find((x) => x.name === chosen);
            if (t) choose(t);
          }}
          onType={setQuery}
          splat={character.splat}
          troupeId={rulesTroupe(character)}
          empty={null}
          footer={footer}
          aria-describedby={leftOut > 0 ? leftOutId : undefined}
          className="min-w-40 flex-1"
        />
      </div>
      {seeAll && (
        <Link to={seeAll} className="self-start text-xs text-mist underline hover:text-parchment">
          See all {cat?.name.toLowerCase() ?? "of them"} in the rules
        </Link>
      )}
      {asking && (
        <AskStaff
          key={asking.name}
          name={asking.name}
          refusal={unavailable[asking.name] ?? ""}
          trait={asking}
          fields={fieldSkills(catalogue)}
          rated={!!cat?.rated}
          maxRating={cat?.max_rating}
          onCancel={() => setAsking(null)}
          onAsk={(exception, chosen) => {
            onAdd({ category, name: asking.name, ...chosen, teacher: "", fixed: asking.fixed_rating != null, exception });
            onClose();
          }}
        />
      )}
      {trait && (
        <form
          ref={form}
          className="flex scroll-mb-20 flex-col gap-3 border-t border-ash pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <p className="text-sm text-parchment">
            {named(trait.name)}
            <CategoryMark change={trait.changed} />
          </p>
          {bookSummary(trait.description, trait.changed) && <p className="text-xs leading-relaxed text-mist">{named(trait.description)}</p>}
          <HouseWording change={trait.changed} />
          {/* The powers the dots chosen would give. */}
          {category === "disciplines" && (
            <div className="text-xs leading-relaxed text-mist">
              <DisciplineDots splat={character.splat} discipline={trait.name} from={1} to={Math.max(1, fixed ?? rating)} />
            </div>
          )}
          {trait.house_rule && <Notice>House rule: {trait.house_rule}</Notice>}
          {!!trait.written_rules?.length && rulesTroupe(character) && (
            <p className="text-xs text-mist">
              House rules about it:{" "}
              {trait.written_rules.map((w, n) => (
                <span key={w.id}>
                  {n > 0 && ", "}
                  <Link to={ruleLink(rulesTroupe(character)!, w.id)} className="underline hover:text-parchment">
                    {w.title}
                  </Link>
                </span>
              ))}
            </p>
          )}
          {trait.choices ? (
            <Field label="Which?" hint={`${named(trait.name)} gives one of these.`}>
              <ChoiceSelect label="Which?" required choices={trait.choices} fields={fieldSkills(catalogue)} value={detail} onChange={setDetail} taken={taken} />
            </Field>
          ) : (
            <Field label={need?.label ?? asked?.label ?? "Detail"} hint={need?.hint ?? asked?.hint ?? "Optional: a specialisation, subject, or name."}>
              <Input required={!!need} placeholder={need?.placeholder ?? asked?.placeholder} value={detail} onChange={(e) => setDetail(e.target.value)} />
            </Field>
          )}
          {taken.length > 0 && (
            <p className={`text-xs ${twice ? "text-blood-bright" : "text-mist"}`} aria-live="polite">
              {twice
                ? `${named(trait.name)} is held for ${detail.trim()} already; another must be for something else.`
                : `Held already for ${taken.join(", ")}. Another is for something else.`}
            </p>
          )}
          {cat?.rated && fixed === null && (
            <Field label="Rating">
              <Input
                type="number"
                min={1}
                max={cat.max_rating ?? undefined}
                value={rating}
                onChange={(e) => setRating(Number(e.target.value))}
              />
            </Field>
          )}
          {asksTeacher && learned.data && <p className="text-xs text-mist">It is out of clan, so it needs a teacher: choose one in the cart.</p>}
          {asksTeacher && learned.data === null && (
            <Field label="Teacher" hint="Out-of-clan powers need a teacher who has them in-clan.">
              <Input value={teacher} onChange={(e) => setTeacher(e.target.value)} />
            </Field>
          )}
          {free.isPending ? (
            <Loading compact label="Loading its choices…" />
          ) : loaded.instead ? (
            loaded.instead
          ) : (
            offers.length > 0 && (
              <>
                <FreeChoicesFields offers={offers} picks={picks} onChange={setPicks} />
                <p className="text-xs text-mist">{later(offers, !!character.home_troupe_id)}</p>
              </>
            )
          )}
          {/* A power a merit opens says so: "Hard as Steel: 20 XP." */}
          {quote.data ? (
            <p className="text-sm" aria-live="polite">
              {quote.data.because ? `${quote.data.because}.` : `Costs ${quote.data.cost} XP.`}
            </p>
          ) : (
            priced && !quote.error && <p className="text-sm text-mist">Pricing…</p>
          )}
          <ErrorText error={quote.error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={!choicesKnown || !sayable(picks, offers) || twice}>
              Add to cart
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** How many reasons are given for what the character can't take; the rest are under "show". */
const REASONS_SAID = 3;

/** How long a choice must stay put before it is priced: a quote judges the whole sheet. */
const SETTLE_MS = 400;

/**
 * What adding the trait would cost, asked once the choice (a rating, a detail typed)
 * has stayed put for a moment, not on every keystroke. Only an answer for the
 * choice as it stands is given.
 */
function useQuote(characterId: string, enabled: boolean, body: { category: string; name: string; detail: string; rating: number | null }) {
  const asked = { category: body.category, name: body.name, detail: body.detail, rating: body.rating, teacher: "" };
  const now = JSON.stringify(asked);
  const [settled, setSettled] = useState(now);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(now), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [now]);
  const quote = useQuery({
    queryKey: ["quote", characterId, now],
    queryFn: ({ signal }) => unwrap(api.POST("/api/characters/{character_id}/quote", { params: { path: { character_id: characterId } }, body: asked, signal })),
    enabled: enabled && settled === now,
    retry: false,
  });
  return enabled ? quote : { data: undefined, error: null };
}

/**
 * The part's categories as chips, each with how many the character can take
 * there. Drawn like SubTabs, and taking a label and tabs as it does, but
 * choosing in place rather than following a link.
 */
function CategoryChips({
  label,
  tabs,
  value,
  onChange,
}: {
  label: string;
  tabs: { key: string; label: string; count?: number }[];
  value: string;
  onChange: (key: string) => void;
}) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          aria-pressed={t.key === value}
          onClick={() => onChange(t.key)}
          className={`rounded-full border px-3 py-1 text-sm whitespace-nowrap ${
            t.key === value ? "border-gold/60 bg-gold/10 text-parchment" : "border-ash text-mist hover:text-parchment"
          }`}
        >
          {t.label}
          {t.count ? (
            <>
              {" "}
              <span className="text-gold">{t.count}</span>
            </>
          ) : null}
        </button>
      ))}
    </nav>
  );
}
