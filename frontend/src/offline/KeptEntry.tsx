import { useState } from "react";
import { Link } from "react-router";
import { timeAgo } from "../components/NotificationBell";
import { useMe } from "../hooks";
import { useOnline } from "./connection";
import { NeedsConnection } from "./NeedsConnection";
import { screenName } from "./screens";
import { useKeepChoice, useKept, useKeptIndex, useSetKeeping } from "./Offline";
import { keptByOlder, type KeptIndex, type KeptSummary } from "./store";

/**
 * The way in with no signal when the app couldn't put back who is signed in (#1462):
 * the person's kept characters, from the list kept beside their answers, each with its
 * Play View and sheet. With no such list, the screen needs a connection, as ever.
 */
export function OfflineEntry({ pathname }: { pathname?: string }) {
  const index = useKeptIndex();
  if (!index?.characters.length) return <NeedsConnection pathname={pathname} />;
  const here = (pathname ?? window.location.pathname).replace(/\/+$/, "") || "/";
  return (
    <section aria-label="Your kept characters" className="mx-auto flex max-w-xl flex-col gap-3 px-4 py-8">
      <h1 className="font-display text-xl text-gold">Offline: your kept characters</h1>
      {here !== "/" && here !== "/characters" && <p className="text-parchment">{screenName(here)} needs a connection.</p>}
      <p className="text-sm text-mist">Kept on this device for {index.person.display_name || "you"}. Everything else needs a connection.</p>
      <KeptCharacterList index={index} />
    </section>
  );
}

/** "kept 2 hours ago", "kept just now". */
export function keptAgo(at: number, now = Date.now()): string {
  return now - at < 60_000 ? "kept just now" : `kept ${timeAgo(new Date(at).toISOString(), now)}`;
}

/** Each kept character, with the ways to its Play View (where its troupe uses one, #673) and sheet. */
export function KeptCharacterList({ index }: { index: KeptIndex }) {
  const link = "text-gold underline hover:text-parchment";
  return (
    <ul className="divide-y divide-ash">
      {index.characters.map((c) => (
        <li key={c.id} aria-label={c.name} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
          <span className="min-w-0">
            <span className="block truncate text-base text-parchment">{c.name}</span>
            <span className="block text-xs text-mist">{keptAgo(c.keptAt)}</span>
          </span>
          <span className="flex gap-4 text-sm">
            {c.play_view && (
              <Link to={`/play/characters/${c.id}`} className={link}>
                Play View
              </Link>
            )}
            <Link to={`/characters/${c.id}`} className={link}>
              Sheet
            </Link>
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Whether the person's characters are ready on this device for a game with no signal
 * (#1462): "Ready offline · kept 2 hours ago". Null with nothing kept.
 */
export function readyText(kept: Pick<KeptSummary, "refreshedAt" | "savedAt" | "build" | "characters"> | null, now = Date.now()): string | null {
  if (!kept?.characters.length) return null;
  const ago = keptAgo(kept.refreshedAt ?? kept.savedAt, now);
  return keptByOlder(kept) ? `Ready offline · ${ago}, by an older version of Horatio` : `Ready offline · ${ago}`;
}

/** The Characters page's line on it: ready, or not kept here, with the way to keep them. */
export function ReadyOffline({ className = "" }: { className?: string }) {
  const me = useMe();
  const id = me.data?.id;
  const on = useKeepChoice(id) === "on";
  const kept = useKept();
  const online = useOnline();
  const set = useSetKeeping();
  const [busy, setBusy] = useState(false);
  if (!id) return null;
  const ready = on ? readyText(kept) : null;
  const keepHere = async () => {
    setBusy(true);
    try {
      await set(id, "on");
    } catch {
      // Turned on: what didn't come is kept when it next does.
    } finally {
      setBusy(false);
    }
  };
  return (
    <p role="group" aria-label="This device" className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-mist ${className}`}>
      {ready ? (
        <span>{ready}</span>
      ) : on ? (
        <span>{busy ? "Keeping your characters on this device…" : "Not kept on this device yet"}</span>
      ) : (
        <>
          <span>Not kept on this device</span>
          <button type="button" className="text-gold underline hover:text-parchment disabled:opacity-50" disabled={busy || !online} onClick={() => void keepHere()}>
            Keep them here
          </button>
        </>
      )}
      <Link to="/account/device" className="text-gold underline hover:text-parchment">
        This device
      </Link>
    </p>
  );
}
