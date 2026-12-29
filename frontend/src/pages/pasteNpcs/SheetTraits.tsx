import { useState } from "react";
import { Button, Field, Input, Select } from "../../components/ui";
import type { Reviewed, Whole } from "./drafts";
import type { Book, SheetTrait } from "./reader";
import { ATTRIBUTE_NAMES, DOTS_MOST, FOCUS, isListed, ONE_ONLY, type PastedTrait } from "./sheetReader";

/** A pasted sheeted NPC's traits, for staff to put right (#1693): the rest of its sheet is built on its own page. */
export function SheetTraits({ w, book, review, edit }: { w: Whole; book: Book; review: Reviewed | undefined; edit: (edits: Partial<Whole>) => void }) {
  const set = (traits: PastedTrait[]) => edit({ traits });
  const shown = (t: PastedTrait) => book.traits.find((x) => x.category === t.category && x.name === t.name)?.shown ?? t.name;
  /** The one trait of a category that has only one: its clan. */
  const one = (category: string, label: string) => (
    <Field label={label}>
      <Select
        value={w.traits.find((t) => t.category === category)?.name ?? ""}
        onChange={(e) => {
          const others = w.traits.filter((t) => t.category !== category);
          // First, as a clan decides what the rest costs.
          set(e.target.value ? [{ category, name: e.target.value, detail: "", rating: null }, ...others] : others);
        }}
      >
        <option value="">Not said</option>
        {book.traits
          .filter((t) => t.category === category)
          .map((t) => (
            <option key={t.name} value={t.name}>
              {t.shown}
            </option>
          ))}
      </Select>
    </Field>
  );
  const categories = book.categories.filter((c) => isListed(c.key) && w.traits.some((t) => t.category === c.key));
  const refused = (t: PastedTrait) => review?.refused.find((r) => r.index === w.traits.indexOf(t))?.message;
  // Those shown elsewhere say it here.
  const apart = w.traits.filter((t) => !isListed(t.category) && refused(t));
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        {one("clan", "Clan")}
        {one("sect", "Sect")}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {ATTRIBUTE_NAMES.map((name) => (
          <Attribute key={name} name={name} w={w} book={book} set={set} />
        ))}
      </div>
      {apart.map((t) => (
        <p key={`${t.category}/${t.name}`} className="text-xs text-blood-bright">
          {shown(t)}: {refused(t)}
        </p>
      ))}
      {categories.map((c) => (
        <section key={c.key} aria-label={c.name} className="flex flex-col gap-1">
          <h4 className="text-mist">{c.name}</h4>
          <ul className="flex flex-col divide-y divide-ash">
            {w.traits.map((t, i) =>
              t.category !== c.key ? null : (
                <li key={i} className="flex flex-wrap items-center gap-x-2 py-1">
                  <span className="min-w-0 flex-1 break-words">
                    {t.name === "Custom" && t.detail ? t.detail : `${shown(t)}${t.detail && `: ${t.detail}`}`}
                  </span>
                  {t.rating !== null && (
                    <span className="w-20">
                      <Input
                        type="number"
                        min={1}
                        max={DOTS_MOST}
                        aria-label={`${shown(t)} rating`}
                        value={t.rating}
                        onChange={(e) => set(w.traits.map((x, j) => (j === i ? { ...x, rating: Math.min(DOTS_MOST, Math.max(1, Math.floor(Number(e.target.value) || 1))) } : x)))}
                      />
                    </span>
                  )}
                  <Button type="button" variant="ghost" aria-label={`Remove ${shown(t)}`} onClick={() => set(w.traits.filter((_, j) => j !== i))}>
                    Remove
                  </Button>
                  {refused(t) && <p className="w-full text-xs text-blood-bright">{refused(t)}</p>}
                </li>
              ),
            )}
          </ul>
        </section>
      ))}
      <AddTrait w={w} book={book} set={set} />
      {!!review?.broken.length && (
        <details>
          <summary className="cursor-pointer py-2 text-gold">Against the rules: {review.broken.length}. It can still be made.</summary>
          <ul className="list-disc pl-5 text-xs text-mist">
            {review.broken.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Attribute({ name, w, book, set }: { name: string; w: Whole; book: Book; set: (traits: PastedTrait[]) => void }) {
  const category = FOCUS[name]!;
  const held = w.traits.find((t) => t.category === category)?.name;
  const focuses = book.traits.filter((t) => t.category === category).map((t) => t.name);
  const others = (key: string, trait?: string) => w.traits.filter((t) => !(t.category === key && (!trait || t.name === trait)));
  const rating = w.traits.find((t) => t.category === "attributes" && t.name === name)?.rating;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-1">
      <Field label={name}>
        <Input
          type="number"
          min={0}
          max={DOTS_MOST}
          value={rating ?? ""}
          onChange={(e) => {
            const n = Math.min(DOTS_MOST, Math.max(0, Math.floor(Number(e.target.value) || 0)));
            const rest = others("attributes", name);
            set(n ? [...rest, { category: "attributes", name, detail: "", rating: n }] : rest);
          }}
        />
      </Field>
      <Field label={`${name} focus`}>
        <Select value={held ?? ""} onChange={(e) => set([...others(category), ...(e.target.value ? [{ category, name: e.target.value, detail: "", rating: 1 }] : [])])}>
          <option value="">None</option>
          {focuses.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}

function AddTrait({ w, book, set }: { w: Whole; book: Book; set: (traits: PastedTrait[]) => void }) {
  const [category, setCategory] = useState("skills");
  const has = (t: SheetTrait) => w.traits.some((x) => x.category === t.category && x.name === t.name && !x.detail);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Add to">
        <Select value={category} onChange={(e) => setCategory(e.target.value)}>
          {book.categories
            .filter((c) => isListed(c.key))
            .map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}
              </option>
            ))}
        </Select>
      </Field>
      <Field label="Trait to add">
        <Select
          value=""
          onChange={(e) => {
            const t = book.traits.find((x) => x.category === category && x.name === e.target.value);
            if (t) set([...w.traits.filter((x) => !(ONE_ONLY.has(category) && x.category === category)), { category, name: t.name, detail: "", rating: t.rated ? (t.fixed ?? 1) : null }]);
          }}
        >
          <option value="">Choose…</option>
          {book.traits
            .filter((t) => t.category === category && t.name !== "Custom" && !has(t))
            .map((t) => (
              <option key={t.name} value={t.name}>
                {t.shown}
              </option>
            ))}
        </Select>
      </Field>
    </div>
  );
}
