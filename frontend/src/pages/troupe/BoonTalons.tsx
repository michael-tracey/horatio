import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { BoonTalonsOut, TalonOut, TroupeOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { useToast } from "../../components/Toast";
import { Toggle } from "../../components/Toggle";
import { Button, Card, Empty, ErrorText, Field, Select } from "../../components/ui";
import { type Dates, useDates } from "../../dates";
import { kept } from "../../draft";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";

type Word = NonNullable<TroupeOut["boon_talon_word"]>;
type Can = { can_add: boolean; can_edit: boolean; can_settle: boolean; can_review: boolean; can_audit: boolean; can_export: boolean };

/** One of them, as "a Lesser Harpy". */
export function oneOf(word: string) {
  return word === "Talons" ? "Talon" : "Lesser Harpy";
}

/** On the setting that keeps what talons change from the Harpy (#992). */
const HARPY_SEES_HINT =
  "Off, a talon's edits, trades and settlements don't show in the log the Harpy reads, so a talon can alter the ledger behind the Harpy's back. Staff always see everything.";

/** "Given by Morwen Vale, 15 Nov 2026": who gave a talon access, and when (`given_at` is a moment, not an API day). */
export function givenText(talon: Pick<TalonOut, "given_by" | "given_at">, dates: Dates) {
  return `${talon.given_by ? `Given by ${talon.given_by}` : "Given"}, ${dates.date(talon.given_at)}`;
}

const NONE: Can = { can_add: false, can_edit: false, can_settle: false, can_review: false, can_audit: false, can_export: false };

/** What the Harpy may let each do (#984, #993), as the API's `describe()` says it. */
const ABILITIES: { key: keyof Can; label: string; hint: string; verb: string }[] = [
  { key: "can_add", label: "Add boons", hint: "Register boons in the ledger.", verb: "adds" },
  {
    key: "can_edit",
    label: "Correct boons",
    hint: "Edit a boon's debtor, creditor, kind, date, reason and conditions, and link a name to a character.",
    verb: "corrects",
  },
  {
    key: "can_settle",
    label: "Settle and move boons",
    hint: "Trade, pass on, settle, make void and reopen boons.",
    verb: "settles",
  },
];

/** Reviewing, a right of its own (#993): with no one given it, the Harpy approves alone. */
const REVIEW = {
  key: "can_review",
  label: "Approve reported boons",
  hint: "Accept what players report, or don't, and raise and clear flags, under To review. With no one given this, you approve alone.",
} as const;

const AUDITS = { key: "can_audit", label: "Perform audits", hint: "Audit a character's boons, and give the audit to a character." } as const;

/** Offered only while the troupe lets the Harpy export the ledger (#987). */
const EXPORT = {
  key: "can_export",
  label: "Export the ledger",
  hint: "Download it as a CSV file or a spreadsheet, holding only what they see on it, as you do.",
} as const;

/**
 * What a Lesser Harpy may do, in words: "sees the ledger, adds boons and corrects
 * them". Exporting counts only while the troupe lets the Harpy export (`exports`).
 */
export function what(t: Can, exports: boolean) {
  const parts = ["sees the ledger"];
  for (const a of ABILITIES) if (t[a.key]) parts.push(`${a.verb} ${parts.length > 1 ? "them" : "boons"}`);
  if (t.can_review) parts.push("approves reported boons");
  if (t.can_audit) parts.push("performs audits");
  if (t.can_export && exports) parts.push("exports the ledger");
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function useTalons(troupeId: string) {
  return useQuery({
    queryKey: ["boon-talons", troupeId],
    queryFn: () =>
      unwrap(
        api.GET("/api/troupes/{troupe_id}/boon-talons", {
          params: { path: { troupe_id: troupeId } },
        }),
      ),
  });
}

/**
 * Whether the Harpy may give others access to the ledger (#689), and what the troupe
 * calls them: Lesser Harpies or Talons. Only while the Harpy has the full ledger. With
 * it on, staff see who has what, and may take it away, and say whether the Harpy sees,
 * in a boon's log, what they change (#992).
 */
export function TalonsSetting({ troupe }: { troupe: TroupeOut }) {
  const toast = useToast();
  // Shown as chosen at once, while it saves.
  const [on, setOn] = useState(troupe.boon_talons ?? false);
  const [word, setWord] = useState<Word>(troupe.boon_talon_word ?? "Lesser Harpies");
  const [harpySees, setHarpySees] = useState(troupe.boon_harpy_sees_talons ?? true);
  const full = troupe.boon_harpy === "full";
  const save = useAction(async (next: { on: boolean; word: Word }) => {
    await unwrap(api.PUT("/api/troupes/{troupe_id}/boon-talons-setting", { params: { path: { troupe_id: troupe.id } }, body: next }));
    toast({ message: next.on ? `Saved: the Harpy may give others access to the ledger, as ${next.word}.` : "Saved: the Harpy gives no one access." });
  });
  const saveSees = useAction(async (next: boolean) => {
    await unwrap(api.PUT("/api/troupes/{troupe_id}/boon-talons-setting", { params: { path: { troupe_id: troupe.id } }, body: { on, word, harpy_sees: next } }));
    toast({ message: next ? "Saved: the Harpy sees what their talons change." : "Saved: what talons change is kept from the Harpy." });
  });
  const choose = (next: { on: boolean; word: Word }) => {
    setOn(next.on);
    setWord(next.word);
    save.mutate(next, {
      onError: () => {
        setOn(troupe.boon_talons ?? false);
        setWord(troupe.boon_talon_word ?? "Lesser Harpies");
      },
    });
  };
  return (
    <fieldset className="mt-2 flex flex-col gap-2 border-t border-ash/60 pt-3">
      <legend className="text-mist">Lesser Harpies</legend>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={on} disabled={save.isPending || !full} onChange={(e) => choose({ on: e.target.checked, word })} />
        <span>
          The Harpy may give others access to the ledger
          <span className="block text-xs text-mist">
            {full
              ? "The Harpy chooses who, from the troupe's player characters, and whether each may add boons, correct them, settle and move them, approve reported boons, and perform audits. They work from their Play View, as their character, and see what the Harpy sees."
              : "Only while the Harpy has the full ledger."}
          </span>
        </span>
      </label>
      {on && (
        <Field label="The troupe calls them">
          <Select value={word} disabled={save.isPending} onChange={(e) => choose({ on, word: e.target.value as Word })}>
            <option value="Lesser Harpies">Lesser Harpies</option>
            <option value="Talons">Talons</option>
          </Select>
        </Field>
      )}
      {on && full && (
        <Toggle
          label="The Harpy sees what their talons change"
          hint={HARPY_SEES_HINT}
          checked={harpySees}
          disabled={saveSees.isPending || save.isPending}
          onChange={(next) => {
            setHarpySees(next);
            saveSees.mutate(next, { onError: () => setHarpySees(!next) });
          }}
        />
      )}
      <ErrorText error={save.error} />
      <ErrorText error={saveSees.error} />
      {on && full && <StaffTalons troupeId={troupe.id} />}
    </fieldset>
  );
}

/** Who has access, for the troupe's running staff: they see it, and take it away. */
function StaffTalons({ troupeId }: { troupeId: string }) {
  const talons = useTalons(troupeId);
  const loaded = useLoaded(talons, { compact: true });
  if (loaded.instead) return loaded.instead;
  const { talons: list, word, exports = false } = loaded.data;
  return list.length === 0 ? (
    <p className="text-xs text-mist">The Harpy hasn&apos;t given anyone access yet.</p>
  ) : (
    <ul aria-label={word} className="flex flex-col gap-1">
      {list.map((t) => (
        <TalonRow key={t.character_id} troupeId={troupeId} talon={t} word={word} exports={exports} manage={false} />
      ))}
    </ul>
  );
}

/**
 * What a Lesser Harpy may do, a tick for each with a line saying what it allows;
 * exporting only while the troupe lets the Harpy export (`exports`, #987).
 */
function Rights({ label, can, exports, disabled, onChange }: { label: string; can: Can; exports: boolean; disabled?: boolean; onChange: (next: Can) => void }) {
  return (
    <div role="group" aria-label={label} className="mt-1 flex flex-col">
      {[...ABILITIES, REVIEW, AUDITS, ...(exports ? [EXPORT] : [])].map((a) => (
        <Checkbox key={a.key} label={a.label} hint={a.hint} checked={can[a.key]} disabled={disabled} onChange={(on) => onChange({ ...can, [a.key]: on })} />
      ))}
    </div>
  );
}

function TalonRow({ troupeId, talon, word, exports, manage }: { troupeId: string; talon: TalonOut; word: string; exports: boolean; manage: boolean }) {
  const dates = useDates();
  const [can, setCan] = useState<Can>({
    can_add: talon.can_add,
    can_edit: talon.can_edit,
    can_settle: talon.can_settle,
    can_review: talon.can_review ?? false,
    can_audit: talon.can_audit,
    can_export: talon.can_export ?? false,
  });
  const path = {
    params: { path: { troupe_id: troupeId, character_id: talon.character_id } },
  };
  const change = useAction(async (next: Can) => {
    await unwrap(
      api.PUT("/api/troupes/{troupe_id}/boon-talons/{character_id}", {
        ...path,
        body: next,
      }),
    );
  });
  const remove = useAction(async () => {
    await unwrap(api.DELETE("/api/troupes/{troupe_id}/boon-talons/{character_id}", path));
  });
  return (
    <li className="rounded-lg border border-ash bg-dusk p-2 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p>
            <span className="text-parchment">{talon.name}</span>
            <span className="text-mist"> {what({ ...talon, can_review: talon.can_review ?? false, can_export: talon.can_export ?? false }, exports)}</span>
          </p>
          <p className="text-xs text-mist">
            {givenText(talon, dates)}
            {!talon.in_play && " · Not in play in the troupe now, so without access"}
          </p>
        </div>
        <Button
          variant="ghost"
          disabled={remove.isPending}
          onClick={() => remove.mutate(undefined)}
          aria-label={`Take away ${talon.name}'s access as a ${oneOf(word)}`}
        >
          Take away
        </Button>
      </div>
      {manage && (
        <Rights
          label={`What ${talon.name} may do`}
          can={can}
          exports={exports}
          disabled={change.isPending}
          onChange={(next) => {
            setCan(next);
            change.mutate(next, { onError: () => setCan(can) });
          }}
        />
      )}
      <ErrorText error={change.error ?? remove.error} />
    </li>
  );
}

/**
 * For the Harpy, on the ledger they keep (#689): who they've given access to the
 * ledger, with what each may do, and giving it to someone new. Lesser Harpy title
 * holders are offered first. The access belongs to the office: a new Harpy finds the
 * list and keeps or removes each one.
 */
export function TalonsCard({ troupeId }: { troupeId: string }) {
  const toast = useToast();
  const talons = useTalons(troupeId);
  const [who, setWho] = useState("");
  const [can, setCan] = useState<Can>({ ...NONE, can_add: true });
  const give = useAction(async ({ id, next }: { id: string; next: Can }) => {
    const out: BoonTalonsOut = await unwrap(
      api.PUT("/api/troupes/{troupe_id}/boon-talons/{character_id}", {
        params: { path: { troupe_id: troupeId, character_id: id } },
        body: next,
      }),
    );
    const name = out.talons.find((t) => t.character_id === id)?.name ?? "They";
    toast({ message: `${name} has access to the ledger.` });
    setWho((now) => kept(now, id, ""));
  });
  const loaded = useLoaded(talons, { compact: true });
  if (loaded.instead) return loaded.instead;
  const { talons: list, choices, word, exports = false } = loaded.data;
  const given = new Set(list.map((t) => t.character_id));
  const open = choices.filter((c) => !given.has(c.id));
  return (
    <Card title={word}>
      <p className="mb-3 text-sm text-mist">
        Give others access to the ledger as {word}: each sees it as you do, and may add boons, correct them, settle and move them, approve reported boons,{" "}
        {exports ? "perform audits and export it" : "and perform audits"}, as you choose. They work from their Play View, as their character. Staff see who has what.
      </p>
      {list.length === 0 ? (
        <Empty>No one yet.</Empty>
      ) : (
        <ul aria-label={word} className="mb-3 flex flex-col gap-2">
          {list.map((t) => (
            <TalonRow key={t.character_id} troupeId={troupeId} talon={t} word={word} exports={exports} manage />
          ))}
        </ul>
      )}
      {open.length > 0 && (
        <form
          className="flex flex-col gap-2 border-t border-ash/60 pt-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (who) give.mutate({ id: who, next: can });
          }}
        >
          <Field label={`Make a ${oneOf(word)}`}>
            <Select value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="">Choose a character…</option>
              {open.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.lesser_harpy ? " (Lesser Harpy)" : ""}
                </option>
              ))}
            </Select>
          </Field>
          <Rights label="What they may do" can={can} exports={exports} onChange={setCan} />
          <div>
            <Button type="submit" disabled={!who || give.isPending}>
              Give access
            </Button>
          </div>
          <ErrorText error={give.error} />
        </form>
      )}
    </Card>
  );
}
