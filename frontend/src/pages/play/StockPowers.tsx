import type { PlayView } from "../../api/types";
import { DisciplineDots } from "../../components/AboutTrait";
import { Rating } from "../../components/ui";

type Stock = NonNullable<PlayView["stock"]>;

/**
 * A Stock NPC's powers on its Scene card (#1326), to read, not to switch: each
 * discipline, path or numina with its dots and what each dot gives, from the power
 * reference or its kind's numina, and the single powers its kind gives it. A Stock
 * NPC has no attribute focuses, so none of their focus effects (MET: VTM p. 490).
 */
export function StockPowers({ stock, splat }: { stock: Stock; splat: string }) {
  const { powers, built_in: single } = stock.stats;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <ul aria-label="Powers" className="flex flex-col gap-2">
        {powers.map((p) => {
          const numina = stock.kind.numina.find((n) => n.name === p.name);
          return (
            <li key={p.name} aria-label={p.name}>
              <p className="flex items-baseline gap-2">
                <span className="text-gold">{p.name}</span>
                <Rating value={p.dots} of={p.dots} className="font-display text-parchment" />
              </p>
              <div className="text-xs leading-relaxed text-mist">
                {numina ? (
                  <>
                    <p className="mt-1 text-gold">{p.dots === 1 ? "Dot 1 gives:" : `Dots 1 to ${p.dots} give:`}</p>
                    <ol className="flex flex-col gap-1">
                      {numina.levels.slice(0, p.dots).map((level, i) => (
                        <li key={i}>
                          <Rating value={i + 1} of={i + 1} className="min-w-5 text-gold" /> {level}
                        </li>
                      ))}
                    </ol>
                  </>
                ) : (
                  <DisciplineDots splat={splat} discipline={p.name} from={1} to={p.dots} test={false} />
                )}
                {p.name === "Celerity" && (
                  <p className="mt-1 text-parchment">Acts in Celerity rounds as usual (the troupe's ruling for Stock NPCs), without Celerity's focus effects.</p>
                )}
              </div>
            </li>
          );
        })}
        {single.map((p) => (
          <li key={p.name} aria-label={p.name}>
            <span className="text-gold">{p.name}</span>
            {p.note && <span className="text-xs text-mist"> {p.note}</span>}
          </li>
        ))}
      </ul>
      <p className="text-xs text-mist">No attribute focuses, so none of its powers' focus effects (MET: VTM p. 490).</p>
    </div>
  );
}

/** Whether a Stock NPC has any powers to list. */
export function hasStockPowers(stock: Stock): boolean {
  return stock.stats.powers.length > 0 || stock.stats.built_in.length > 0;
}
