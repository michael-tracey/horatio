import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import { Button, Card, ErrorText, Field, Input } from "../../components/ui";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { bodyOf, bookHint, formOf, newTrack, takeIn, type NpcNumbers, type Source } from "./npcNumbers";

const BOXES_MAX = 100;
const TRACKS_MAX = 10;
const NAME_MAX = 40;
const NOTE_MAX = 200;

/**
 * An NPC's own health, Willpower, resource and extra tracks (#1691), in place of what
 * Horatio works out, for its troupe's staff: a boss with more than the book gives it, a
 * thug in armour. A box left empty is Horatio's number, which each says beneath it. For a
 * group of Stock NPCs (`members` of them) they are each member's, and each can have a name.
 */
export function NpcNumbersCard({ characterId, source, members = 1 }: { characterId: string; source: Source; members?: number }) {
  const numbers = useQuery({
    queryKey: ["npc-numbers", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/npc/numbers", { params: { path: { character_id: characterId } } })),
  });
  const loaded = useLoaded(numbers, { compact: true });
  return (
    <Card title="Its own numbers">
      <p className="mb-3 text-sm text-mist">
        Give it more or less than {source === "book" ? "the book" : "its sheet"} does. Leave a box empty for Horatio&apos;s number.
        {members > 1 && " Each member of the group has these."}
        {source === "sheet" && " They go if you give it to a player."}
      </p>
      {loaded.instead ? (
        loaded.instead
      ) : (
        <NumbersForm key={characterId} characterId={characterId} numbers={loaded.data} source={source} members={members} />
      )}
    </Card>
  );
}

function NumbersForm({ characterId, numbers, source, members }: { characterId: string; numbers: NpcNumbers; source: Source; members: number }) {
  const saved = formOf(numbers);
  const [form, setForm] = useState(saved);
  // Read again, after a save or behind it, the form takes in what the server has, but for what
  // was typed since: it is never made afresh, which lost that (#1704).
  const [was, setWas] = useState(saved);
  const [seen, setSeen] = useState(numbers);
  if (numbers !== seen) {
    setSeen(numbers);
    setWas(saved);
    setForm(takeIn(form, was, saved));
  }
  const change = (part: Partial<typeof form>) => setForm((now) => ({ ...now, ...part }));
  const save = useAction(async () => {
    const sent = form;
    await unwrap(api.PUT("/api/characters/{character_id}/npc/numbers", { params: { path: { character_id: characterId } }, body: bodyOf(sent) }));
    setWas(sent);
  });
  const box = (label: string, n: NpcNumbers["willpower"], value: string, set: (text: string) => void) => (
    <Field label={label} hint={bookHint(n, source)}>
      <Input type="number" inputMode="numeric" min={0} max={BOXES_MAX} placeholder={String(n.book)} value={value} onChange={(e) => set(e.target.value)} />
    </Field>
  );
  const track = (at: number, part: Partial<(typeof form.tracks)[number]>) => change({ tracks: form.tracks.map((t, i) => (i === at ? { ...t, ...part } : t)) });
  return (
    <form
      aria-label="Its own numbers"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {numbers.health.map((h) => (
          <div key={h.name}>{box(h.name, h, form.health[h.name] ?? "", (text) => change({ health: { ...form.health, [h.name]: text } }))}</div>
        ))}
        {box("Willpower", numbers.willpower, form.willpower, (willpower) => change({ willpower }))}
        {/* A drone has nothing to spend (Vol. 2 p. 324). */}
        {numbers.resource_name && box(numbers.resource_name, numbers.resource_size, form.size, (size) => change({ size }))}
        {numbers.resource_name && box(`${numbers.resource_name} a turn`, numbers.resource_per_turn, form.perTurn, (perTurn) => change({ perTurn }))}
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm text-gold">Extra tracks</legend>
        <p className="text-xs text-mist">Boxes of their own to tap in play: armour, a tough hide, an animal companion&apos;s health.</p>
        {form.tracks.map((t, i) => (
          <div key={i} className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Field label="Track">
                <Input required maxLength={NAME_MAX} placeholder="Armour" value={t.name} onChange={(e) => track(i, { name: e.target.value })} />
              </Field>
            </div>
            <Field label="Boxes">
              <Input type="number" inputMode="numeric" required min={1} max={BOXES_MAX} className="w-20" value={t.boxes} onChange={(e) => track(i, { boxes: e.target.value })} />
            </Field>
            <Button type="button" variant="ghost" aria-label={`Remove ${t.name || "the track"}`} onClick={() => change({ tracks: form.tracks.filter((_, at) => at !== i) })}>
              Remove
            </Button>
          </div>
        ))}
        {form.tracks.length < TRACKS_MAX && (
          <Button type="button" variant="secondary" className="self-start" onClick={() => change({ tracks: [...form.tracks, { id: newTrack(), name: "", boxes: "3" }] })}>
            Add a track
          </Button>
        )}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Heals" hint="Shown beside its health.">
          <Input maxLength={NOTE_MAX} placeholder="1 normal a round" value={form.heals} onChange={(e) => change({ heals: e.target.value })} />
        </Field>
        <Field label="Resists" hint="Shown beside its health.">
          <Input maxLength={NOTE_MAX} placeholder="ignores 2 damage" value={form.resists} onChange={(e) => change({ resists: e.target.value })} />
        </Field>
      </div>
      {members > 1 && (
        <fieldset>
          <legend className="mb-1 text-sm text-gold">Members&apos; names</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {Array.from({ length: members }, (_, i) => i + 1).map((n) => (
              <Input
                key={n}
                aria-label={`Name of member ${n}`}
                maxLength={NAME_MAX}
                placeholder={`Member ${n}`}
                value={form.members[n] ?? ""}
                onChange={(e) => change({ members: { ...form.members, [n]: e.target.value } })}
              />
            ))}
          </div>
        </fieldset>
      )}
      <ErrorText error={save.error} />
      <Button type="submit" className="self-start" disabled={save.isPending || JSON.stringify(form) === JSON.stringify(saved)}>
        Save its numbers
      </Button>
    </form>
  );
}
