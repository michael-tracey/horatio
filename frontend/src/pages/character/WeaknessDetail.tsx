import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { CharacterOut, SheetOut, WeaknessDetailOut } from "../../api/types";
import { useClanName } from "../../components/ClanNames";
import { Button, Card, ErrorText, Field, Input } from "../../components/ui";
import { useAction } from "../../hooks";
import { editsForPlayer } from "./sheetAccess";

/** What the player names with the clan for its weakness and can name now: their clan's own, not the book's (the Vizier's). */
export function toName(sheet: Pick<SheetOut, "weakness_details">): WeaknessDetailOut | undefined {
  return sheet.weakness_details?.find((d) => d.open && !d.asked.fixed);
}

/** "Derangement (Malkavian weakness, p. 57)". */
function heading(detail: WeaknessDetailOut, named: (s: string) => string): string {
  return `${detail.asked.label} (${named(detail.weakness)}${detail.page ? `, p. ${detail.page}` : ""})`;
}

/**
 * Naming what the clan's weakness asks for (#1218): the Malkavian's derangement, the
 * Ravnos's Compulsion, the Ventrue's prey. While the character is built it can change;
 * `once` says that, finished, it is named once and for good.
 */
export function WeaknessDetailField({ character, detail, once = false }: { character: CharacterOut; detail: WeaknessDetailOut; once?: boolean }) {
  const named = useClanName();
  const [words, setWords] = useState(detail.asked.answer);
  const [was, setWas] = useState(detail.asked.answer);
  if (detail.asked.answer !== was) {
    setWas(detail.asked.answer);
    setWords(detail.asked.answer);
  }
  const save = useAction(() =>
    unwrap(
      api.PUT("/api/characters/{character_id}/weakness-detail", {
        params: { path: { character_id: character.id } },
        body: { detail: words.trim() },
        // Kept going if the page is closed or left meanwhile, as the wizard's own saves are (#1701).
        keepalive: true,
      }),
    ),
  );
  const changed = !!words.trim() && words.trim() !== detail.asked.answer;
  return (
    <form
      className="flex flex-col gap-2 rounded-md border border-ash p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) save.mutate(undefined);
      }}
    >
      <Field
        label={`${editsForPlayer(character) ? `${character.name}'s` : "Your"} ${detail.asked.label.toLowerCase()}`}
        hint={`${named(detail.weakness)}${detail.page ? ` (p. ${detail.page})` : ""}: ${detail.asked.hint}${once ? " You name it once: it can't change after, and the change is logged." : ""}`}
      >
        <Input maxLength={200} value={words} onChange={(e) => setWords(e.target.value)} />
      </Field>
      <ErrorText error={save.error} />
      <div>
        <Button type="submit" variant="secondary" disabled={!changed || save.isPending}>
          {once ? "Name it" : `Save ${detail.asked.label.toLowerCase()}`}
        </Button>
      </div>
    </form>
  );
}

/**
 * The sheet's line for what the character named with the clan for its weakness, and
 * once creation is finished, the field to name it while it is empty: for a character
 * finished before it was asked (#1218). Nothing for a clan that asks for nothing.
 */
export function WeaknessDetailsCard({ character, sheet, mine }: { character: CharacterOut; sheet: SheetOut; mine: boolean }) {
  const named = useClanName();
  const details = sheet.weakness_details ?? [];
  if (!details.length) return null;
  const naming = mine && character.creation_complete ? toName(sheet) : undefined;
  return (
    <Card dense title="Clan weakness">
      <dl className="flex flex-col gap-1.5 text-sm">
        {details.map((d) => (
          <div key={d.weakness}>
            <dt className="text-mist">{heading(d, named)}</dt>
            <dd>{d.asked.answer || <span className="text-mist">Not named yet.</span>}</dd>
          </div>
        ))}
      </dl>
      {naming && (
        <div className="mt-3">
          <WeaknessDetailField character={character} detail={naming} once />
        </div>
      )}
    </Card>
  );
}
