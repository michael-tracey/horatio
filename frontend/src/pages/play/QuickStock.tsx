import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { QuickNpcIn } from "../../api/types";
import { Button, ErrorText, Field, Input, Select } from "../../components/ui";
import { groupedKinds } from "../troupe/npcKinds";
import { GROUP_MAX } from "../troupe/stockNpcs";

/**
 * The small form a scene's search opens for a name that matches no one (#1299): a Quick NPC's
 * kind, rating and how many, a mortal of rating 1 unless changed. Add makes it and pins
 * it in the scene in one go. Only the book's kinds: a custom kind is set up on the
 * troupe's NPCs.
 */
export function QuickStock({ name: typed, onAdd, onCancel }: { name: string; onAdd: (body: QuickNpcIn) => Promise<unknown>; onCancel: () => void }) {
  const kinds = useQuery({ queryKey: ["npc-kinds"], queryFn: () => unwrap(api.GET("/api/npc-kinds")), staleTime: Infinity });
  const [name, setName] = useState(typed);
  const [kindKey, setKindKey] = useState("mortal");
  const [rating, setRating] = useState(1);
  const [count, setCount] = useState(1);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const offered = (kinds.data ?? []).filter((k) => !k.custom);
  const chosen = offered.find((k) => k.key === kindKey);
  const most = chosen?.rating_max ?? 5;
  const least = chosen?.rating_min ?? 1;
  const add = async () => {
    setPending(true);
    setError(null);
    try {
      await onAdd({ name: name.trim(), npc_kind: kindKey, rating, count });
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
    }
  };
  return (
    <form
      aria-label="Make a Quick NPC"
      className="mt-2 flex flex-col gap-3 rounded-md border border-ash bg-dusk p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
      }}
    >
      <p className="text-sm text-gold">Make a Stock NPC for this scene</p>
      <Field label="Name">
        <Input required autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Kind">
          <Select
            value={kindKey}
            onChange={(e) => {
              setKindKey(e.target.value);
              // A rating outside the new kind's comes in to it: a drone is always 5.
              const next = offered.find((k) => k.key === e.target.value);
              if (next) setRating((r) => Math.max(next.rating_min ?? 1, Math.min(r, next.rating_max)));
            }}
          >
            {groupedKinds(offered).map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.kinds.map((k) => (
                  <option key={k.key} value={k.key}>
                    {k.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </Field>
        <Field label="Rating">
          <Select value={rating} onChange={(e) => setRating(Number(e.target.value))}>
            {upTo(most).filter((r) => r >= least).map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="How many">
          <Select value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {upTo(GROUP_MAX).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!name.trim() || pending}>
          Add to the scene
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <p className="text-xs text-mist">It stays out of the troupe's NPC lists, under Quick NPCs on the roster, and retires when this scene is removed unless you keep it.</p>
    </form>
  );
}

/** 1 to `last`, for a drop-down. */
function upTo(last: number): number[] {
  return Array.from({ length: last }, (_, i) => i + 1);
}
