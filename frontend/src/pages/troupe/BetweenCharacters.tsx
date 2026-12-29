import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { BetweenCharactersOut, LetterSettingsOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { InfoButton } from "../../components/InfoButton";
import { RadioList } from "../../components/RadioList";
import { SettingCard, SettingForm, useSettingForm } from "../../components/SettingCard";
import { Button, Empty, ErrorText, Field, Input, Notice, Select, Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { kept, sinceSent } from "../../draft";
import { useAction } from "../../hooks";
import { LETTER_INFO, type LetterOption } from "../letters/letterInfo";
import { allowanceWords, deliveryWords, LETTER_AWARDS, LETTER_BURNING, LETTER_MODES, LETTER_PACKAGES, LETTER_TOUCHES } from "../letters/letters";
import { useLoaded } from "../../loaded";
import { SETTINGS } from "./setupRegistry";

export function useBetweenCharacters(troupeId: string) {
  return useQuery({
    queryKey: ["between-characters", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/between-characters", { params: { path: { troupe_id: troupeId } } })),
  });
}

/**
 * Setup › Community (#1473, #1515): every way the troupe's characters reach each other,
 * each turned on apart. Private conversations on Discord (#1465), moved here from Connectors ›
 * Discord, which need a connected server and say so; letters in Horatio; and the one list of
 * players stopped from both, with a reason only staff see. Its storytellers change them; its
 * other running staff read them.
 */
export function BetweenCharacters({ troupeId, canEdit }: { troupeId: string; canEdit: boolean }) {
  const found = useBetweenCharacters(troupeId);
  const loaded = useLoaded(found);
  if (loaded.instead) return loaded.instead;
  const edit = canEdit && loaded.data.can_decide;
  return (
    <>
      <ConversationsCard troupeId={troupeId} data={loaded.data} canEdit={edit} />
      <LettersCard troupeId={troupeId} data={loaded.data} canEdit={edit} />
      <StoppedCard troupeId={troupeId} data={loaded.data} canEdit={edit} />
    </>
  );
}

type ConversationRules = Pick<
  BetweenCharactersOut["conversations"],
  "mode" | "most_characters" | "most_open" | "idle_days" | "cooldown_hours" | "place" | "most_held" | "lapse_hours"
>;

/** Where the troupe holds conversations (#1510). */
const CONVERSATION_PLACES = [
  { value: "horatio", label: "In Horatio", hint: "A page for each conversation, where its players write as their characters. No Discord needed." },
  { value: "discord", label: "On Discord", hint: "A private channel on the troupe's Discord server for each conversation." },
] as const;

/** The (i) for where conversations are held. */
function PlaceInfo() {
  return (
    <InfoButton label="About where conversations are held">
      <p>
        In Horatio, each conversation has its own page, listed with the character's conversations. Its players write as their characters, with pictures if they like, and the page
        checks for new messages every few seconds. Everyone in it is told of new messages once, until they've read them.
      </p>
      <p className="mt-2">
        On Discord, each conversation is a private channel on the troupe's server, which needs a server connected under Connectors › Discord.
      </p>
      <p className="mt-2">
        Either way, asking, approval, the limits and closing work the same, and a closed conversation's history is kept in Horatio. Changing this moves no conversation already open:
        each carries on where it is until it closes, and new ones go to the new place.
      </p>
    </InfoButton>
  );
}

/** The wait after a conversation ends (#1507): what it is called, and its (i). */
const COOLDOWN_LABEL = "Wait after a conversation ends (hours)";
const COOLDOWN_INFO =
  "For this many hours after a conversation ends, each of its characters can't ask for another, and is busy to anyone asking for it. It applies to every character in it, not only the one whose player ended it. 0 means no wait.";

function CooldownInfo() {
  return <InfoButton label="About the wait after a conversation ends">{COOLDOWN_INFO}</InfoButton>;
}

/** The most on hold, and how long a request for a busy character waits (#1508): their labels and (i). */
const HELD_LABEL = "Most on hold for one character";
const HELD_INFO =
  "A character is busy when it is in as many open conversations as it may be. Someone asking for it isn't refused: the request waits, and its player can join now, putting one of its conversations on hold. Nobody writes in a conversation on hold until whoever put it on hold takes it off, though any member can still end it. A conversation on hold counts against this, not against the most open. A storyteller can raise or lower it for one character, on its Conversations tab. 0 means none can be put on hold.";
const LAPSE_LABEL = "Hours a request waits for a busy character";
const LAPSE_INFO =
  "A request for a busy character waits for its player to join now, keep it waiting or turn it away. If nobody joins within this many hours, it lapses, and its asker is told. Each character's requests stay in its requests log.";

function HeldInfo() {
  return <InfoButton label="About conversations on hold">{HELD_INFO}</InfoButton>;
}

function LapseInfo() {
  return <InfoButton label="About requests for a busy character">{LAPSE_INFO}</InfoButton>;
}

const CONVERSATION_MODES = [
  { value: "open", label: "Yes, made at once" },
  { value: "approval", label: "Yes, once a storyteller approves" },
  { value: "off", label: "No", hint: "The option is hidden. Conversations already made stay as they are." },
] as const;

function ConversationsCard({ troupeId, data, canEdit }: { troupeId: string; data: BetweenCharactersOut; canEdit: boolean }) {
  const c = data.conversations;
  const saved = {
    place: c.place,
    mode: c.mode,
    most_characters: String(c.most_characters),
    most_open: String(c.most_open),
    idle_days: String(c.idle_days),
    cooldown_hours: String(c.cooldown_hours),
    most_held: String(c.most_held),
    lapse_hours: String(c.lapse_hours),
  };
  const form = useSettingForm(saved, (v: typeof saved) =>
    unwrap(
      api.PUT("/api/troupes/{troupe_id}/conversations/settings", {
        params: { path: { troupe_id: troupeId } },
        body: {
          place: v.place,
          mode: v.mode,
          most_characters: Number(v.most_characters),
          most_open: Number(v.most_open),
          idle_days: Number(v.idle_days),
          cooldown_hours: Number(v.cooldown_hours),
          most_held: Number(v.most_held),
          lapse_hours: Number(v.lapse_hours),
        } satisfies ConversationRules,
      }),
    ),
  );
  const elsewhere = c.open_elsewhere > 0 && (
    <p className="text-sm text-mist">
      {c.open_elsewhere === 1 ? "1 conversation is" : `${c.open_elsewhere} conversations are`} still open {c.place === "horatio" ? "on Discord" : "in Horatio"}, and stay there until{" "}
      {c.open_elsewhere === 1 ? "it closes" : "they close"}.
    </p>
  );
  // Discord's needs, said only while conversations are held there (#1510).
  const needs = c.needs && c.place === "discord" && (
    <Notice>
      {c.needs} Conversations need a connected Discord server:{" "}
      <Link to={`/troupes/${troupeId}/setup/troupe/connectors`} className="underline hover:text-parchment">
        Connectors › Discord
      </Link>
      .
    </Notice>
  );
  const link = (
    <Link to={`/troupes/${troupeId}/conversations`} className="text-sm underline hover:text-parchment">
      The troupe's conversations
    </Link>
  );
  if (!canEdit)
    return (
      <SettingCard setting={SETTINGS.conversations} state={c.mode === "off" ? "Off" : "On"} actions={link} readOnly>
        <p className="text-sm">
          <span className="text-mist">Where they are held:</span> {c.place === "horatio" ? "in Horatio" : "on Discord"}. <span className="text-mist">Players can ask:</span> {CONVERSATION_MODES.find((m) => m.value === c.mode)?.label}. At most {c.most_characters} characters in one, {c.most_open} open for one character;
          one closes after {c.idle_days} days without a message.
        </p>
        <p className="text-sm">
          <span className="text-mist">{COOLDOWN_LABEL}:</span> {c.cooldown_hours === 0 ? "None" : c.cooldown_hours} <CooldownInfo />
        </p>
        <p className="text-sm">
          <span className="text-mist">{HELD_LABEL}:</span> {c.most_held} <HeldInfo />
        </p>
        <p className="text-sm">
          <span className="text-mist">{LAPSE_LABEL}:</span> {c.lapse_hours} <LapseInfo />
        </p>
        {elsewhere}
        {needs}
      </SettingCard>
    );
  const v = form.value;
  return (
    <SettingCard setting={SETTINGS.conversations} state={c.mode === "off" ? "Off" : "On"} actions={link}>
      <SettingForm form={form}>
        <RadioList label="Where conversations are held" info={<PlaceInfo />} value={v.place} onChange={(place) => form.set({ place })} options={[...CONVERSATION_PLACES]} />
        {elsewhere}
        {needs}
        <RadioList label="Players can ask for conversations" value={v.mode} onChange={(mode) => form.set({ mode })} options={[...CONVERSATION_MODES]} />
        <div className="flex flex-wrap gap-3">
          <Field label="Most characters in one">
            <Input type="number" min={2} max={50} value={v.most_characters} onChange={(e) => form.set({ most_characters: e.target.value })} className="w-24" />
          </Field>
          <Field label="Most open for one character" hint="A storyteller can raise or lower it for one character, on its Conversations tab.">
            <Input type="number" min={1} max={200} value={v.most_open} onChange={(e) => form.set({ most_open: e.target.value })} className="w-24" />
          </Field>
          <Field label="Days without a message before one closes" hint="Horatio warns in the conversation a week before, and keeps its history.">
            <Input type="number" min={7} max={365} value={v.idle_days} onChange={(e) => form.set({ idle_days: e.target.value })} className="w-24" />
          </Field>
          <Field label={COOLDOWN_LABEL} hint="0 for none." info={<CooldownInfo />}>
            <Input type="number" min={0} max={720} value={v.cooldown_hours} onChange={(e) => form.set({ cooldown_hours: e.target.value })} className="w-24" />
          </Field>
          <Field label={HELD_LABEL} hint="A storyteller can raise or lower it for one character." info={<HeldInfo />}>
            <Input type="number" min={0} max={20} value={v.most_held} onChange={(e) => form.set({ most_held: e.target.value })} className="w-24" />
          </Field>
          <Field label={LAPSE_LABEL} hint="Then it lapses." info={<LapseInfo />}>
            <Input type="number" min={1} max={720} value={v.lapse_hours} onChange={(e) => form.set({ lapse_hours: e.target.value })} className="w-24" />
          </Field>
        </div>
        {c.closing_waits && <Notice>{c.closing_waits}</Notice>}
      </SettingForm>
    </SettingCard>
  );
}

type LetterFields = { [K in keyof LetterSettingsOut]: LetterSettingsOut[K] extends number ? string : LetterSettingsOut[K] };

/** What the letters options are called, beside their controls and in the read-only card; the touches' are in `LETTER_TOUCHES`. */
const LETTER_LABELS = {
  mode: "Characters write letters",
  most_recipients: "Most recipients for one letter",
  allowance: "How many each character sends",
  delivery: "When they arrive",
} as const;

/** A letters option's (i) (#1493): what turning it on or off does, from `LETTER_INFO`. */
function LetterInfo({ option, label }: { option: LetterOption; label: string }) {
  return <InfoButton label={`About ${label.charAt(0).toLowerCase()}${label.slice(1)}`}>{LETTER_INFO[option]}</InfoButton>;
}

function LettersCard({ troupeId, data, canEdit }: { troupeId: string; data: BetweenCharactersOut; canEdit: boolean }) {
  const l = data.letters;
  const saved: LetterFields = {
    ...l,
    most_recipients: String(l.most_recipients),
    allowance_count: String(l.allowance_count),
    delay_hours: String(l.delay_hours),
    days_before: String(l.days_before),
  };
  const form = useSettingForm(saved, (v: LetterFields) =>
    unwrap(
      api.PUT("/api/troupes/{troupe_id}/letters/settings", {
        params: { path: { troupe_id: troupeId } },
        body: {
          ...v,
          most_recipients: Number(v.most_recipients),
          allowance_count: Number(v.allowance_count),
          delay_hours: Number(v.delay_hours),
          days_before: Number(v.days_before),
        },
      }),
    ),
  );
  const link = (
    <Link to={`/troupes/${troupeId}/letters`} className="text-sm underline hover:text-parchment">
      The troupe's letters
    </Link>
  );
  if (!canEdit) {
    const delivered = deliveryWords(l);
    const lines: [LetterOption, string, string][] = [
      ["mode", LETTER_LABELS.mode, LETTER_MODES.find((m) => m.value === l.mode)?.label ?? ""],
      ["most_recipients", LETTER_LABELS.most_recipients, String(l.most_recipients)],
      ["allowance", LETTER_LABELS.allowance, allowanceWords(l)],
      ["delivery", LETTER_LABELS.delivery, delivered.charAt(0).toUpperCase() + delivered.slice(1)],
      ...LETTER_TOUCHES.map((t): [LetterOption, string, string] => [t.key, t.label, l[t.key] ? "Yes" : "No"]),
      ["burning", LETTER_BURNING.label, l.burning ? "Yes" : "No"],
      ...LETTER_AWARDS.map((a): [LetterOption, string, string] => [a.key, a.label, l[a.key] ? "Yes" : "No"]),
      ...(["packages", "package_downtime"] as const).map((key): [LetterOption, string, string] => [key, LETTER_PACKAGES[key].label, l[key] ? "Yes" : "No"]),
    ];
    return (
      <SettingCard setting={SETTINGS.letters} state={l.mode === "off" ? "Off" : "On"} actions={link} readOnly>
        <ul aria-label="The letters options" className="flex flex-col gap-1 text-sm">
          {lines.map(([option, label, value]) => (
            <li key={option}>
              <span className="text-mist">{label}:</span> {value} <LetterInfo option={option} label={label} />
            </li>
          ))}
        </ul>
      </SettingCard>
    );
  }
  const v = form.value;
  const number = (key: "allowance_count" | "delay_hours" | "days_before", label: string, min: number, max: number) => (
    <Field label={label}>
      <Input type="number" min={min} max={max} value={v[key]} onChange={(e) => form.set({ [key]: e.target.value })} className="w-24" />
    </Field>
  );
  return (
    <SettingCard setting={SETTINGS.letters} state={l.mode === "off" ? "Off" : "On"} actions={link}>
      <SettingForm form={form}>
        <RadioList
          label={LETTER_LABELS.mode}
          info={<LetterInfo option="mode" label={LETTER_LABELS.mode} />}
          value={v.mode}
          onChange={(mode) => form.set({ mode })}
          options={[...LETTER_MODES]}
        />
        <Field label={LETTER_LABELS.most_recipients} info={<LetterInfo option="most_recipients" label={LETTER_LABELS.most_recipients} />}>
          <Input type="number" min={1} max={50} value={v.most_recipients} onChange={(e) => form.set({ most_recipients: e.target.value })} className="w-24" />
        </Field>
        <RadioList
          label={LETTER_LABELS.allowance}
          info={<LetterInfo option="allowance" label={LETTER_LABELS.allowance} />}
          hint="Each letter sent counts once, whatever its recipients. A letter refused, stopped or returned undelivered gives its letter back, and staff can give extra letters."
          value={v.allowance}
          onChange={(allowance) => form.set({ allowance })}
          options={[
            { value: "none", label: "No limit" },
            { value: "cycle", label: "So many each downtime cycle", hint: "Renewed as a cycle opens. A troupe that has never opened one counts from when letters were turned on." },
            { value: "week", label: "So many each week", hint: "Renewed at midnight on Monday, in the troupe's time zone." },
          ]}
        />
        {v.allowance !== "none" && number("allowance_count", v.allowance === "cycle" ? "Letters each cycle" : "Letters each week", 1, 100)}
        <RadioList
          label={LETTER_LABELS.delivery}
          info={<LetterInfo option="delivery" label={LETTER_LABELS.delivery} />}
          value={v.delivery}
          onChange={(delivery) => form.set({ delivery })}
          options={[
            { value: "at_once", label: "At once" },
            { value: "delay", label: "After a delay" },
            {
              value: "before_due",
              label: "Before downtimes are due",
              hint: "All together, so characters can act on them in their downtimes. If a cycle opens later than that, they go as it opens; letters sent after go with the next cycle's.",
            },
            { value: "by_hand", label: "By hand", hint: "Held until a storyteller presses Deliver under Game night › Letters." },
          ]}
        />
        {v.delivery === "delay" && number("delay_hours", "Hours after sending (1 to 168)", 1, 168)}
        {v.delivery === "before_due" && number("days_before", "Days before the cycle is due (0 to 14)", 0, 14)}
        <fieldset className="flex flex-col">
          <legend className="text-sm text-parchment">In-world touches</legend>
          <p className="text-xs text-mist">Each is the writer's choice on a letter. Staff always read every letter, and see who really sent it.</p>
          {LETTER_TOUCHES.map((t) => (
            <Checkbox key={t.key} label={t.label} hint={t.hint} info={<LetterInfo option={t.key} label={t.label} />} checked={v[t.key]} onChange={(on) => form.set({ [t.key]: on })} />
          ))}
        </fieldset>
        <Checkbox
          label={LETTER_BURNING.label}
          info={<LetterInfo option="burning" label={LETTER_BURNING.label} />}
          checked={v.burning}
          onChange={(burning) => form.set({ burning })}
        />
        {/* Packages (#1497): an item or a letter enclosed, sent as a downtime action unless the second is off. */}
        {(["packages", "package_downtime"] as const).map((key) => (
          <div key={key} className={key === "package_downtime" ? "pl-8" : undefined}>
            <Checkbox
              label={LETTER_PACKAGES[key].label}
              info={<LetterInfo option={key} label={LETTER_PACKAGES[key].label} />}
              checked={v[key]}
              disabled={key === "package_downtime" && !v.packages}
              onChange={(on) => form.set({ [key]: on })}
            />
          </div>
        ))}
        {/* Letter awards (#1494): powers a storyteller awards from a downtime, not the writer's choice. */}
        <fieldset className="flex flex-col">
          <legend className="text-sm text-parchment">Awarded from a downtime</legend>
          <p className="text-xs text-mist">Players ask for these in a downtime, and a storyteller awards one from its response, for one letter until the next cycle opens.</p>
          {LETTER_AWARDS.map((a) => (
            <Checkbox key={a.key} label={a.label} info={<LetterInfo option={a.key} label={a.label} />} checked={v[a.key]} onChange={(on) => form.set({ [a.key]: on })} />
          ))}
        </fieldset>
      </SettingForm>
    </SettingCard>
  );
}

/** The players stopped from asking for conversations and sending letters, and stopping one. */
function StoppedCard({ troupeId, data, canEdit }: { troupeId: string; data: BetweenCharactersOut; canEdit: boolean }) {
  const dates = useDates();
  const [player, setPlayer] = useState("");
  const [reason, setReason] = useState("");
  const path = (userId: string) => ({ params: { path: { troupe_id: troupeId, user_id: userId } } });
  const stop = useAction(async () => {
    await unwrap(api.PUT("/api/troupes/{troupe_id}/between-characters/stopped/{user_id}", { ...path(player), body: { reason } }));
    setPlayer((now) => kept(now, player, ""));
    setReason((now) => sinceSent(now, reason));
  });
  const allow = useAction((userId: string) => unwrap(api.DELETE("/api/troupes/{troupe_id}/between-characters/stopped/{user_id}", path(userId))));
  const stopped = new Set(data.stopped.map((s) => s.user_id));
  const free = data.players.filter((p) => !stopped.has(p.id));
  return (
    <SettingCard setting={SETTINGS.contactStopped} readOnly={!canEdit}>
      {data.stopped.length === 0 ? (
        <Empty>Nobody is stopped.</Empty>
      ) : (
        <ul aria-label="Players stopped" className="flex flex-col divide-y divide-ash text-sm">
          {data.stopped.map((s) => (
            <li key={s.user_id} className="flex flex-col gap-1 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
              <span className="text-parchment">{s.name}</span>
              <span className="min-w-0 text-mist sm:flex-1">
                {s.reason || "No reason given."} ({s.by}, {dates.date(s.at)})
              </span>
              {canEdit && (
                <Button type="button" variant="ghost" className="min-h-8 px-2 text-xs" aria-label={`Let ${s.name} ask and write again`} onClick={() => allow.mutate(s.user_id)} disabled={allow.isPending}>
                  Let them again
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ErrorText error={allow.error} />
      {canEdit && free.length > 0 && (
        <form
          aria-label="Stop a player"
          className="mt-3 flex flex-col gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (player) stop.mutate(undefined);
          }}
        >
          <Field label="Player">
            <Select value={player} onChange={(e) => setPlayer(e.target.value)}>
              <option value="">Choose a player</option>
              {free.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (@{p.handle})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Why" hint="Only staff see it.">
            <Textarea value={reason} rows={2} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <ErrorText error={stop.error} />
          <div>
            <Button type="submit" variant="secondary" disabled={!player || stop.isPending}>
              Stop them
            </Button>
          </div>
        </form>
      )}
    </SettingCard>
  );
}
