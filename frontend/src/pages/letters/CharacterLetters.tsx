import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { LetterSummaryOut } from "../../api/types";
import { LinkButton } from "../../components/LinkButton";
import { Badge, Button, Empty, ErrorText, Loading } from "../../components/ui";
import { useDates } from "../../dates";
import { goneOf, quoted, replySubject, stateLabel, toLine, writingTroupes } from "./letters";
import { SignetEditor } from "./SignetEditor";
import { UnsentLetter } from "./unsent";
import { useStaysOpen, WriteLetter } from "./WriteLetter";

/** A character's letters, and whether it can write another where. */
export function useCharacterLetters(characterId: string) {
  return useQuery({
    queryKey: ["letters", "character", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/letters", { params: { path: { character_id: characterId } } })),
  });
}

/**
 * Whether a character's page shows its Letters tab (#1473): one of its troupes uses letters
 * and the viewer writes as it there (or on its behalf), or it has any letter. A troupe with
 * letters off shows none, even to its staff, as conversations do.
 */
export function showsLetters(data: ReturnType<typeof useCharacterLetters>["data"]): boolean {
  if (!data) return false;
  const any = data.received.length + data.sent.length + data.waiting.length + data.drafts.length > 0;
  return any || data.troupes.some((t) => !t.unavailable && (t.as_player || t.on_behalf));
}

/** One letter in a list: its subject, who it is from or to, when, and where it stands. */
export function LetterRow({ letter, received = false, state = true }: { letter: LetterSummaryOut; received?: boolean; state?: boolean }) {
  const dates = useDates();
  const at = letter.delivered_at ?? letter.sent_at;
  return (
    <li className="flex flex-col gap-1 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
      <Link to={`/letters/${letter.id}`} className={`break-words underline-offset-2 hover:underline ${letter.unread ? "font-semibold text-parchment" : "text-parchment"}`}>
        {letter.unreadable ? `A letter in ${letter.language}` : letter.subject || "(No subject)"}
      </Link>
      <span className="min-w-0 text-mist sm:flex-1">
        {received ? `From ${letter.sender_name}` : `To ${toLine(letter) || "nobody yet"}`}
        {!received && letter.signed_as ? `, as ${letter.signed_as}` : !received && letter.unsigned ? ", unsigned" : ""}
        {!received && letter.forged_as ? `, forged as ${letter.forged_as}` : ""}
      </span>
      {at && <span className="text-xs text-mist">{dates.date(at)}</span>}
      <span className="flex flex-wrap items-center gap-2">
        {letter.unread && <Badge tone="gold">Unread</Badge>}
        {state && <Badge tone={letter.state === "stopped" || letter.state === "refused" || letter.state === "ended" || letter.held ? "blood" : "mist"}>{stateLabel(letter)}</Badge>}
      </span>
    </li>
  );
}

function LetterList({ label, letters, received = false, state = true, empty }: { label: string; letters: LetterSummaryOut[]; received?: boolean; state?: boolean; empty: string }) {
  return (
    <section aria-label={label} className="flex flex-col gap-1">
      <h3 className="text-sm font-semibold text-parchment">{label}</h3>
      {letters.length === 0 ? (
        <Empty>{empty}</Empty>
      ) : (
        <ul aria-label={label} className="flex flex-col divide-y divide-ash text-sm">
          {letters.map((l) => (
            <LetterRow key={l.id} letter={l} received={received} state={state} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * A character's Letters tab (#1473): Write a letter where it can, the letters left this period,
 * then those received (the unread marked), sent, waiting to be delivered, and the viewer's
 * drafts. Its sender never learns whether a letter was read. Where its troupe uses letters, its
 * signet (#1475), the seal on its letters, last.
 */
export function CharacterLetters({ characterId, characterName }: { characterId: string; characterName: string }) {
  const found = useCharacterLetters(characterId);
  if (found.isPending) return <Loading />;
  if (found.error) return <ErrorText error={found.error} />;
  const data = found.data;
  const { can, why } = writingTroupes(data.troupes);
  return (
    <section aria-label="Letters" className="flex flex-col gap-4 rounded-lg border border-ash bg-dusk p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg text-gold">Letters</h2>
        {can.length > 0 && <LinkButton to={`/characters/${characterId}/letters/write`}>Write a letter</LinkButton>}
      </div>
      {why && <p className="text-sm text-mist">{why}</p>}
      {can.map((t) => t.allowance && <p key={t.troupe_id} className="text-sm text-mist">{can.length > 1 ? `${t.troupe_name}: ${t.allowance}.` : `${t.allowance}.`}</p>)}
      <LetterList label="Received" letters={data.received} received state={false} empty={`No letters have come for ${characterName} yet.`} />
      <LetterList label="Waiting to be delivered" letters={data.waiting} empty="None waiting." />
      <LetterList label="Sent" letters={data.sent} empty={`${characterName} hasn't sent any yet.`} />
      {data.drafts.length > 0 && <LetterList label="Drafts" letters={data.drafts} state={false} empty="" />}
      {data.can_change_signet && <SignetEditor characterId={characterId} characterName={characterName} signet={data.signet} />}
    </section>
  );
}

/** What a letter's form needs didn't load: why, and a way to ask again (#1678). */
export function NeverLoaded({ query }: { query: { error: unknown; refetch: () => unknown } }) {
  return (
    <div className="flex flex-col items-start gap-3">
      <ErrorText error={query.error} />
      <Button variant="secondary" onClick={() => void query.refetch()}>
        Try again
      </Button>
    </div>
  );
}

/**
 * Writing a letter, under the character's Letters tab: a reply (`?reply=<letter>`) starts
 * with the one it answers' sender, its subject and its words quoted. Going straight to another
 * reply, or a new letter, starts it afresh (#1670), or it would go to whoever the first was to.
 * Once open, it stays as it is when a refresh of either fails (#1678).
 */
export function CharacterWriteLetter({ characterId, characterName }: { characterId: string; characterName: string }) {
  const found = useCharacterLetters(characterId);
  const [params] = useSearchParams();
  const replyId = params.get("reply");
  const reply = useQuery({
    queryKey: ["letters", "letter", replyId],
    queryFn: () => unwrap(api.GET("/api/letters/{letter_id}", { params: { path: { letter_id: replyId! } } })),
    enabled: !!replyId,
  });
  const answering = reply.data;
  const { can, why } = writingTroupes(found.data?.troupes ?? []);
  const troupes = answering ? can.filter((t) => t.troupe_id === answering.troupe_id) : can;
  const loaded = !!found.data && (!replyId || !!answering);
  const open = useStaysOpen(replyId ?? "new", loaded && troupes.length > 0);
  if (found.isPending || (replyId && reply.isPending)) return <Loading />;
  if (!found.data) return <NeverLoaded query={found} />;
  if (replyId && !answering) return <NeverLoaded query={reply} />;
  return (
    <section aria-label="Write a letter" className="flex flex-col gap-3 rounded-lg border border-ash bg-dusk p-4 sm:p-5">
      <h2 className="text-lg text-gold">{answering ? `Answering “${answering.subject}”` : `A letter from ${characterName}`}</h2>
      {!open ? (
        <>
          <p className="text-sm text-mist">{why ?? `${characterName} can't write letters now.`}</p>
          <UnsentLetter />
        </>
      ) : (
        <WriteLetter
          key={answering?.id ?? "new"}
          characterId={characterId}
          characterName={characterName}
          troupes={troupes}
          every={found.data.troupes}
          gone={goneOf(found.error, reply.error)}
          computer={found.data.computer}
          replyTo={answering?.id}
          aliasTo={answering && !answering.sender_id && !answering.unsigned ? answering.sender_name : undefined}
          start={
            answering && (answering.sender_id || !answering.unsigned)
              ? {
                  troupeId: answering.troupe_id,
                  to: answering.sender_id ? [{ id: answering.sender_id, name: answering.sender_name, kind: "pc", title: "" }] : [],
                  subject: answering.unreadable ? "" : replySubject(answering.subject),
                  body: answering.unreadable ? "" : quoted(answering.sender_name, answering.body),
                }
              : undefined
          }
        />
      )}
    </section>
  );
}

/**
 * On the Play View (#1473): Write a letter, and how many letters are unread, which its Letters
 * tab lists. Nothing shows where none of its troupes uses letters and it has none.
 */
export function PlayLetters({ characterId }: { characterId: string }) {
  const found = useCharacterLetters(characterId);
  if (!found.data || !showsLetters(found.data)) return null;
  const { can } = writingTroupes(found.data.troupes);
  const unread = found.data.unread;
  return (
    <section aria-label="Letters" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-ash bg-dusk/60 p-3 text-sm">
      <span>
        <span className="font-semibold text-parchment">Letters</span>{" "}
        <Link to={`/characters/${characterId}/letters`} className="text-mist underline hover:text-parchment">
          {unread === 0 ? "None unread" : unread === 1 ? "1 unread" : `${unread} unread`}
        </Link>
      </span>
      {can.length > 0 && (
        <LinkButton to={`/characters/${characterId}/letters/write`} variant="secondary">
          Write a letter
        </LinkButton>
      )}
    </section>
  );
}
