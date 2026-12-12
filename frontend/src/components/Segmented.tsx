import { useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";

function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}

/** A choice a `Segmented` or a `RadioList` offers. */
export type ChoiceValue = string | number | boolean;

export type SegmentedOption<T extends ChoiceValue> = {
  value: T;
  /** A word or two: "Pips", "A4", "21:30". */
  label: ReactNode;
  /** This one can't be chosen now (an attribute's rank the rules refuse): greyed, and the arrow keys pass over it. */
  disabled?: boolean;
};

/**
 * One choice of 2 to 4 short ones, side by side in one bordered row (`role="radiogroup"`):
 * the chosen one gold on ash. Where the row is too wide, they wrap to more lines. Each is at least 40 px tall on a touch screen. Arrow keys
 * move the choice, Home and End go to the first and last, and Tab leaves the row.
 *
 * Which to use: a `Segmented` for 2 to 4 options that need no explaining (Numbers or
 * Pips, US Letter or A4). A `RadioList` where each option needs a line of explanation.
 * A `Select` for more than about 7.
 *
 * `value` is the chosen one, or none of them (Theme's Light, which is never kept).
 */
export function Segmented<T extends ChoiceValue>({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
}: {
  /** The question it answers, as its accessible name: "Show ratings as". */
  label: string;
  value: T | null | undefined;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** For the row: its place in the layout. */
  className?: string;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const chosen = options.findIndex((o) => o.value === value);
  const open = (i: number) => !options[i]!.disabled;
  // The next option that can be chosen, going round from `from` by `by` (1 or -1).
  const next = (from: number, by: number) => {
    for (let n = 1; n <= options.length; n++) {
      const i = (((from + by * n) % options.length) + options.length) % options.length;
      if (open(i)) return i;
    }
    return null;
  };
  // Tab reaches the row once, on the chosen option, or the first that can be chosen where none is.
  const tabStop = chosen === -1 ? (next(-1, 1) ?? 0) : chosen;
  const move = (e: KeyboardEvent, from: number) => {
    const to =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? next(from, 1)
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? next(from, -1)
          : e.key === "Home"
            ? next(-1, 1)
            : e.key === "End"
              ? next(options.length, -1)
              : null;
    if (to === null) return;
    e.preventDefault();
    buttons.current[to]?.focus();
    if (to !== chosen) onChange(options[to]!.value);
  };
  return (
    // Too wide for its place (Large text on a narrow phone), the options wrap to a second line
    // rather than run off its edge (#1297). Each draws its lines left and above, a pixel out, so
    // the row's own border hides them on the outer edge and only the lines between them show.
    <span role="radiogroup" aria-label={label} className={cx("inline-flex max-w-full flex-wrap overflow-hidden rounded-md border border-ash", className)}>
      {options.map((o, i) => {
        const on = i === chosen;
        return (
          <button
            key={String(o.value)}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={i === tabStop ? 0 : -1}
            disabled={disabled || o.disabled}
            onClick={() => {
              if (!on) onChange(o.value);
            }}
            onKeyDown={(e) => move(e, i)}
            className={cx(
              "-mt-px -ml-px min-h-9 border-t border-l border-ash px-3 text-sm transition-colors focus-visible:-outline-offset-2 disabled:cursor-not-allowed pointer-coarse:min-h-10",
              on ? "bg-gold/20 text-gold" : o.disabled ? "text-line" : "text-mist hover:text-parchment",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </span>
  );
}
