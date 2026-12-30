import type { FormEvent } from "react";
import { DateInput } from "../../components/DateInput";
import { Button, Field, Input } from "../../components/ui";
import { useDraft } from "../../draft";
import { useTroupeDay } from "../../troupeDay";
import { datesBody, datesDraft, endedNote, type DatesDraft } from "./mapEdit";
import { ToolIcon } from "./mapParts";
import type { Saver } from "./PlacePicture";

/*
 * When something is on the troupe's maps (#1637): the day it begins, the day it ends and
 * the days it fades over before that, each optional. The same fields for an area, a
 * labelled point and a location.
 */

type DatesIn = ReturnType<typeof datesBody>;

/** The fields. A claim's are worded as they always were. */
export function DateFields({ value, onChange, claim = false }: { value: DatesDraft; onChange: (change: Partial<DatesDraft>) => void; claim?: boolean }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label={claim ? "Began on" : "Begins on"} hint={claim ? undefined : "Left empty, it has always been there."}>
        <DateInput value={value.starts_on} onChange={(e) => onChange({ starts_on: e.target.value })} />
      </Field>
      <Field label={claim ? "Ended on" : "Ends on"} hint={claim ? "Left empty while it holds." : "It leaves the map that day, and is kept. Left empty, it stays."}>
        <DateInput value={value.ends_on} onChange={(e) => onChange({ ends_on: e.target.value })} />
      </Field>
      {value.ends_on && (
        <Field label="Days it fades over" hint="It grows fainter on the map over this many days, up to its end. Left empty, it doesn't fade.">
          <Input type="number" inputMode="numeric" min={1} max={3650} placeholder="No fade" value={value.fade_days} onChange={(e) => onChange({ fade_days: e.target.value })} />
        </Field>
      )}
    </div>
  );
}

type Place = { troupe_id: string; name: string; starts_on?: string | null; ends_on?: string | null; fade_days?: number | null };

/** A pin's or a location's dates, saved together with Undo. */
export function DatesForm<T>({ place, change, changes, hint }: { place: Place; change: (body: DatesIn) => Promise<T>; changes: Saver<T>; hint?: string }) {
  const saved = datesDraft(place);
  const [draft, setDraft, settle] = useDraft(saved);
  const today = useTroupeDay(place.troupe_id);
  const was = datesBody(saved);
  const now = datesBody(draft);
  const save = (e: FormEvent) => {
    e.preventDefault();
    changes.run({
      save: async () => {
        const after = await change(now);
        settle(draft);
        return after;
      },
      message: `Saved the dates of ${place.name}.${endedNote(draft.ends_on, today())}`,
      undo: () => change(was),
    });
  };
  return (
    <form aria-label={`Dates of ${place.name}`} className="flex flex-col gap-2" onSubmit={save}>
      {hint && <p className="text-xs text-mist">{hint}</p>}
      <DateFields value={draft} onChange={(c) => setDraft((d) => ({ ...d, ...c }))} />
      <Button type="submit" variant="secondary" className="min-h-11 self-start" disabled={changes.saving || JSON.stringify(now) === JSON.stringify(was)}>
        <ToolIcon name="save" />
        Save the dates
      </Button>
    </form>
  );
}
