import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, unwrap } from "../../api/client";
import type { ConversationChoiceOut, LetterOut, LetterTroupeOut } from "../../api/types";
import { CharacterPicker } from "../../components/CharacterPicker";
import { useToast } from "../../components/Toast";
import { Button, ErrorText, Field, Input, Loading, Select } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction, useLeaveWarning } from "../../hooks";
import { lazyPart } from "../../staleBuild";
import { listed } from "../conversations/conversations";
import { awardsBody, awardsMissing, awardsOf, LetterAwards, type Awards } from "./LetterAwards";
import { LetterTouches, touchesBody, touchesOf, type Touches } from "./LetterTouches";
import { SendAnimation, type Outgoing } from "./SendAnimation";
import { endingFor, sendingFor, type Sending } from "./sending";
import { CopyLetter, typedParts, useUnsent } from "./unsent";

const RichEditor = lazyPart(() => import("../character/RichEditor"), <Loading compact />);

/**
 * Whether the form for `letter` shows: from when it can be written, and then for as long as
 * the page is open, whatever a refresh says, or the words typed would go with it (#1678).
 */
export function useStaysOpen(letter: string, can: boolean): boolean {
  const [opened, setOpened] = useState<string | null>(null);
  if (can && opened !== letter) setOpened(letter);
  return can || opened === letter;
}

/** A letter's fields as the form keeps them. */
export type LetterFields = { troupeId: string; to: ConversationChoiceOut[]; subject: string; body: string };

/**
 * Writing a letter as a character (#1473): to one or more of its troupe's characters, picked
 * one at a time with the troupe's character picker (no archived NPCs), a subject and a body of
 * formatted text, as posts have. Save as a draft, which counts for nothing, or Send. A draft
 * comes back here (`draft`); a reply starts with its recipient, subject and the letter it
 * answers quoted (`start`, `replyTo`). The allowance left shows above Send. A reply to a letter
 * under an alias goes to the alias (`aliasTo`), whose writer the server adds and never names; the
 * troupe's in-world touches (#1474) are chosen in `LetterTouches`, and what the character's letter
 * awards do (#1494: hide it away; #1496: secret writing; #1495: forge it as someone else) in
 * `LetterAwards`. Where the troupe sends packages with letters (#1497), it can enclose an item
 * or a letter the character holds, for one recipient.
 *
 * It stays open while what is behind it is asked again (#1678). Its troupe is kept as it last
 * was, should it no longer be one of `troupes`, those it can be written in: the form says why
 * (`every`, the character's troupes), or that what it needs is `gone`, above the words. Send
 * gives way to copying it then; Save as a draft stays where the server still keeps one. On the
 * character's page it hands what is typed to `useUnsent`, and opens again with it.
 *
 * Once Send works, the letter is seen going out (#1475): sealed in an envelope with the seal
 * it was sent with (#1491), or, with Computer 3 or more (`computer`), sent from a terminal.
 */
export function WriteLetter({
  characterId,
  characterName,
  troupes,
  every,
  gone = null,
  start,
  replyTo,
  aliasTo,
  draft: given,
  onDone,
  computer = 0,
}: {
  characterId: string;
  characterName: string;
  troupes: LetterTroupeOut[];
  every: LetterTroupeOut[];
  gone?: Error | null;
  computer?: number;
  start?: Partial<LetterFields>;
  replyTo?: string;
  aliasTo?: string;
  draft?: LetterOut;
  onDone?: () => void;
}) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();
  const bodyHint = useId();
  const { unsent, keep } = useUnsent();
  // The draft it was saved as from here, with more typed before the server had it: saved to again, not made twice (#1739).
  const [made, setMade] = useState(unsent?.made ?? null);
  const draft = given ?? made ?? undefined;
  const [opened] = useState<LetterFields>(() => ({
    troupeId: given?.troupe_id ?? start?.troupeId ?? troupes[0]?.troupe_id ?? "",
    to: given ? given.recipients.filter((r) => r.character_id).map((r) => ({ id: r.character_id!, name: r.name, kind: "pc", title: "" })) : (start?.to ?? []),
    subject: given?.subject ?? start?.subject ?? "",
    body: given?.body ?? start?.body ?? "",
  }));
  const [fields, setFields] = useState(unsent?.fields ?? opened);
  const dates = useDates();
  const [touches, setTouches] = useState<Touches>(() => unsent?.touches ?? touchesOf(draft));
  const [awards, setAwards] = useState<Awards>(() => unsent?.awards ?? awardsOf(draft, dates));
  const [enclose, setEnclose] = useState(unsent?.enclose ?? draft?.enclosure?.key ?? "");
  // Those it goes to by an alias: a reply to a letter under one.
  const fixedTo = draft ? draft.recipients.filter((r) => !r.character_id).map((r) => r.name) : aliasTo ? [aliasTo] : [];
  const [touched, setTouched] = useState(!!unsent);
  const set = (change: Partial<LetterFields>) => {
    setTouched(true);
    setFields((f) => ({ ...f, ...change }));
  };
  const now = troupes.find((t) => t.troupe_id === fields.troupeId);
  const [last, setLast] = useState(now ?? troupes[0]);
  if (now && now !== last) setLast(now);
  const troupe = now ?? last;
  const choices = useQuery({
    queryKey: ["letters", "choices", characterId, fields.troupeId],
    queryFn: () =>
      unwrap(
        api.GET("/api/characters/{character_id}/letters/choices", {
          params: { path: { character_id: characterId }, query: { troupe_id: fields.troupeId } },
        }),
      ),
    enabled: !!fields.troupeId,
  });
  const toIds = fields.to.map((c) => c.id);
  const body = (send: boolean) => ({ to: toIds, subject: fields.subject, body: fields.body, send, ...touchesBody(touches), ...awardsBody(awards, dates, toIds), enclose: enclose || null });
  const written = { fields, touches, awards, enclose };
  // What the form holds now, for a save to compare with what it sent; nothing once the form is gone.
  const latest = useRef<typeof written | null>(null);
  useEffect(() => {
    latest.current = written;
    return () => {
      latest.current = null;
    };
  });
  const save = useAction(async (send: boolean) => {
    const letter = await (draft
      ? unwrap(api.PUT("/api/letters/{letter_id}", { params: { path: { letter_id: draft.id } }, body: body(send) })).then((saved) =>
          send ? unwrap(api.POST("/api/letters/{letter_id}/send", { params: { path: { letter_id: saved.id } } })) : saved,
        )
      : unwrap(
          api.POST("/api/characters/{character_id}/letters", {
            params: { path: { character_id: characterId } },
            body: { troupe_id: fields.troupeId, reply_to_id: replyTo ?? null, ...body(send) },
          }),
        ));
    // Its own page has the draft as saved: it isn't asked for again (`answered`).
    if (!send) {
      const key = ["letters", "letter", letter.id];
      await client.cancelQueries({ queryKey: key });
      client.setQueryData(key, letter);
    }
    // A draft leaves the page as soon as the server has it, unless more was typed meanwhile.
    if (!send && latest.current) {
      if (JSON.stringify(latest.current) === JSON.stringify(written)) finish(letter, false);
      else {
        setMade(letter);
        toast({ message: "Saved as a draft, but for what you wrote since." });
      }
    }
    return letter;
    // A draft's own page isn't asked for the letter again until it has been seen going out
    // (`finish`): it is a letter by then, no draft, and the form would go.
  }, [], { answered: draft ? [["letters", "letter", draft.id]] : [], done: (letter, send) => send && done(letter) });
  // Where to go once saved: after the warning about leaving is gone.
  const [goTo, setGoTo] = useState<string | null>(null);
  // The letter going out, while its animation plays.
  const [going, setGoing] = useState<{ sending: Exclude<Sending, { kind: "none" }>; letter: Outgoing; then: () => void } | null>(null);
  // Not once it has gone, as it's seen going out. Which letter it answers is in the address.
  const unsaved = touched && !goTo && !going;
  useLeaveWarning(unsaved, { inApp: true, query: "reply" });
  useEffect(() => keep(unsaved ? { ...written, opened, made } : null));
  useEffect(() => {
    if (goTo) navigate(goTo);
  }, [goTo, navigate]);
  const discard = useAction(() => unwrap(api.DELETE("/api/letters/{letter_id}", { params: { path: { letter_id: draft!.id } } })), [], {
    done: () => {
      toast({ message: "Draft thrown away." });
      setGoTo(`/characters/${characterId}/letters`);
    },
  });
  if (!troupe) return null;
  const offered = now ? troupes : [troupe, ...troupes];
  // Not while it is saved, sent or thrown away: what is asked again then is what that changed.
  const settling = save.isPending || discard.isPending || !!going || !!goTo;
  const standing = every.find((t) => t.troupe_id === troupe.troupe_id);
  const stopped = gone ?? (now ? null : (standing?.why_not ?? `${characterName} can't write letters now.`));
  // While the troupe's letters are off, say, one can still be kept, but not sent.
  const canKeep = !gone && !!standing && (standing.as_player || standing.on_behalf);
  const notTo = (choices.data ?? []).filter((c) => !fields.to.some((p) => p.id === c.id));
  // Not the character it's forged as (#1495), who never sees it.
  const left = notTo.filter((c) => !(awards.forged && c.id === awards.forgedAs));
  const full = fields.to.length + fixedTo.length >= troupe.most_recipients;
  const toNames = [...fixedTo, ...fields.to.map((c) => c.name)];
  const out = troupe.left === 0 && !troupe.on_behalf;
  // A package goes to one character (#1497).
  const enclosable = troupe.enclosable ?? [];
  const packageTo = !!enclose && toNames.length > 1;
  const finish = (letter: LetterOut, sent: boolean) => {
    toast({
      message: !sent
        ? "Saved as a draft."
        : letter.state === "waiting"
          ? "Sent: the storytellers approve it first."
          : letter.state === "delivered"
            ? "Sent and delivered."
            : letter.hidden
              ? "Hidden: it waits until its time comes."
              : "Sent: it goes out as the troupe delivers letters.",
    });
    onDone?.();
    if (sent) void client.invalidateQueries({ queryKey: ["letters", "letter", letter.id] });
    setGoTo(sent || !given ? `/letters/${letter.id}` : `/characters/${characterId}/letters`);
  };
  const done = (letter: LetterOut) => {
    const sending = sendingFor(computer, reducedMotion());
    if (sending.kind === "none") return finish(letter, true);
    setGoing({
      sending,
      letter: {
        subject: letter.subject,
        body: letter.body,
        // As the writer named them: an alias stays an alias.
        to: toNames,
        // The seal it was sent with, as the server kept it (#1491): under an alias, its
        // initial; unsigned, a plain seal; never the signet behind them (#1474).
        seal: letter.seal,
        sealDescription: letter.sealed ? letter.seal_description : null,
        ending: endingFor(letter, troupe.delivery, letter.courier_name),
        courier: letter.courier_name,
      },
      then: () => {
        setGoing(null);
        finish(letter, true);
      },
    });
  };
  return (
    <form
      aria-label="Write a letter"
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (stopped) return;
        save.mutate(true);
      }}
    >
      {going && <SendAnimation sending={going.sending} letter={going.letter} onDone={going.then} />}
      <p className="text-mist">
        A letter from {characterName}. Its recipients' players read it once it is delivered, and the troupe's staff read every letter.
        {troupe.mode === "approval" && troupe.as_player ? " The storytellers approve it first." : ""}
        {troupe.on_behalf ? ` You write as staff, on ${characterName}'s behalf: it needs no approval, and doesn't count.` : ""}
      </p>
      {!settling && <ErrorText error={stopped} />}
      {offered.length > 1 && !draft && !replyTo && (
        <Field label="Troupe">
          <Select value={fields.troupeId} onChange={(e) => set({ troupeId: e.target.value, to: [] })}>
            {offered.map((t) => (
              <option key={t.troupe_id} value={t.troupe_id}>
                {t.troupe_name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {toNames.length > 0 && (
        <ul aria-label="To" className="flex flex-wrap gap-2">
          {fixedTo.map((name) => (
            <li key={`alias-${name}`} className="flex items-center gap-1 rounded-full border border-ash px-3 py-1">
              <span className="text-parchment">{name}</span>
            </li>
          ))}
          {fields.to.map((c) => (
            <li key={c.id} className="flex items-center gap-1 rounded-full border border-ash px-3 py-1">
              <span className="text-parchment">{c.name}</span>
              <button type="button" className="text-mist hover:text-parchment" aria-label={`Leave out ${c.name}`} onClick={() => set({ to: fields.to.filter((p) => p.id !== c.id) })}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {full ? (
        <p className="text-mist">
          {troupe.troupe_name} allows at most {troupe.most_recipients} recipients for one letter.
        </p>
      ) : (
        <CharacterPicker
          key={fields.to.length}
          label={toNames.length ? "And to" : "To"}
          listLabel="Characters"
          choices={left}
          picked={null}
          onPick={(choice) => choice && set({ to: [...fields.to, choice] })}
          loading={choices.isPending}
        />
      )}
      <Field label="Subject">
        <Input value={fields.subject} maxLength={120} onChange={(e) => set({ subject: e.target.value })} />
      </Field>
      {/* Opening a reply's quote, the editor hands the same words back: nothing was typed. */}
      <RichEditor
        initial={fields.body}
        label="The letter"
        describedBy={bodyHint}
        placeholder="Write the letter here…"
        onChange={(text) => text.trimEnd() !== fields.body.trimEnd() && set({ body: text })}
      />
      <p id={bodyHint} className="text-xs text-mist">
        Up to 20,000 characters. A heading, bold, italics, lists and links show as written.
      </p>
      <LetterTouches
        troupe={troupe}
        characterName={characterName}
        value={touches}
        onChange={(change) => {
          setTouched(true);
          setTouches((t) => ({ ...t, ...change }));
        }}
      />
      <LetterAwards
        troupe={troupe}
        characterName={characterName}
        to={fields.to}
        characters={notTo}
        value={awards}
        onChange={(change) => {
          setTouched(true);
          setAwards((a) => ({ ...a, ...change }));
        }}
      />
      {troupe.enclosable && (
        <Field label="Enclose something" hint={`An item or a letter ${characterName} holds. It goes to one character, and moves to them when the letter is delivered.`}>
          <Select
            value={enclose}
            onChange={(e) => {
              setTouched(true);
              setEnclose(e.target.value);
            }}
          >
            <option value="">Nothing</option>
            {(["item", "letter"] as const).map((kind) => {
              const found = enclosable.filter((c) => c.kind === kind);
              return (
                found.length > 0 && (
                  <optgroup key={kind} label={kind === "item" ? "Items" : "Letters"}>
                    {found.map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                )
              );
            })}
          </Select>
        </Field>
      )}
      {packageTo && <p className="text-blood-bright">A package goes to one character.</p>}
      {troupe.allowance && <p className={out ? "text-blood-bright" : "text-mist"}>{troupe.allowance}.</p>}
      {awards.forged && awardsMissing(awards, touches.signature) && <p className="text-mist">{awardsMissing(awards, touches.signature)}</p>}
      <ErrorText error={save.error ?? discard.error} />
      <div className="flex flex-wrap gap-2">
        {stopped && !settling ? (
          <CopyLetter parts={typedParts({ fields, touches, awards, enclose })} />
        ) : (
          <Button type="submit" disabled={!toNames.length || !fields.subject.trim() || !fields.body.trim() || out || packageTo || !!awardsMissing(awards, touches.signature) || settling}>
            {toNames.length ? `Send to ${listed(toNames)}` : "Send"}
          </Button>
        )}
        <Button type="button" variant="secondary" disabled={save.isPending || !canKeep} onClick={() => save.mutate(false)}>
          Save as a draft
        </Button>
        {draft && (
          <Button
            type="button"
            variant="ghost"
            disabled={discard.isPending}
            onClick={() => discard.mutate(undefined)}
          >
            Throw it away
          </Button>
        )}
      </div>
    </form>
  );
}

const reducedMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
