import { useEffect, useRef, useState } from "react";
import { api, sentFor, unwrap } from "../../api/client";
import type { StatBlockSourceOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { RadioList } from "../../components/RadioList";
import { Badge, Button, ErrorText, Field, Input, Textarea } from "../../components/ui";
import { useAction, useLeaveWarning, useOpener } from "../../hooks";
import { useSaves } from "../../savesItself";
import { isBlank, isMember, said, type Block, type BlockPower, type Line } from "./blocks";
import { LineWords } from "./Words";

/** Beside each line, so small enough to sit on it. */
const SMALL = "min-h-6! px-1.5! text-xs! font-normal! underline";

/** Whose block it is, and the scene whose sheet it is on, if any. */
export type Place = { troupeId: string; characterId: string; sceneId?: string; onSaved: (source: StatBlockSourceOut) => void };

type Change = { line: string; label?: string; text: string; explained?: boolean; replaced: string; forGood: boolean };

function useLineChanges({ troupeId, characterId, sceneId, onSaved }: Place, done?: () => void) {
  const path = { troupe_id: troupeId, character_id: characterId };
  const who = useOpener();
  const put = ({ forGood, label = "", explained = false, ...rest }: Change) =>
    unwrap(
      api.PUT("/api/troupes/{troupe_id}/stat-blocks/{character_id}/lines", {
        params: { path },
        body: { ...rest, label, explained, scene_id: sceneId ?? null, for_good: forGood },
        ...sentFor(who),
      }),
    );
  const save = useAction(async (change: Change | Promise<StatBlockSourceOut>) => onSaved(await (change instanceof Promise ? change : put(change))), [], { done });
  const putBack = useAction(async (line: string) =>
    onSaved(await unwrap(api.DELETE("/api/troupes/{troupe_id}/stat-blocks/{character_id}/lines", { params: { path, query: { line, scene_id: sceneId } } }))),
  );
  return { put, save, putBack };
}

/** Whether a change is for good or this scene, asked only where there is a scene. */
function KeptFor({ forGood, onChange }: { forGood: boolean; onChange: (forGood: boolean) => void }) {
  return (
    <RadioList
      label="Keep it"
      value={forGood ? "good" : "scene"}
      options={[
        { value: "scene", label: "For this scene only" },
        { value: "good", label: "For good, with the NPC" },
      ]}
      onChange={(v) => onChange(v === "good")}
    />
  );
}

/**
 * A line of an NPC's stat block, with staff's own words for it to write (#1692), for
 * good or for this scene. A changed one says so, can be put back, and says when
 * Horatio's own line has changed since.
 */
export function EditableLine({ line, place, who }: { line: Line; place: Place; who: string }) {
  const [editing, setEditing] = useState(false);
  const { putBack } = useLineChanges(place);
  if (editing) return <LineForm line={line} place={place} who={who} onDone={() => setEditing(false)} />;
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 break-words">
          {isBlank(line) ? <span className="text-mist">{line.about}: left out</span> : <LineWords line={line} />}
          {line.changed && (
            <Badge tone="gold" className="ml-2">
              {line.changed.forGood ? "Changed for good" : "Changed for this scene"}
            </Badge>
          )}
        </div>
        <span className="flex shrink-0">
          <Button type="button" variant="ghost" className={SMALL} aria-label={`Change ${line.about} for ${who}`} onClick={() => setEditing(true)}>
            Change
          </Button>
          {line.changed && (
            <Button type="button" variant="ghost" className={SMALL} aria-label={`Put back ${line.about} for ${who}`} disabled={putBack.isPending} onClick={() => putBack.mutate(line.key)}>
              Put back
            </Button>
          )}
        </span>
      </div>
      {line.changed?.since && (
        <p className="text-xs text-gold">
          Horatio's own line has changed since: {said(line.own) || "it has none now"}
        </p>
      )}
      <ErrorText error={putBack.error} />
    </div>
  );
}

function LineForm({ line, place, who, onDone }: { line: Line; place: Place; who: string; onDone: () => void }) {
  const [label, setLabel] = useState(line.label);
  const [text, setText] = useState(line.text);
  const [forGood, setForGood] = useState(place.sceneId ? !!line.changed?.forGood : true);
  const { save } = useLineChanges(place, onDone);
  // A name beside the boxes, or a heading; the kind after its name has neither. A member's name is one of its own numbers.
  const headed = line.key !== "kind" && line.key !== "turn" && !isMember(line.key);
  return (
    <form
      aria-label={`${line.about} for ${who}`}
      className="flex flex-col gap-2 rounded-md border border-ash p-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ line: line.key, label, text, replaced: said(line.own), forGood });
      }}
    >
      {headed && (
        <Field label="Heading">
          <Input value={label} maxLength={200} onChange={(e) => setLabel(e.target.value)} />
        </Field>
      )}
      <Field label={line.own.tracks.length ? "Words after the boxes" : "Words"} hint={line.own.tracks.length ? isMember(line.key) ? "Its name and boxes are set under Its own numbers, on the NPC's page." : "The boxes are set under Its own numbers, on the NPC's page." : "Leave it blank to leave the line out."}>
        <Textarea rows={2} value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} />
      </Field>
      {said(line.own) && line.changed && <p className="text-xs text-mist">Horatio's own: {said(line.own)}</p>}
      {place.sceneId && <KeptFor forGood={forGood} onChange={setForGood} />}
      <ErrorText error={save.error} />
      <div className="flex gap-2">
        <Button type="submit" variant="secondary" disabled={save.isPending}>
          Save
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function PowerRow({ power, place, forGood }: { power: BlockPower; place: Place; forGood: boolean }) {
  const { put, save } = useLineChanges(place);
  const [note, setNote] = useState(power.note);
  const changed = (change: { explained?: boolean; text?: string }) => ({ line: power.key, text: power.note, explained: power.explained, replaced: power.summary, forGood, ...change });
  const unsaved = note.trim() !== power.note;
  const saves = useSaves<string>();
  // Kept as the box is left, and as the page is, with the cursor still in it (#1748).
  const keepNote = () => {
    if (!unsaved || saves.onItsWay(note)) return;
    const answer = put(changed({ text: note }));
    saves.sending(note, answer);
    save.mutate(answer);
  };
  const latest = useRef({ note, unsaved, keepNote });
  useEffect(() => {
    latest.current = { note, unsaved, keepNote };
  });
  useLeaveWarning(unsaved, { inApp: true, saved: () => saves.toLeave(() => (latest.current.unsaved ? latest.current.note : null), () => latest.current.keepNote()) });
  return (
    <li className="flex flex-col gap-1">
      <Checkbox label={power.name} hint={power.summary} checked={power.explained} disabled={save.isPending} onChange={(explained) => save.mutate(changed({ explained }))} />
      {power.since && <p className="text-xs text-gold">Horatio's summary has changed since you ticked it.</p>}
      <Input
        aria-label={`Your note on ${power.name}`}
        placeholder="Your note"
        className="ml-8 w-auto text-sm"
        maxLength={2000}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onBlur={keepNote}
      />
      <ErrorText error={save.error} />
    </li>
  );
}

function Powers({ powers, place }: { powers: BlockPower[]; place: Place }) {
  const [forGood, setForGood] = useState(!place.sceneId);
  return (
    <details className="rounded-md border border-ash p-2">
      <summary className="cursor-pointer text-mist">Explain or note its powers ({powers.length})</summary>
      <div className="mt-2 flex flex-col gap-2">
        <p className="text-xs text-mist">Ticked, a power's summary goes on the stat block with its page. A note goes on whether it's ticked or not.</p>
        {place.sceneId && <KeptFor forGood={forGood} onChange={setForGood} />}
        <ul className="flex flex-col gap-2">
          {powers.map((p) => (
            <PowerRow key={p.key} power={p} place={place} forGood={forGood} />
          ))}
        </ul>
      </div>
    </details>
  );
}

/** An NPC's stat block to look over and change before it is copied or printed. */
export function BlockCard({ block, place, notes }: { block: Block; place: Place; notes: boolean }) {
  const [adding, setAdding] = useState<string | null>(null);
  const lines = block.lines.filter((l) => notes || !l.staffOnly);
  // One nobody has written is offered below, not listed.
  const empty = lines.filter((l) => isBlank(l) && !l.changed);
  const listed = lines.filter((l) => !empty.includes(l) && l.key !== "kind");
  const kind = lines.find((l) => l.key === "kind")!;
  const writing = empty.find((l) => l.key === adding);
  return (
    <article aria-label={block.name} className="flex flex-col gap-2 rounded-lg border border-ash bg-dusk p-3 text-sm">
      <h3 className="font-display text-lg text-gold">{block.name}</h3>
      <EditableLine line={kind} place={place} who={block.name} />
      <ul className="flex flex-col gap-1.5" aria-label={`${block.name}'s stat block`}>
        {listed.map((l) => (
          <li key={l.key}>
            <EditableLine line={l} place={place} who={block.name} />
          </li>
        ))}
      </ul>
      {writing ? (
        <LineForm key={writing.key} line={writing} place={place} who={block.name} onDone={() => setAdding(null)} />
      ) : (
        empty.length > 0 && (
          <p className="flex flex-wrap items-center text-xs text-mist">
            Add:
            {empty.map((l) => (
              <Button key={l.key} type="button" variant="ghost" className={SMALL} onClick={() => setAdding(l.key)}>
                {l.about}
              </Button>
            ))}
          </p>
        )
      )}
      {block.powers.length > 0 && <Powers powers={block.powers} place={place} />}
    </article>
  );
}
