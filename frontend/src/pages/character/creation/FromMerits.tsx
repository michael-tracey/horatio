import { useState } from "react";
import { api, unwrap } from "../../../api/client";
import type { CatalogueOut, CharacterOut, CreationOut, PoolOut, SheetOut, TraitOut } from "../../../api/types";
import { CardHeading } from "../../../components/Headings";
import { Toggle } from "../../../components/Toggle";
import { Badge, ErrorText, Loading } from "../../../components/ui";
import { useAction, useRefusals } from "../../../hooks";
import { NeverLoaded } from "../../../loaded";
import { FreeChoicesStep } from "./FreeChoicesStep";
import { pageText } from "../../troupe/bookPage";
import { Because } from "./Because";
import { comesWithClan } from "./clanMerits";
import { ChoiceSelect } from "../ChoiceSelect";
import { detailNeed, fieldSkills, isRepeatable } from "../fields";
import { Copies, shortText, type Copy } from "./Copies";
import { pointsText } from "./logic";
import type { StepRef } from "./notices";
import { CategoryMark, HouseWording } from "../../../components/TroupeChange";
import { bookSummary } from "../../../houseWording";

export type FromMeritsProps = {
  character: CharacterOut;
  creation: CreationOut;
  sheet: SheetOut;
  catalogue: CatalogueOut;
  /** The merits (or flaws) that change this step. */
  traits: { category: string; name: string }[];
  /** The choices to offer for some of them, in place of the catalogue's (Inept: the in-clan disciplines). */
  choices?: Record<string, string[]>;
  /** The wizard's steps, and this one: a refusal names the traits it is because of, linking to their steps. */
  steps?: StepRef[];
  step?: StepRef;
};

/**
 * Merits or flaws whose point is a choice on an earlier step, taken from that step
 * as well as from Merits & flaws (#192). Each comes from its budget, and Merits &
 * flaws shows it as taken. What the character can take, and why not, is the
 * server's to say: what nothing could allow (another clan's merit) is left out. Those
 * already taken show without waiting for that answer, or if it never comes (#1744).
 */
export function FromMerits({ character, creation, sheet, catalogue, traits, choices, steps, step }: FromMeritsProps) {
  const categories = [...new Set(traits.map((t) => t.category))];
  const pools = categories
    .map((category) => creation.pools.find((p) => p.category === category && p.kind === "points"))
    .filter((p): p is PoolOut => !!p);
  if (!pools.length) return null;
  const title = categories.every((c) => c === "merits") ? "From merits" : "From merits and flaws";
  return (
    <section aria-label={title} className="flex flex-col gap-2 rounded-md border border-ash p-3">
      <CardHeading>{title}</CardHeading>
      {pools.map((pool) => (
        <FromBudget
          key={pool.category}
          character={character}
          pool={pool}
          sheet={sheet}
          choices={choices}
          steps={steps}
          step={step}
          fields={fieldSkills(catalogue)}
          traits={traits
            // A bloodline or rarity merit comes with the clan, and is shown on Merits & flaws.
            .filter((t) => t.category === pool.category && !(t.category === "merits" && comesWithClan(t.name, creation)))
            .map((t) => catalogue.traits.find((c) => c.category === t.category && c.name === t.name))
            .filter((t): t is TraitOut => !!t)}
        />
      ))}
    </section>
  );
}

function FromBudget({
  character,
  pool,
  sheet,
  traits: catalogued,
  choices: offered,
  steps,
  step,
  fields,
}: {
  character: CharacterOut;
  pool: PoolOut;
  sheet: SheetOut;
  traits: TraitOut[];
  choices?: Record<string, string[]>;
  steps?: StepRef[];
  step?: StepRef;
  fields: Set<string>;
}) {
  const traits = catalogued.map((t) => (offered?.[t.name] ? { ...t, choices: offered[t.name] } : t));
  const barred = useRefusals(character.id, pool.category, true, { asIf: "empty" });
  const refusals = useRefusals(character.id, pool.category).data ?? {};
  // A choice the merit asks for (Bonds of Stolen Vitae: which discipline), before it is taken.
  const [choices, setChoices] = useState<Record<string, string>>({});
  // The one switched shows so at once, while it is saved and the page read again (#638).
  const [tapped, setTapped] = useState<{ name: string; on: boolean } | null>(null);
  const held = (name: string) => sheet.traits.find((t) => t.category === pool.category && t.name === name && (t.rating ?? 0) > 0);
  // Every copy held of one taken more than once (#1452), each by what it is for.
  const copiesOf = (name: string): Copy[] =>
    sheet.traits.filter((t) => t.category === pool.category && t.name === name && (t.rating ?? 0) > 0).map((t) => ({ key: `${t.name}/${t.detail}`, detail: t.detail }));
  // One copy is added or removed by its detail; else the one chosen, or the one held.
  const change = useAction(async ({ trait, on, detail: given }: { trait: TraitOut; on: boolean; detail?: string }) => {
    const path = { params: { path: { character_id: character.id } } };
    const points = trait.fixed_rating ?? 1;
    if (on) {
      const detail = given ?? choices[trait.name] ?? "";
      return unwrap(api.PUT("/api/characters/{character_id}/creation/picks", { ...path, body: { category: pool.category, name: trait.name, detail, rating: points } }));
    }
    const detail = given ?? held(trait.name)?.detail ?? "";
    if (pool.traits.some((t) => t.name === trait.name && t.detail === detail))
      return unwrap(api.POST("/api/characters/{character_id}/creation/picks/remove", { ...path, body: { category: pool.category, name: trait.name, detail } }));
    // Taken some other way than from the budget (bought on the Sheet tab): taken off.
    return unwrap(api.PUT("/api/characters/{character_id}/traits", { ...path, body: { category: pool.category, name: trait.name, detail, rating: 0, teacher: "" } }));
  });
  // What nothing could allow (another clan's merit) is left out; what a pick on this step
  // could put right (a Generation that Thin Blooded is refused for) is shown, with why.
  const here = new Set(step?.categories ?? []);
  const fixable = (name: string) => {
    const why = barred.data?.[name];
    return !!why && why.because.length > 0 && why.because.every((b) => here.has(b.category));
  };
  const shown = traits.filter((t) => held(t.name) || (barred.data && (!(t.name in barred.data) || fixable(t.name))));
  if (barred.data && !shown.length) return null;
  const kind = pool.category === "flaws" ? "flaw" : "merit";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 text-xs text-mist">
        <span>Taken from the same {pool.category_name.toLowerCase()} budget as on Merits &amp; flaws.</span>
        <Badge tone={pool.remaining > 0 ? "gold" : "mist"}>{pointsText(pool.used, pool.allowed, pool.past_budget)}</Badge>
      </div>
      <ul className="flex flex-col gap-2">
        {shown.map((t) => {
          const mine = held(t.name);
          const points = t.fixed_rating ?? 1;
          const refusal = mine ? undefined : (refusals[t.name] ?? (fixable(t.name) ? barred.data?.[t.name] : undefined));
          const refused = refusal?.message;
          // Flaws can go past their budget, with the Storyteller's OK (p. 85).
          const short = !mine && !pool.past_budget && points > pool.remaining;
          const unchosen = !mine && !!t.choices?.length && !choices[t.name];
          const about = (
            <span className="text-gold">
              ({points}-point {kind}
              {t.page_reference ? `, ${pageText(t.page_reference)}` : ""})
            </span>
          );
          // Taken, and the rules let it be taken again: each copy on its own line (#1452).
          if (mine && isRepeatable(t))
            return (
              <li key={t.name} className="flex flex-col gap-1">
                <Copies
                  name={t.name}
                  about={
                    <>
                      {about}
                      <CategoryMark change={t.changed} />
                    </>
                  }
                  points={points}
                  copies={copiesOf(t.name)}
                  choices={t.choices}
                  fields={fields}
                  asks={t.detail_asks}
                  placeholder={detailNeed(t)?.placeholder}
                  left={pool.past_budget ? null : pool.remaining}
                  refused={refusals[t.name]?.message}
                  busy={change.isPending}
                  onAdd={(detail) => change.mutate({ trait: t, on: true, detail })}
                  onRemove={(copy) => change.mutate({ trait: t, on: false, detail: copy.detail })}
                />
                <FreeChoicesHere character={character} sheet={sheet} category={pool.category} name={t.name} />
              </li>
            );
          return (
            <li key={t.name} className="flex flex-col gap-1 text-sm">
              <Toggle
                label={
                  <>
                    <span className="text-parchment">{t.name}</span> {about}
                    {mine?.detail && <span className="text-parchment">: {mine.detail}</span>}
                    <CategoryMark change={t.changed} />
                  </>
                }
                hint={t.description ? (bookSummary(t.description, t.changed) ?? "") : undefined}
                checked={tapped?.name === t.name ? tapped.on : !!mine}
                disabled={change.isPending || (!mine && (!!refused || short || unchosen))}
                onChange={(on) => {
                  setTapped({ name: t.name, on });
                  change.mutate({ trait: t, on }, { onSettled: () => setTapped(null) });
                }}
              >
                <HouseWording change={t.changed} className="text-xs" />
              </Toggle>
              {!mine && !!t.choices?.length && (
                <span className="ml-14 block">
                  <ChoiceSelect
                    label={`${t.name}: which?`}
                    placeholder="Which?"
                    className="h-8 w-auto py-0"
                    choices={t.choices}
                    fields={fields}
                    value={choices[t.name] ?? ""}
                    onChange={(detail) => setChoices({ ...choices, [t.name]: detail })}
                  />
                </span>
              )}
              {refused && (
                <p className="ml-14 text-xs text-blood-bright">
                  {refused}
                  {steps && step && <Because characterId={character.id} refs={refusal!.because} steps={steps} step={step} />}
                </p>
              )}
              {mine && <FreeChoicesHere character={character} sheet={sheet} category={pool.category} name={t.name} />}
              {!refused && short && <p className="ml-14 text-xs text-mist">{shortText(points, pool.remaining)}</p>}
            </li>
          );
        })}
      </ul>
      {!barred.data && (barred.isPending ? <Loading compact label={`Checking which ${kind}s can be taken…`} /> : <NeverLoaded query={barred} />)}
      <ErrorText error={change.error} />
    </div>
  );
}

/** The free traits a held merit gives, chosen under it. */
function FreeChoicesHere({ character, sheet, category, name }: { character: CharacterOut; sheet: SheetOut; category: string; name: string }) {
  const trait = sheet.traits.find((t) => t.category === category && t.name === name && (t.free_choices ?? []).length > 0);
  if (!trait) return null;
  return <FreeChoicesStep character={character} trait={trait} />;
}
