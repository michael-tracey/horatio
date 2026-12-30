import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { api, sentFor, unwrap } from "../../api/client";
import type { NotepadOut, PlayView } from "../../api/types";
import { Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { useWho } from "../../hooks";
import { keepNotepad, NOTEPAD_MOST, notepadSaved, tryAgain, waitingNotepad } from "./notepad";

// How long typing pauses before the notepad saves, and how often a save that got no answer is tried again.
const PAUSE = 1_500;
const RETRY = 10_000;

/**
 * The notepad on the Pools tab (#1410): the player's own notes, kept from game to
 * game, for what the rules don't cover. Text only: it never changes a pool. Its
 * player writes it, and it saves as they type; the troupe's staff read it.
 */
export function Notepad({ characterId, notepad, name, online }: { characterId: string; notepad: NotepadOut; name: string; online: boolean }) {
  const who = useWho();
  return (
    <section className="rounded-lg border border-ash bg-dusk p-3" aria-labelledby={`notepad-${characterId}`}>
      <header className="mb-2 flex items-baseline justify-between gap-2">
        <h2 id={`notepad-${characterId}`} className="text-base text-gold">
          Notepad
        </h2>
      </header>
      {notepad.writes ? <Writing key={who} who={who} characterId={characterId} notepad={notepad} name={name} online={online} /> : <Reading notepad={notepad} name={name} />}
    </section>
  );
}

function Reading({ notepad, name }: { notepad: NotepadOut; name: string }) {
  const dates = useDates();
  return (
    <>
      {notepad.text.trim() ? <p className="whitespace-pre-wrap break-words text-sm">{notepad.text}</p> : <p className="text-sm text-mist">Nothing in it yet.</p>}
      <p className="mt-2 text-xs text-mist">
        {name}'s player writes it; only the troupe's storytellers read it.
        {notepad.saved_at && ` Last changed ${dates.dateTime(notepad.saved_at)}.`}
      </p>
    </>
  );
}

type Saving = { state: "saved" | "waiting" | "sending" } | { state: "refused"; message: string };

/** One person's: whoever else signs in while the page is open starts their own. */
function Writing({ who, characterId, notepad, name, online }: { who: string | null; characterId: string; notepad: NotepadOut; name: string; online: boolean }) {
  const client = useQueryClient();
  const hintId = useId();
  // What waits on the device from before (written offline, say) comes first.
  const [text, setText] = useState(() => waitingNotepad(characterId, who) ?? notepad.text);
  const [saving, setSaving] = useState<Saving>(() => ({ state: waitingNotepad(characterId, who) === null ? "saved" : "waiting" }));
  // When this device last saved it: an older copy from a refresh doesn't replace what was typed since.
  const savedAt = useRef(0);
  const busy = useRef(false);

  const send = async () => {
    const sent = waitingNotepad(characterId, who);
    if (sent === null || busy.current) return;
    busy.current = true;
    setSaving({ state: "sending" });
    try {
      const saved = await unwrap(api.PUT("/api/characters/{character_id}/play/notepad", { params: { path: { character_id: characterId } }, body: { text: sent }, ...sentFor(who) }));
      notepadSaved(characterId, who, sent);
      savedAt.current = saved.saved_at ? Date.parse(saved.saved_at) : Date.now();
      // A refresh already on its way would bring back the old text.
      await client.cancelQueries({ queryKey: ["play", characterId] });
      client.setQueryData<PlayView>(["play", characterId], (view) => view && { ...view, notepad: saved });
      setSaving({ state: waitingNotepad(characterId, who) === null ? "saved" : "waiting" });
    } catch (e) {
      setSaving(tryAgain(e) ? { state: "waiting" } : { state: "refused", message: e instanceof Error ? e.message : String(e) });
    } finally {
      busy.current = false;
    }
  };
  const latest = useRef(send);
  latest.current = send;

  // Saved once typing pauses, then tried again while it waits, at once when the signal comes back.
  useEffect(() => {
    if (saving.state !== "waiting") return;
    const pause = window.setTimeout(() => void latest.current(), online ? PAUSE : RETRY);
    const again = window.setInterval(() => void latest.current(), RETRY);
    return () => {
      window.clearTimeout(pause);
      window.clearInterval(again);
    };
  }, [saving, text, online]);
  // Sent at once when the player switches away or leaves the tab; kept on the device if it can't be.
  useEffect(() => {
    const away = () => document.visibilityState === "hidden" && void latest.current();
    document.addEventListener("visibilitychange", away);
    return () => {
      document.removeEventListener("visibilitychange", away);
      void latest.current();
    };
  }, []);
  // Changed on another device: shown here, unless something typed here hasn't been saved yet.
  useEffect(() => {
    if (waitingNotepad(characterId, who) !== null || busy.current) return;
    if (notepad.saved_at && Date.parse(notepad.saved_at) < savedAt.current) return;
    setText(notepad.text);
  }, [characterId, who, notepad.text, notepad.saved_at]);

  const status =
    saving.state === "refused"
      ? `Couldn't save: ${saving.message}`
      : saving.state === "saved"
        ? "Saved"
        : !online
          ? "Kept on this device; it saves when there's a signal"
          : saving.state === "sending"
            ? "Saving…"
            : "Not saved yet";
  return (
    <>
      <Textarea
        aria-label="Notepad"
        aria-describedby={hintId}
        rows={5}
        maxLength={NOTEPAD_MOST}
        placeholder="What the rules don't cover: a bonus a storyteller gave, a favour owed…"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          keepNotepad(characterId, who, { text: e.target.value, name });
          setSaving({ state: "waiting" });
        }}
      />
      <p id={hintId} className="mt-1 flex flex-wrap justify-between gap-x-3 text-xs text-mist">
        <span>Kept from game to game. Only you and your troupe's storytellers can read it. It never changes a pool.</span>
        <span aria-live="polite" className={saving.state === "refused" ? "text-blood-bright" : undefined}>
          {status}
        </span>
      </p>
    </>
  );
}
