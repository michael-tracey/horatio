import { useEffect, useId, useRef, type ReactNode } from "react";

/** On a phone, the whole screen. */
const PHONE_FULL = "max-sm:m-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-screen max-sm:max-w-none max-sm:rounded-none max-sm:border-0 max-sm:open:flex max-sm:open:flex-col";
/** On a phone, a sheet up from the foot of the screen, the width of it. */
const PHONE_SHEET = "max-sm:mt-auto max-sm:mb-0 max-sm:w-screen max-sm:max-w-none max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0";

/** A modal dialog over the page: Escape, the × or a click outside closes it.
 * Its content mounts only while open, so forms inside start fresh each time.
 * A wide one has room for a form of several columns; a `phoneFull` one fills a
 * phone's screen, with a Close button across its foot in place of the ×.
 * `actions` go in its header, beside the title (a menu, say). One that `asksToClose`
 * stays open until `open` turns false: Escape goes to `onClose` as the × does, for a
 * form that asks before its changes are lost. */
export function Dialog({
  title,
  open,
  onClose,
  wide = false,
  phoneFull = false,
  phoneSheet = false,
  asksToClose = false,
  actions,
  children,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  wide?: boolean;
  phoneFull?: boolean;
  phoneSheet?: boolean;
  asksToClose?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // Whether it is meant to be open, for a browser that closes it on Escape all the same.
  const meant = useRef(open);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    meant.current = open;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // React passes a dialog's close up to the dialogs around it: a dialog opened
      // from another (Move from a person's Characters) closes only itself.
      onClose={(e) => {
        if (e.target !== e.currentTarget) return;
        // Escape twice in a row can't be held back: it shows again, to ask.
        if (asksToClose && meant.current) e.currentTarget.showModal();
        onClose();
      }}
      onCancel={(e) => {
        if (!asksToClose || e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className={`m-auto text-left ${wide ? "w-[min(48rem,calc(100vw-2rem))]" : "w-[min(28rem,calc(100vw-2rem))]"} rounded-lg border border-ash bg-dusk p-0 text-parchment shadow-xl backdrop:bg-black/60 ${phoneFull ? PHONE_FULL : ""} ${phoneSheet ? PHONE_SHEET : ""}`}
    >
      <div className="flex items-center justify-between gap-3 border-b border-ash px-4 py-3">
        <h2 id={titleId} className="min-w-0 font-display text-gold wrap-anywhere">
          {title}
        </h2>
        {actions && <div className="ml-auto shrink-0">{open && actions}</div>}
        <button type="button" aria-label="Close" className={`text-xl leading-none text-mist hover:text-parchment ${phoneFull ? "max-sm:hidden" : ""} ${phoneSheet ? "-my-2 -mr-2 min-h-11 min-w-11" : ""}`} onClick={onClose}>
          ×
        </button>
      </div>
      <div className={`p-4 ${phoneFull ? "max-sm:flex-1 max-sm:overflow-y-auto" : ""}`}>{open && children}</div>
      {phoneFull && (
        <div className="border-t border-ash px-4 py-3 sm:hidden">
          <button type="button" className="min-h-11 w-full rounded-md border border-ash text-parchment hover:border-gold" onClick={onClose}>
            Close
          </button>
        </div>
      )}
    </dialog>
  );
}
