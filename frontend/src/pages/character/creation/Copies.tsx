import { useState, type ReactNode } from "react";
import { Button, Input } from "../../../components/ui";
import { ChoiceSelect } from "../ChoiceSelect";

/** One copy of a merit or flaw taken more than once: its pick's key, and what it is for. */
export type Copy = { key: string; detail: string };

/** "Needs 2 points; 1 left.", or null when there is room (or the budget may be passed). */
export function shortText(points: number, left: number | null): string | null {
  if (left === null || points <= left) return null;
  return `Needs ${points} ${points === 1 ? "point" : "points"}; ${Math.max(0, left)} left.`;
}

/** The choices another copy could be for: those no copy has already (p. 253, a different skill each time). */
export function choicesLeft(choices: string[], copies: Copy[]): string[] {
  const taken = new Set(copies.map((c) => c.detail.trim()).filter(Boolean));
  return choices.filter((c) => !taken.has(c));
}

/**
 * A merit or flaw the rules let a character take more than once, each copy for
 * something else (Skill Aptitude for another skill, Thaumaturgic Expertise for another
 * path, #1452). The same control on every step's "From merits" fold and on Merits &
 * flaws: each copy its own line, with its own Remove, the count beside the name, and a
 * row to add another, offering only what no copy has yet. There is no one switch for
 * them all, so none is dropped without being named.
 */
export function Copies({
  name,
  about,
  points,
  copies,
  choices,
  fields,
  asks,
  placeholder,
  left,
  refused,
  busy = false,
  onAdd,
  onRemove,
  detail,
  under,
}: {
  /** The trait's name, as the player sees it. */
  name: string;
  /** What goes beside the name: its points and page. */
  about?: ReactNode;
  points: number;
  copies: Copy[];
  /** What a copy can be for (the skills, the paths), or none for a detail typed in. */
  choices?: string[] | null;
  /** Skills bought once per field: a choice of one asks for the field too. */
  fields: Set<string>;
  /** What the detail is, asked ("Which skill?"). */
  asks?: string | null;
  placeholder?: string;
  /** The points left in the budget, or null where it may be passed (flaws, p. 85). */
  left: number | null;
  /** Why another can't be taken, from the rules. */
  refused?: ReactNode;
  /** Saving: nothing can be added or removed meanwhile. */
  busy?: boolean;
  onAdd: (detail: string) => void;
  onRemove: (copy: Copy) => void;
  /** A copy's detail as a control of its own (Merits & flaws names it there); else its text. */
  detail?: (copy: Copy, n: number) => ReactNode;
  /** What goes under a copy: a clash with another, a choice it gives. */
  under?: (copy: Copy, n: number) => ReactNode;
}) {
  const [next, setNext] = useState("");
  const open = choices ? choicesLeft(choices, copies) : null;
  // A choice taken by a copy since it was chosen here is chosen again.
  const chosen = open && next && !open.some((c) => next === c || next.startsWith(`${c}:`)) ? "" : next;
  const short = shortText(points, left);
  const named = (copy: Copy, n: number) => (copy.detail.trim() ? `${name}: ${copy.detail.trim()}` : `${name} ${n + 1}`);
  const taken = (detail: string) => copies.some((c) => c.detail.trim().toLowerCase() === detail.trim().toLowerCase());
  const ready = !!chosen.trim() && !taken(chosen) && !short && !refused && !busy && (!open || open.length > 0);
  const ask = asks ?? "Which?";
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>
        <span className="text-parchment">{name}</span>
        {copies.length > 1 && <span className="ml-1 text-gold">×{copies.length}</span>} {about}
      </p>
      <ul aria-label={`${name} taken`} className="flex flex-col gap-1">
        {copies.map((copy, n) => (
          <li key={copy.key} className="flex flex-col gap-0.5">
            <span className="flex flex-wrap items-center gap-2 pl-4">
              {detail ? detail(copy, n) : <span className="text-parchment">{named(copy, n)}</span>}
              <Button
                type="button"
                variant="ghost"
                aria-label={`Remove ${named(copy, n)}`}
                disabled={busy}
                className="min-h-8 px-2 text-xs underline"
                onClick={() => onRemove(copy)}
              >
                Remove
              </Button>
            </span>
            {under?.(copy, n)}
          </li>
        ))}
      </ul>
      <div role="group" aria-label={`Add another ${name}`} className="flex flex-wrap items-center gap-2 pl-4">
        <span className="text-xs text-mist">Add another:</span>
        {open ? (
          <ChoiceSelect
            label={`Another ${name}: ${ask}`}
            placeholder={ask}
            className="h-8 w-auto py-0"
            choices={open}
            fields={fields}
            value={chosen}
            onChange={setNext}
          />
        ) : (
          <Input
            aria-label={`Another ${name}: ${ask}`}
            placeholder={placeholder ?? ask}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            className="h-8 w-48 py-0"
          />
        )}
        <Button
          type="button"
          variant="secondary"
          disabled={!ready}
          className="min-h-8 px-3 text-xs"
          onClick={() => {
            onAdd(chosen.trim());
            setNext("");
          }}
        >
          Add · {points} {points === 1 ? "point" : "points"}
        </Button>
      </div>
      {refused && <p className="pl-4 text-xs text-blood-bright">{refused}</p>}
      {!refused && short && <p className="pl-4 text-xs text-mist">{short}</p>}
      {!refused && !short && open?.length === 0 && <p className="pl-4 text-xs text-mist">Taken for every choice there is.</p>}
      {!open && chosen.trim() && taken(chosen) && <p className="pl-4 text-xs text-blood-bright">Picked already for that; give this one another.</p>}
    </div>
  );
}
