import { PageRef, pageLabel } from "../../components/TraitInfo";
import { useClanName } from "../../components/ClanNames";

/** What the character's flaws do, said where it matters (#1617): "Blood Rot: 1 normal damage for each Blood you spend… (p. 260)". */
export function FlawNotes({ flaws, className = "mt-2" }: { flaws: { name: string; page: string | null; note: string }[]; className?: string }) {
  const named = useClanName();
  if (flaws.length === 0) return null;
  return (
    <ul className={`flex flex-col gap-1 text-xs text-mist ${className}`} aria-label="From your flaws">
      {flaws.map((f) => (
        <li key={f.name}>
          <span className="text-parchment">{named(f.name)}:</span> {f.note}
          {pageLabel(f.page) && (
            <span className="whitespace-nowrap">
              {" "}
              (<PageRef page={f.page} />)
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
