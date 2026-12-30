import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { Button, Field, Input, Textarea } from "../../components/ui";
import type { LetterOut } from "../../api/types";
import { useLeaveWarning } from "../../hooks";
import type { Awards } from "./LetterAwards";
import type { Touches } from "./LetterTouches";
import type { LetterFields } from "./WriteLetter";

/** All a letter's form holds. */
export type Written = { fields: LetterFields; touches: Touches; awards: Awards; enclose: string };

/** A letter being written, what its subject and words were as the form opened: a reply's quote, and the draft it was saved as from here, if it was. */
type Unsent = Written & { at: string; opened: { subject: string; body: string }; made: LetterOut | null };

const Kept = createContext<{ current: Unsent | null } | null>(null);

/** The letter the address is for: a reply is one to each letter it answers. */
function useHere(): string {
  const { pathname, search } = useLocation();
  return `${pathname}?${new URLSearchParams(search).get("reply") ?? ""}`;
}

/**
 * Keeps the letter being written on a character's page while the page round it is put away
 * (#1678): the character no longer theirs, say. It is kept for its own address alone, and
 * goes once they go elsewhere, having been asked first.
 */
export function KeepsUnsent({ children }: { children: ReactNode }) {
  const [kept] = useState<{ current: Unsent | null }>(() => ({ current: null }));
  const here = useHere();
  useEffect(() => {
    if (kept.current?.at !== here) kept.current = null;
  }, [kept, here]);
  return <Kept.Provider value={kept}>{children}</Kept.Provider>;
}

/** The letter being written at this address, if anything was typed, and a way for its form to keep it. */
export function useUnsent() {
  const kept = useContext(Kept);
  const here = useHere();
  return {
    unsent: kept?.current?.at === here ? kept.current : null,
    keep: (letter: Omit<Unsent, "at"> | null) => {
      if (kept) kept.current = letter && { ...letter, at: here };
    },
  };
}

/** What was typed in a letter's form, each part with its label there. */
export function typedParts({ fields, touches, awards }: Written): { label: string; text: string }[] {
  return [
    { label: "Subject", text: fields.subject },
    { label: "The letter", text: fields.body },
    { label: "The seal", text: touches.sealed ? touches.sealDescription : "" },
    { label: "How it's hidden", text: awards.hidden ? awards.how : "" },
    { label: "The secret writing", text: awards.secret.on ? awards.secret.text : "" },
    { label: "The method", text: awards.secret.on ? awards.secret.method : "" },
    { label: "How it's forged", text: awards.forged ? awards.forgedHow : "" },
  ].filter((part) => part.text.trim());
}

/** Copies the parts of a letter, those past its subject and words under their labels. */
export function CopyLetter({ parts }: { parts: { label: string; text: string }[] }) {
  const [said, setSaid] = useState("");
  const text = parts.map((p) => (p.label === "Subject" || p.label === "The letter" ? p.text.trim() : `${p.label}:\n${p.text.trim()}`)).join("\n\n");
  // What was copied before more was typed isn't the letter now.
  const [copied, setCopied] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
      setSaid("Copied.");
    } catch {
      // No clipboard here (an insecure page, or refused).
      setCopied(text);
      setSaid("Couldn't copy it here: select the words and copy them.");
    }
  };
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="secondary" disabled={!text} onClick={() => void copy()}>
        Copy the letter
      </Button>
      <span role="status" className="text-mist">
        {copied === text ? said : ""}
      </span>
    </span>
  );
}

/**
 * What they typed in the letter they were writing here, to copy, once the page round it is no
 * longer theirs to see (#1678). Only their own words: not the letter a reply quotes, nor
 * anything of the character. Nothing, if they typed nothing.
 */
export function UnsentLetter() {
  const { unsent } = useUnsent();
  const quote = unsent?.opened.body.trimEnd() ?? "";
  const parts = unsent
    ? typedParts({
        ...unsent,
        fields: {
          ...unsent.fields,
          subject: unsent.fields.subject === unsent.opened.subject ? "" : unsent.fields.subject,
          body: unsent.fields.body.startsWith(quote) ? unsent.fields.body.slice(quote.length).trimStart() : unsent.fields.body,
        },
      })
    : [];
  useLeaveWarning(parts.length > 0, { inApp: true, query: "reply" });
  if (!parts.length) return null;
  return (
    <section aria-label="The letter you were writing" className="flex flex-col gap-3 rounded-lg border border-ash bg-dusk p-4 text-sm sm:p-5">
      <h2 className="text-lg text-gold">The letter you were writing</h2>
      <p className="text-mist">It can't be sent from here now. What you wrote is below, to copy: it isn't saved, and goes when you leave this page.</p>
      {parts.map(({ label, text }) => (
        <Field key={label} label={label}>
          {label === "Subject" ? <Input readOnly value={text} /> : <Textarea readOnly rows={label === "The letter" ? 10 : 3} value={text} />}
        </Field>
      ))}
      <CopyLetter parts={parts} />
    </section>
  );
}
