import { LinkNow } from "./LinkNow";

/**
 * The way back at the top of a page (#1325). On a phone, which has no hover to show
 * it is a link, a chip: a seen edge (`line`, as a small button's), a slight fill,
 * parchment at full size, so it reads as something to tap. From `sm` up, the quiet
 * grey line of words it has always been, brightening under the pointer. `Breadcrumb`
 * draws its phone chip with this too, so the two can't drift apart.
 */
const PAGE = [
  "inline-flex min-h-10 min-w-0 max-w-full items-center text-sm text-mist hover:text-parchment",
  "max-sm:rounded-md max-sm:border max-sm:border-line max-sm:bg-dusk max-sm:px-3 max-sm:text-base max-sm:text-parchment max-sm:active:bg-ash",
].join(" ");
/** A print page's own bar is black on grey whatever the theme, like the paper under it. */
const PRINT = "inline-flex min-h-10 min-w-0 max-w-full items-center text-sm underline";

/**
 * The way back, as "← {label}" (#902). The label names the place it goes to ("All
 * locations", the troupe's name), never just "Back", except on a print page going
 * back to the page it was opened from. A link when given `to`; a button when the
 * way back is in the page itself (`onClick`), looking the same. Two or more levels
 * up is a `Breadcrumb` instead. In a column, give it `self-start` so only its words
 * are the link.
 */
export function BackLink({
  label,
  to,
  now,
  onClick,
  relative,
  print = false,
  className = "",
}: { label: string; print?: boolean; className?: string } & (
  | { to: string; now?: () => string; relative?: "path"; onClick?: undefined }
  | { onClick: () => void; to?: undefined; now?: undefined; relative?: undefined }
)) {
  const classes = `${print ? PRINT : PAGE} ${className}`;
  const text = <span className="truncate">← {label}</span>;
  if (to === undefined)
    return (
      <button type="button" className={classes} onClick={onClick}>
        {text}
      </button>
    );
  return (
    <LinkNow to={to} now={now} relative={relative} className={classes}>
      {text}
    </LinkNow>
  );
}
