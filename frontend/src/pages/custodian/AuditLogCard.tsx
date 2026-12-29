import { useQuery } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { api, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import { Badge, Button, Card, ErrorText, Field, Select } from "../../components/ui";
import { Loaded } from "../../loaded";
import { useToast } from "../../components/Toast";
import { useDates } from "../../dates";
import { useDraft } from "../../draft";
import { useAction } from "../../hooks";
import { dayChoices, keptFor } from "./audit";
import { SiteFold } from "./SiteFold";

type Settings = components["schemas"]["AuditSettingsOut"];

const SETTINGS = ["audit", "settings"];

// How long each level can be kept, in days; Forever too.
const DEBUG_DAYS = [7, 14, 30, 90, 180, 365];
const INFO_DAYS = [90, 180, 365, 730, 1825];

/**
 * The audit log (#1062): whether debug events are recorded, how long debug and info
 * events are kept, whether IP addresses are shown (#1205), and what the daily purge
 * last deleted. Notice events are always kept.
 */
export function AuditLogCard() {
  const settings = useQuery({ queryKey: SETTINGS, queryFn: () => unwrap(api.GET("/api/audit/settings")) });
  return <Loaded query={settings}>{(found) => <AuditLogForm settings={found} />}</Loaded>;
}

function AuditLogForm({ settings }: { settings: Settings }) {
  const toast = useToast();
  const dates = useDates();
  const [form, setForm, settle] = useDraft({ record: settings.record, keep_debug: settings.keep_debug, keep_info: settings.keep_info, show_ips: settings.show_ips });
  const set = (change: Partial<typeof form>) => setForm((now) => ({ ...now, ...change }));
  const save = useAction(async () => {
    await unwrap(api.PUT("/api/audit/settings", { body: form }));
    settle(form);
  }, [SETTINGS]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(undefined, { onSuccess: () => toast({ message: "Saved. The audit log works this way from now on." }) });
  };
  const last = settings.last_purge;
  const recording = settings.record === "debug";
  const kept = (days: number | null) => (days === null ? "forever" : `for ${keptFor(days)}`);

  return (
    <Card title="Audit log" actions={<Badge tone={recording ? "gold" : "mist"}>{recording ? "Recording debug events" : "Debug events off"}</Badge>}>
      {/* What it keeps and the last purge stay in sight; the levels and the settings fold away, as on Site (#944). */}
      <div className="flex flex-col gap-4 text-sm">
        <p className="text-parchment">
          Keeps debug events {kept(settings.keep_debug)}, info events {kept(settings.keep_info)}, and notice events forever.
          {settings.show_ips ? " IP addresses are shown." : " IP addresses are hidden."}{" "}
          <span className="text-mist">
            {last
              ? `Last cleared ${dates.dateTime(last.at)}: ${last.debug.toLocaleString()} debug and ${last.info.toLocaleString()} info events deleted${last.finished ? "" : ", with more still to delete"}.`
              : "Not cleared yet."}
          </span>
        </p>
        <SiteFold summary="Levels, and what it records and keeps">
          <form onSubmit={submit} className="flex flex-col gap-4">
            <p className="text-mist">
              Each change in the log has a level. <strong className="text-parchment">Notice</strong> ones, such as suspensions, merges, deletions and what Horatio
              reads back as history, are kept forever. <strong className="text-parchment">Info</strong> ones are most changes, as troupes see them in their logs.{" "}
              <strong className="text-parchment">Debug</strong> ones are routine: signing out, signing up, and attempts turned away for too many from one place
              after the first, which is info. Signing in and failed sign-ins are info, so each person's Recent sign-ins is always full. Debug ones show only in Custodian ›
              Audit. Once a day Horatio deletes the debug and info events older than you keep them.
            </p>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={form.record === "debug"} onChange={(e) => set({ record: e.target.checked ? "debug" : "info" })} />
              <span>Record debug events</span>
            </label>
            <div>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={form.show_ips} onChange={(e) => set({ show_ips: e.target.checked })} aria-describedby="audit-ips-hint" />
                <span>Show IP addresses</span>
              </label>
              <p id="audit-ips-hint" className="ml-6 text-mist">
                Horatio always keeps where each sign-in, failed sign-in, sign-out, sign-up, reset request and attempt turned away came from, with its event and for as long
                as the event is kept. This says only who sees it: you, in full, here and on Throttled now; each person, roughly, on their own Account › Sign-in. Unticked,
                no one does.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Keep debug events for">
                <DaysSelect usual={DEBUG_DAYS} value={form.keep_debug} onChange={(keep_debug) => set({ keep_debug })} />
              </Field>
              <Field label="Keep info events for">
                <DaysSelect usual={INFO_DAYS} value={form.keep_info} onChange={(keep_info) => set({ keep_info })} />
              </Field>
            </div>
            <div>
              <Button type="submit" variant="secondary" disabled={save.isPending}>
                Save audit log settings
              </Button>
            </div>
            <ErrorText error={save.error} />
          </form>
        </SiteFold>
      </div>
    </Card>
  );
}

function DaysSelect({
  usual,
  value,
  onChange,
  id,
  "aria-describedby": describedBy,
}: {
  usual: number[];
  value: number | null;
  onChange: (days: number | null) => void;
  id?: string;
  "aria-describedby"?: string;
}) {
  return (
    <Select id={id} aria-describedby={describedBy} value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      {dayChoices(usual, value).map((days) => (
        <option key={days} value={days}>
          {keptFor(days)}
        </option>
      ))}
      <option value="">Forever</option>
    </Select>
  );
}
