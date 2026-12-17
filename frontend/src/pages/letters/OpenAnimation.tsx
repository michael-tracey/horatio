import { useEffect, useRef, type CSSProperties } from "react";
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
  const lines = plainLines(letter.body, 4, 34);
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
          <div className="opening-fold opening-fold-top" />
          <div className="opening-page">
            {letter.subject && <p className="opening-subject">{letter.subject}</p>}
            {lines.map((line, i) => (
              <p key={i}>{line}</p>
            ))}
          </div>
          <div className="opening-fold opening-fold-bottom" />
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
