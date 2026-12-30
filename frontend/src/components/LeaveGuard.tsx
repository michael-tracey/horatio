import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router";
import { asksBeforeLeaving, savedBeforeLeaving } from "../hooks";
import { Dialog } from "./Dialog";
import { Button } from "./ui";

/** Whether to go on without changes not saved, asked before leaving them: Cancel stays with them. */
export function LeaveQuestion({ open, onStay, onLeave }: { open: boolean; onStay: () => void; onLeave: () => void }) {
  return (
    <Dialog title="Leave this page?" open={open} onClose={onStay}>
      <p className="text-sm">Your changes here aren't saved. Leave anyway? They'll be lost.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="danger" onClick={onLeave}>
          Leave
        </Button>
        <Button variant="secondary" onClick={onStay}>
          Cancel
        </Button>
      </div>
    </Dialog>
  );
}

/** How long leaving waits for what is unsaved to be saved before it asks. */
const SLOW_MS = 3000;

/**
 * Leaving once `saved` says nothing would be lost (#1740): `leave` goes at once if so, and
 * otherwise, or when saving is slow, it asks. Saved while it asks, it goes too. `stop` to stay.
 */
export function useSavedFirst() {
  const [asking, setAsking] = useState(false);
  const now = useRef(0);
  const stop = () => {
    now.current += 1;
    setAsking(false);
  };
  const leave = async (saved: () => Promise<boolean>, go: () => void) => {
    const mine = (now.current += 1);
    const here = () => now.current === mine;
    const slow = setTimeout(() => here() && setAsking(true), SLOW_MS);
    const safe = await saved();
    clearTimeout(slow);
    if (!here()) return;
    if (!safe) return setAsking(true);
    stop();
    go();
  };
  return { asking, leave, stop };
}

/** Once, round every page: going to another page in the app while a form has
 * changes not saved (useLeaveWarning with `inApp`) asks first. Cancel stays with
 * the changes; Leave goes on without them. One that can be saved is, and asks only
 * if that fails or is slow. */
export function LeaveGuard() {
  const blocker = useBlocker(asksBeforeLeaving);
  const { asking, leave, stop } = useSavedFirst();
  const blocked = blocker.state === "blocked";
  const latest = useRef(blocker);
  useEffect(() => {
    latest.current = blocker;
  });
  useEffect(() => {
    if (!blocked) return;
    void leave(savedBeforeLeaving, () => latest.current.proceed?.());
    return stop;
  }, [blocked]);
  // Only a blocked navigation has reset and proceed; once it goes on, closing is nothing.
  return <LeaveQuestion open={blocked && asking} onStay={() => blocker.reset?.()} onLeave={() => blocker.proceed?.()} />;
}
