import type { LetterFindingOut, LetterSummaryOut } from "../../api/types";

/** A forged letter's truth, for its sender's side and staff (#1495): whom it's forged as, and how. */
export function ForgedLines({ letter: l }: { letter: Pick<LetterSummaryOut, "forged_as" | "forged_how"> }) {
  if (!l.forged_as) return null;
  return (
    <>
      <p className="text-xs text-mist">Forged: its recipients see it from {l.forged_as}, under their seal.</p>
      {l.forged_how && <p className="text-xs break-words whitespace-pre-line text-mist">How it's forged: {l.forged_how}</p>}
    </>
  );
}

/**
 * What examining the letter found (#1495), as a downtime action: for the character who had it
 * examined, theirs; for staff, every one. Each names the character it was found for.
 */
export function Examined({ found }: { found: LetterFindingOut[] }) {
  if (!found.length) return null;
  return (
    <section aria-label="What examining it found" className="flex flex-col gap-1 rounded-md border border-gold/60 p-3 text-sm">
      <h2 className="text-sm font-semibold text-gold">Examined</h2>
      {found.map((f, i) => (
        <p key={i}>
          <span className="text-mist">For {f.character_name}: </span>
          {f.words}
        </p>
      ))}
    </section>
  );
}
