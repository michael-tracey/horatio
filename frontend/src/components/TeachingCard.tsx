import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../api/client";
import type { TeachingChoicesOut, TeachingLentOut } from "../api/types";
import { useAction } from "../hooks";
import { useLoaded } from "../loaded";
import { Dialog } from "./Dialog";
import { Button, Card, ErrorText, Field, Input, Select } from "./ui";

/** How much is still out: "3 Willpower out", "1 of 3 Willpower still out". */
export function outText(t: Pick<TeachingLentOut, "out" | "spent">): string {
  return t.out === t.spent ? `${t.out} Willpower out` : `${t.out} of ${t.spent} Willpower still out`;
}

/**
 * The Willpower the character has out for teaching (horatio.teaching; MET: VtM core p. 112),
 * on its sheet: how much, for what, and when the next is back. Running staff of its own
 * troupe record teaching done another way, and end one early. Shown to anyone else only
 * while some is out.
 */
export function TeachingCard({ characterId, name }: { characterId: string; name: string }) {
  const found = useQuery({
    queryKey: ["teaching", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/teaching", { params: { path: { character_id: characterId } } })),
    retry: false,
  });
  const [adding, setAdding] = useState(false);
  const data = found.data;
  if (!data || (!data.can_manage && data.out.length === 0)) return null;
  return (
    <Card
      dense
      title="Teaching"
      actions={
        data.can_manage && (
          <Button variant="ghost" onClick={() => setAdding(true)}>
            Record teaching
          </Button>
        )
      }
    >
      <section aria-label={`Willpower ${name} has out for teaching`} className="flex flex-col gap-2 text-sm">
        {data.out.length === 0 && <p className="text-mist">{name} has no Willpower out for teaching.</p>}
        <ul className="flex flex-col gap-2">
          {data.out.map((t) => (
            <TeachingRow key={t.id} characterId={characterId} teaching={t} canEnd={data.can_manage} />
          ))}
        </ul>
      </section>
      <Dialog title={`Teaching by ${name}`} open={adding} onClose={() => setAdding(false)}>
        <TeachingLoader characterId={characterId} name={name} onDone={() => setAdding(false)} />
      </Dialog>
    </Card>
  );
}

function TeachingRow({ characterId, teaching: t, canEnd }: { characterId: string; teaching: TeachingLentOut; canEnd: boolean }) {
  const [ending, setEnding] = useState(false);
  const end = useAction(() =>
    unwrap(api.POST("/api/characters/{character_id}/teaching/{teaching_id}/end", { params: { path: { character_id: characterId, teaching_id: t.id } } })),
  );
  return (
    <li className="flex flex-col gap-0.5 border-b border-ash/60 pb-2 last:border-0 last:pb-0">
      <span className="text-gold">{outText(t)}</span>
      <span className="wrap-anywhere">For teaching {t.what}.</span>
      <span className="text-mist first-letter:uppercase">{t.back}.</span>
      {canEnd &&
        (ending ? (
          <span className="flex flex-wrap items-center gap-2">
            <span>Give the {t.out} Willpower back now?</span>
            <Button variant="secondary" className="min-h-8 px-2" disabled={end.isPending} onClick={() => end.mutate(undefined)}>
              Give it back
            </Button>
            <Button variant="ghost" className="min-h-8 px-2" onClick={() => setEnding(false)}>
              Leave it out
            </Button>
          </span>
        ) : (
          <Button variant="ghost" className="min-h-8 self-start px-0" aria-label={`End early: ${t.what}`} onClick={() => setEnding(true)}>
            End early
          </Button>
        ))}
      <ErrorText error={end.error} />
    </li>
  );
}

const SOMEONE_ELSE = "other";

function TeachingLoader({ characterId, name, onDone }: { characterId: string; name: string; onDone: () => void }) {
  const choices = useQuery({
    queryKey: ["teaching", characterId, "choices"],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/teaching/choices", { params: { path: { character_id: characterId } } })),
  });
  const loaded = useLoaded(choices);
  if (loaded.instead) return loaded.instead;
  if (loaded.data.traits.length === 0) return <p className="text-sm text-mist">{name} holds no discipline to teach.</p>;
  return <TeachingForm characterId={characterId} choices={loaded.data} onDone={onDone} />;
}

function TeachingForm({ characterId, choices: { traits, students }, onDone }: { characterId: string; choices: TeachingChoicesOut; onDone: () => void }) {
  const [taught, setTaught] = useState("");
  const [rating, setRating] = useState(1);
  const [student, setStudent] = useState("");
  const [other, setOther] = useState("");
  const [willpower, setWillpower] = useState(1);
  const trait = taught ? traits[Number(taught)] : undefined;
  const save = useAction(async () => {
    if (!trait) return;
    await unwrap(
      api.POST("/api/characters/{character_id}/teaching", {
        params: { path: { character_id: characterId } },
        body: {
          category: trait.category,
          name: trait.name,
          detail: trait.detail,
          rating,
          willpower,
          student_id: student === SOMEONE_ELSE ? null : student,
          student_name: student === SOMEONE_ELSE ? other.trim() : "",
        },
      }),
    );
  }, [["teaching", characterId]], { done: onDone });
  const ready = !!trait && (student === SOMEONE_ELSE ? !!other.trim() : !!student);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate(undefined);
      }}
    >
      <p className="text-sm text-mist">For teaching done another way, such as at a game. The Willpower is spent now. The student&apos;s sheet does not change.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="What was taught">
          <Select
            value={taught}
            onChange={(e) => {
              setTaught(e.target.value);
              setRating(1);
            }}
          >
            <option value="">Choose…</option>
            {traits.map((t, i) => (
              <option key={`${t.category}/${t.name}/${t.detail}`} value={i}>
                {t.detail ? `${t.name}: ${t.detail}` : t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Up to">
          <Select value={rating} onChange={(e) => setRating(Number(e.target.value))}>
            {Array.from({ length: trait?.rating ?? 1 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Taught to">
          <Select value={student} onChange={(e) => setStudent(e.target.value)}>
            <option value="">Choose…</option>
            {students.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.kind === "npc" ? " (NPC)" : ""}
              </option>
            ))}
            <option value={SOMEONE_ELSE}>Someone else: name them</option>
          </Select>
        </Field>
        {student === SOMEONE_ELSE && (
          <Field label="Their name">
            <Input value={other} maxLength={200} onChange={(e) => setOther(e.target.value)} />
          </Field>
        )}
        <Field label="Willpower spent" hint="1 for each power taught.">
          <Select value={willpower} onChange={(e) => setWillpower(Number(e.target.value))}>
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <ErrorText error={save.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!ready || save.isPending}>
          Record it
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
