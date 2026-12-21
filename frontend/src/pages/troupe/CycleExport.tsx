import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { CycleOut, DriveExportOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { LinkButton } from "../../components/LinkButton";
import { Button, Card, ErrorText } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { markdownHref, printPath } from "./cycleArchive";
import { useDrive } from "./GoogleDriveCard";

/**
 * The cycle's archive to keep (#1430): a Markdown file, its print view to print or
 * save as a PDF, or a Google Doc in the troupe's Drive folder, for the cycle's
 * storytellers and assistant storytellers. Unanswered actions are in it, marked
 * Waiting, unless they untick them; then the archive says how many it left out.
 */
export function ExportCard({ cycle }: { cycle: CycleOut }) {
  const [include, setInclude] = useState(true);
  return (
    <Card title="Export">
      <p className="text-sm text-mist">Every character's actions and the responses to them, to keep or to share with your staff.</p>
      <Checkbox
        className="mt-2"
        label="Include unanswered actions"
        hint={include ? "Each shows as Waiting." : "They're left out, and the export says how many."}
        checked={include}
        onChange={setInclude}
      />
      <div className="mt-3 flex flex-wrap gap-2">
        <LinkButton variant="secondary" href={markdownHref(cycle.id, include)} download>
          Download Markdown
        </LinkButton>
        <LinkButton variant="secondary" to={printPath(cycle.id, include)}>
          Print or save as PDF
        </LinkButton>
      </div>
      <DriveExport cycle={cycle} include={include} />
    </Card>
  );
}

/** What saving to Drive did, in words: a new doc or the same one rewritten, and why it's new. */
export function savedWords(done: Pick<DriveExportOut, "created" | "notes">): string {
  const said = done.created ? "Saved to Google Drive as a new doc." : "Saved to Google Drive: the same doc, updated. Drive keeps the old version in its history.";
  return [said, ...done.notes].join(" ");
}

/**
 * Saving the archive to the troupe's Google Drive (#1430): the cycle's one doc, made
 * the first time and rewritten after. Nothing shows on a server without Google Drive.
 */
function DriveExport({ cycle, include }: { cycle: CycleOut; include: boolean }) {
  const dates = useDates();
  const drive = useDrive(cycle.troupe_id);
  const path = { params: { path: { cycle_id: cycle.id } } };
  const last = useQuery({
    queryKey: ["google-doc", cycle.id],
    queryFn: () => unwrap(api.GET("/api/cycles/{cycle_id}/google-doc", path)),
    enabled: !!drive.data?.connected,
  });
  const [done, setDone] = useState<DriveExportOut | null>(null);
  const save = useAction(async () => setDone(await unwrap(api.POST("/api/cycles/{cycle_id}/google-doc", { ...path, body: { include_unanswered: include } }))), [["google-doc", cycle.id]]);
  if (!drive.data || (drive.data.unavailable && !drive.data.connected)) return null;
  if (!drive.data.connected) {
    return (
      <p className="mt-3 text-sm text-mist">
        To save it as a Google Doc, a storyteller connects Google Drive under{" "}
        <Link to={`/troupes/${cycle.troupe_id}/setup/troupe/connectors`} className="underline hover:text-parchment">
          Connectors
        </Link>
        .
      </p>
    );
  }
  const doc = done?.url ?? last.data?.url;
  return (
    <div className="mt-3 flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={save.isPending} onClick={() => save.mutate(undefined)}>
          {save.isPending ? "Saving to Google Drive…" : "Save to Google Drive"}
        </Button>
        {doc && (
          <a href={doc} target="_blank" rel="noopener noreferrer" className="text-gold underline hover:text-parchment">
            Open the doc
          </a>
        )}
      </div>
      {done ? (
        <p role="status">{savedWords(done)}</p>
      ) : (
        last.data && (
          <p className="text-xs text-mist">
            Last saved {dates.date(last.data.exported_at)}
            {last.data.exported_by && ` by ${last.data.exported_by}`}, to {drive.data.folder_name}. Saving again updates the same doc.
          </p>
        )
      )}
      <ErrorText error={save.error} />
    </div>
  );
}
