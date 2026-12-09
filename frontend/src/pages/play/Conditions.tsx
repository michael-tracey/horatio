import type { PlayConditionOut } from "../../api/types";

/**
 * The lasting conditions staff put on the character (#1372) that its player sees: what
 * each is and does, and when it ends. Kept with the Play View, so they show with no
 * signal. A hidden one never comes here, whoever looks.
 */
export function PlayConditions({ conditions }: { conditions: PlayConditionOut[] }) {
  if (conditions.length === 0) return null;
  return (
    <section aria-label="Conditions" className="rounded-lg border border-ash bg-dusk p-3">
      <h2 className="mb-1 text-base text-gold">Conditions</h2>
      <ul className="flex flex-col gap-2 text-sm">
        {conditions.map((c) => (
          <li key={c.id} aria-label={c.name} className="flex flex-col gap-0.5 border-t border-ash pt-2 first:border-0 first:pt-0">
            <span className="text-parchment">{c.name}</span>
            <span className="text-mist">{c.standing}</span>
            {c.effect && <span>{c.effect}</span>}
            {c.flaw && <span>Has the flaw {c.flaw} while it lasts.</span>}
            {(c.source || c.page) && <span className="text-xs text-mist">{[c.source, c.page].filter(Boolean).join(" · ")}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
