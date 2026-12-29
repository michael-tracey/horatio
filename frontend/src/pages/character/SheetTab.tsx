import { useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type {
  CatalogueOut,
  CharacterOut,
  CreationOut,
  ExceptionOut,
  SheetOut,
  SheetTraitOut,
  TraitOut,
} from "../../api/types";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorText,
  Notice,
  Rating,
  Select,
} from "../../components/ui";
import { HouseMark } from "../../components/HouseMark";
import { BannedMark, CategoryMark } from "../../components/TroupeChange";
import { StepButton, StepButtons } from "../../components/StepButton";
import { InfoButton } from "../../components/InfoButton";
import { houseLabels } from "../../houseTraits";
import { TraitInfo } from "../../components/TraitInfo";
import { useClanName } from "../../components/ClanNames";
import { ConditionsCard, TemporaryFlaws } from "../../components/Conditions";
import { TeachingCard } from "../../components/TeachingCard";
import { HEALTH_RULE, healthRows } from "../../health";
import { useAction } from "../../hooks";
import { pipsOf } from "../../ratings";
import { PowerList } from "../play/ReferenceTabs";
import { DisciplineDots } from "../../components/AboutTrait";
import { useReference } from "../play/useReference";
import { rulesLink } from "../rules/rulesBrowser";
import { AddTraitPanel } from "./AddTraitPanel";
import { openToYou, useChoices } from "./choices";
import { PrintAndBadge } from "./Badge";
import { CategoryInfo, PartInfo } from "./Info";
import { categoryInfo } from "./categoryInfo";
import { added, pick, plannedRating, setRating, swap, swappedTo, unpick, useCart, type Cart, type CartLine } from "./cart";
import { CartBar, CartPanel, FinishCreation, useCartPrices, useLeaveWarning } from "./CartPanel";
import { DiablerieWaiting } from "./Diablerie";
import { ExceptionMark, ExceptionsCard } from "./Exceptions";
import { FreeChangesNotice } from "./FreeChanges";
import { FreeChoicesRow } from "./FreeChoices";
import { GivePanel } from "./GivePanel";
import { HouseTraitsCard } from "./HouseTraitsCard";
import { HeldLocationsCard } from "./HeldLocationsCard";
import { BondsCard } from "./BondsCard";
import { BoonsCard } from "./BoonsCard";
import { NotepadCard } from "./NotepadCard";
import { LocationsCard } from "./LocationsCard";
import { rulesTroupe } from "./rules";
import { asksDetail, fieldSkills, loneChoice, missingDetail, takenDetails } from "./fields";
import { byKind, countOf } from "./traitFilter";
import {
  orphanedKinds,
  SetField,
  SpecializationRow,
  useSpecializations,
} from "./Specializations";
import { IdentityPanel } from "./Identities";
import { HavenPanel } from "./Haven";
import { BuyAnotherRetainer, RetainerSection, useRetainers } from "./Retainers";
import { addsRetainers, givingMerits, isRetainersRow, placeRetainers, sectionLabel } from "./retainers";
import { PowerChoices } from "./PowerChoices";
import { BackgroundChanges } from "./BackgroundChanges";
import { InfluenceEffects } from "./InfluenceEffects";
import { DomitorCard } from "./Domitor";
import { BuiltTo } from "./BuiltTo";
import { EmbraceCard } from "./Embrace";
import { useHasDomitor } from "./splats";
import { useChanging } from "./sheetMode";
import { pointsText, xpText } from "./creation/logic";
import { xpTotal } from "./xpTotals";
import { extraText } from "../troupe/catchUp";
import { useCharacterCatalogue } from "../../catalogue";
import { SectionLabel } from "../../components/Headings";
import { useLoaded } from "../../loaded";
import { WeaknessDetailsCard } from "./WeaknessDetail";

export function useSheet(characterId: string) {
  return useQuery({
    queryKey: ["sheet", characterId],
    queryFn: () =>
      unwrap(
        api.GET("/api/characters/{character_id}/sheet", {
          params: { path: { character_id: characterId } },
        }),
      ),
  });
}

/** The sheet's traits, grouped as the rule set orders its categories. */
export function groupTraits(
  traits: SheetTraitOut[],
  catalogue: CatalogueOut | undefined,
) {
  const order = new Map(catalogue?.categories.map((c, i) => [c.key, i]));
  const groups = new Map<string, Map<string, SheetTraitOut[]>>();
  const sorted = [...traits].sort(
    (a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99),
  );
  for (const t of sorted) {
    const group = groups.get(t.group) ?? new Map<string, SheetTraitOut[]>();
    groups.set(t.group, group);
    const list = group.get(t.category_name) ?? [];
    group.set(t.category_name, [...list, t]);
  }
  return groups;
}

/** The sheet's parts in rule set order, with the categories each part can add
 * to: rated, bought (not derived, like health), and not a swapped choice (a focus). */
export function addableByGroup(catalogue: CatalogueOut | undefined) {
  const groups = new Map<string, string[]>();
  for (const c of catalogue?.categories ?? []) {
    if (!c.rated) continue;
    const list = groups.get(c.group) ?? [];
    groups.set(c.group, list);
    // Not added here: extra in-clan disciplines (chosen at creation) and Paths
    // (which come from their merits).
    if (
      !c.derived &&
      c.change_cost == null &&
      !c.specializes &&
      !["extra_in_clan_disciplines", "paths"].includes(c.key)
    )
      list.push(c.key);
  }
  return groups;
}

/**
 * One quiet line pointing to the categories of a part the character holds nothing
 * in but could take something from: "3 Techniques and 1 Elder Discipline open to
 * you." Each opens the Add panel there.
 */
function OpenToYou({
  character,
  catalogue,
  categories,
  held,
  lines,
  onOpen,
}: {
  character: CharacterOut;
  catalogue: CatalogueOut;
  categories: string[];
  held: SheetTraitOut[];
  lines: CartLine[];
  onOpen: (category: string) => void;
}) {
  const open = openToYou(useChoices(character.id, catalogue, categories, held, lines));
  if (open.length === 0) return null;
  return (
    <p className="mt-2 text-sm text-mist">
      {open.map((c, i) => (
        <Fragment key={c.key}>
          {i > 0 && (i === open.length - 1 ? " and " : ", ")}
          <button type="button" onClick={() => onOpen(c.key)} className="text-gold underline hover:text-parchment">
            {countOf(c.canTake.length, c.name)}
          </button>
        </Fragment>
      ))}{" "}
      open to you.
    </p>
  );
}

function useCreation(character: CharacterOut) {
  return useQuery({
    queryKey: ["creation", character.id],
    queryFn: () =>
      unwrap(
        api.GET("/api/characters/{character_id}/creation", {
          params: { path: { character_id: character.id } },
        }),
      ),
    enabled: !character.creation_complete,
  });
}

export function SheetTab({
  character,
  mine,
  edits = mine,
  badge = false,
  give = false,
  readOnly = false,
}: {
  character: CharacterOut;
  /** Its player is looking. */
  mine: boolean;
  /** Whether this viewer changes the sheet: its player, or whoever changes it for them (#1677). */
  edits?: boolean;
  /** Read alone, with nothing to change: an NPC assigned to the viewer to play (#1341). */
  readOnly?: boolean;
  /** Whether this viewer prints badges: the troupe's staff and the custodian. */
  badge?: boolean;
  /** Whether this viewer gives traits by exception: the home troupe's storytellers and assistants. */
  give?: boolean;
}) {
  const sheet = useSheet(character.id);
  const catalogue = useCharacterCatalogue(character);
  const creation = useCreation(character);
  const named = useClanName();
  const needsField = fieldSkills(catalogue.data);
  // A Retainer or identity held without a name, from before each was named, can be named.
  const instanceOf = (t: SheetTraitOut) => catalogue.data?.traits.find((x) => x.category === t.category && x.name === t.name)?.instance ?? null;
  const [adding, setAdding] = useState<string | null>(null);
  const [giving, setGiving] = useState<string | null>(null);
  // The category the Add panel opens on, when the sheet points to one, and the trait
  // chosen in it ("Buy another Retainer").
  const [opening, setOpening] = useState<string | undefined>();
  const [picking, setPicking] = useState<string | undefined>();
  const kinds = useSpecializations(character.id);
  // Changes wait in the cart until Spend XP; only whoever changes the sheet has one.
  const cart = useCart(character);
  // Staff of the troupe it is being built for see its sheet and nothing else of it.
  const sheetOnly = !!character.sheet_only;
  const shopping = edits && character.kind === "pc";
  const prices = useCartPrices(character.id, shopping ? cart.lines : []);
  // The cart is kept on this device, so going to another page in the app loses nothing.
  useLeaveWarning(shopping && cart.lines.length > 0);
  // Below lg the sheet opens for reading: its −, +, Add and × wait behind Make changes
  // (#1055). This device remembers the choice for each character (#1115). Changes in
  // the cart bring them out, and they stay out until Spend XP applies the cart, or the
  // player says Done. Clear leaves them out.
  const [changing, setChanging] = useChanging(character.id);
  const holding = shopping && cart.lines.length > 0;
  useEffect(() => {
    if (holding) setChanging(true);
  }, [holding, setChanging]);
  const hasDomitor = useHasDomitor(character.splat);
  const retainerList = useRetainers(character.id);

  const loaded = useLoaded(sheet);
  if (loaded.instead) return loaded.instead;
  const s = loaded.data;
  // Only a home troupe request locks the sheet: its differences must stay as they are.
  const movingHome = s.pending_approvals.some(
    (a) => a.kind === "home_troupe_change",
  );
  const locked = !edits || movingHome || s.status === "retired";
  const lines = shopping ? cart.lines : [];
  // Traits the cart adds show on the sheet too, not yet spent.
  const adds: SheetTraitOut[] = added(lines, s.traits).flatMap((l) => {
    const c = catalogue.data?.categories.find((c) => c.key === l.category);
    return c
      ? [
          {
            id: `cart/${l.category}/${l.name}/${l.detail}`,
            category: l.category,
            category_name: c.name,
            group: c.group,
            name: l.name,
            detail: l.detail,
            rating: 0,
            free_rating: 0,
            min_rating: 0,
            pending_from: null,
            granted_rating: 0,
            granted_by: [],
            note: "",
            free_choices: [],
          },
        ]
      : [];
  });
  // Merits and flaws asked of the home troupe: not on the sheet until approved.
  const asking = s.pending_disciplines.filter((d) => d.kind === "merit_flaw");
  // The part the flaws are in, where a flaw a condition gives for a while shows (#1372).
  const flawsGroup = catalogue.data?.categories.find((c) => c.key === "flaws")?.group;
  const askedOf = (t: SheetTraitOut) =>
    asking.find((d) => d.category === t.category && d.name === t.name && d.detail === t.detail);
  const asked: SheetTraitOut[] = asking
    .filter((d) => d.to_rating > d.from_rating && !s.traits.some((t) => t.category === d.category && t.name === d.name && t.detail === d.detail))
    .flatMap((d) => {
      const c = catalogue.data?.categories.find((c) => c.key === d.category);
      return c
        ? [
            {
              id: `asked/${d.category}/${d.name}/${d.detail}`,
              category: d.category,
              category_name: c.name,
              group: c.group,
              name: d.name,
              detail: d.detail,
              rating: d.to_rating,
              free_rating: 0,
              min_rating: d.to_rating,
              pending_from: null,
              granted_rating: 0,
              granted_by: [],
              note: "",
              free_choices: [],
            },
          ]
        : [];
    });
  // Not on the saved sheet: in the cart, or asked of the home troupe.
  const inCart = (t: SheetTraitOut) => t.id.startsWith("cart/") || t.id.startsWith("asked/");
  // Each Retainer under its own row: one bought under its Retainers row, one from a
  // merit under the merit, each edited there on its own.
  const listedRetainers = retainerList.data?.retainers ?? [];
  const retainersUnder = placeRetainers(s.traits, listedRetainers);
  // A merit that speaks of Retainers, and whose rules don't give one, can have one added by hand.
  const givingRetainers = givingMerits(listedRetainers);
  const addsRetainerTo = (t: SheetTraitOut) =>
    t.category === "merits" && t.rating !== 0 && !givingRetainers.includes(t.name) && addsRetainers(aboutOf(t)?.description);
  // Under the last Retainers row: what the dots are, and buying another.
  const lastRetainers = s.traits.filter(isRetainersRow).at(-1)?.id;
  // Identity (clan, sect...) is shown with the name, in the page title.
  // Specialisations show under their skill or background, not as traits of their own,
  // health levels as boxes in a part of their own, and sect status in its own card.
  const specCategories = new Set(
    catalogue.data?.categories.filter((c) => c.specializes).map((c) => c.key),
  );
  const groups = groupTraits(
    [...s.traits, ...asked, ...adds].filter(
      (t) =>
        t.rating !== null &&
        !specCategories.has(t.category) &&
        t.category !== "health_levels" &&
        t.category !== "status_traits",
    ),
    catalogue.data,
  );
  const kindOf = (t: SheetTraitOut) =>
    inCart(t) ? undefined : kinds.data?.find(
      (k) => k.parent_category === t.category && k.parent_name === t.name,
    );
  // Specialisations held without their skill or background show in its part, so
  // they can be seen and removed: none until the kinds are in, which says nothing.
  const orphaned = kinds.data ? orphanedKinds(kinds.data, s.traits) : [];
  const orphanedIn = (group: string) =>
    orphaned.filter((k) => catalogue.data?.categories.find((c) => c.key === k.category)?.group === group);
  const addable = addableByGroup(catalogue.data);
  const canAdd =
    !locked &&
    character.kind === "pc" &&
    character.creation_complete &&
    !!catalogue.data;
  // Staff give a player's character traits by exception, beside Add.
  const canGive =
    give &&
    !mine &&
    character.kind === "pc" &&
    !!character.home_troupe_id &&
    character.creation_complete &&
    s.status !== "retired" &&
    !movingHome &&
    !!catalogue.data;
  const exceptionOf = (t: SheetTraitOut) => s.exceptions.findLast((e) => e.trait_id === t.id);
  // Every part that holds traits, then parts the player can add to.
  // Only categories with something left to add (all three attributes are always held).
  const heldNames = new Set(s.traits.map((t) => `${t.category}/${t.name}`));
  for (const [group, keys] of addable) {
    addable.set(
      group,
      keys.filter((key) =>
        catalogue.data?.traits.some(
          (t) => t.category === key && !heldNames.has(`${key}/${t.name}`),
        ),
      ),
    );
  }
  const parts = [...addable.keys()].filter(
    (g) => groups.has(g) || orphanedIn(g).length > 0 || ((canAdd || canGive) && (addable.get(g)?.length ?? 0) > 0),
  );
  const single = (group: string) => (groups.get(group)?.size ?? 0) === 1;
  // A part of powers learned by meeting what they need (disciplines and their
  // techniques, elder powers, rituals), rather than chosen by kind like merits:
  // it points to the categories a player would otherwise not know were open.
  const pointsTo = (group: string) => {
    const keys = addable.get(group) ?? [];
    return keys.length > 1 && keys.every((key) => !byKind(catalogue.data?.traits.filter((t) => t.category === key) ?? []));
  };
  // Small parts (a few traits in one category) sit side by side; the rest span the width.
  const wide = (group: string) => {
    const categories = groups.get(group);
    const count = [...(categories?.values() ?? [])].reduce(
      (n, ts) => n + ts.length,
      0,
    );
    const specialised = [...(categories?.values() ?? [])].some((ts) => ts.some((t) => kindOf(t)));
    return adding === group || giving === group || specialised || (categories?.size ?? 0) > 1 || count > 5;
  };
  const pointsOf = (t: SheetTraitOut) =>
    catalogue.data?.traits.find(
      (c) => c.category === t.category && c.name === t.name,
    )?.fixed_rating ?? null;
  const aboutOf = (t: SheetTraitOut) =>
    catalogue.data?.traits.find((c) => c.category === t.category && c.name === t.name);
  const derived = new Set(
    catalogue.data?.categories.filter((c) => c.derived).map((c) => c.key),
  );
  // An NPC's running staff change it; the person it is assigned to only reads it (#1341).
  const npcEdits = character.kind === "npc" && !readOnly;
  // Who fills in a detail held without it, such as a Crafts' field, a Retainer's name or
  // whom Haunted is about (#1433): whoever changes the sheet, an NPC's running staff,
  // and the home troupe's running staff on a player's character, who give it traits
  // (horatio.permissions.can_fill_in_detail). Changing one already set is not theirs.
  const fillsIn =
    s.status !== "retired" &&
    !movingHome &&
    ((edits && !locked) || npcEdits || (give && !mine && character.kind === "pc" && !!character.home_troupe_id));
  const raisable = (t: SheetTraitOut) =>
    canRaise(t, { npc: npcEdits, retired: s.status === "retired", locked, fixed: derived.has(t.category) || !!askedOf(t) });
  // Health sits after the part its category belongs to (with willpower), or last.
  const health = s.traits.some((t) => t.category === "health_levels") ? (
    <HealthLevels key="health_levels" traits={s.traits} play={character.play_view ? `/play/characters/${character.id}` : undefined} />
  ) : null;
  const healthAfter = catalogue.data?.categories.find(
    (c) => c.key === "health_levels",
  )?.group;
  const showCart = shopping && (!locked || lines.length > 0);
  // What hides the controls below lg while the player reads; a wide screen keeps them, small, beside each row.
  const tuck = changing || lines.length > 0 ? "" : "max-lg:hidden";
  // Done: back to reading, with any Add panel closed.
  const stopChanging = () => {
    setChanging(false);
    setAdding(null);
    setOpening(undefined);
    setPicking(undefined);
  };
  const left = prices.totals?.left;
  const available = lines.length > 0 && left != null ? left : Math.max(0, s.xp.balance);

  return (
    <div className={`grid gap-4 lg:grid-cols-[1fr_18rem] ${showCart && lines.length ? "pb-safe-16 lg:pb-0" : ""}`}>
      <div className="flex flex-col gap-3">
        {character.kind === "pc" && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 lg:hidden">
            <XpLine available={available} afterCart={lines.length > 0 && left != null} mine={mine} sheet={s} />
            {/* With changes in the cart there is nothing to switch: Spend XP or Clear ends them first. */}
            {edits && !locked && lines.length === 0 && (
              <Button variant="secondary" onClick={() => (changing ? stopChanging() : setChanging(true))}>
                {changing ? "Done" : "Make changes"}
              </Button>
            )}
          </div>
        )}
        {s.free_changes && <FreeChangesNotice free={s.free_changes} />}
        {edits &&
          character.kind === "pc" &&
          !character.creation_complete &&
          creation.data && (
            <CreationPanel
              character={character}
              creation={creation.data}
              catalogue={catalogue.data}
              held={s.traits}
              cart={cart}
              locked={locked}
              mine={mine}
            />
          )}
        {s.problems.length > 0 && (
          <Card dense title="Against the rules">
            <ul className="flex flex-col gap-1 text-sm">
              {/* A check on how many a category holds is broken once for each it holds: said once. */}
              {s.problems.filter((p, i) => s.problems.findIndex((q) => q.message === p.message) === i).map((p) => (
                <li
                  key={`${p.category}/${p.name}/${p.message}`}
                  className={
                    p.strength === "refuse" ? "text-blood-bright" : "text-mist"
                  }
                >
                  {named(missingDetail(p, { fillsIn: fillsIn || edits, npc: character.kind === "npc" }))}
                </li>
              ))}
            </ul>
          </Card>
        )}
        <ExceptionsCard exceptions={s.exceptions} />
        {!sheetOnly && <DiablerieWaiting character={character} mine={mine} />}
        {parts.length === 0 && (
          <Empty>
            The sheet is empty{mine ? "" : " until the player builds it"}.
          </Empty>
        )}
        <div className="grid gap-3 md:grid-cols-2">
          {parts.map((group) => [
            <Card
              key={group}
              dense
              className={wide(group) ? "md:col-span-2" : undefined}
              title={group}
              info={
                <PartInfo
                  part={group}
                  catalogue={catalogue.data}
                  rules={rulesLink(
                    (catalogue.data?.categories ?? []).filter((c) => c.group === group).map((c) => c.key),
                    rulesTroupe(character),
                    character.splat,
                    character.rules_sect,
                  )}
                />
              }
              actions={
                canAdd && (addable.get(group)?.length ?? 0) > 0 ? (
                  <Button
                    variant="ghost"
                    aria-expanded={adding === group}
                    className={adding === group ? undefined : tuck}
                    onClick={() => {
                      setAdding(adding === group ? null : group);
                      setOpening(undefined);
                      setPicking(undefined);
                    }}
                  >
                    {adding === group ? "Close" : "Add"}
                  </Button>
                ) : canGive && (addable.get(group)?.length ?? 0) > 0 ? (
                  <Button
                    variant="ghost"
                    aria-label={giving === group ? `Close giving ${group}` : `Give ${group}`}
                    aria-expanded={giving === group}
                    onClick={() => setGiving(giving === group ? null : group)}
                  >
                    {giving === group ? "Close" : "Give"}
                  </Button>
                ) : undefined
              }
            >
              {giving === group && catalogue.data && (
                <GivePanel
                  character={character}
                  catalogue={catalogue.data}
                  categories={addable.get(group) ?? []}
                  held={s.traits}
                  onClose={() => setGiving(null)}
                />
              )}
              {adding === group && catalogue.data && (
                <AddTraitPanel
                  key={`${opening}/${picking}`}
                  character={character}
                  catalogue={catalogue.data}
                  categories={addable.get(group) ?? []}
                  held={[...s.traits, ...adds]}
                  lines={lines}
                  initial={opening}
                  pick={picking}
                  onAdd={(trait) => cart.update((l) => setRating(l, { ...trait, rating: 0 }, trait.rating))}
                  onClose={() => setAdding(null)}
                />
              )}
              {!groups.has(group) && orphanedIn(group).length === 0 && (
                <p className="text-sm text-mist">None yet.</p>
              )}
              {[...(groups.get(group)?.values() ?? [])].some((ts) => ts.some((t) => t.category === "disciplines")) &&
                s.primary_paths.map((p) => (
                  <PrimaryPathRow key={p.discipline} characterId={character.id} primary={p} locked={locked} />
                ))}
              <div className={wide(group) && !single(group) ? "grid gap-x-6 gap-y-2 sm:grid-cols-2" : "flex flex-col gap-2"}>
                {[
                    ...(groups.get(group) ?? new Map<string, SheetTraitOut[]>()),
                  ].map(([category, traits]) => (
                    <div key={category}>
                      {/* Morality's one row names the path (Humanity, Path of Caine), so "Path of Enlightenment/Humanity" over it only confuses. */}
                      {category.toLowerCase() !== group.toLowerCase() && traits[0]!.category !== "paths" && (
                        <div className="mb-1 flex items-center gap-1.5">
                          <SectionLabel>{category}</SectionLabel>
                          <CategoryInfo category={traits[0]!.category} name={category} catalogue={catalogue.data} />
                        </div>
                      )}
                      {/* A long list of one kind (skills) flows into two columns. */}
                      <ul className={wide(group) && single(group) ? "gap-x-6 sm:columns-2" : "flex flex-col"}>
                        {traits.map((t) => (
                          // One item per trait, so a column break can't fall between a trait and what hangs under it.
                          <li key={t.id} data-trait={t.name} className="break-inside-avoid">
                            <div>
                              {[
                              <TraitRow
                                key={t.id}
                                trait={t}
                                locked={locked || derived.has(t.category) || !!askedOf(t)}
                                tuck={tuck}
                                asked={askedOf(t) ? (askedOf(t)!.to_rating > askedOf(t)!.from_rating ? "adding" : "removing") : undefined}
                                points={pointsOf(t)}
                                about={aboutOf(t)}
                                more={
                                  t.category === "disciplines" && !inCart(t) && !sheetOnly ? (
                                    <SheetPowers
                                      characterId={character.id}
                                      splat={character.splat}
                                      discipline={t.name}
                                      // The power the next dot would give, only while it can be raised.
                                      next={raisable(t) ? Math.max(t.rating ?? 0, plannedRating(lines, t) ?? 0) + 1 : null}
                                    />
                                  ) : undefined
                                }
                                exception={exceptionOf(t)}
                                planned={plannedRating(lines, t)}
                                swappedTo={swappedTo(lines, t.category, t.name)}
                                onChange={(rating) =>
                                  cart.update((l) =>
                                    setRating(l, { ...t, rating: t.rating ?? 0, fixed: pointsOf(t) !== null }, rating),
                                  )
                                }
                                swap={
                                  character.creation_complete && catalogue.data
                                    ? swapOptions(t, s.traits, catalogue.data)
                                    : null
                                }
                                onSwap={(to) => cart.update((l) => swap(l, t.category, t.name, to))}
                              />,
                              !inCart(t) && (t.free_choices?.length ?? 0) > 0 && (
                                <FreeChoicesRow
                                  key={`${t.id}/free`}
                                  character={character}
                                  trait={t}
                                  // Only an NPC's running staff see it, and they choose for it (#577).
                                  editable={(npcEdits || (edits && !locked)) && s.status !== "retired"}
                                />
                              ),
                              !inCart(t) && (retainersUnder.has(t) || addsRetainerTo(t)) && (
                                <RetainerSection
                                  key={`${t.id}/retainers`}
                                  character={character}
                                  retainers={retainersUnder.get(t) ?? []}
                                  label={sectionLabel(t)}
                                  merit={addsRetainerTo(t) ? t.name : undefined}
                                />
                              ),
                              !inCart(t) && t.id === lastRetainers && (
                                <BuyAnotherRetainer
                                  key={`${t.id}/another`}
                                  tuck={tuck}
                                  onBuy={
                                    canAdd
                                      ? () => {
                                          setAdding(group);
                                          setOpening("backgrounds");
                                          setPicking("Retainers");
                                        }
                                      : undefined
                                  }
                                />
                              ),
                              !sheetOnly && !inCart(t) && t.category === "backgrounds" && t.name === "Alternate Identity" && (
                                <IdentityPanel key={`${t.id}/identity`} character={character} detail={t.detail} />
                              ),
                              mine && !inCart(t) && t.category === "backgrounds" && t.name === "Haven" && (
                                <HavenPanel key={`${t.id}/haven`} character={character} />
                              ),
                              !inCart(t) && t.category === "disciplines" && (
                                <PowerChoices key={`${t.id}/choices`} characterId={character.id} discipline={t.name} />
                              ),
                              kindOf(t) && (
                                <SpecializationRow
                                  key={`${t.id}/specs`}
                                  character={character}
                                  kind={kindOf(t)!}
                                  tuck={tuck}
                                  editable={edits && !locked && s.status !== "retired"}
                                />
                              ),
                              fillsIn &&
                                !inCart(t) &&
                                t.category === "skills" &&
                                needsField.has(t.name) &&
                                !t.detail && (
                                  <SetField
                                    key={`${t.id}/field`}
                                    character={character}
                                    trait={t}
                                  />
                                ),
                              fillsIn && !inCart(t) && !t.detail && instanceOf(t) && (
                                <SetField key={`${t.id}/name`} character={character} trait={t} named={instanceOf(t)!} />
                              ),
                              // Held without the particular it turns on, from before it was asked (#1412).
                              fillsIn && !inCart(t) && !t.detail && !isGranted(t) && asksDetail(catalogue.data, t.category, t.name) && (
                                <SetField
                                  key={`${t.id}/detail`}
                                  character={character}
                                  trait={t}
                                  asks={asksDetail(catalogue.data, t.category, t.name)}
                                  // A copy of a merit taken more than once: not for what its others are for,
                                  // and starting on the one path it can be for, if there is one (#1434).
                                  taken={takenDetails(t.category, t.name, s.traits)}
                                  suggested={loneChoice(t, asksDetail(catalogue.data, t.category, t.name)?.choices, s) ?? undefined}
                                />
                              ),
                            ]}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
              {orphanedIn(group).map((k) => (
                <SpecializationRow
                  key={`orphaned/${k.category}`}
                  character={character}
                  kind={k}
                  tuck={tuck}
                  editable={edits && !locked && s.status !== "retired"}
                  orphaned
                />
              ))}
              {/* A flaw a condition gives for a while (#1372): no trait, no XP. */}
              {group === flawsGroup && !sheetOnly && <TemporaryFlaws characterId={character.id} />}
              {canAdd && catalogue.data && pointsTo(group) && (
                <OpenToYou
                  character={character}
                  catalogue={catalogue.data}
                  categories={addable.get(group) ?? []}
                  held={[...s.traits, ...adds]}
                  lines={lines}
                  onOpen={(key) => {
                    setChanging(true);
                    setAdding(group);
                    setOpening(key);
                    setPicking(undefined);
                  }}
                />
              )}
            </Card>,
            group === healthAfter && health,
          ])}
          {!parts.includes(healthAfter ?? "") && health}
        </div>
      </div>
      <aside className="flex flex-col gap-3">
        <PrintAndBadge character={character} badge={badge} to={sheetOnly && character.building_troupe_id ? `/print/troupes/${character.building_troupe_id}/builds/${character.id}` : undefined} />
        {/* Whoever changes the sheet binds a ghoul to another domitor until a home troupe accepts it. */}
        {hasDomitor && (
          <DomitorCard character={character} sheet={s} catalogue={catalogue.data} canChange={!locked && character.kind === "pc" && character.home_troupe_id === null} />
        )}
        {/* Staff run a ghoul's Embrace from here; once done, it shows what it did. */}
        {!sheetOnly && (hasDomitor || character.splat === "vampire") && character.kind === "pc" && <EmbraceCard character={character} catalogue={catalogue.data} />}
        <WeaknessDetailsCard character={character} sheet={s} mine={!locked} />
        {!sheetOnly && (
          <>
            <InfluenceEffects characterId={character.id} />
            <BackgroundChanges characterId={character.id} characterName={character.name} canLower={give} />
            <ConditionsCard characterId={character.id} name={character.name} />
            <TeachingCard characterId={character.id} name={character.name} />
          </>
        )}
        <Card dense title="Experience">
          <dl id="experience" className="grid grid-cols-3 gap-2 text-center">
            <div>
              <dt className="text-xs text-mist">Available</dt>
              <dd className="font-display text-2xl text-gold">{available}</dd>
              {lines.length > 0 && left != null && (
                <dd className="text-xs leading-tight text-gold">after these changes</dd>
              )}
            </div>
            <div>
              <dt className="text-xs text-mist">Total XP</dt>
              <dd className="text-lg">{xpTotal(s.xp.earned)}</dd>
            </div>
            <div>
              <dt className="text-xs text-mist">Spent</dt>
              {/* Net of refunds and flaws taken, so it can be below 0: said under it, as a hover title never shows on a phone. */}
              <dd className="text-lg">{xpTotal(s.xp.spent)}</dd>
              {s.xp.spent < 0 && <dd className="text-xs leading-tight text-mist">flaws and refunds gave back more</dd>}
            </div>
          </dl>
          {s.xp.lost > 0 && (
            <p className="mt-3 flex items-center justify-between gap-2 border-t border-ash pt-2 text-sm text-mist">
              <span>Lost when accepted: {s.xp.lost}</span>
              <InfoButton label="About XP lost when accepted">
                <span className="block">
                  Creation XP left unspent past what a character may keep was lost when its first home troupe accepted it. It was never spent, so it
                  isn't counted as Spent. The Experience tab has the line.
                </span>
                <span className="mt-1 block text-mist">MET: VTM p. 107</span>
              </InfoButton>
            </p>
          )}
          {s.xp.catching_up && (
            <p className="mt-3 border-t border-ash pt-2 text-sm">
              <span className="text-gold">Catching up:</span> {s.xp.catching_up.ceiling - s.xp.catching_up.given} XP below the home troupe's XP ceiling of {s.xp.catching_up.ceiling}. Each award
              brings {extraText(s.xp.catching_up.setting)} as catch-up XP, until {character.name} is within {s.xp.catching_up.setting.gap} of it.
            </p>
          )}
          {s.xp.debt > 0 && (
            <p className="mt-3 rounded-md border border-blood/60 bg-blood/10 px-2 py-1 text-sm text-blood-bright">
              XP debt: {s.xp.debt}. The XP {character.name} earns pays it off first, and nothing new can be bought until it has.
            </p>
          )}
          {s.limits.length > 0 && (
            <div className="mt-3 flex items-start justify-between gap-2 border-t border-ash pt-2 text-sm text-mist">
              <ul aria-label="Limits">
                {s.limits.map((l) => (
                  <li key={l.category} className={l.used >= l.limit ? "text-gold" : undefined}>
                    {limitText(l)}
                  </li>
                ))}
              </ul>
              <InfoButton label="About these limits">
                {s.limits.map((l) => (
                  <span key={l.category} className="block">
                    {categoryInfo(l.category, catalogue.data)?.facts[0] ?? `${l.name}: at most ${l.limit}.`}
                  </span>
                ))}
                <span className="mt-1 block text-mist">MET: VTM p. 106</span>
              </InfoButton>
            </div>
          )}
        </Card>
        {showCart && (
          <CartPanel
            character={character}
            cart={cart}
            balance={s.xp.balance}
            creating={!character.creation_complete}
            houseLabels={houseLabels(catalogue.data)}
            onSpent={() => setChanging(false)}
          />
        )}
        {!sheetOnly && (
          <>
            {!mine && <HouseTraitsCard characterId={character.id} sheet={s} />}
            {!mine && <LocationsCard characterId={character.id} />}
            <HeldLocationsCard characterId={character.id} mine={mine} />
            <BondsCard characterId={character.id} name={character.name} mine={mine} />
            {!mine && <BoonsCard characterId={character.id} />}
            {!mine && character.kind === "pc" && <NotepadCard characterId={character.id} name={character.name} />}
            {(character.creation_complete || !mine) && <TroupesCard character={character} sheet={s} mine={mine} edits={edits} />}
          </>
        )}
        {mine && movingHome && (
          <Notice>
            The sheet is locked while the home troupe request waits. Withdraw it
            on the Troupes tab to edit.
          </Notice>
        )}
        {edits && !mine && movingHome && <Notice>The sheet is locked while the home troupe request waits.</Notice>}
      </aside>
      {showCart && <CartBar characterId={character.id} cart={cart} />}
    </div>
  );
}

/** A limit on the Experience card, said plainly: "Merits: 3 of 7 points used". */
export function limitText(l: SheetOut["limits"][number]): string {
  // Flaws past the limit can be taken, but pay nothing more.
  if (l.category === "flaws") return `${l.name}: ${Math.min(l.used, l.limit)} of ${l.limit} XP paid out`;
  return `${l.name}: ${l.used} of ${l.limit} points used`;
}

/**
 * The XP to spend, first on a phone, where the Experience card falls below the
 * whole sheet; it takes the player to that card. Not shown on a wide screen,
 * which has the card beside the sheet.
 */
function XpLine({ available, afterCart, mine, sheet }: { available: number; afterCart: boolean; mine: boolean; sheet: SheetOut }) {
  const home = sheet.troupes.find((t) => t.home);
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-mist lg:hidden">
      <button
        type="button"
        onClick={() => document.getElementById("experience")?.scrollIntoView({ behavior: "smooth", block: "center" })}
        className="min-h-10 text-left hover:text-parchment"
      >
        <strong className="font-display text-xl font-normal text-gold">{available} XP</strong>{" "}
        {afterCart ? "left after the cart" : mine ? "to spend" : "available"}
      </button>
      {sheet.xp.debt > 0 && <span className="text-blood-bright">· XP debt {sheet.xp.debt}</span>}
      {home && (
        <span>
          · {home.troupe_name} <span className="text-xs">(home)</span>
        </span>
      )}
    </p>
  );
}

/** For a trait in a category that can be swapped after creation (a focus): its cost
 * and the other choices the character does not hold yet. */
export function swapOptions(
  trait: SheetTraitOut,
  held: SheetTraitOut[],
  catalogue: CatalogueOut,
) {
  const cost = catalogue.categories.find(
    (c) => c.key === trait.category,
  )?.change_cost;
  // A focus a merit gives goes with the merit, not by changing it.
  if (cost == null || isGranted(trait)) return null;
  const mine = new Set(
    held.filter((h) => h.category === trait.category).map((h) => h.name),
  );
  const others = catalogue.traits
    .filter((t) => t.category === trait.category && !mine.has(t.name))
    .map((t) => t.name);
  return others.length ? { cost, others } : null;
}

/** Held only because another trait gives it: Extrasensory Perceptions' Acute Sense. */
function isGranted(trait: SheetTraitOut) {
  return trait.granted_rating > 0 && trait.granted_rating >= (trait.rating ?? 0);
}

/** "+1 from Rugged": what another trait gives this one. */
function GrantedBy({ trait, points = false }: { trait: SheetTraitOut; points?: boolean }) {
  if (trait.granted_rating === 0 || trait.granted_by.length === 0) return null;
  // A merit is given whole, so it is simply "from" the merit that gives it.
  const amount = points ? "" : `${trait.granted_rating > 0 ? `+${trait.granted_rating}` : trait.granted_rating} `;
  return (
    <span className="ml-2 text-xs text-mist">
      {amount}from {trait.granted_by.join(", ")}
    </span>
  );
}

/** A power a merit opened past the Generation, and the merit: which power it opened. */
function Opened({ trait }: { trait: SheetTraitOut }) {
  const text = trait.opened_by ? `through ${trait.opened_by}` : trait.opened?.length ? `opened ${trait.opened.join(", ")}` : null;
  return text ? <span className="ml-2 text-xs text-mist">{text}</span> : null;
}

function TraitRow({
  trait,
  locked,
  tuck = "",
  onChange,
  swap,
  onSwap,
  points = null,
  about,
  more,
  planned = null,
  swappedTo = null,
  exception,
  asked,
}: {
  trait: SheetTraitOut;
  locked: boolean;
  /** Classes that hide its −, + and × while the sheet is read on a phone. */
  tuck?: string;
  /** A merit or flaw change asked of the home troupe, not yet decided. */
  asked?: "adding" | "removing";
  /** The catalogue's entry for the trait: its description and page open under the row. */
  about?: TraitOut;
  /** More under the description: a discipline's powers. */
  more?: ReactNode;
  /** Held by exception: asked of staff, or given by them. */
  exception?: ExceptionOut;
  /** A merit or flaw's fixed point value: shown instead of dots. */
  points?: number | null;
  /** The rating a change in the cart would give it. */
  planned?: number | null;
  /** What a swap in the cart would change it to. */
  swappedTo?: string | null;
  onChange: (rating: number) => void;
  swap: { cost: number; others: string[] } | null;
  onSwap: (to: string) => void;
}) {
  const [swapping, setSwapping] = useState(false);
  const [to, setTo] = useState("");
  const named = useClanName();
  const pending = trait.pending_from !== null;
  // Only in the cart: not on the saved sheet yet.
  const adding = trait.id.startsWith("cart/");
  // Which one, for a trait held more than once: "Raise Retainers: Bocephus".
  const which = named(trait.detail ? `${trait.name}: ${trait.detail}` : trait.name);
  // A troupe's own merit or flaw: "★ House merit of Night Court".
  const houseLabel = trait.house?.label ?? about?.house?.label;
  const houseSummary = trait.house?.summary || about?.house?.summary;
  if (points !== null) {
    const removing = planned === 0;
    return (
      <div className="grid min-h-7 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 text-sm">
        <TraitInfo
          name={<span className={removing ? "line-through" : adding || asked ? "text-gold" : undefined}>{named(trait.name)}</span>}
          after={
            <>
              {trait.detail && <span className="text-mist">: {trait.detail}</span>}
              {(adding || removing) && <span className="ml-2 text-xs text-gold">in the cart</span>}
              {asked && (
                <span className="ml-2">
                  <Badge tone="gold">{asked === "adding" ? "Awaiting approval" : "Removal awaiting approval"}</Badge>
                </span>
              )}
              <GrantedBy trait={trait} points />
              <Opened trait={trait} />
              {exception && <ExceptionMark exception={exception} />}
              <BannedMark change={about?.changed} />
              <CategoryMark change={about?.changed} />
              {houseLabel && <HouseMark label={houseLabel} />}
              {trait.house?.applied && (
                <span className="ml-2 text-xs text-mist">given by staff{trait.house.applied.free ? ", free" : ""}</span>
              )}
            </>
          }
          description={about?.description}
          wording={about?.changed}
          summary={houseSummary}
          page={about?.page_reference}
        />
        <span className="flex shrink-0 items-center gap-2">
          <Badge tone="gold">{points}</Badge>
          {!locked && removing && (
            <Button variant="ghost" className="min-h-6 px-1 text-xs" onClick={() => onChange(trait.rating ?? 0)}>
              Keep
            </Button>
          )}
          {!locked &&
            !removing &&
            // One staff applied, only staff take away.
            !trait.house?.applied &&
            (adding || (trait.rating !== null && trait.rating > trait.min_rating)) && (
              <span className={tuck}>
                <StepButton label={`Remove ${which}`} onClick={() => onChange(0)}>
                  ×
                </StepButton>
              </span>
            )}
        </span>
      </div>
    );
  }
  if (swap && !locked) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <TraitInfo
          name={trait.name}
          after={swappedTo && <span className="text-gold"> → {named(swappedTo)}</span>}
          description={about?.description}
          wording={about?.changed}
          page={about?.page_reference}
        />
        {swapping ? (
          <span className="flex items-center gap-1">
            <Select
              aria-label={`Swap ${named(trait.name)} for`}
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="h-8 py-0"
            >
              <option value="">Swap for…</option>
              {swap.others.map((o) => (
                <option key={o} value={o}>
                  {named(o)}
                </option>
              ))}
            </Select>
            <Button
              variant="secondary"
              disabled={!to}
              onClick={() => {
                onSwap(to);
                setSwapping(false);
              }}
            >
              Add to cart · {swap.cost} XP
            </Button>
          </span>
        ) : (
          <Button variant="ghost" className={tuck} onClick={() => setSwapping(true)}>
            Swap
          </Button>
        )}
      </div>
    );
  }
  const current = planned ?? trait.rating ?? 0;
  return (
    <div className="grid min-h-7 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 text-sm">
      <TraitInfo
        name={<span className={pending || adding ? "text-gold" : undefined}>{named(trait.name)}</span>}
        after={
          <>
            {trait.detail && <span className="text-mist">: {trait.detail}</span>}
            {pending && (
              <span className="ml-2">
                <Badge tone="gold">Awaiting approval</Badge>
              </span>
            )}
            <GrantedBy trait={trait} />
            <Opened trait={trait} />
            {exception && <ExceptionMark exception={exception} />}
            <BannedMark change={about?.changed} />
              <CategoryMark change={about?.changed} />
          </>
        }
        description={about?.description}
        wording={about?.changed}
        more={more}
        page={about?.page_reference}
      />
      {trait.rating !== null && (
        <span className="flex shrink-0 items-center gap-2">
          <Rating value={trait.rating} pendingFrom={trait.pending_from} planned={planned} of={pipsOf(trait.category)} />
          {!locked && (
            <span className={tuck}>
              <StepButtons>
                <StepButton
                  label={`Lower ${which}`}
                  reason={
                    current > trait.min_rating || adding
                      ? undefined
                      : current <= trait.free_rating
                        ? "These dots were free, not bought with XP; only storytellers can take them away."
                        : "Accepted by the home troupe; only storytellers can take these dots away."
                  }
                  disabled={pending || current <= trait.min_rating}
                  onClick={() => onChange(current - 1)}
                >
                  −
                </StepButton>
                <StepButton label={`Raise ${which}`} disabled={pending} onClick={() => onChange(current + 1)}>
                  +
                </StepButton>
              </StepButtons>
            </span>
          )}
        </span>
      )}
    </div>
  );
}

/**
 * Whether the viewer can raise a trait on the sheet (#1329): as its + shows and is
 * enabled: on a sheet that isn't `locked` (the player's own, not retired, no home
 * troupe request waiting), not `fixed` (in a category worked out from others, or a
 * merit asked of staff), with no change awaiting approval. Staff running an NPC (none
 * else open it) can while it isn't retired, on its Build tab beside the sheet.
 */
export function canRaise(trait: SheetTraitOut, sheet: { npc: boolean; retired: boolean; locked: boolean; fixed: boolean }): boolean {
  return (sheet.npc ? !sheet.retired : !sheet.locked) && !sheet.fixed && trait.pending_from === null;
}

/**
 * A discipline's powers, by dot, as the Play View lists them, and the power its
 * `next` dot would give (#1000): set apart and headed "Not yet held", so it doesn't
 * read as held, and left out (`null`) where the viewer can't raise it (#1329). Asked
 * for only once the discipline is opened, from the Play View's reference of the saved sheet.
 */
export function SheetPowers({ characterId, splat, discipline, next }: { characterId: string; splat: string; discipline: string; next: number | null }) {
  const { reference, loading, error } = useReference(characterId);
  if (loading) return <p>Loading its powers…</p>;
  if (!reference) return <ErrorText error={error} />;
  const found = reference.disciplines.find((d) => d.name === discipline);
  return (
    <>
      {found?.powers.length ? <PowerList discipline={found} /> : null}
      {next !== null && <DisciplineDots splat={splat} discipline={discipline} from={next} test={false} notHeld />}
    </>
  );
}

/**
 * Health levels, a row per level as on the example BNS sheet, each with how many
 * boxes it has: drawn as a count, not boxes to tick, since damage is tracked in
 * the Play View. Health is worked out from the rest of the sheet, so nothing here is saved.
 */
function HealthLevels({ traits, play }: { traits: SheetTraitOut[]; play?: string }) {
  return (
    <Card dense title="Health Levels">
      <p className="mb-2 text-xs text-mist">{HEALTH_RULE}</p>
      <ul className="flex flex-col gap-1.5 text-sm">
        {healthRows(traits).map(({ name, boxes, trait }) => (
          <li key={name} className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="w-24 shrink-0">{name}</span>
            <span role="img" aria-label={`${name}: ${boxes} boxes`} className="flex items-center gap-1">
              {Array.from({ length: boxes }, (_, i) => (
                <span key={i} className="h-1.5 w-4 rounded-full bg-parchment/50" />
              ))}
              <span className="ml-1 text-parchment tabular-nums">{boxes}</span>
            </span>
            {trait && trait.granted_rating !== 0 && trait.granted_by.length > 0 && (
              <span className="ml-auto text-xs text-mist">
                {trait.granted_rating > 0 ? `+${trait.granted_rating}` : trait.granted_rating} from{" "}
                {trait.granted_by.join(", ")}
              </span>
            )}
          </li>
        ))}
      </ul>
      {play && (
        <Link to={play} className="mt-2 inline-block text-sm text-gold underline hover:text-parchment">
          Track damage in the Play View →
        </Link>
      )}
    </Card>
  );
}

/** The troupes the character is in: its home troupe, which holds the sheet, and any it visits. */
function TroupesCard({
  character,
  sheet,
  mine,
  edits,
}: {
  character: CharacterOut;
  sheet: SheetOut;
  mine: boolean;
  /** Whether this viewer changes the sheet, and so takes back what waits on it. */
  edits: boolean;
}) {
  const named = useClanName();
  const withdraw = useAction((approvalId: string) =>
    unwrap(
      api.DELETE("/api/characters/{character_id}/disciplines/{approval_id}", {
        params: {
          path: { character_id: character.id, approval_id: approvalId },
        },
      }),
    ),
  );

  return (
    <Card dense title="Troupes">
      {!sheet.troupes.length ? (
        <p className="text-sm text-mist">
          {mine ? (
            <>
              In your vault, in no troupe. Ask a troupe to be its home on the{" "}
              <Link
                className="text-gold underline"
                to={`/characters/${character.id}/troupes`}
              >
                Troupes tab
              </Link>
              ; once it accepts, the character plays there.
            </>
          ) : (
            "In no troupe."
          )}
        </p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm">
          {sheet.troupes.map((t) => (
            <li key={t.troupe_id} className="flex flex-wrap items-center gap-2">
              <span>{t.troupe_name}</span>
              {t.home ? (
                <Badge tone="gold">Home</Badge>
              ) : (
                <Badge>Visiting</Badge>
              )}
              {t.waiting && <Badge tone="blood">Waiting to be accepted</Badge>}
              {t.titles.map((title) => (
                <Badge key={title} tone="gold">
                  {title}
                </Badge>
              ))}
            </li>
          ))}
        </ul>
      )}
      <BuiltTo character={character} className="mt-2 text-sm text-mist" />
      {sheet.home_troupe_id === null && sheet.troupes.length > 0 && mine && (
        <p className="mt-2 text-xs text-mist">
          Visiting only. To play here for downtimes and XP, ask for a home
          troupe on the{" "}
          <Link
            className="text-gold underline"
            to={`/characters/${character.id}/troupes`}
          >
            Troupes tab
          </Link>
          .
        </p>
      )}
      {sheet.pending_disciplines.length > 0 && (
        <div className="mt-3 border-t border-ash pt-3 text-sm">
          <p className="mb-2 text-mist">
            Waiting for the home troupe to approve. The XP is held, and refunded
            if they decline.
          </p>
          <ul className="flex flex-col gap-1">
            {sheet.pending_disciplines.map((d) => (
              <li
                key={d.approval_id}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <span>
                  {d.kind === "merit_flaw" ? (
                    <>
                      {named(askedText(d))}
                      {d.quest && <span className="text-mist"> · answered with the quest {d.quest}</span>}
                    </>
                  ) : (
                    <>
                      {named(d.name)}
                      {d.detail && `: ${d.detail}`} {d.from_rating} → {d.to_rating}{" "}
                      {d.free_change ? `(a free change, ${-d.cost} XP back)` : `(${d.cost} XP)`}
                    </>
                  )}
                </span>
                {edits && !d.quest && (
                  <Button
                    variant="ghost"
                    onClick={() => withdraw.mutate(d.approval_id)}
                    disabled={withdraw.isPending}
                  >
                    Withdraw
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <ErrorText error={withdraw.error} />
    </Card>
  );
}

/** A merit or flaw change waiting on the home troupe, as "Buy off Dark Fate (6 XP held)". */
export function askedText(d: SheetOut["pending_disciplines"][number]): string {
  const name = d.detail ? `${d.name}: ${d.detail}` : d.name;
  const flaw = d.category === "flaws";
  if (d.to_rating > d.from_rating) {
    return flaw ? `Take on ${name} (gives ${-d.cost} XP once approved)` : `Add ${name} (${d.cost} XP held)`;
  }
  if (d.free_change) {
    return flaw ? `Buy off ${name} as a free change (${d.cost} XP held)` : `Remove ${name} as a free change (${-d.cost} XP back once approved)`;
  }
  return flaw ? `Buy off ${name} (${d.cost} XP held)` : `Remove ${name} (no XP back)`;
}

type Pool = CreationOut["pools"][number];

function CreationPanel({
  character,
  creation,
  catalogue,
  held,
  cart,
  locked,
  mine,
}: {
  /** Only its player finishes creation. */
  mine: boolean;
  character: CharacterOut;
  creation: CreationOut;
  catalogue: CatalogueOut | undefined;
  held: SheetTraitOut[];
  cart: Cart;
  locked: boolean;
}) {
  const named = useClanName();
  const lines = cart.lines;
  // Folded away, as the wizard is the way to build (#915); open while the cart holds picks from here.
  const [open, setOpen] = useState(() => lines.some((l) => l.kind === "pick" || l.kind === "unpick"));
  const takenBack = (p: Pool, name: string, detail: string) =>
    lines.some((l) => l.kind === "unpick" && l.category === p.category && l.name === name && l.detail === detail);
  // A pick goes in its category's points, or its picks at that rating.
  const poolOf = (category: string, rating: number) =>
    creation.pools.find((o) => o.category === category && o.kind === "points") ??
    creation.pools.find((o) => o.category === category && o.rating === rating);
  const cartPicks = (p: Pool) =>
    lines.flatMap((l) => (l.kind === "pick" && poolOf(l.category, l.rating) === p ? [l] : []));
  // The pools as the cart would leave them.
  const used = (p: Pool) => {
    const kept = p.traits.filter((t) => !takenBack(p, t.name, t.detail));
    const picks = cartPicks(p);
    return p.kind === "points"
      ? kept.reduce((n, t) => n + t.pick, 0) + picks.reduce((n, l) => n + l.rating, 0)
      : kept.length + picks.length;
  };
  const byCategory = new Map<string, Pool[]>();
  for (const p of creation.pools)
    byCategory.set(p.category_name, [
      ...(byCategory.get(p.category_name) ?? []),
      p,
    ]);
  const left = creation.pools
    .filter((p) => p.kind === "picks")
    .reduce((n, p) => n + Math.max(0, p.allowed - used(p)), 0);
  // What a pool could take: traits of its category not held, nor already picked in the cart.
  const choices = (p: Pool) => {
    const taken = new Set([
      ...held.filter((t) => t.category === p.category && (t.rating ?? 0) > 0).map((t) => t.name),
      ...lines.flatMap((l) => (l.kind === "pick" && l.category === p.category ? [l.name] : [])),
    ]);
    const room = p.allowed - used(p);
    return (catalogue?.traits ?? []).filter(
      (t) =>
        t.category === p.category &&
        (!taken.has(t.name) || takenBack(p, t.name, "")) &&
        (p.kind === "picks" || p.past_budget || (t.fixed_rating ?? 1) <= room),
    );
  };

  return (
    <Card title="Character creation">
      <p className="mb-3 text-sm text-mist">
        Characters are built step by step: press Continue creating at the top.
        Experience can be spent once creation is finished.
      </p>
      {creation.xp && (
        // Merits taken in creation cost XP and flaws add it, as on Merits & flaws (p. 106).
        <p aria-label="Creation XP" className="mb-3 text-sm">
          {xpText(creation.xp)}
        </p>
      )}
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="cursor-pointer py-1 text-sm text-gold pointer-coarse:py-2.5">Quick picks (for those who know the rules)</summary>
        <p className="mt-2 mb-3 text-sm text-mist">Picks placed or taken back here wait in the cart until you apply them.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {[...byCategory].map(([category, pools]) => (
            <div key={category}>
              <SectionLabel className="mb-1">{category}</SectionLabel>
              <ul className="flex flex-col gap-1 text-sm">
                {pools.map((p) => {
                  const n = used(p);
                  // Flaws can go past their budget, with the Storyteller's OK (p. 85).
                  const options = locked || (n >= p.allowed && !p.past_budget) ? [] : choices(p);
                  return (
                    <li key={p.rating}>
                      <span className={n < p.allowed ? "text-gold" : "text-mist"}>
                        {p.kind === "points"
                          ? pointsText(n, p.allowed, p.past_budget)
                          : `At ${p.rating}: ${n} of ${p.allowed}`}
                      </span>
                      {p.traits.map((t) =>
                        takenBack(p, t.name, t.detail) ? (
                          <span key={`${t.name}/${t.detail}`} className="ml-2 inline-flex items-center gap-1">
                            <span className="text-mist line-through">
                              {named(t.name)}
                              {t.detail && `: ${t.detail}`}
                            </span>
                            <button
                              aria-label={`Keep the pick on ${named(t.name)}`}
                              className="text-xs text-gold hover:text-parchment"
                              onClick={() => cart.update((l) => l.filter((x) => !(x.kind === "unpick" && x.category === p.category && x.name === t.name && x.detail === t.detail)))}
                            >
                              keep
                            </button>
                          </span>
                        ) : (
                          <span key={`${t.name}/${t.detail}`} className="ml-2 inline-flex items-center gap-1">
                            {named(t.name)}
                            {t.detail && `: ${t.detail}`}
                            {!locked && (
                              <button
                                aria-label={`Take back the pick on ${named(t.name)}`}
                                className="text-mist hover:text-blood-bright"
                                onClick={() => cart.update((l) => unpick(l, { category: p.category, name: t.name, detail: t.detail }))}
                              >
                                ×
                              </button>
                            )}
                          </span>
                        ),
                      )}
                      {cartPicks(p).map((l) => (
                        <span key={`cart/${l.name}/${l.detail}`} className="ml-2 inline-flex items-center gap-1 text-gold">
                          {named(l.name)}
                          <span className="text-xs">(in the cart)</span>
                          <button
                            aria-label={`Take the pick on ${named(l.name)} out of the cart`}
                            className="text-mist hover:text-blood-bright"
                            onClick={() => cart.remove(l)}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      {options.length > 0 && (
                        <Select
                          aria-label={p.kind === "points" ? `Pick ${category}` : `Pick ${category} at ${p.rating}`}
                          value=""
                          onChange={(e) => {
                            const trait = options.find((t) => t.name === e.target.value);
                            if (trait)
                              cart.update((l) =>
                                pick(l, { category: p.category, name: trait.name, detail: "" }, p.kind === "points" ? (trait.fixed_rating ?? 1) : p.rating),
                              );
                          }}
                          className="mt-1 min-h-8 py-1 text-sm"
                        >
                          <option value="">{p.kind === "points" ? "Pick one…" : `Pick one at ${p.rating}…`}</option>
                          {options.map((t) => (
                            <option key={t.name} value={t.name}>
                              {named(t.name)}
                              {p.kind === "points" ? ` (${t.fixed_rating ?? 1})` : ""}
                            </option>
                          ))}
                        </Select>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        {mine && (
          <FinishCreation character={character} cart={cart} disabled={locked} variant="secondary" className="mt-4">
            {left > 0 ? `Finish creation (${left} picks left)` : "Finish creation"}
          </FinishCreation>
        )}
      </details>
    </Card>
  );
}

type PrimaryPath = SheetOut["primary_paths"][number];

/**
 * Which path of a discipline is primary: no other may go above it. A clan's
 * in-clan path is primary until the player names another; otherwise the player
 * names the first path that reached 2 dots, which must be the highest (MET: VTM p. 187).
 */
function PrimaryPathRow({ characterId, primary, locked }: { characterId: string; primary: PrimaryPath; locked: boolean }) {
  const name = useAction((path: string | null) =>
    unwrap(
      api.PUT("/api/characters/{character_id}/primary-path", {
        params: { path: { character_id: characterId } },
        body: { discipline: primary.discipline, path },
      }),
    ),
  );
  const short = (path: string) => path.replace(`${primary.discipline}: `, "");
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
      <span className="text-mist">Primary path of {primary.discipline}:</span>
      {locked ? (
        <span className="text-parchment">
          {primary.path ? short(primary.path) : "not named"}
          {primary.native && <span className="text-mist"> (in-clan)</span>}
        </span>
      ) : (
        <Select
          aria-label={`Primary path of ${primary.discipline}`}
          value={primary.path ?? ""}
          onChange={(e) => name.mutate(e.target.value || null)}
          className="min-h-8 w-auto py-1 text-sm"
        >
          {!primary.default && <option value="">Not named</option>}
          {primary.options.map((o) => (
            <option key={o} value={o}>
              {short(o)}
              {o === primary.default ? " (in-clan)" : ""}
            </option>
          ))}
        </Select>
      )}
      {!primary.path && (
        <span className="text-xs text-mist">Name the first path that reached 2 dots; no other path can go above it.</span>
      )}
      <ErrorText error={name.error} />
    </div>
  );
}
