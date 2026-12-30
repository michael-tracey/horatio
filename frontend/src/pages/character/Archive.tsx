import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api, unwrap } from "../../api/client";
import type { CharacterOut, DeletionLinkOut, DeletionPreviewOut } from "../../api/types";
import { Button, Card, ErrorText } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { npcsLink } from "../troupe/roster";

/**
 * Archiving an NPC (#1457): its troupe's running staff put one away, outside the story, and
 * bring it back at any time. It is left out of the troupe's lists, search and pickers;
 * nothing in play changes. Deleting one, for good, is for the lead and storytellers: its
 * dialog first says what deleting does to everything linked to it, and offers Archive
 * instead.
 */

const path = (character: CharacterOut) => ({ params: { path: { character_id: character.id } } });

function useArchive(character: CharacterOut, done: () => void) {
  return useAction(() => unwrap(api.POST("/api/characters/{character_id}/archive", path(character))), [["character", character.id]], { done });
}

/** What archiving does, in a line, for the dialogs that offer it. */
export function archiveLine(name: string): string {
  return `Archiving puts ${name} out of the troupe's lists, search and pickers. Nothing in play changes, and you can unarchive it at any time.`;
}

/** Archive…, from the NPC's ⋯: what it does, and the button. */
export function ArchiveNpc({ character, onDone }: { character: CharacterOut; onDone: () => void }) {
  const archive = useArchive(character, onDone);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{archiveLine(character.name)}</p>
      <ErrorText error={archive.error} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button disabled={archive.isPending} onClick={() => archive.mutate(undefined)}>
          Archive {character.name}
        </Button>
      </div>
    </div>
  );
}

/** On an archived NPC's page: who archived it and when, and Unarchive for its running staff. */
export function ArchivedCard({ character, canUnarchive }: { character: CharacterOut; canUnarchive: boolean }) {
  const dates = useDates();
  const unarchive = useAction(() => unwrap(api.POST("/api/characters/{character_id}/unarchive", path(character))));
  const when = character.archived_at ? dates.date(character.archived_at) : "";
  return (
    <Card dense className="mb-4" title="Archived">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p>
          {character.archived_by ? `${character.archived_by} archived ${character.name} on ${when}.` : `${character.name} was archived on ${when}.`}{" "}
          <span className="text-mist">It is left out of the troupe's lists, search and pickers. Nothing in play changes.</span>
        </p>
        {canUnarchive && (
          <Button variant="secondary" disabled={unarchive.isPending} onClick={() => unarchive.mutate(undefined)}>
            Unarchive
          </Button>
        )}
      </div>
      <ErrorText error={unarchive.error} />
    </Card>
  );
}

/** The groups of the delete dialog, in order, as the API's outcomes. */
export const OUTCOME_HEADINGS: Record<DeletionLinkOut["outcome"], string> = {
  removed: "Removed with it",
  kept: "Kept, with its name",
  unlinked: "Kept, without its name",
  ended: "Ended, and they're told",
};
const OUTCOMES = Object.keys(OUTCOME_HEADINGS) as DeletionLinkOut["outcome"][];

/** One link, as the dialog lists it: "Boons it owes (2): Agnes, Bram". */
export function linkLine(link: DeletionLinkOut): string {
  const label = link.label.charAt(0).toUpperCase() + link.label.slice(1);
  if (!link.names.length) return `${label} (${link.count})`;
  const more = link.count > link.names.length && link.names.length >= 3 ? ", …" : "";
  return `${label} (${link.count}): ${link.names.join(", ")}${more}`;
}

/**
 * What deleting the NPC does, by group (empty groups left out), then Archive instead (the
 * default), Delete ‹name› for good and Cancel. Those who may only archive it (its assistant
 * storytellers) see Archive alone, with who can delete it.
 */
export function DeletionChoices({
  name,
  preview,
  pending,
  error,
  onArchive,
  onDelete,
  onCancel,
}: {
  name: string;
  preview: DeletionPreviewOut;
  pending: boolean;
  error: unknown;
  onArchive: () => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  const groups = OUTCOMES.map((outcome) => ({ outcome, links: preview.links.filter((l) => l.outcome === outcome) })).filter((g) => g.links.length > 0);
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>{preview.can_delete ? `Deleting ${name} can't be undone. This is what it does to everything linked to it:` : `Deleting ${name} would do this to everything linked to it:`}</p>
      {groups.map((g) => (
        <section key={g.outcome} aria-label={OUTCOME_HEADINGS[g.outcome]}>
          <h3 className="font-medium text-parchment">{OUTCOME_HEADINGS[g.outcome]}</h3>
          <ul className="mt-1 list-disc pl-5 text-mist">
            {g.links.map((link) => (
              <li key={link.label}>{linkLine(link)}</li>
            ))}
          </ul>
        </section>
      ))}
      {preview.can_archive && <p className="text-mist">{archiveLine(name)}</p>}
      {!preview.can_delete && <p>Only the troupe's lead storyteller and storytellers can delete an NPC.</p>}
      <ErrorText error={error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        {preview.can_delete && (
          <Button variant="danger" disabled={pending} onClick={onDelete}>
            Delete {name} for good
          </Button>
        )}
        {preview.can_archive && (
          // The default: undone at any time, where deleting isn't.
          <Button autoFocus disabled={pending} onClick={onArchive}>
            Archive instead
          </Button>
        )}
      </div>
    </div>
  );
}

/** Delete…, for an NPC: the preview, then archive or delete. */
export function DeleteNpc({ character, onCancel }: { character: CharacterOut; onCancel: () => void }) {
  const navigate = useNavigate();
  const preview = useQuery({
    queryKey: ["deletion-preview", character.id],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/deletion/preview", path(character))),
  });
  const archive = useArchive(character, onCancel);
  const remove = useAction(async () => {
    await unwrap(api.DELETE("/api/characters/{character_id}", path(character)));
    navigate(character.owner_troupe_id ? npcsLink(character.owner_troupe_id) : "/characters");
  });
  const loaded = useLoaded(preview);
  if (loaded.instead) return loaded.instead;
  return (
    <DeletionChoices
      name={character.name}
      preview={loaded.data}
      pending={archive.isPending || remove.isPending}
      error={archive.error ?? remove.error}
      onArchive={() => archive.mutate(undefined)}
      onDelete={() => remove.mutate(undefined)}
      onCancel={onCancel}
    />
  );
}
