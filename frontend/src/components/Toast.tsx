import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router";

/**
 * The shared toast: one short line at the foot of the screen saying what just
 * happened, with an optional button such as Undo (issue #358).
 *
 *   const toast = useToast();
 *   toast({ message: "Spent 1 Blood · 9/10", action: { label: "Undo", onClick: undo } });
 *
 * One toast at a time: a new one takes the place of the last. It goes by itself
 * after 4 seconds, or 8 with a button so there is time to press it, and waits
 * while keyboard focus is on its button. It sits above the foot of the screen,
 * clear of the bars fixed there (the Play View's drawer button, the cart), and
 * above any element marked `data-toast-clear` (a sheet open from the foot of
 * the screen) as it appears. Screen readers read it out politely. Changing page clears it, as its
 * button would act on the page that is gone. While a modal dialog is open (a tab's Settings,
 * #909), it shows in that dialog: the page under it is dimmed, covered on a phone, and out of reach.
 */

export type ToastAction = { label: string; onClick: () => void };
export type ToastIn = {
  message: string;
  action?: ToastAction;
  /** How long it stays, in ms, if not the usual. */
  duration?: number;
};

type Shown = ToastIn & { id: number; lift: number; host: HTMLDialogElement | null };

/** The dialog open on top, if any, for a toast to show in: Horatio's dialogs are all modal. */
function openDialog(): HTMLDialogElement | null {
  const open = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
  return open[open.length - 1] ?? null;
}

/** How far up the screen the tops of elements marked `data-toast-clear` reach, in px. */
function clearance(): number {
  let lift = 0;
  for (const el of document.querySelectorAll("[data-toast-clear]")) {
    const box = el.getBoundingClientRect();
    if (box.height > 0) lift = Math.max(lift, window.innerHeight - box.top);
  }
  return lift;
}

const PLAIN = 4_000;
const WITH_ACTION = 8_000;

/** Outside a ToastProvider (a component's own test) a toast is quietly dropped. */
const ToastContext = createContext<(toast: ToastIn) => void>(() => {});

/** Show a toast in place of any already showing. */
export function useToast(): (toast: ToastIn) => void {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Shown | null>(null);
  const next = useRef(0);
  const show = useCallback((t: ToastIn) => setToast({ ...t, id: ++next.current, lift: clearance(), host: openDialog() }), []);
  const { pathname } = useLocation();
  useEffect(() => setToast(null), [pathname]);
  // A dialog that closes as the toast comes (a form's Save) or while it shows hands it back to the page,
  // as does one that goes without closing, with the row it is in (Remove, once the list is read again).
  const host = toast?.host;
  useEffect(() => {
    if (!host) return;
    const back = () => setToast((now) => (now?.host === host ? { ...now, host: null } : now));
    if (!host.open || !host.isConnected) back();
    host.addEventListener("close", back);
    const gone = new MutationObserver(() => !host.isConnected && back());
    gone.observe(document.body, { childList: true, subtree: true });
    return () => {
      host.removeEventListener("close", back);
      gone.disconnect();
    };
  }, [host]);
  return (
    <ToastContext.Provider value={show}>
      {children}
      {/* Always in the page, so a screen reader hears each toast as it arrives. 5.5rem above the
          home indicator (#1535), or 8px above a sheet, whose height already clears it. */}
      <div
        aria-live="polite"
        aria-atomic="true"
        className="pointer-events-none fixed inset-x-0 z-40 flex justify-center px-safe-4"
        style={{ bottom: `max(5.5rem + env(safe-area-inset-bottom, 0px), ${(toast?.lift ?? 0) + 8}px)` }}
      >
        {toast && !toast.host && <ToastCard key={toast.id} toast={toast} onDone={() => setToast((now) => (now?.id === toast.id ? null : now))} />}
      </div>
      {toast?.host &&
        createPortal(
          <div role="status" className="pointer-events-none fixed inset-x-0 bottom-safe-22 z-40 flex justify-center px-safe-4">
            <ToastCard key={toast.id} toast={toast} onDone={() => setToast((now) => (now?.id === toast.id ? null : now))} />
          </div>,
          toast.host,
        )}
    </ToastContext.Provider>
  );
}

function ToastCard({ toast, onDone }: { toast: Shown; onDone: () => void }) {
  const [held, setHeld] = useState(false);
  const duration = toast.duration ?? (toast.action ? WITH_ACTION : PLAIN);
  // The provider's own renders don't restart the clock.
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => done.current(), duration);
    return () => window.clearTimeout(timer);
  }, [held, duration]);
  return (
    <div
      className="pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-lg border border-gold/50 bg-dusk px-4 py-2 text-sm text-parchment shadow-2xl"
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <p className="min-w-0 flex-1 py-1.5">{toast.message}</p>
      {toast.action && (
        <button
          type="button"
          className="-mr-2 min-h-10 shrink-0 rounded-md px-3 font-medium text-gold hover:bg-gold/10"
          onClick={() => {
            toast.action!.onClick();
            onDone();
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
}
