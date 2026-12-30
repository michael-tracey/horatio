import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { CharacterOut } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { SplitLink } from "../../components/SplitLink";
import { Button, Empty, ErrorText, Field, Textarea } from "../../components/ui";
import { useAction, usePreferences } from "../../hooks";

/**
 * [Print] [Badge], side by side at the top of a side panel: the Sheet tab's, and
 * an NPC's Build tab's. Without `badge`, Print fills the width.
 */
export function PrintAndBadge({ character, badge = true, to }: { character: CharacterOut; badge?: boolean; /** Where Print goes, if not the character's own print page. */ to?: string }) {
  return (
    <div className={badge ? "grid grid-cols-2 gap-2 [&>button]:w-full" : "grid"}>
      <PrintButton to={to ?? `/print/characters/${character.id}`} />
      {badge && <BadgeButton character={character} />}
    </div>
  );
}

/** Print, with ratings as the person's setting shows them; the chevron prints
 * once the other way. */
function PrintButton({ to }: { to: string }) {
  const { ratings } = usePreferences();
  return (
    <SplitLink
      to={to}
      label="Print"
      menuLabel="Print with numbers or pips"
      choices={[
        ratings === "pips"
          ? { to: `${to}?ratings=numbers`, label: "With numbers" }
          : { to: `${to}?ratings=pips`, label: "With pips" },
      ]}
    />
  );
}

/**
 * For staff: the character's game badge. What others can see or sense comes
 * from the sheet (the rules data says which traits show); staff add anything
 * else in a note, then print the badge.
 */
export function BadgeButton({ character }: { character: CharacterOut }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Badge
      </Button>
      <Dialog title={`${character.name}'s badge`} open={open} onClose={() => setOpen(false)}>
        <BadgeNote character={character} onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

/** What others see of the character, a note staff add to it, and printing the badge:
 * headed for `troupeId` when given, as from its troupe's Characters list. */
export function BadgeNote({ character, troupeId, onDone }: { character: Pick<CharacterOut, "id">; troupeId?: string; onDone: () => void }) {
  const path = { params: { path: { character_id: character.id } } };
  const note = useQuery({
    queryKey: ["visible-note", character.id],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/visible-note", path)),
  });
  const badge = useQuery({
    queryKey: ["badge", character.id, null],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/badge", path)),
  });
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? note.data?.note ?? "";
  const save = useAction(async () => {
    await unwrap(api.PUT("/api/characters/{character_id}/visible-note", { ...path, body: { note: text } }));
  }, [["visible-note", character.id], ["badge", character.id]], { done: onDone });
  const noted = new Set((note.data?.note ?? "").split("\n").filter(Boolean));
  const fromSheet = (badge.data?.badges[0]?.visible ?? []).filter((v) => !noted.has(v));

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <div className="text-sm">
        <p className="text-mist">From the sheet, shown in reversed text at the foot of the badge:</p>
        {fromSheet.length ? (
          <ul className="mt-1 rounded bg-blood px-3 py-1.5 text-parchment">
            {fromSheet.map((v) => (
              <li key={v}>{v}</li>
            ))}
          </ul>
        ) : (
          <Empty>Nothing others can see.</Empty>
        )}
      </div>
      <Field label="Also shown on the badge" hint="Anything else others can see or sense about the character, one per line.">
        <Textarea rows={3} maxLength={500} value={text} onChange={(e) => setTyped(e.target.value)} placeholder="Smells of grave dirt" />
      </Field>
      <ErrorText error={save.error ?? note.error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => window.open(`/print/characters/${character.id}/badge${troupeId ? `?troupe=${troupeId}` : ""}`, "_blank", "noopener")}>
          Print badge
        </Button>
        <Button type="submit" disabled={save.isPending || typed === null}>
          Save
        </Button>
      </div>
    </form>
  );
}
