import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { LetterOut } from "../../api/types";
import { BackLink } from "../../components/BackLink";
import { LinkButton } from "../../components/LinkButton";
import { Markdown } from "../../components/Markdown";
import { Badge, Button, Card, ErrorText, Field, Loading, PageTitle, Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { useReducedMotion } from "../../charts/hooks";
import { useAction } from "../../hooks";
import { useTitle } from "../../title";
import { useCharacterLetters } from "./CharacterLetters";
import { OpenAnimation } from "./OpenAnimation";
import { openedHere, openingFor } from "./opening";
import { returnedLine, staffAct, stateLabel, toLine, writingTroupes, type StaffAction } from "./letters";
import { WriteLetter } from "./WriteLetter";

/**
 * One letter (#1473), for its sender's side, those it came to and the troupe's staff: who it
 * is from and to, its subject and words, the letter it answers, and Reply as each character it
 * came to that the viewer speaks for. Its sender sees where it stands, and what the storytellers
 * said of it. Staff approve or refuse it, hold, release or stop it, and deliver it, but never
 * edit it. A draft opens in the form, for its writer to finish.
 */
export function LetterPage() {
  const { letterId = "" } = useParams();
  const found = useQuery({
    queryKey: ["letters", "letter", letterId],
    queryFn: () => unwrap(api.GET("/api/letters/{letter_id}", { params: { path: { letter_id: letterId } } })),
  });
  useTitle(found.data ? found.data.subject || "Letter" : "Letter");
  if (found.isPending) return <Loading />;
  if (found.error) return <ErrorText error={found.error} />;
  return found.data.can_edit ? <Draft letter={found.data} /> : <Letter letter={found.data} />;
}

function Draft({ letter }: { letter: LetterOut }) {
  const sender = letter.sender_id ?? "";
  const found = useCharacterLetters(sender);
  if (found.isPending) return <Loading />;
  if (found.error) return <ErrorText error={found.error} />;
  const troupes = writingTroupes(found.data.troupes).can.filter((t) => t.troupe_id === letter.troupe_id);
  const troupe = found.data.troupes.find((t) => t.troupe_id === letter.troupe_id);
  return (
    <div className="flex flex-col gap-4">
      <BackLink to={`/characters/${sender}/letters`} label={`${letter.sender_name}'s letters`} />
      <PageTitle subtitle={`A draft from ${letter.sender_name}`}>{letter.subject || "A letter"}</PageTitle>
      <Card title="Draft">
        {troupes.length ? (
          <WriteLetter characterId={sender} characterName={letter.sender_name} troupes={troupes} draft={letter} signet={found.data.signet} computer={found.data.computer} />
        ) : (
          <p className="text-sm text-mist">{troupe?.why_not ?? `${letter.sender_name} can't send letters now.`}</p>
        )}
      </Card>
    </div>
  );
}

function Letter({ letter: l }: { letter: LetterOut }) {
  const dates = useDates();
  const reduced = useReducedMotion();
  // Decided once, as it is first shown: opening it marks it read (#1477).
  const [opening, setOpening] = useState(() => openingFor(l, reduced, openedHere));
  useEffect(() => {
    if (l.unread) openedHere.add(l.id);
  }, [l.id, l.unread]);
  const sent = l.state !== "draft";
  const back = l.sender_id && !l.reply_as.length ? `/characters/${l.sender_id}/letters` : l.reply_as[0] ? `/characters/${l.reply_as[0].id}/letters` : `/troupes/${l.troupe_id}`;
  const returned = returnedLine(l);
  const staffActs = l.can_decide || l.can_hold || l.can_release || l.can_stop || l.can_deliver;
  return (
    <div className="flex flex-col gap-4">
      <BackLink to={back} label={l.reply_as[0] ? `${l.reply_as[0].name}'s letters` : l.sender_id ? `${l.sender_name}'s letters` : l.troupe_name} />
      <PageTitle subtitle={`A letter in ${l.troupe_name}`}>{l.subject || "(No subject)"}</PageTitle>
      <article aria-label="The letter" className="flex flex-col gap-3 rounded-lg border border-ash bg-dusk p-4 sm:p-5">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-mist">From</dt>
          <dd className="text-parchment">
            {l.sender_name}
            {l.on_behalf && <span className="text-mist"> (written by staff on their behalf{l.written_by ? `: ${l.written_by}` : ""})</span>}
          </dd>
          <dt className="text-mist">To</dt>
          <dd className="text-parchment">{toLine(l)}</dd>
          {sent && (
            <>
              <dt className="text-mist">{l.delivered_at ? "Delivered" : "Sent"}</dt>
              <dd>{dates.dateTime((l.delivered_at ?? l.sent_at)!)}</dd>
            </>
          )}
        </dl>
        {l.reply_to && (
          <p className="text-sm text-mist">
            In answer to{" "}
            {l.reply_to.readable ? (
              <Link to={`/letters/${l.reply_to.id}`} className="underline hover:text-parchment">
                “{l.reply_to.subject}”
              </Link>
            ) : (
              `“${l.reply_to.subject}”`
            )}{" "}
            from {l.reply_to.sender_name}.
          </p>
        )}
        <div className="border-t border-ash/60 pt-3">
          <Markdown text={l.body} />
        </div>
        {l.reply_as.length > 0 && (
          <div className="flex flex-wrap gap-2 border-t border-ash/60 pt-3">
            {l.reply_as.map((c) => (
              <LinkButton key={c.id} to={`/characters/${c.id}/letters/write?reply=${l.id}`} variant="secondary">
                {l.reply_as.length > 1 ? `Reply as ${c.name}` : "Reply"}
              </LinkButton>
            ))}
          </div>
        )}
      </article>
      {(l.state !== "delivered" || returned || l.note) && (
        <Card title="Where it stands">
          <div className="flex flex-col gap-2 text-sm">
            <div>
              <Badge tone={l.state === "delivered" ? "gold" : l.state === "queued" || l.state === "waiting" ? "mist" : "blood"}>{stateLabel(l)}</Badge>
            </div>
            {l.state === "waiting" && !l.held && <p>The troupe's storytellers approve it before it goes out.</p>}
            {l.state === "queued" && !l.held && <p>It goes out as the troupe delivers letters.</p>}
            {l.state === "refused" && <p>The storytellers refused it, so it doesn't count.</p>}
            {l.state === "stopped" && <p>The storytellers stopped it before it was delivered: it came back to its sender, and doesn't count.</p>}
            {returned && <p>{returned}</p>}
            {l.note && (
              <p>
                <span className="text-mist">The storytellers said:</span> {l.note}
              </p>
            )}
          </div>
        </Card>
      )}
      {staffActs && <StaffActions letter={l} />}
      {opening.kind === "open" && <OpenAnimation opening={opening} letter={{ subject: l.subject, body: l.body, seal: l.seal }} onDone={() => setOpening({ kind: "none" })} />}
    </div>
  );
}

/** What the troupe's staff do with a letter before it goes out: never edit it. */
function StaffActions({ letter: l }: { letter: LetterOut }) {
  const [note, setNote] = useState("");
  const act = useAction(({ action, withNote }: { action: StaffAction; withNote?: boolean }) => staffAct(l.id, action, withNote ? note : ""));
  const run = (action: StaffAction, withNote = false) => act.mutate({ action, withNote }, { onSuccess: () => setNote("") });
  const noted = l.can_decide || l.can_hold || l.can_stop;
  return (
    <Card title="For the storytellers">
      <div className="flex flex-col gap-3 text-sm">
        {noted && (
          <Field label="A note to its sender" hint="Read by its sender, with a refusal, a hold or a stop.">
            <Textarea value={note} rows={2} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </Field>
        )}
        <div className="flex flex-wrap gap-2">
          {l.can_decide && (
            <>
              <Button type="button" variant="secondary" disabled={act.isPending} onClick={() => run("approve")}>
                Approve
              </Button>
              <Button type="button" variant="ghost" disabled={act.isPending} onClick={() => run("refuse", true)}>
                Refuse
              </Button>
            </>
          )}
          {l.can_deliver && (
            <Button type="button" variant="secondary" disabled={act.isPending} onClick={() => run("deliver")}>
              Deliver
            </Button>
          )}
          {l.can_hold && (
            <Button type="button" variant="ghost" disabled={act.isPending} onClick={() => run("hold", true)}>
              Hold
            </Button>
          )}
          {l.can_release && (
            <Button type="button" variant="ghost" disabled={act.isPending} onClick={() => run("release")}>
              Release
            </Button>
          )}
          {l.can_stop && (
            <Button type="button" variant="ghost" disabled={act.isPending} onClick={() => run("stop", true)}>
              Stop it
            </Button>
          )}
        </div>
        <ErrorText error={act.error} />
      </div>
    </Card>
  );
}
