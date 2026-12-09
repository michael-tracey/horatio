import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { BreachOut, LocationCatalogueOut, LocationDetailOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { useConfirm } from "../../components/ConfirmDialog";
import { DateInput } from "../../components/DateInput";
import { Button, Card, ErrorText, Field, Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { Warnings } from "./LocationForm";
import { breachText, outcomeText } from "./locations";
import { WhoPicker } from "./WhoPicker";

/** Today on this device, as a date input's value. */
function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * A location's breaches of Elysium (MET: VTM p. 386, #1381), for its staff: recording
 * one on an Elysium, and each one's 30 days, where the domain must punish a public
 * breach or see its residents Disgraced.
 */
export function Breaches({ location, catalogue }: { location: LocationDetailOut; catalogue: LocationCatalogueOut }) {
  const [recording, setRecording] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const elysium = location.elysium_since != null;
  if (!elysium && !location.breaches.length) return null;
  return (
    <Card
      title="Breaches of Elysium"
      actions={
        elysium &&
        !recording && (
          <Button variant="secondary" onClick={() => setRecording(true)}>
            Record a breach
          </Button>
        )
      }
    >
      <Warnings warnings={notes} />
      {recording && (
        <RecordBreach
          location={location}
          catalogue={catalogue}
          onDone={(w) => {
            setNotes(w);
            setRecording(false);
          }}
        />
      )}
      {location.breaches.length ? (
        <ul aria-label="Breaches" className="flex flex-col divide-y divide-ash/60">
          {location.breaches.map((b) => (
            <Breach key={b.id} location={location} breach={b} />
          ))}
        </ul>
      ) : (
        !recording && <p className="text-sm text-mist">None. A breach ends its Elysium for good, and its violator holds Disgraced for a year and a day (MET: VTM p. 386).</p>
      )}
    </Card>
  );
}

function RecordBreach({ location, catalogue, onDone }: { location: LocationDetailOut; catalogue: LocationCatalogueOut; onDone: (warnings: string[]) => void }) {
  const characters = catalogue.characters.map((c) => ({ id: c.id, name: c.name, kind: c.kind, in_troupe: true }));
  const [who, setWho] = useState("");
  const [name, setName] = useState("");
  const [on, setOn] = useState(today);
  const [isPublic, setPublic] = useState(false);
  const [story, setStory] = useState("");
  const [confirmed, confirming] = useConfirm();
  const record = useAction(async () => {
    const saved = await unwrap(
      api.POST("/api/locations/{location_id}/breaches", {
        params: { path: { location_id: location.id } },
        body: { violator_id: who.startsWith("c:") ? who.slice(2) : null, violator_name: who === "name" ? name : "", happened_on: on, public: isPublic, story },
      }),
    );
    onDone(saved.warnings);
  });
  return (
    <form
      aria-label="Record a breach"
      className="mb-3 flex flex-col gap-3 rounded-md border border-ash p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const ask = {
          title: `Record a breach of ${location.name}?`,
          body: "It is never an Elysium again, and loses its Elysium qualities. A character who breached it gains Disgraced for a year and a day.",
          action: "Record the breach",
        };
        if (await confirmed(ask)) record.mutate(undefined);
      }}
    >
      <Field label="Who breached it">
        <WhoPicker
          characters={characters}
          who={who}
          name={name}
          onChange={(w, n) => {
            setWho(w);
            setName(n);
          }}
        />
      </Field>
      <Field label="When">
        <DateInput value={on} onChange={(e) => setOn(e.target.value)} />
      </Field>
      <Checkbox label="The Kindred public knows of it" hint="The domain has 30 days to punish it, or every resident gains Disgraced." checked={isPublic} onChange={setPublic} />
      <Field label="What happened (optional)">
        <Textarea rows={2} value={story} onChange={(e) => setStory(e.target.value)} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" variant="danger" disabled={!who || !on || record.isPending}>
          Record the breach
        </Button>
        <Button type="button" variant="ghost" onClick={() => onDone([])}>
          Cancel
        </Button>
      </div>
      {confirming}
      <ErrorText error={record.error} />
    </form>
  );
}

function Breach({ location, breach: b }: { location: LocationDetailOut; breach: BreachOut }) {
  const dates = useDates();
  const [confirmed, confirming] = useConfirm();
  const path = { params: { path: { location_id: location.id, breach_id: b.id } } };
  const punished = useAction(() => unwrap(api.POST("/api/locations/{location_id}/breaches/{breach_id}/punished", path)));
  const unpunished = useAction((months: 3 | 6 | null) => unwrap(api.POST("/api/locations/{location_id}/breaches/{breach_id}/unpunished", { ...path, body: { months } })));
  const pending = punished.isPending || unpunished.isPending;
  const disgrace = async (months: 3 | 6) => {
    const ask = {
      title: `Disgrace the domain's residents for ${months} months?`,
      body: "Every character of the troupe in play gains Disgraced, but the violator, for the breach going unpunished. Each holder's log says why.",
      action: `Disgrace them for ${months} months`,
    };
    if (await confirmed(ask)) unpunished.mutate(months);
  };
  return (
    <li aria-label={`Breach on ${dates.day(b.happened_on)}`} className="flex flex-col gap-1 py-2 text-sm">
      <span className="text-parchment">{breachText(b, dates.day)}</span>
      {b.story && <span className="text-xs text-mist">{b.story}</span>}
      {b.outcome && <span className="text-xs text-gold">{outcomeText(b, dates.day)}</span>}
      {b.deadline && !b.run_out && (
        <>
          <span className="text-xs text-gold">The domain has until {dates.day(b.deadline)} to punish it, or every resident gains Disgraced.</span>
          <Button variant="ghost" className="min-h-8 self-start px-2 text-xs" disabled={pending} onClick={() => punished.mutate(undefined)}>
            It was punished
          </Button>
        </>
      )}
      {b.run_out && (
        <>
          <span className="text-xs text-blood-bright">
            30 days have passed with no punishment. Every resident of the domain gains Disgraced for three months, or six if the domain built a new Elysium or gathered at
            other Elysiums meanwhile (MET: VTM p. 386).
          </span>
          <span className="flex flex-wrap gap-1">
            <Button variant="danger" className="min-h-8 px-2 text-xs" disabled={pending} onClick={() => disgrace(3)}>
              Disgrace the residents: 3 months
            </Button>
            <Button variant="danger" className="min-h-8 px-2 text-xs" disabled={pending} onClick={() => disgrace(6)}>
              6 months
            </Button>
            <Button variant="ghost" className="min-h-8 px-2 text-xs" disabled={pending} onClick={() => punished.mutate(undefined)}>
              It was punished
            </Button>
            <Button variant="ghost" className="min-h-8 px-2 text-xs" disabled={pending} onClick={() => unpunished.mutate(null)}>
              Spare them
            </Button>
          </span>
        </>
      )}
      {confirming}
      <ErrorText error={punished.error ?? unpunished.error} />
    </li>
  );
}
