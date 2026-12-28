import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { api, unwrap } from "../../api/client";
import type { EncounterSheetOut } from "../../api/types";
import { atGameCrumbs, Breadcrumb } from "../../components/Breadcrumb";
import { Checkbox } from "../../components/Checkbox";
import { useClanName } from "../../components/ClanNames";
import { LinkButton } from "../../components/LinkButton";
import { Button, ErrorText, Field, Loading, Textarea } from "../../components/ui";
import { useAction } from "../../hooks";
import { useTitle } from "../../title";
import { BlockCard, EditableLine, type Place } from "./BlockCard";
import { encounterOf, type Turn } from "./blocks";
import { celerityText, htmlEncounter, plainEncounter } from "./copies";
import { CopyButton } from "./CopyButton";

export function useEncounterSheet(troupeId: string, sceneId: string) {
  return useQuery({
    queryKey: ["encounter-sheet", troupeId, sceneId],
    queryFn: () => unwrap(api.GET("/api/troupes/{troupe_id}/scenes/{scene_id}/encounter-sheet", { params: { path: { troupe_id: troupeId, scene_id: sceneId } } })),
  });
}

/**
 * A scene's encounter sheet (#1692): staff's tactics, everyone's turn order and each
 * NPC's stat block, to look over, change, then copy into their notes or print. For the
 * troupe's storytellers, assistant storytellers and the custodian.
 */
export function EncounterSheetPage() {
  const { troupeId = "", sceneId = "" } = useParams();
  const client = useQueryClient();
  const named = useClanName();
  const sheet = useEncounterSheet(troupeId, sceneId);
  const [notes, setNotes] = useState(false);
  useTitle(sheet.data ? `Encounter sheet · ${sheet.data.scene_name}` : "Encounter sheet");
  const change = (next: (now: EncounterSheetOut) => EncounterSheetOut) =>
    client.setQueryData<EncounterSheetOut>(["encounter-sheet", troupeId, sceneId], (now) => now && next(now));
  const placeOf = (characterId: string): Place => ({
    troupeId,
    characterId,
    sceneId,
    onSaved: (source) => change((now) => ({ ...now, blocks: now.blocks.map((b) => (b.character_id === characterId ? source : b)) })),
  });
  const scene = `/play/troupes/${troupeId}/scenes/${sceneId}`;
  const shown = sheet.data && encounterOf(sheet.data, named);

  return (
    <div className="min-h-screen bg-night pb-safe-16 text-parchment">
      <header className="play-header">
        <div className="mx-auto max-w-6xl px-4 py-1">
          <Breadcrumb crumbs={[...atGameCrumbs(troupeId, undefined), { label: "Scenes", to: `/play/troupes/${troupeId}/scenes` }, { label: sheet.data?.scene_name ?? "Scene", to: scene }]} />
        </div>
      </header>
      <main className="mx-auto flex max-w-6xl flex-col gap-4 px-4 pt-3">
        {!shown || !sheet.data ? (
          sheet.isPending ? (
            <Loading />
          ) : (
            <ErrorText error={sheet.error} />
          )
        ) : (
          <>
            <h1 className="text-xl text-gold">Encounter sheet: {shown.name}</h1>
            <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
              <CopyButton label="Copy" copy={() => ({ html: htmlEncounter(shown, notes), plain: plainEncounter(shown, notes) })} />
              <LinkButton to={`/print/troupes/${troupeId}/encounter-sheets/${sceneId}${notes ? "?notes=1" : ""}`} target="_blank" rel="noopener" variant="secondary">
                Print
              </LinkButton>
              {sheet.data.blocks.some((b) => b.stock?.notes.trim()) && <Checkbox label="Include staff notes" checked={notes} onChange={setNotes} />}
            </div>
            <Tactics
              tactics={shown.tactics}
              onSave={async (tactics) => {
                await unwrap(api.PUT("/api/troupes/{troupe_id}/scenes/{scene_id}/tactics", { params: { path: { troupe_id: troupeId, scene_id: sceneId } }, body: { tactics } }));
                change((now) => ({ ...now, tactics: tactics.trim() }));
              }}
            />
            <section aria-label="Turn order" className="flex flex-col gap-1">
              <h2 className="font-display text-lg text-gold">Turn order</h2>
              {shown.turns.length === 0 ? (
                <p className="text-mist">
                  Nobody is in the scene yet.{" "}
                  <Link to={scene} className="underline hover:text-parchment">
                    Add someone to it
                  </Link>
                </p>
              ) : (
                <ol className="flex flex-col divide-y divide-ash text-sm">
                  {shown.turns.map((t, i) => (
                    <TurnRow key={t.id} at={i + 1} turn={t} place={t.npc ? placeOf(t.id) : null} />
                  ))}
                </ol>
              )}
            </section>
            {shown.blocks.length > 0 && (
              <section aria-label="Stat blocks" className="flex flex-col gap-2">
                <h2 className="font-display text-lg text-gold">Stat blocks</h2>
                <div className="grid items-start gap-3 lg:grid-cols-2">
                  {shown.blocks.map((b) => (
                    <BlockCard key={b.id} block={b} place={placeOf(b.id)} notes={notes} />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function TurnRow({ at, turn, place }: { at: number; turn: Turn; place: Place | null }) {
  const fast = celerityText(turn);
  return (
    <li className="grid grid-cols-[1.5rem_1fr] gap-x-2 py-1.5 sm:grid-cols-[1.5rem_12rem_16rem_1fr]" aria-label={turn.name}>
      <span className="text-mist">{at}.</span>
      <b>{turn.name}</b>
      <span className="col-start-2 sm:col-start-auto">
        Initiative {turn.initiative}
        {fast && <span className="text-mist"> ({fast})</span>}
      </span>
      <div className="col-start-2 sm:col-start-auto">{place ? <EditableLine line={turn.line} place={place} who={turn.name} /> : turn.line.text}</div>
    </li>
  );
}

function Tactics({ tactics, onSave }: { tactics: string; onSave: (tactics: string) => Promise<void> }) {
  const [typed, setTyped] = useState(tactics);
  const save = useAction(onSave);
  return (
    <form
      className="flex max-w-3xl flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(typed);
      }}
    >
      <Field label="Tactics" hint="How they fight, at the top of the sheet. For staff.">
        <Textarea rows={3} maxLength={4000} value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Field>
      <div className="flex items-center gap-2">
        <Button type="submit" variant="secondary" disabled={save.isPending || typed.trim() === tactics}>
          Save tactics
        </Button>
        {typed.trim() !== tactics && <span className="text-xs text-mist">Not saved yet: a copy or print has what is saved.</span>}
      </div>
      <ErrorText error={save.error} />
    </form>
  );
}
