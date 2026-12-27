import { useBlocker } from "react-router";
import { asksBeforeLeaving } from "../hooks";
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

/** Once, round every page: going to another page in the app while a form has
 * changes not saved (useLeaveWarning with `inApp`) asks first. Cancel stays with
 * the changes; Leave goes on without them. */
export function LeaveGuard() {
  const blocker = useBlocker(asksBeforeLeaving);
  // Only a blocked navigation has reset and proceed; once it goes on, closing is nothing.
  return <LeaveQuestion open={blocker.state === "blocked"} onStay={() => blocker.reset?.()} onLeave={() => blocker.proceed?.()} />;
}
