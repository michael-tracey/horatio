import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { CharacterOut, FreeChoicesOut, SheetOut, SheetTraitOut } from "../../api/types";
import { Button, ErrorText, Field, Input, Select } from "../../components/ui";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import {
  describePick,
  dotsAllowed,
  dotsOn,
  dotsPlaced,
  fill,
  heading,
  optionOf,
  place,
  placed,
  pointsUsed,
  picksOf,
  rule,
  sayable,
  setDetail,
  setDots,
  slot,
  stillToChoose,
  toggle,
  toSend,
  type FreePick,
} from "./freeChoices";

/**
 * The fields for choosing the free traits a merit gives (Ventrue Royalty and five
 * more), one block for each thing it gives. It holds nothing itself: the picks are
 * the caller's, so the Add panel can keep them in the cart, the sheet can save
 * them, and the creation wizard can use it as it is.
 */
export function FreeChoicesFields({
  offers,
  picks,
  onChange,
}: {
  offers: FreeChoicesOut[];
  picks: FreePick[];
  onChange: (picks: FreePick[]) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      {offers.map((offer) => (
        <fieldset key={offer.grant} className="flex flex-col gap-2 rounded border border-ash p-2">
          <legend className="px-1 text-sm text-parchment">{heading(offer)}</legend>
          <p className="text-xs text-mist">{rule(offer)}</p>
          {offer.dots != null ? (
            <Dots offer={offer} picks={picks} onChange={onChange} />
          ) : offer.places ? (
            <Places offer={offer} picks={picks} onChange={onChange} />
          ) : offer.points != null ? (
            <Budget offer={offer} picks={picks} onChange={onChange} />
          ) : (
            <Slots offer={offer} picks={picks} onChange={onChange} />
          )}
        </fieldset>
      ))}
    </div>
  );
}

type Part = { offer: FreeChoicesOut; picks: FreePick[]; onChange: (picks: FreePick[]) => void };

/** Dots to place, one amount for each different trait. */
function Places({ offer, picks, onChange }: Part) {
  const taken = new Set(picksOf(picks, offer).map((p) => p.name));
  return (
    <div className="flex flex-wrap gap-3">
      {offer.places!.map((amount) => {
        const here = placed(picks, offer, amount)?.name ?? "";
        return (
          <Field key={amount} label={`${amount} dots in`}>
            <Select value={here} onChange={(e) => onChange(place(picks, offer, amount, e.target.value))}>
              <option value="">Choose…</option>
              {offer.options.map((o) => (
                <option key={o.name} value={o.name} disabled={taken.has(o.name) && o.name !== here}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Field>
        );
      })}
    </div>
  );
}

/** Dots to spread over the traits, as many on one as it takes (Walking Atrocity's). */
function Dots({ offer, picks, onChange }: Part) {
  const placedNow = dotsPlaced(picks, offer);
  if (offer.dots === 0 && placedNow === 0) return null;
  return (
    <>
      <div className="flex flex-wrap gap-3">
        {offer.options.map((o) => {
          const here = dotsOn(picks, offer, o.name);
          const most = Math.max(here, dotsAllowed(picks, offer, o.name));
          return (
            <Field key={o.name} label={`Bonus dots in ${o.name}`}>
              <Select value={String(here)} onChange={(e) => onChange(setDots(picks, offer, o.name, Number(e.target.value)))}>
                {Array.from({ length: most + 1 }, (_, n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </Field>
          );
        })}
      </div>
      <p className={`text-xs ${placedNow > (offer.dots ?? 0) ? "text-blood-bright" : "text-gold"}`}>
        {placedNow} of {offer.dots} placed
        {placedNow > (offer.dots ?? 0) ? `: Morality rose, so give up ${placedNow - (offer.dots ?? 0)}.` : ""}
      </p>
    </>
  );
}

/** A few traits to choose, each in a slot of its own (with its words, for a "Custom" one). */
function Slots({ offer, picks, onChange }: Part) {
  const count = offer.count ?? 1;
  const chosen = new Set(picksOf(picks, offer).map((p) => `${p.name}/${p.detail}`));
  return (
    <div className="flex flex-wrap gap-3">
      {Array.from({ length: count }, (_, i) => {
        const here = slot(picks, offer, i);
        const need = here && optionOf(offer, here.name)?.needs_detail;
        return (
          <div key={i} className="flex flex-col gap-1">
            <Field label={count === 1 ? `Your free ${offer.category_name.toLowerCase()}` : `${offer.category_name}, choice ${i + 1}`}>
              <Select value={here?.name ?? ""} onChange={(e) => onChange(fill(picks, offer, i, e.target.value))}>
                <option value="">Choose…</option>
                {offer.options.map((o) => (
                  <option key={o.name} value={o.name} disabled={!o.needs_detail && chosen.has(`${o.name}/`) && o.name !== here?.name}>
                    {o.name}
                    {o.rating ? ` (${o.rating})` : ""}
                  </option>
                ))}
              </Select>
            </Field>
            {here && need && (
              <Input
                aria-label={`${here.name}, in your words (choice ${i + 1})`}
                placeholder={here.name === "Custom" ? "In your own words" : "Which?"}
                maxLength={200}
                value={here.detail}
                onChange={(e) => onChange(fill(picks, offer, i, here.name, e.target.value))}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Merits to tick, up to a number of points. */
function Budget({ offer, picks, onChange }: Part) {
  const used = pointsUsed(picks, offer);
  const mine = picksOf(picks, offer);
  return (
    <>
      <p className="text-xs text-gold">
        {used} of {offer.points} points
      </p>
      <ul className="flex max-h-60 flex-col overflow-y-auto">
        {offer.options.map((o) => {
          const on = mine.find((p) => p.name === o.name);
          const fits = used + (o.rating ?? 0) <= (offer.points ?? 0);
          return (
            <li key={o.name} className={`flex flex-wrap items-center gap-2 px-1 py-0.5 text-sm ${!on && !fits ? "opacity-50" : ""}`}>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={!!on} disabled={!on && !fits} onChange={(e) => onChange(toggle(picks, offer, o.name, e.target.checked))} />
                {o.name}
                {o.rating ? <span className="text-gold"> ({o.rating})</span> : null}
              </label>
              {on && o.needs_detail && (
                <Input
                  aria-label={`${o.name}, which?`}
                  placeholder="Which?"
                  maxLength={200}
                  className="min-h-8 w-44 py-1 text-xs"
                  value={on.detail}
                  onChange={(e) => onChange(setDetail(picks, offer, o.name, on.detail, e.target.value))}
                />
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/**
 * Under a merit on the sheet: the free traits its player chose, and until a home
 * troupe accepts the character, a way to choose or change them. On an NPC its
 * staff choose them at any time (#577), unless its creation picks place them.
 * `folded`, it is one line of what was given and what is left to choose, the
 * choices opening under it on demand (the NPC builder's, #1037).
 */
export function FreeChoicesRow({ character, trait, editable, folded = false }: { character: CharacterOut; trait: SheetTraitOut; editable: boolean; folded?: boolean }) {
  const offers = trait.free_choices ?? [];
  const saved = offers.flatMap((o) => o.picks.map((p) => ({ grant: o.grant, name: p.name, detail: p.detail, amount: p.amount })));
  const [draft, setDraft] = useState<FreePick[] | null>(null);
  const client = useQueryClient();
  const save = useAction(async (picks: FreePick[]) => {
    const { sheet } = await unwrap(
      api.PUT("/api/characters/{character_id}/traits/choices", {
        params: { path: { character_id: character.id } },
        body: { category: trait.category, name: trait.name, detail: trait.detail, picks: toSend(picks) },
      }),
    );
    // The sheet, here or in the NPC builder, shows them at once, and the form closes, unless more was chosen meanwhile (#1739).
    for (const key of [["sheet", character.id], ["sheet", character.id, null]]) client.setQueryData<SheetOut>(key, (shown) => shown && sheet);
    setDraft((now) => kept(now, picks, null));
  });
  if (offers.length === 0) return null;
  const locked = offers.find((o) => o.locked)?.locked ?? null;
  const open = editable && !locked;
  const done = offers.every((o) => o.complete);
  // Walking Atrocity at Morality 5 or more, with nothing placed: nothing to choose yet.
  const nothingToPlace = offers.every((o) => o.dots === 0 && o.picks.length === 0);
  // An NPC's fitted creation picks place the merit's dots (Ventrue Royalty's): nothing to choose here.
  const placedElsewhere = character.kind === "npc" && !!locked;

  const shown = offers.filter((o) => !placedElsewhere || o.picks.length > 0);
  const choose = draft === null && open && !nothingToPlace && (
    <Button
      variant="ghost"
      className="min-h-7 px-1 py-0 text-xs text-gold"
      aria-label={`${done ? "Edit" : "Choose"} the free traits for ${trait.name}`}
      aria-expanded={folded ? false : undefined}
      onClick={() => setDraft(saved)}
    >
      {done ? (folded ? "Change" : "Edit") : "Choose"}
    </Button>
  );
  // Folded, the line stays while the choices are open, its button closing them.
  const close = folded && draft !== null && (
    <Button
      variant="ghost"
      className="min-h-7 px-1 py-0 text-xs text-gold"
      aria-label={`Close the free traits for ${trait.name}`}
      aria-expanded
      onClick={() => {
        save.reset();
        setDraft(null);
      }}
    >
      Close
    </Button>
  );
  const given = shown.flatMap((o) => o.picks.map(describePick));
  const left = stillToChoose(shown);

  return (
    <div className="mb-1 ml-3 border-l border-ash pl-3 text-xs" data-free-choices={trait.name}>
      {folded && shown.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-1.5">
          <span className="text-mist">Given free:</span>
          {given.length > 0 && <span className="text-parchment">{given.join(", ")}</span>}
          {left && (
            <span className="text-gold">
              {given.length > 0 ? "· " : ""}
              {left}
            </span>
          )}
          {given.length === 0 && !left && <span className="text-mist">none yet</span>}
          {choose}
          {close}
        </p>
      )}
      {!folded && shown.map((o) => (
        <p key={o.grant} className="flex flex-wrap items-center gap-1.5">
          <span className={o.picks.length === 0 && o.dots !== 0 ? "text-gold" : "text-mist"}>
            {o.dots != null ? "Bonus dots, one for each dot of Morality below 5:" : `${o.category_name.replace(/^./, (c) => c.toUpperCase())} given free:`}
          </span>
          {o.picks.length === 0 && <span className={o.dots === 0 ? "text-mist" : "text-gold"}>{o.dots === 0 ? "none yet" : "not chosen yet"}</span>}
          {o.picks.map((p) => (
            <span key={`${p.name}/${p.detail}`} className="rounded border border-ash px-1.5 text-parchment">
              {describePick(p)}
            </span>
          ))}
          {o.dots != null && o.picks.length > 0 && <DotsLeft offer={o} />}
        </p>
      ))}
      {!folded && choose}
      {locked && (saved.length > 0 || placedElsewhere) && <p className="text-mist">{locked}</p>}
      {draft !== null && (
        <form
          className="mt-1.5 flex flex-col gap-2 rounded border border-ash bg-night/50 p-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(draft);
          }}
        >
          <FreeChoicesFields offers={offers} picks={draft} onChange={setDraft} />
          <ErrorText error={save.error} />
          <div className="flex gap-2">
            <Button type="submit" className="min-h-8 px-3 py-1 text-xs" disabled={save.isPending || !sayable(draft, offers)}>
              Save
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="min-h-8 px-3 py-1 text-xs"
              onClick={() => {
                save.reset();
                setDraft(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Beside Walking Atrocity's placed dots: how many more Morality gives, or how many it now takes. */
function DotsLeft({ offer }: { offer: FreeChoicesOut }) {
  const placed = offer.picks.reduce((sum, p) => sum + p.amount, 0);
  const dots = offer.dots ?? 0;
  if (placed === dots) return null;
  return placed < dots ? (
    <span className="text-gold">{dots - placed} more to place</span>
  ) : (
    <span className="text-gold">Morality rose: {placed - dots} to give up</span>
  );
}
