import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../components/ui";
import { OPENING_MS, type Opening } from "./opening";
import { Seal } from "./Seal";
import { plainLines } from "./sending";
import type { SealLook } from "./signet";
import "./opening.css";

/** What the animation shows of the letter being opened. */
export type Opened = { subject: string; body: string; seal: SealLook };

/**
 * A letter opened for the first time (#1477), over its page: the wax seal cracks in two and the
 * folded letter opens out, and the page is there beneath it. A seal broken before it arrived is
 * already in two, so it only unfolds. A tap, a click or Escape skips it; either way `onDone`
 * follows, once.
 */
export function OpenAnimation({ opening, letter, onDone }: { opening: Exclude<Opening, { kind: "none" }>; letter: Opened; onDone: () => void }) {
  const finished = useRef(false);
  const skip = useRef<HTMLButtonElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    done.current();
  };
  useEffect(() => {
    skip.current?.focus({ preventScroll: true });
    const timer = window.setTimeout(finish, OPENING_MS);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish();
    };
    window.addEventListener("keydown", key);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", key);
    };
    // Once, as it opens.
  }, []);
  // Written from the top of the sheet down: the subject and the first lines on the top fold,
  // more in the middle, and the rest on the bottom fold.
  const lines = plainLines(letter.body, 9, 40);
  const [top, middle, bottom] = [lines.slice(0, 2), lines.slice(2, 6), lines.slice(6)];
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Opening the letter"
      className="opening"
      data-broken={opening.broken ? "true" : "false"}
      style={{ "--opening-ms": `${OPENING_MS}ms` } as CSSProperties}
      onClick={finish}
    >
      <div className="opening-stage" aria-hidden="true">
        <div className="opening-paper">
          <Fold at="top">
            {letter.subject && <p className="opening-subject">{letter.subject}</p>}
            <Lines lines={top} />
          </Fold>
          <div className="opening-page">
            <Lines lines={middle} />
          </div>
          <Fold at="bottom">
            <Lines lines={bottom} />
          </Fold>
        </div>
        <div className="opening-seal">
          <div className="opening-half opening-half-left">
            <Seal look={letter.seal} size={60} />
          </div>
          <div className="opening-half opening-half-right">
            <Seal look={letter.seal} size={60} />
          </div>
        </div>
        {opening.broken && <p className="opening-broken">The seal was broken</p>}
      </div>
      <Button ref={skip} type="button" variant="ghost" className="opening-skip" onClick={finish}>
        Skip
      </Button>
    </div>,
    document.body,
  );
}

/**
 * One of the letter's folds: its inner face, written on, shows once it opens out; its outer face,
 * blank paper, while it is folded over the middle.
 */
function Fold({ at, children }: { at: "top" | "bottom"; children: ReactNode }) {
  return (
    <div className={`opening-fold opening-fold-${at}`}>
      <div className="opening-face opening-face-in">{children}</div>
      <div className="opening-face opening-face-out" />
    </div>
  );
}

function Lines({ lines }: { lines: string[] }) {
  return lines.map((line, i) => <p key={i}>{line}</p>);
}
