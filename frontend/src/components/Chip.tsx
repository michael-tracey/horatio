/** A filter to show, drawn like the Add panel's chips, pressed while on: a rules category, with how many it holds, or a kind of change in a character's log. */
export function Chip({ label, count, pressed, onClick }: { label: string; count?: number; pressed: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`shrink-0 rounded-full border px-3 py-1 text-sm whitespace-nowrap pointer-coarse:py-2 ${
        pressed ? "border-gold/60 bg-gold/10 text-parchment" : "border-ash text-mist hover:text-parchment"
      }`}
    >
      {label}
      {count != null && (
        <>
          {" "}
          <span className="text-gold">{count}</span>
        </>
      )}
    </button>
  );
}
