import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { LetterSettingsOut, LetterSummaryOut, StaffLetterOut, StaffLettersOut } from "../../api/types";
import { ActionMenu, MenuItem } from "../../components/ActionMenu";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Notice, Select, Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { kept, sinceSent } from "../../draft";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { ForgedLines } from "./ForgedLetter";
import { ChangeHidden, HiddenLines } from "./HiddenLetter";
import { allowanceWords, burnedLines, deliveryWords, goesOutWords, LETTER_MODES, returnedLine, shortTo, staffAct, stateLabel, toLine, type StaffAction } from "./letters";

/**
 * The troupe's letters (#1473), under Game night, for its running staff: every letter sent,
 * by one character if chosen. Those waiting for a storyteller's approval, each approved or
 * refused with a reason its sender reads; those waiting to be delivered, and when they go,
 * each held, released, stopped or sent now, a line each with when it goes (#1483), with
 * Deliver now for them all; hidden ones (#1494) among them, with their trigger and how they're
 * hidden, each delivered by hand, its trigger changed, or ended; those delivered;
 * and those refused, stopped or returned. And extra letters for a character this period.
 * The settings are under Setup › Community.
 */
export function TroupeLetters({ troupeId }: { troupeId: string }) {
  const [characterId, setCharacterId] = useState("");
  const dates = useDates();
  const found = useQuery({
    queryKey: ["letters", "troupe", troupeId, characterId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/letters", { params: { path: { troupe_id: troupeId }, query: characterId ? { character_id: characterId } : {} } })),
  });
  const deliver = useAction(() => unwrap(api.POST("/api/troupes/{troupe_id}/letters/deliver", { params: { path: { troupe_id: troupeId } } })));
  const loaded = useLoaded(found);
  if (loaded.instead) return loaded.instead;
  const data = loaded.data;
  const s = data.settings;
  return (
    <div className="flex flex-col gap-4">
      <Card title="Letters">
        <p className="text-sm text-mist">
          Letters characters write each other in Horatio, from the character page and the Play View. Staff read every letter sent, and write on behalf of any character, whatever the setting.
          Characters write: <span className="text-parchment">{LETTER_MODES.find((m) => m.value === s.mode)?.label}</span>; {allowanceWords(s).toLowerCase()}; delivered {deliveryWords(s)}.{" "}
          <Link to={`/troupes/${troupeId}/setup/community#setting-conversations`} className="underline hover:text-parchment">
            Change it under Setup › Community
          </Link>
          .
        </p>
        {data.unavailable && (
          <div className="mt-2">
            <Notice>{data.unavailable}</Notice>
          </div>
        )}
        <div className="mt-3 max-w-sm">
          <Field label="Letters of one character">
            <Select value={characterId} onChange={(e) => setCharacterId(e.target.value)}>
              <option value="">Every character</option>
              {data.characters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Card>
      <Card title="Waiting for approval">
        <Queue label="Waiting for approval" letters={data.waiting} empty="No letters are waiting." canDecide={data.can_decide} delivery={s.delivery} />
      </Card>
      <Card title="Waiting to be delivered">
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <span className="text-mist">
            {data.next_delivery.words}
            {data.next_delivery.at ? ` Next: ${dates.dateTime(data.next_delivery.at)}.` : ""}
          </span>
          {data.queued.some((l) => !l.held && l.goes_out !== "hidden") && (
            <Button type="button" variant="secondary" disabled={deliver.isPending} onClick={() => deliver.mutate(undefined)}>
              Deliver now
            </Button>
          )}
        </div>
        <ErrorText error={deliver.error} />
        <Queue label="Waiting to be delivered" letters={data.queued} empty="No letters are waiting to go out." canDecide={false} delivery={s.delivery} />
      </Card>
      <Card title="Delivered">
        <Letters label="Delivered" letters={data.delivered} empty="None delivered yet." />
      </Card>
      {data.ended.length > 0 && (
        <Card title="Refused, stopped, ended or returned">
          <Letters label="Refused, stopped, ended or returned" letters={data.ended} empty="" />
        </Card>
      )}
      {s.allowance !== "none" && <ExtraLetters troupeId={troupeId} data={data} />}
    </div>
  );
}

/** Letters not yet out, a line each (#1483): who to whom, when sent and when each goes, and what staff can do. */
function Queue({ label, letters, empty, canDecide, delivery }: { label: string; letters: StaffLetterOut[]; empty: string; canDecide: boolean; delivery: LetterSettingsOut["delivery"] }) {
  if (!letters.length) return <Empty>{empty}</Empty>;
  return (
    <ul aria-label={label} className="flex flex-col divide-y divide-ash text-sm">
      {letters.map((l) => (
        <QueueRow key={l.id} letter={l} canDecide={canDecide} delivery={delivery} />
      ))}
    </ul>
  );
}

/** Its sender and the first three it's to (the rest counted, and listed when opened), and who wrote it where that wasn't the character's player. */
function FromTo({ letter: l }: { letter: LetterSummaryOut }) {
  const to = shortTo(l);
  return (
    <span className="break-words">
      <span className="font-semibold text-parchment">{l.sender_name}</span> → <span className="text-parchment">{to.names}</span>
      {to.more > 0 && (
        <details className="inline">
          <summary className="inline cursor-pointer text-mist underline-offset-2 hover:underline"> and {to.more} more</summary>
          <span className="block text-xs text-mist">To {toLine(l)}</span>
        </details>
      )}
      {l.on_behalf && <span className="text-xs text-mist"> (by {l.written_by ?? "staff"}, on their behalf)</span>}
    </span>
  );
}

function QueueRow({ letter: l, canDecide, delivery }: { letter: StaffLetterOut; canDecide: boolean; delivery: LetterSettingsOut["delivery"] }) {
  const dates = useDates();
  const [note, setNote] = useState("");
  const [noting, setNoting] = useState<StaffAction | null>(null);
  const [changing, setChanging] = useState(false);
  const hidden = !!l.hidden;
  const act = useAction(async ({ action, withNote }: { action: StaffAction; withNote: boolean }) => {
    await staffAct(l.id, action, withNote ? note : "");
    // What was typed since is there for the next note.
    if (withNote) setNote((now) => sinceSent(now, note));
  }, [["letters", "troupe"]], { done: () => setNoting(null) });
  const run = (action: StaffAction, withNote = false) => act.mutate({ action, withNote });
  const named = `${l.sender_name}'s letter “${l.subject || "(No subject)"}”`;
  const going = goesOutWords(l, delivery, (at) => dates.dateTime(at));
  const button = (action: StaffAction, label: string) => (
    <Button type="button" variant="secondary" className="min-h-8 px-3" disabled={act.isPending} onClick={() => run(action)}>
      {label}
    </Button>
  );
  return (
    <li className="flex flex-col gap-2 py-3" aria-label={named}>
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-x-3">
        <div className="flex min-w-0 flex-col sm:flex-1">
          <FromTo letter={l} />
          <Link to={`/letters/${l.id}`} className="text-xs break-words text-mist underline-offset-2 hover:text-parchment hover:underline">
            {l.subject || "(No subject)"}
          </Link>
          {/* A package (#1497): what it encloses. */}
          {l.enclosed && <span className="text-xs break-words text-mist">Encloses {l.enclosed}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-xs text-mist">
            {l.queued_at && <>queued {dates.dateTime(l.queued_at)} · </>}
            <span className={l.held ? "text-blood-bright" : "text-parchment"}>{going}</span>
          </span>
          <div className="flex items-center gap-2">
            {l.state === "waiting" && canDecide && (
              <>
                {button("approve", "Approve")}
                <Button type="button" variant="ghost" className="min-h-8 px-3" disabled={act.isPending} onClick={() => setNoting("refuse")}>
                  Refuse…
                </Button>
              </>
            )}
            {l.state === "queued" && (l.held ? button("release", "Release") : button("deliver", hidden ? "Deliver now" : "Send now"))}
            <ActionMenu label={`More for ${named}`} trigger="More" variant="ghost" menuClassName="w-48" disabled={act.isPending}>
              {l.held ? l.state === "waiting" && <MenuItem onSelect={() => run("release")}>Release</MenuItem> : <MenuItem onSelect={() => setNoting("hold")}>Hold…</MenuItem>}
              {hidden && <MenuItem onSelect={() => setChanging(true)}>Change when it goes…</MenuItem>}
              <MenuItem danger onSelect={() => setNoting("stop")}>
                Stop…
              </MenuItem>
              {hidden && (
                <MenuItem danger onSelect={() => setNoting("end")}>
                  End it…
                </MenuItem>
              )}
            </ActionMenu>
          </div>
        </div>
      </div>
      {l.note && <p className="text-xs text-mist">Said to its sender: {l.note}</p>}
      <HiddenLines letter={l} />
      <ForgedLines letter={l} />
      {l.secret_writing && <p className="text-xs text-mist">With secret writing: say who reads it from the letter's page.</p>}
      {changing && <ChangeHidden letter={l} onDone={() => setChanging(false)} />}
      {noting && (
        <form
          aria-label={`A note to ${l.sender_name}`}
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(noting, true);
          }}
        >
          <Field
            label="A note to its sender"
            hint={noting === "stop" ? "It comes back to them with this, and doesn't count." : noting === "end" ? "It's never delivered, and still counts: found and destroyed, say." : "Read by its sender."}
          >
            <Textarea value={note} rows={2} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="secondary" disabled={act.isPending}>
              {noting === "refuse" ? "Refuse it" : noting === "hold" ? "Hold it" : noting === "end" ? "End it" : "Stop it"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setNoting(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      <ErrorText error={act.error} />
    </li>
  );
}

/** Letters out of staff's hands: delivered, refused, stopped, returned or lost. */
function Letters({ label, letters, empty }: { label: string; letters: LetterSummaryOut[]; empty: string }) {
  if (!letters.length) return <Empty>{empty}</Empty>;
  return (
    <ul aria-label={label} className="flex flex-col divide-y divide-ash text-sm">
      {letters.map((l) => (
        <DoneRow key={l.id} letter={l} />
      ))}
    </ul>
  );
}

function DoneRow({ letter: l }: { letter: LetterSummaryOut }) {
  const dates = useDates();
  const at = l.delivered_at ?? l.sent_at;
  const returned = returnedLine(l);
  const burned = burnedLines(l, dates.dateTime);
  return (
    <li className="flex flex-col gap-1 py-3" aria-label={`${l.sender_name}'s letter “${l.subject}”`}>
      <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
        <Link to={`/letters/${l.id}`} className="font-semibold break-words text-parchment underline-offset-2 hover:underline">
          {l.subject || "(No subject)"}
        </Link>
        <span className="min-w-0 text-mist sm:flex-1">
          {l.sender_name} to {toLine(l)}
          {l.on_behalf ? ` (by ${l.written_by ?? "staff"}, on their behalf)` : ""}
          {l.forged_as ? `, forged as ${l.forged_as}` : ""}
        </span>
        {at && <span className="text-xs text-mist">{dates.dateTime(at)}</span>}
        <Badge tone={l.state === "stopped" || l.state === "refused" || l.state === "ended" ? "blood" : l.state === "delivered" ? "gold" : "mist"}>{stateLabel(l)}</Badge>
      </div>
      {l.note && <p className="text-xs text-mist">Said to its sender: {l.note}</p>}
      {returned && <p className="text-xs text-mist">{returned}</p>}
      {burned.map((line) => (
        <p key={line} className="text-xs text-mist">
          {line}
        </p>
      ))}
    </li>
  );
}

/** Extra letters for one character this period, with a reason, and those given. */
function ExtraLetters({ troupeId, data }: { troupeId: string; data: StaffLettersOut }) {
  const dates = useDates();
  const [characterId, setCharacterId] = useState("");
  const [count, setCount] = useState("1");
  const [reason, setReason] = useState("");
  const give = useAction(async () => {
    await unwrap(api.POST("/api/troupes/{troupe_id}/letters/extra", { params: { path: { troupe_id: troupeId } }, body: { character_id: characterId, count: Number(count), reason } }));
    setReason((now) => sinceSent(now, reason));
    setCount((now) => kept(now, count, "1"));
  });
  const counted = data.characters.filter((c) => c.allowance);
  return (
    <Card title="Extra letters">
      <p className="mb-2 text-sm text-mist">Give a character more letters for this {data.settings.allowance === "cycle" ? "cycle" : "week"}, with a reason for the troupe's log.</p>
      {counted.length > 0 && (
        <ul aria-label="Letters left" className="mb-3 grid gap-1 text-sm sm:grid-cols-2">
          {counted.map((c) => (
            <li key={c.id}>
              <span className="text-parchment">{c.name}</span>: <span className="text-mist">{c.allowance}</span>
            </li>
          ))}
        </ul>
      )}
      {data.grants.length > 0 && (
        <ul aria-label="Extra letters given" className="mb-3 flex flex-col divide-y divide-ash text-sm">
          {data.grants.map((g) => (
            <li key={g.id} className="py-1">
              {g.character_name}: {g.count} more{g.reason ? ` (${g.reason})` : ""}, {g.by}, {dates.date(g.at)}
            </li>
          ))}
        </ul>
      )}
      <form
        aria-label="Give extra letters"
        className="flex flex-col gap-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (characterId) give.mutate(undefined);
        }}
      >
        <div className="flex flex-wrap gap-3">
          <Field label="Character">
            <Select value={characterId} onChange={(e) => setCharacterId(e.target.value)}>
              <option value="">Choose a character</option>
              {counted.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="How many">
            <Input type="number" min={1} max={20} value={count} onChange={(e) => setCount(e.target.value)} className="w-20" />
          </Field>
        </div>
        <Field label="Why">
          <Input value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ErrorText error={give.error} />
        <div>
          <Button type="submit" variant="secondary" disabled={!characterId || give.isPending}>
            Give them
          </Button>
        </div>
      </form>
    </Card>
  );
}
