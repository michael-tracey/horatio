import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useParams, useSearchParams } from "react-router";
import { api, unwrap } from "../api/client";
import type { EquipmentItemOut } from "../api/types";
import { BackLink } from "../components/BackLink";
import { useDates } from "../dates";
import { printPage } from "../fonts";
import { usePreferences } from "../hooks";
import { useLoaded } from "../loaded";
import { PAPERS, pageRule } from "../paper";
import { useTitle } from "../title";
import { pages, perPageText } from "./badgeLayout";
import { CharacterWayBack } from "./character/CharacterWayBack";
import { CutMarks } from "./CutMarks";
import { CARD_SIZES, cardGrid, cardItems, cardOf, firstTicked, printedOn, usedUp, type CardSize, type ItemCard } from "./itemCards";

/** One character's item cards, from its Equipment tab: all it holds but the used up, or those in `?items=`. */
export function CharacterItemCardsPage() {
  const { characterId = "" } = useParams();
  const [params] = useSearchParams();
  const only = params.get("items");
  const held = useQuery({
    queryKey: ["character-equipment", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/equipment", { params: { path: { character_id: characterId } } })),
  });
  const loaded = useLoaded(held);
  if (held.isPending) return <p className="p-8 text-black">Loading…</p>;
  if (loaded.instead) return <p className="p-8 text-black">{held.error?.message}</p>;
  const name = loaded.data.items[0]?.character_name;
  return (
    <Cards
      key={`${characterId}/${only ?? ""}`}
      back={{ label: name ?? "The character", to: `/characters/${characterId}/equipment` }}
      characterId={characterId}
      title={name}
      troupe={loaded.data.home_troupe_name ?? null}
      items={loaded.data.items}
      chosen={only?.split(",").filter(Boolean)}
    />
  );
}

/** Item cards for characters of a troupe, from its roster: those in `?characters=`, or everyone. */
export function TroupeItemCardsPage() {
  const { troupeId = "" } = useParams();
  const [params] = useSearchParams();
  const ids = params.get("characters")?.split(",").filter(Boolean);
  const held = useQuery({
    queryKey: ["item-cards", troupeId, ids ?? "all"],
    queryFn: () =>
      unwrap(api.GET("/api/troupes/{troupe_id}/equipment", { params: { path: { troupe_id: troupeId }, query: { character_id: ids } } })),
  });
  const loaded = useLoaded(held);
  if (held.isPending) return <p className="p-8 text-black">Loading…</p>;
  if (loaded.instead) return <p className="p-8 text-black">{held.error?.message}</p>;
  return (
    <Cards
      key={`${troupeId}/${ids?.join(",") ?? ""}`}
      back={{ label: "Characters", to: `/troupes/${troupeId}/roster` }}
      title={loaded.data.troupe_name}
      troupe={loaded.data.troupe_name}
      items={loaded.data.items}
    />
  );
}

/**
 * The cards on paper (#1377), as the book has them (MET: VTM p. 515): each item's
 * statistics on a card for a storyteller to check and sign before play. On screen, Back,
 * the size and Print above, and a tick for each item, a used-up one unticked at first
 * (#1404); printed, as many to a page as the person's paper holds, touching, with cut
 * marks along every cut line. Its `key` says whose items they are, and which: the ticks start
 * again for others (#1672), which Afresh can't do, as the address's `?` part names them too.
 */
function Cards({
  items,
  back,
  characterId,
  title,
  troupe,
  chosen,
}: {
  items: EquipmentItemOut[];
  back: { label: string; to: string };
  characterId?: string;
  title?: string;
  troupe: string | null;
  chosen?: string[];
}) {
  useTitle(`Item cards · ${title ?? "Equipment"}`);
  const prefs = usePreferences();
  const dates = useDates();
  const [size, setSize] = useState<CardSize>("index");
  const all = cardItems(items);
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(firstTicked(all, chosen)));
  const cards = all.filter((i) => ticked.has(i.id)).map((i) => cardOf(i, troupe, dates));
  const paper = PAPERS[prefs.paper];
  const { columns, perPage } = cardGrid(size, prefs.paper);
  const { width } = CARD_SIZES[size];
  const today = printedOn(dates);
  const tick = (id: string, on: boolean) =>
    setTicked((was) => {
      const next = new Set(was);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const several = new Set(all.map((i) => i.character_id)).size > 1;
  return (
    <div className="min-h-screen bg-neutral-200 py-6 pt-safe-6 text-black print:min-h-0 print:bg-white print:py-0">
      {/* Cards fill the paper themselves: no page margin, no browser header. */}
      <style>{pageRule(prefs.paper, "0")}</style>
      <div className="mx-auto mb-4 flex max-w-[8.5in] flex-col gap-3 px-4 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {characterId ? <CharacterWayBack print characterId={characterId} back={back} /> : <BackLink print label={back.label} to={back.to} />}
          <span className="text-sm">
            {cards.length === 1 ? "1 card" : `${cards.length} cards`} · {perPageText(perPage, prefs.paper)}
          </span>
          <span className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-sm">
              Size
              <select value={size} onChange={(e) => setSize(e.target.value as CardSize)} className="rounded border border-neutral-400 bg-white px-1 py-0.5">
                {Object.entries(CARD_SIZES).map(([value, { label }]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button onClick={() => void printPage()} disabled={cards.length === 0} className="rounded bg-black px-4 py-1.5 text-sm text-white disabled:opacity-40">
              Print
            </button>
          </span>
        </div>
        {all.length > 0 && (
          <fieldset className="rounded border border-neutral-400 bg-white px-3 py-2 text-sm">
            <legend className="px-1">Items to print</legend>
            <ul className="grid gap-x-4 sm:grid-cols-2">
              {all.map((i) => (
                <li key={i.id}>
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={ticked.has(i.id)} onChange={(e) => tick(i.id, e.target.checked)} />
                    {several ? `${i.name}, held by ${i.character_name}` : i.name}
                    {usedUp(i) && <span className="text-neutral-600">{" (used up)"}</span>}
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        )}
      </div>
      {all.length === 0 && <p className="text-center text-sm">No equipment to make a card for.</p>}
      {all.length > 0 && cards.length === 0 && <p className="text-center text-sm print:hidden">No items ticked.</p>}
      {pages(cards, perPage).map((page, i) => {
        const across = Math.min(columns, page.length);
        return (
          <section
            key={i}
            aria-label={`Page ${i + 1}`}
            style={{ "--page-w": `${paper.width}in`, "--page-h": `${paper.height}in` } as CSSProperties}
            className="mb-6 overflow-x-auto px-4 print:mb-0 print:overflow-visible print:flex print:h-(--page-h) print:w-(--page-w) print:items-center print:justify-center print:px-0 print:break-after-page print:last:break-after-auto"
          >
            <div
              className="relative mx-auto flex max-w-[8.5in] flex-wrap justify-center-safe gap-6 print:mx-0 print:grid print:max-w-none print:gap-0"
              style={{ gridTemplateColumns: `repeat(${across}, ${width}in)` }}
            >
              {page.map((card) => (
                <Card key={`${card.id}/${size}`} card={card} size={size} printed={today} />
              ))}
              <CutMarks across={across} down={Math.ceil(page.length / columns)} />
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** How far a card's text shrinks, a step at a time, while it overflows its card. */
const SHRINK = [1, 0.9, 0.8, 0.72, 0.64, 0.56];

/** Each size's text in points, before it shrinks: the name, and the rest. */
const TEXT: Record<CardSize, { name: number; text: number }> = {
  index: { name: 15, text: 9 },
  small: { name: 12, text: 7.5 },
};

/** A card's step in SHRINK: after each render, a step further while its contents
 * overflow; again from the start once fonts finish loading. */
function useShrink() {
  const card = useRef<HTMLElement>(null);
  const [step, setStep] = useState(0);
  const [, setFonts] = useState(0);
  useLayoutEffect(() => {
    const el = card.current;
    if (el && el.scrollHeight > el.clientHeight + 1 && step < SHRINK.length - 1) setStep(step + 1);
  });
  useEffect(() => {
    const fonts = document.fonts;
    if (!fonts) return;
    const again = () => {
      setStep(0);
      setFonts((n) => n + 1);
    };
    fonts.addEventListener("loadingdone", again);
    return () => fonts.removeEventListener("loadingdone", again);
  }, []);
  return [card, SHRINK[step]!] as const;
}

/** One item's card: black on white, to spare the ink, with a line for the storyteller who checks it. */
function Card({ card, size, printed }: { card: ItemCard; size: CardSize; printed: string }) {
  const [ref, shrink] = useShrink();
  const { width, height } = CARD_SIZES[size];
  const pt = (x: number) => `${+(x * shrink).toFixed(2)}pt`;
  const { name, text } = TEXT[size];
  return (
    <article
      ref={ref}
      aria-label={card.name}
      style={{ width: `${width}in`, height: `${height}in`, fontSize: pt(text) }}
      className="flex shrink-0 flex-col overflow-hidden border border-black bg-white px-[0.15in] py-[0.12in] font-serif leading-snug text-black shadow print:shadow-none"
    >
      <header className="flex items-baseline justify-between gap-2 border-b border-black pb-0.5">
        <h2 style={{ fontSize: pt(name) }} className="font-bold leading-tight">
          {card.name}
        </h2>
        <p className="shrink-0 text-right">{card.holder}</p>
      </header>
      <p className="mt-0.5 italic">
        {card.kind}
        {card.facts && <span className="not-italic"> · {card.facts}</span>}
      </p>
      {card.qualities.length > 0 && (
        <ul aria-label={`${card.name}'s qualities`} className="mt-0.5">
          {card.qualities.map((q) => (
            <li key={q}>• {q}</li>
          ))}
        </ul>
      )}
      {card.effects.map((e) => (
        <p key={e}>★ {e}</p>
      ))}
      {(card.bloodOf || card.uses) && <p className="mt-0.5 font-semibold">{[card.bloodOf, card.uses].filter(Boolean).join(" · ")}</p>}
      {card.description && <p className="mt-0.5 italic">{card.description}</p>}
      {card.expiry && (
        <p className="mt-0.5">
          {card.expiry}.{card.expiryNote && ` ${card.expiryNote}`}
        </p>
      )}
      <footer className="mt-auto flex items-end justify-between gap-3 pt-1">
        <span>
          {card.troupe && <span className="block">{card.troupe}</span>}
          <span className="block">Printed {printed}</span>
        </span>
        <span className="flex items-end gap-1">
          Checked by
          <span aria-hidden className="inline-block w-[1.1in] border-b border-black" />
        </span>
      </footer>
    </article>
  );
}
