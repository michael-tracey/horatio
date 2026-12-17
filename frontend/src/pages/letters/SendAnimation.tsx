import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../components/ui";
import { Seal } from "./Seal";
import { asciiInitial, ciphertext, durationOf, plainLines, RELAYS, shellQuoted, type Ending, type Sending } from "./sending";
import { styleOf, type SealLook } from "./signet";
import "./sending.css";

/** What the animation shows of the letter going out. */
export type Outgoing = {
  subject: string;
  body: string;
  to: string[];
  seal: SealLook;
  // What the writer said the seal looks like (#1474), shown under it.
  sealDescription?: string | null;
  ending: Ending;
  // The Retainer carrying it (#1474), named on the courier's tag.
  courier?: string | null;
};

/**
 * The letter going out (#1475), over the page, once Send has worked: folded into an envelope,
 * sealed with the signet and sent; or, for a character with Computer 3 or more, typed in a
 * green terminal and sent from there. A tap, a click or Escape skips it; either way `onDone`
 * follows, once.
 */
export function SendAnimation({ sending, letter, onDone }: { sending: Exclude<Sending, { kind: "none" }>; letter: Outgoing; onDone: () => void }) {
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
    const timer = window.setTimeout(finish, durationOf(sending));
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
  const level = sending.kind === "terminal" ? sending.level : undefined;
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Sending the letter"
      className="sending"
      data-kind={sending.kind}
      data-level={level}
      data-ending={letter.ending}
      style={{ "--sending-ms": `${durationOf(sending)}ms` } as CSSProperties}
      onClick={finish}
    >
      {sending.kind === "envelope" ? <Envelope letter={letter} /> : <Terminal level={sending.kind === "terminal" ? sending.level : 3} letter={letter} />}
      <p className="sr-only" aria-live="polite">
        {letter.subject ? `“${letter.subject}” sent.` : "Sent."}
      </p>
      <Button ref={skip} type="button" variant="ghost" className="sending-skip" onClick={finish}>
        Skip
      </Button>
    </div>,
    document.body,
  );
}

/** The letter folds into its envelope, the flap closes, the seal is pressed, and it goes. */
function Envelope({ letter }: { letter: Outgoing }) {
  const lines = plainLines(letter.body, 4, 34);
  return (
    <div className="sending-stage" aria-hidden="true">
      <div className={`sending-leaving sending-leaving-${letter.ending}`}>
        <div className="sending-paper">
          <p className="sending-paper-subject">{letter.subject}</p>
          {lines.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
        </div>
        <div className="sending-envelope">
          <div className="sending-envelope-back" />
          <div className="sending-envelope-front" />
          <div className="sending-envelope-flap" />
          <Seal look={letter.seal} size={56} className="sending-seal" />
          {letter.to.length > 0 && <p className="sending-envelope-to">{letter.to.length > 2 ? `${letter.to[0]} and ${letter.to.length - 1} others` : letter.to.join(" and ")}</p>}
        </div>
        {letter.sealDescription && <p className="sending-seal-words">{letter.sealDescription}</p>}
      </div>
      {letter.ending === "sack" && <div className="sending-sack" />}
      {letter.ending === "courier" && (
        <div className="sending-courier">
          <div className="sending-hand" />
          {letter.courier && <span className="sending-tag">{letter.courier}</span>}
        </div>
      )}
    </div>
  );
}

/** When the ciphertext stops scrambling, in milliseconds from the start. */
const ENCRYPTED_AT = 1700;

/** The signet's initial in ASCII art, where the wax seal would be. */
function Art({ at, lines }: { at: number; lines: string[] }) {
  return (
    <span className="sending-line sending-art" style={{ "--at": `${at}ms` } as CSSProperties}>
      {lines.join("\n")}
    </span>
  );
}

/** One line in the terminal: typed out where it is a command, shown where it is output. */
function Line({ at, children, typed = false, className = "" }: { at: number; children: string; typed?: boolean; className?: string }) {
  return (
    <span className={`sending-line ${typed ? "sending-typed" : ""} ${className}`} style={{ "--at": `${at}ms`, "--chars": children.length } as CSSProperties}>
      {children}
    </span>
  );
}

/**
 * The view zooms out from the letter, typed on a screen, to the terminal around it, where it is
 * sent. At 4 the words scramble into ciphertext first; at 5 it also goes through relays, under
 * the signet's initial in ASCII art.
 */
function Terminal({ level, letter }: { level: 3 | 4 | 5; letter: Outgoing }) {
  const lines = plainLines(letter.body);
  const to = letter.to.map(shellQuoted).join(" ");
  const art = useMemo(
    () => (level === 5 && letter.seal.initial ? (asciiInitial(letter.seal.initial, styleOf(letter.seal.style).font) ?? [`[ ${letter.seal.initial} ]`]) : level === 5 ? ["[   ]"] : []),
    [level, letter.seal],
  );
  const [cipher, setCipher] = useState(() => ciphertext(44));
  // The ciphertext scrambles until it is done encrypting.
  useEffect(() => {
    if (level < 4) return;
    const timer = window.setInterval(() => setCipher(ciphertext(44)), 70);
    const stop = window.setTimeout(() => window.clearInterval(timer), ENCRYPTED_AT);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(stop);
    };
  }, [level]);
  // When each line shows, in milliseconds: the zoom out takes the first 900.
  let at = 900;
  const next = (gap: number) => (at += gap);
  const out: { key: string; node: ReactNode }[] = [];
  const push = (key: string, node: ReactNode) => out.push({ key, node });
  if (level >= 4) {
    push(
      "encrypt",
      <Line at={next(0)} typed>
        {"$ seal --encrypt letter.txt"}
      </Line>,
    );
    push(
      "cipher",
      <Line at={next(350)} className="sending-cipher">
        {cipher}
      </Line>,
    );
    push("encrypted", <Line at={next(ENCRYPTED_AT - at)}>{"encrypting… done"}</Line>);
  }
  if (level === 5) {
    push("art", <Art at={next(150)} lines={art} />);
    RELAYS.forEach((relay, i) => push(`relay-${relay.name}`, <Line at={next(i ? 150 : 200)}>{`  hop ${i + 1}  ${relay.name.padEnd(9)} ${relay.at}`}</Line>));
  }
  push("send", <Line at={next(level >= 4 ? 300 : 0)} typed>{`$ send --to ${to || "nobody"} letter.txt${level >= 4 ? ".sealed" : ""}`}</Line>);
  push("sent", <Line at={next(level === 5 ? 380 : 420)} className="sending-sent">{`sent. ${letter.to.length === 1 ? "1 recipient" : `${letter.to.length} recipients`}`}</Line>);
  return (
    <div className="sending-stage" aria-hidden="true">
      <div className="sending-terminal">
        <div className="sending-terminal-bar">
          <span />
          <span />
          <span />
          <em>letter.txt</em>
        </div>
        <pre className="sending-screen">
          <span className="sending-letter-text">
            <span className="sending-dim">{"$ cat letter.txt\n"}</span>
            {`Subject: ${letter.subject}\n\n`}
            {lines.join("\n")}
            {"\n"}
          </span>
          {out.map(({ key, node }) => (
            <span key={key} className="sending-row">
              {node}
              {"\n"}
            </span>
          ))}
          <span className="sending-cursor" style={{ "--at": `${at + 200}ms` } as CSSProperties} />
        </pre>
      </div>
    </div>
  );
}
