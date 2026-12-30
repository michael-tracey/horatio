import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { LetterOut } from "../../api/types";
import { BackLink } from "../../components/BackLink";
import { useConfirm } from "../../components/ConfirmDialog";
import { DateInput } from "../../components/DateInput";
import { LinkButton } from "../../components/LinkButton";
import { Markdown } from "../../components/Markdown";
import { RadioList } from "../../components/RadioList";
import { Badge, Button, Card, ErrorText, Field, Input, Loading, PageTitle, Select, Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { useReducedMotion } from "../../charts/hooks";
import { sinceSent } from "../../draft";
import { useAction } from "../../hooks";
import { useTitle } from "../../title";
import { goneOf, NeverLoaded, useLoaded } from "../../loaded";
import { useCharacterLetters } from "./CharacterLetters";
import { Examined, ForgedLines } from "./ForgedLetter";
import { ChangeHidden, HiddenLines } from "./HiddenLetter";
import { OpenAnimation } from "./OpenAnimation";
import { openedHere, openingFor } from "./opening";
import { burnedLines, returnedLine, staffAct, stateLabel, toLine, writingTroupes, type StaffAction } from "./letters";
import { SecretLines, SecretReaders } from "./SecretWriting";
import { useStaysOpen, WriteLetter } from "./WriteLetter";

/**
 * One letter (#1473), for its sender's side, those it came to and the troupe's staff: who it
 * is from and to, its subject and words, the letter it answers, and Reply as each character it
 * came to that the viewer speaks for. Its sender sees where it stands, and what the storytellers
 * said of it. Staff approve or refuse it, hold, release or stop it, and deliver it, but never
 * edit it. A draft opens in the form, for its writer to finish.
 *
 * Its in-world touches (#1474): the language it is in (a recipient who can't read it sees who
 * sent it and the seal, never its words), the alias it went under or "Unsigned" (its recipients
 * never see who wrote it), its seal, broken or not, and its courier. Staff break a seal or waylay
 * a courier as story.
 *
 * Where the troupe lets characters destroy letters (#1498), one it came to can burn it: gone for
 * that character, kept for staff, who see it marked burned.
 *
 * A hidden letter (#1494) says, to its sender's side and staff alone, when it goes and how it's
 * hidden. Staff deliver it, change when it goes, or end it.
 *
 * Secret writing (#1496) shows set apart beneath the letter, to those who read it: its sender's
 * side, staff, and the recipients staff say read it. Staff say who does.
 *
 * A forged one (#1495) shows its recipients the forged name and seal; its sender's side and staff
 * see whom it's forged as, and how. What examining it found shows to the character who had it
 * examined, and to staff.
 *
 * A package (#1497) says what it encloses: to its recipient once it arrived, with the letter
 * passed on to open; to its sender's side and staff, where it stands. Waylaying its courier,
 * staff choose whether what it encloses is taken, and by whom.
 */
export function LetterPage() {
  const { letterId = "" } = useParams();
  const found = useQuery({
    queryKey: ["letters", "letter", letterId],
    queryFn: () => unwrap(api.GET("/api/letters/{letter_id}", { params: { path: { letter_id: letterId } } })),
  });
  useTitle(found.data ? (found.data.unreadable ? `A letter in ${found.data.language}` : found.data.subject) || "Letter" : "Letter");
  const loaded = useLoaded(found);
  // A draft being written stays open whatever a refresh says (#1678).
  if (found.data?.can_edit) return <Draft letter={found.data} gone={goneOf(found.error)} />;
  if (loaded.instead) return loaded.instead;
  return <Letter letter={loaded.data} />;
}

function Draft({ letter, gone }: { letter: LetterOut; gone: Error | null }) {
  const sender = letter.sender_id ?? "";
  const found = useCharacterLetters(sender);
  const troupes = writingTroupes(found.data?.troupes ?? []).can.filter((t) => t.troupe_id === letter.troupe_id);
  const open = useStaysOpen(letter.id, troupes.length > 0);
  if (found.isPending) return <Loading />;
  if (!found.data) return <NeverLoaded query={found} />;
  const troupe = found.data.troupes.find((t) => t.troupe_id === letter.troupe_id);
  return (
    <div className="flex flex-col gap-4">
      <BackLink to={`/characters/${sender}/letters`} label={`${letter.sender_name}'s letters`} />
      <PageTitle subtitle={`A draft from ${letter.sender_name}`}>{letter.subject || "A letter"}</PageTitle>
      <Card title="Draft">
        {open ? (
          <WriteLetter characterId={sender} characterName={letter.sender_name} troupes={troupes} every={found.data.troupes} gone={gone ?? goneOf(found.error)} draft={letter} computer={found.data.computer} />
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
  const burned = burnedLines(l, dates.dateTime);
  const staffActs = l.can_decide || l.can_hold || l.can_release || l.can_stop || l.can_deliver || l.can_break_seal || l.can_waylay || l.can_end;
  const title = l.unreadable ? `A letter in ${l.language}` : l.subject || "(No subject)";
  return (
    <div className="flex flex-col gap-4">
      <BackLink to={back} label={l.reply_as[0] ? `${l.reply_as[0].name}'s letters` : l.sender_id ? `${l.sender_name}'s letters` : l.troupe_name} />
      <PageTitle subtitle={`A letter in ${l.troupe_name}`}>{title}</PageTitle>
      <article aria-label="The letter" className="flex flex-col gap-3 rounded-lg border border-ash bg-dusk p-4 sm:p-5">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-mist">From</dt>
          <dd className="text-parchment">
            {l.sender_name}
            {l.signed_as && <span className="text-mist">, as {l.signed_as}</span>}
            {l.unsigned && l.sender_id && <span className="text-mist">, unsigned</span>}
            {l.forged_as && <span className="text-mist">, forged as {l.forged_as}</span>}
            {l.on_behalf && <span className="text-mist"> (written by staff on their behalf{l.written_by ? `: ${l.written_by}` : ""})</span>}
          </dd>
          <dt className="text-mist">To</dt>
          <dd className="text-parchment">{toLine(l)}</dd>
          {l.language && (
            <>
              <dt className="text-mist">Written in</dt>
              <dd>{l.language}</dd>
            </>
          )}
          {l.sealed && (
            <>
              <dt className="text-mist">Seal</dt>
              <dd>
                {l.seal_description || "Sealed"}
                {l.seal_broken && <span className="text-blood-bright"> · The seal was broken</span>}
              </dd>
            </>
          )}
          {l.courier_name && (
            <>
              <dt className="text-mist">Carried by</dt>
              <dd>{l.courier_name}</dd>
            </>
          )}
          {l.enclosure && (
            <>
              <dt className="text-mist">Enclosed</dt>
              <dd>
                {l.enclosure.letter_id ? (
                  <Link to={`/letters/${l.enclosure.letter_id}`} className="underline hover:text-parchment">
                    {l.enclosure.kind === "letter" ? `A letter: ${l.enclosure.name}` : l.enclosure.name}
                  </Link>
                ) : l.enclosure.kind === "letter" ? (
                  `A letter: ${l.enclosure.name}`
                ) : (
                  l.enclosure.name
                )}
                {l.enclosure.where && <span className="text-mist"> · {l.enclosure.where}</span>}
              </dd>
            </>
          )}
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
          {l.unreadable ? <p className="text-sm italic text-mist">A letter in {l.language}, which {(l.reply_as.length === 1 && l.reply_as[0]?.name) || "your character"} can't read.</p> : <Markdown text={l.body} />}
        </div>
        <SecretLines letter={l} />
        {l.reply_as.length > 0 && (
          <div className="flex flex-wrap gap-2 border-t border-ash/60 pt-3">
            {l.reply_as.map((c) => (
              <LinkButton key={c.id} to={`/characters/${c.id}/letters/write?reply=${l.id}`} variant="secondary">
                {l.reply_as.length > 1 ? `Reply as ${c.name}` : "Reply"}
              </LinkButton>
            ))}
          </div>
        )}
        {l.burn_as.length > 0 && <Burn letter={l} />}
      </article>
      <Examined found={l.examined} />
      {(l.state !== "delivered" || returned || burned.length > 0 || l.note || l.waylaid_message || l.seal_note || l.forged_as) && (
        <Card title="Where it stands">
          <div className="flex flex-col gap-2 text-sm">
            <div>
              <Badge tone={l.state === "delivered" ? "gold" : l.state === "queued" || l.state === "waiting" ? "mist" : "blood"}>{stateLabel(l)}</Badge>
            </div>
            {l.state === "waiting" && !l.held && <p>The troupe's storytellers approve it before it goes out.</p>}
            {l.state === "queued" && !l.held && !l.hidden && <p>It goes out as the troupe delivers letters.</p>}
            {(l.state === "queued" || l.state === "waiting") && <HiddenLines letter={l} />}
            <ForgedLines letter={l} />
            {l.state === "ended" && <p>The storytellers ended it before it was delivered: it never will be, and still counts.</p>}
            {l.state === "refused" && <p>The storytellers refused it, so it doesn't count.</p>}
            {l.state === "stopped" && <p>The storytellers stopped it before it was delivered: it came back to its sender, and doesn't count.</p>}
            {l.waylaid_message && <p>{l.waylaid_message}</p>}
            {l.state === "lost" && <p>It never arrived, and still counts.</p>}
            {l.late_until && <p className="text-mist">Late: it goes out from {dates.dateTime(l.late_until)}.</p>}
            {l.seal_note && (
              <p>
                <span className="text-mist">Who broke the seal (staff only):</span> {l.seal_note}
              </p>
            )}
            {returned && <p>{returned}</p>}
            {burned.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {l.note && (
              <p>
                <span className="text-mist">The storytellers said:</span> {l.note}
              </p>
            )}
          </div>
        </Card>
      )}
      {staffActs && <StaffActions letter={l} />}
      {l.can_let_read && <SecretReaders letter={l} />}
      {opening.kind === "open" && <OpenAnimation opening={opening} letter={{ subject: title, body: l.unreadable ? "" : l.body, seal: l.seal }} onDone={() => setOpening({ kind: "none" })} />}
    </div>
  );
}

/**
 * Burn this letter, as each character it came to that the viewer speaks for (#1498), once they
 * confirm: gone for that character, and back to its letters. A Discord message already sent
 * stays.
 */
function Burn({ letter: l }: { letter: LetterOut }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [confirmed, confirming] = useConfirm();
  const key = ["letters", "letter", l.id];
  // Not asked again: once burned, it is no longer theirs to read.
  const burn = useAction((characterId: string) => unwrap(api.POST("/api/letters/{letter_id}/burn", { params: { path: { letter_id: l.id } }, body: { character_id: characterId } })), [], {
    answered: [key],
    done: (_, characterId) => {
      client.removeQueries({ queryKey: key });
      navigate(`/characters/${characterId}/letters`);
    },
  });
  const ask = async (c: LetterOut["burn_as"][number]) => {
    const yes = await confirmed({
      title: "Burn this letter?",
      body: `It's gone for ${c.name} for good, from their letters and notifications. Its sender and other recipients keep theirs, and the storytellers can still read it. A copy Discord already has can't be taken back.`,
      action: "Burn it",
    });
    if (!yes) return;
    burn.mutate(c.id);
  };
  return (
    <div className="flex flex-col gap-2 border-t border-ash/60 pt-3">
      <div className="flex flex-wrap gap-2">
        {l.burn_as.map((c) => (
          <Button key={c.id} type="button" variant="ghost" disabled={burn.isPending} onClick={() => void ask(c)}>
            {l.burn_as.length > 1 ? `Burn ${c.name}'s copy` : "Burn this letter"}
          </Button>
        ))}
      </div>
      <ErrorText error={burn.error} />
      {confirming}
    </div>
  );
}

/** What the troupe's staff do with a letter before it goes out: never edit it. */
function StaffActions({ letter: l }: { letter: LetterOut }) {
  const [note, setNote] = useState("");
  const act = useAction(async ({ action, withNote }: { action: StaffAction; withNote?: boolean }) => {
    await staffAct(l.id, action, withNote ? note : "");
    if (withNote) setNote((now) => sinceSent(now, note));
  });
  const run = (action: StaffAction, withNote = false) => act.mutate({ action, withNote });
  const [changing, setChanging] = useState(false);
  const noted = l.can_decide || l.can_hold || l.can_stop || l.can_end;
  return (
    <Card title="For the storytellers">
      <div className="flex flex-col gap-3 text-sm">
        {noted && (
          <Field label="A note to its sender" hint={`Read by its sender, with a refusal, a hold${l.can_end ? ", a stop or an end" : " or a stop"}.`}>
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
          {l.can_change_hidden && !changing && (
            <Button type="button" variant="ghost" onClick={() => setChanging(true)}>
              Change when it goes
            </Button>
          )}
          {l.can_end && (
            <Button type="button" variant="ghost" disabled={act.isPending} onClick={() => run("end", true)}>
              End it
            </Button>
          )}
        </div>
        <ErrorText error={act.error} />
        {changing && <ChangeHidden letter={l} onDone={() => setChanging(false)} />}
        {(l.can_break_seal || l.can_waylay) && <StoryActions letter={l} />}
      </div>
    </Card>
  );
}

/**
 * Story events on a letter before delivery (#1474), not out-of-character holds: break its seal
 * (it is still delivered, and its recipients see the seal was broken; the note of who opened it is
 * for staff), or waylay its courier, the letter lost (not given back) or late, its sender told in
 * story. Nothing marks the Retainer lost: that is on the sender's sheet.
 */
function StoryActions({ letter: l }: { letter: LetterOut }) {
  const dates = useDates();
  const [sealNote, setSealNote] = useState("");
  const [fate, setFate] = useState<"lost" | "late">("lost");
  const [until, setUntil] = useState("");
  const [message, setMessage] = useState("");
  // A package's enclosure (#1497): kept with the letter, or taken, by a character or nobody named.
  const [taken, setTaken] = useState<"kept" | "taken">("kept");
  const [takenBy, setTakenBy] = useState("");
  const path = { params: { path: { letter_id: l.id } } };
  const breakSeal = useAction((note: string) => unwrap(api.POST("/api/letters/{letter_id}/break-seal", { ...path, body: { note } })), [["letters", "letter", l.id]], {
    done: (_, note) => setSealNote((now) => sinceSent(now, note)),
  });
  const waylay = useAction(async () => {
    await unwrap(
      api.POST("/api/letters/{letter_id}/waylay", {
        ...path,
        body: {
          fate,
          until: fate === "late" && until ? dates.fromInput(until).toISOString() : null,
          message,
          enclosure_taken: taken === "taken",
          taken_by: taken === "taken" && takenBy ? takenBy : null,
        },
      }),
    );
    setMessage((now) => sinceSent(now, message));
  });
  return (
    <div className="flex flex-col gap-3 border-t border-ash/60 pt-3">
      <p className="text-mist">As story, not a hold.</p>
      {l.can_break_seal && (
        <div className="flex flex-col gap-2">
          <Field label="Who opened it" hint="For staff alone. The letter is still delivered, and its recipients see the seal was broken.">
            <Input value={sealNote} maxLength={1000} onChange={(e) => setSealNote(e.target.value)} />
          </Field>
          <div>
            <Button type="button" variant="secondary" disabled={breakSeal.isPending} onClick={() => breakSeal.mutate(sealNote)}>
              Break the seal
            </Button>
          </div>
          <ErrorText error={breakSeal.error} />
        </div>
      )}
      {l.can_waylay && (
        <div className="flex flex-col gap-2">
          <RadioList
            label={`Waylay the courier, ${l.courier_name}`}
            value={fate}
            onChange={setFate}
            options={[
              { value: "lost", label: "The letter is lost", hint: "Never delivered, and it still counts." },
              { value: "late", label: "The letter is late", hint: "Until the time chosen, or with none, the troupe's next batch." },
            ]}
          />
          {fate === "late" && (
            <Field label="Late until">
              <DateInput type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
            </Field>
          )}
          {l.takers.length > 0 && l.enclosure && (
            <>
              <RadioList
                label={`What it encloses: ${l.enclosure.name}`}
                value={taken}
                onChange={setTaken}
                options={[
                  { value: "kept", label: fate === "lost" ? "Stays with its sender" : "Arrives with the letter" },
                  { value: "taken", label: "Taken from the courier" },
                ]}
              />
              {taken === "taken" && (
                <Field label="Taken by" hint="Nobody named takes it out of the story.">
                  <Select value={takenBy} onChange={(e) => setTakenBy(e.target.value)}>
                    <option value="">Nobody named</option>
                    {l.takers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </>
          )}
          <Field label="What its sender is told" hint={fate === "lost" ? `Left empty: “Your courier ${l.courier_name} didn't return.”` : `Left empty: “Your courier ${l.courier_name} is delayed.”`}>
            <Textarea value={message} rows={2} maxLength={1000} onChange={(e) => setMessage(e.target.value)} />
          </Field>
          <div>
            <Button type="button" variant="secondary" disabled={waylay.isPending} onClick={() => waylay.mutate(undefined)}>
              Waylay the courier
            </Button>
          </div>
          <ErrorText error={waylay.error} />
        </div>
      )}
      {l.sender_id && l.courier_name && (
        <p className="text-xs text-mist">
          To mark {l.courier_name} lost, open{" "}
          <Link to={`/characters/${l.sender_id}`} className="underline hover:text-parchment">
            {l.sender_name}'s sheet
          </Link>
          .
        </p>
      )}
    </div>
  );
}
