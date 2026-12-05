// The small pictures on the Play View's and the Scene view's pills (#1246), drawn
// in the pill's own colour. Each goes beside a word, so screen readers skip it.

/** A wifi fan: connected to Horatio, whatever the connection; struck through when not. */
export function WifiIcon({ off = false }: { off?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <path d="M1.5 6.2A9.5 9.5 0 0 1 14.5 6.2" />
      <path d="M3.6 8.9A6.2 6.2 0 0 1 12.4 8.9" />
      <path d="M5.9 11.3A3 3 0 0 1 10.1 11.3" />
      <circle cx="8" cy="13.6" r="0.9" fill="currentColor" stroke="none" />
      {off && <path d="M2.5 1.5 13.5 14.5" />}
    </svg>
  );
}

/** A phone's outline, with rays beside it while its screen is kept on. */
export function PhoneIcon({ on = false }: { on?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
      <rect x="5" y="1.75" width="6" height="12.5" rx="1.3" />
      <path d="M7.25 11.9h1.5" />
      {on && <path d="M3.3 5.3 1.9 4.4M3.3 8H1.6M3.3 10.7l-1.4.9M12.7 5.3l1.4-.9M12.7 8h1.7M12.7 10.7l1.4.9" />}
    </svg>
  );
}
