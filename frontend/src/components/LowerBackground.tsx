import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../api/client";
import type { LowerIn } from "../api/types";
import { backgroundName } from "../backgroundChanges";
import { useLoaded } from "../loaded";
import { Checkbox } from "./Checkbox";
import { DateInput } from "./DateInput";
import { Button, ErrorText, Field, Input, Select } from "./ui";

type Recovery = LowerIn["recovery"];

/** How a lowered background's dots come back, as staff choose (backend: horatio.lowered_backgrounds). */
export const RECOVERIES: { value: Recovery; label: string }[] = [
  { value: "book", label: "A dot back every two games or a month, whichever is longer (p. 98)" },
  { value: "date", label: "All back on a date" },
  { value: "staff", label: "All back when staff give it back" },
];

/** The body a form's answers send, or null while something it needs is missing. */
export function loweringBody(answers: { picked: { trait: string; detail: string } | undefined; dots: number; recovery: Recovery; until: string; reason: string; shown: boolean }): LowerIn | null {
  const { picked, dots, recovery, until, reason, shown } = answers;
  if (!picked || !reason.trim() || (recovery === "date" && !until)) return null;
  return {
    trait: picked.trait,
    detail: picked.detail,
    dots,
    recovery,
    // The start of the day chosen, on the viewer's own clock.
    until: recovery === "date" ? new Date(`${until}T00:00`).toISOString() : null,
    reason: reason.trim(),
    reason_shown: shown,
  };
}

/**
 * Staff lower one of a character's backgrounds for a while (#1373): which, by how
 * many dots, how they come back, and why. Used on a downtime response's effects and
 * on the character's page.
 */
export function LowerBackgroundForm({
  characterId,
  characterName,
  pending,
  error,
  onLower,
}: {
  characterId: string;
  characterName: string;
  pending: boolean;
  error?: unknown;
  onLower: (body: LowerIn) => void;
}) {
  const choices = useQuery({
    queryKey: ["background-lowering", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/background-lowering", { params: { path: { character_id: characterId } } })),
  });
  const [key, setKey] = useState("");
  const [dots, setDots] = useState(1);
  const [recovery, setRecovery] = useState<Recovery>("book");
  const [until, setUntil] = useState("");
  const [reason, setReason] = useState("");
  const [shown, setShown] = useState(false);
  const list = choices.data ?? [];
  const picked = list.find((c) => `${c.trait}/${c.detail}` === key);
  const most = picked?.now ?? 1;
  const body = loweringBody({ picked, dots: Math.min(dots, most), recovery, until, reason, shown });

  const loaded = useLoaded(choices);
  // The form shows while its backgrounds load.
  if (loaded.instead && !choices.isPending) return loaded.instead;
  if (choices.data && !list.length) return <p className="text-sm text-mist">{characterName} has no backgrounds to lower.</p>;
  return (
    <form
      className="flex flex-col gap-2"
      aria-label={`Lower one of ${characterName}'s backgrounds`}
      onSubmit={(e) => {
        e.preventDefault();
        if (body) onLower(body);
      }}
    >
      <div className="grid gap-2 sm:grid-cols-[2fr_1fr]">
        <Field label="Background">
          <Select value={key} onChange={(e) => setKey(e.target.value)}>
            <option value="">Choose…</option>
            {list.map((c) => (
              <option key={`${c.trait}/${c.detail}`} value={`${c.trait}/${c.detail}`}>
                {backgroundName(c)} {c.now}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Dots lost">
          <Select value={String(Math.min(dots, most))} onChange={(e) => setDots(Number(e.target.value))}>
            {Array.from({ length: most }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="grid gap-2 sm:grid-cols-[2fr_1fr]">
        <Field label="How it comes back">
          <Select value={recovery} onChange={(e) => setRecovery(e.target.value as Recovery)}>
            {RECOVERIES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </Select>
        </Field>
        {recovery === "date" && (
          <Field label="Back on">
            <DateInput value={until} onChange={(e) => setUntil(e.target.value)} />
          </Field>
        )}
      </div>
      <Field label="Why">
        <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <Checkbox label={`Show ${characterName}'s player why`} hint="Otherwise only staff see it." checked={shown} onChange={setShown} />
      <Button type="submit" variant="secondary" className="self-start" disabled={!body || pending}>
        Lower
      </Button>
      <ErrorText error={error} />
    </form>
  );
}
