import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { TroupeOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { Dialog } from "../../components/Dialog";
import { SettingCard } from "../../components/SettingCard";
import { useToast } from "../../components/Toast";
import { Button, ErrorText, Field, Input, Notice } from "../../components/ui";
import { useCustodianOn } from "../../custodianAccess";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { abilities } from "./roles";
import { SETTINGS } from "./setupRegistry";

/** The longest name a troupe may have, as the server has it (api/troupes.py). */
const LONGEST_NAME = 200;

/** Whether the troupe goes by an abbreviation made from its name, which a new name changes. */
export function abbreviationFromName(troupe: Pick<TroupeOut, "name" | "abbreviation_set" | "abbreviation_default">): boolean {
  return !troupe.abbreviation_set && troupe.abbreviation_default !== troupe.name;
}

/** Another troupe already called `name`, in any case, if any: two may share one, so it is only a warning. */
export function sameName(name: string, troupe: Pick<TroupeOut, "id">, others: Pick<TroupeOut, "id" | "name">[]): string | null {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return null;
  return others.find((t) => t.id !== troupe.id && t.name.trim().toLowerCase() === wanted)?.name ?? null;
}

/**
 * The troupe's name (#1405), first of Setup › Troupe: Rename… for its lead storyteller and
 * the custodian with custodian access on; read-only for its other running staff. The
 * profile's Name and description on the Overview renames it too.
 */
export function NameSetting({ troupe }: { troupe: TroupeOut }) {
  const custodianOn = useCustodianOn();
  // Only the custodian changes an archived troupe.
  const canRename = abilities(troupe.my_role, custodianOn).lead && (!troupe.archived || custodianOn);
  const [open, setOpen] = useState(false);
  return (
    <SettingCard
      setting={SETTINGS.name}
      readOnly={canRename ? undefined : "The troupe's lead storyteller renames it."}
      actions={
        canRename && (
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Rename…
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-1 text-sm">
        <p>{troupe.name}</p>
        {(troupe.former_names ?? []).length > 0 && <p className="text-mist">Formerly {troupe.former_names.join(", ")}.</p>}
      </div>
      {/* Only while open, as a closed dialog's title still labels it. */}
      {open && (
        <Dialog title={`Rename ${troupe.name}`} open onClose={() => setOpen(false)}>
          <RenameTroupe troupe={troupe} onDone={() => setOpen(false)} />
        </Dialog>
      )}
    </SettingCard>
  );
}

/** As `RenameTroupe`, asking for the troupe first: for an archived troupe's card under Custodian › Troupes. */
export function RenameTroupeById({ troupeId, onDone }: { troupeId: string; onDone: () => void }) {
  const troupe = useQuery({
    queryKey: ["troupe", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupeId } } })),
  });
  const loaded = useLoaded(troupe);
  if (loaded.instead) return loaded.instead;
  return <RenameTroupe troupe={loaded.data} onDone={onDone} />;
}

/**
 * Renaming a troupe, in a dialog (#1405): the new name, and what follows it. An abbreviation
 * made from the old name changes with it, unless kept, which sets it. Another troupe with
 * the same name is a warning, never a refusal: two cities may each run a "Court of Ashes".
 */
export function RenameTroupe({ troupe, onDone }: { troupe: TroupeOut; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(troupe.name);
  const [keep, setKeep] = useState(false);
  const others = useQuery({ queryKey: ["troupes", "names"], queryFn: () => unwrap(api.GET("/api/troupes")) });
  const made = abbreviationFromName(troupe);
  const rename = useAction(async () => {
    const body = { name: name.trim(), ...(made && keep ? { abbreviation: troupe.abbreviation } : {}) };
    await unwrap(api.PATCH("/api/troupes/{troupe_id}", { params: { path: { troupe_id: troupe.id } }, body }));
    toast({ message: `Renamed ${troupe.name} to ${name.trim()}.` });
  }, [["troupe", troupe.id], ["troupes", "management"]], { done: onDone });
  const changed = !!name.trim() && name.trim() !== troupe.name;
  const taken = changed ? sameName(name, troupe, others.data ?? []) : null;
  return (
    <form
      className="flex flex-col gap-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) rename.mutate(undefined);
      }}
    >
      <Field label="New name">
        <Input required autoFocus maxLength={LONGEST_NAME} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {taken && (
        <Notice>
          Another troupe is called {taken} already. Two troupes may share a name, as two cities may each run one, but players may mix them up.
        </Notice>
      )}
      {made ? (
        <Checkbox
          label={`Keep “${troupe.abbreviation}” as its abbreviation`}
          hint={`It goes by ${troupe.abbreviation}, made from the initials of its name. Left unticked, it goes by the initials of the new name.`}
          checked={keep}
          onChange={setKeep}
        />
      ) : (
        <p>
          {troupe.abbreviation_set
            ? `Its abbreviation, ${troupe.abbreviation_set}, stays as it is.`
            : "Where its abbreviation would show, it goes by its full name, as another troupe goes by its initials: the new name shows there."}
        </p>
      )}
      <div>
        <p>With the new name:</p>
        <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
          <li>the troupe list, its pages, its calendar feed's events, emails and its Discord invites say it at once;</li>
          <li>settings files exported from it already keep the old name in their text;</li>
          <li>the old name is kept, so a search for it still finds the troupe, and its Overview says “Formerly {troupe.name}” for 90 days;</li>
          <li>its staff and the custodian are told in the bell. Its players aren't.</li>
        </ul>
      </div>
      <ErrorText error={rename.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={rename.isPending || !changed}>
          Rename
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
