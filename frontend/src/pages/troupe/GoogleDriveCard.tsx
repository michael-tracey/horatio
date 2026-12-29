import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { DriveOut } from "../../api/types";
import { Badge, Button, Card, ErrorText, Field, Input } from "../../components/ui";
import { useDates } from "../../dates";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { manualLink } from "../../manualLink";
import { page } from "../../navigate";

/** What Google's page sent a storyteller back with, in words: `?google=` on Connectors. */
export function googleOutcome(outcome: string | null): string | null {
  if (!outcome) return null;
  if (outcome === "connected") return "Google Drive is connected. Each cycle's Export card can now save its archive to the folder.";
  if (outcome === "cancelled") return "Connecting Google Drive was cancelled.";
  return `Google Drive could not be connected: ${outcome}`;
}

export function useDrive(troupeId: string) {
  return useQuery({
    queryKey: ["google-drive", troupeId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/google-drive", { params: { path: { troupe_id: troupeId } } })),
  });
}

/**
 * The troupe's Google Drive (#1430): one Google account and one folder, where each
 * downtime cycle's archive goes as a Google Doc. Its storytellers connect it, change
 * it, start a new folder or disconnect it; assistant storytellers see it and export
 * into it from a cycle's Overview.
 */
export function GoogleDriveCard({ troupeId }: { troupeId: string }) {
  const drive = useDrive(troupeId);
  const loaded = useLoaded(drive);
  if (loaded.instead) return loaded.instead;
  return <DriveCard troupeId={troupeId} drive={loaded.data} />;
}

function DriveCard({ troupeId, drive }: { troupeId: string; drive: DriveOut }) {
  const dates = useDates();
  const path = { params: { path: { troupe_id: troupeId } } };
  const [folder, setFolder] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const connect = useAction(async () => {
    const { url } = await unwrap(api.POST("/api/troupes/{troupe_id}/google-drive/connect", path));
    page.load(url);
  });
  const disconnect = useAction(() => unwrap(api.DELETE("/api/troupes/{troupe_id}/google-drive", path)), [["google-drive", troupeId]]);
  const newFolder = useAction((name: string) => unwrap(api.PUT("/api/troupes/{troupe_id}/google-drive/folder", { ...path, body: { name } })), [["google-drive", troupeId]]);
  const state = drive.connected ? "Connected" : drive.unavailable ? "Not set up" : "Not connected";
  return (
    <Card title="Google Drive" actions={<Badge tone={drive.connected ? "gold" : "mist"}>{state}</Badge>}>
      <p className="text-sm text-mist">Where each downtime cycle's archive goes as a Google Doc, from the Export card on the cycle's Overview.</p>
      {drive.unavailable && !drive.connected ? (
        <p className="mt-2 text-sm">
          {drive.unavailable}{" "}
          {drive.needs.length > 0 ? (
            <>
              As the custodian, you set it up on the server with {drive.needs.join(", ")}.{" "}
              <Link to={manualLink("custodian", "setting-up-google-drive")} className="underline hover:text-parchment">
                How to set up Google Drive
              </Link>
            </>
          ) : (
            "Ask the custodian if you would like to use it."
          )}
        </p>
      ) : drive.connected ? (
        <div className="mt-3 flex flex-col gap-3 text-sm">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-mist">Google account</dt>
            <dd className="break-all">{drive.account_email}</dd>
            <dt className="text-mist">Folder</dt>
            <dd>
              {drive.folder_url ? (
                <a href={drive.folder_url} target="_blank" rel="noopener noreferrer" className="text-gold underline hover:text-parchment">
                  {drive.folder_name}
                </a>
              ) : (
                drive.folder_name
              )}
            </dd>
            {drive.connected_by && drive.connected_at && (
              <>
                <dt className="text-mist">Connected by</dt>
                <dd>
                  {drive.connected_by}, {dates.date(drive.connected_at)}
                </dd>
              </>
            )}
          </dl>
          {drive.can_manage && (
            <>
              {folder === null ? (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => setFolder("")}>
                    New folder…
                  </Button>
                  <Button variant="secondary" disabled={connect.isPending} onClick={() => connect.mutate(undefined)}>
                    Connect another account
                  </Button>
                  <Button variant="ghost" onClick={() => setDisconnecting(true)}>
                    Disconnect
                  </Button>
                </div>
              ) : (
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    newFolder.mutate(folder.trim(), { onSuccess: () => setFolder(null) });
                  }}
                >
                  <Field label="New folder's name" hint="Horatio makes it in the connected Drive. Each cycle exported from now on gets a new doc there; the old folder stays as it is.">
                    <Input value={folder} onChange={(e) => setFolder(e.target.value)} maxLength={200} />
                  </Field>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" disabled={!folder.trim() || newFolder.isPending}>
                      Make the folder
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => setFolder(null)}>
                      Cancel
                    </Button>
                  </div>
                </form>
              )}
              {disconnecting && (
                <section aria-label="Disconnect Google Drive?" className="rounded-md border border-gold/60 p-3">
                  <p className="font-medium">Disconnect Google Drive?</p>
                  <p className="mt-1">Horatio stops saving archives there and gives up its access. The folder and its docs stay in Drive.</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button disabled={disconnect.isPending} onClick={() => disconnect.mutate(undefined, { onSuccess: () => setDisconnecting(false) })}>
                      Yes, disconnect
                    </Button>
                    <Button variant="ghost" onClick={() => setDisconnecting(false)}>
                      Cancel
                    </Button>
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      ) : drive.can_manage ? (
        <div className="mt-3 flex flex-col gap-2 text-sm">
          <p>Connect a Google account and Horatio makes a folder in its Drive for the troupe's archives. It can see and change only the files it makes there, nothing else in the Drive.</p>
          <div>
            <Button disabled={connect.isPending} onClick={() => connect.mutate(undefined)}>
              Connect Google Drive
            </Button>
          </div>
        </div>
      ) : (
        <p className="mt-2 text-sm">Not connected. A storyteller connects it here.</p>
      )}
      <ErrorText error={connect.error ?? disconnect.error ?? newFolder.error} />
      {drive.connected && !drive.can_manage && <p className="mt-3 text-xs text-mist">Only storytellers change the connection or the folder.</p>}
    </Card>
  );
}
