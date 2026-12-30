import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import { Avatar } from "../../components/Avatar";
import { Dialog } from "../../components/Dialog";
import { SectionLabel } from "../../components/Headings";
import { AtHandle, PersonPicker } from "../../components/PersonPicker";
import { Badge, Button, Empty, ErrorText, Field, Textarea } from "../../components/ui";
import { useDates } from "../../dates";
import { useRulesAction } from "../../hooks";
import { roleLabel } from "../troupe/roles";
import { useLoaded } from "../../loaded";
import { characterLink, characterNotes, characterTroupe } from "./personCharacters";

type MovePreview = components["schemas"]["MovePreview"];

/**
 * The custodian gives a character to a different player (#271): pick the new
 * player and give a reason, then confirm what will happen. Only its player
 * changes; the character keeps its sheet, XP, history and troupes.
 */
export function MoveCharacter({
  characterId,
  characterName,
  playerId,
  onDone,
}: {
  characterId: string;
  characterName: string;
  playerId: string;
  onDone: () => void;
}) {
  const [handle, setHandle] = useState("");
  const [reason, setReason] = useState("");
  const player = useQuery({
    queryKey: ["player", playerId],
    queryFn: () => unwrap(api.GET("/api/players/{user_id}", { params: { path: { user_id: playerId } } })),
  });
  const review = useMutation({
    mutationFn: () => unwrap(api.GET("/api/characters/{character_id}/move", { params: { path: { character_id: characterId }, query: { handle } } })),
  });
  const move = useRulesAction(async () => {
    await unwrap(api.POST("/api/characters/{character_id}/move", { params: { path: { character_id: characterId } }, body: { handle, reason } }));
  }, [["character", characterId], ["player", playerId]], { done: onDone });

  if (review.data) {
    return (
      <Confirm
        preview={review.data}
        reason={reason}
        moving={move.isPending}
        error={move.error}
        onMove={() => move.mutate(undefined)}
        onBack={() => review.reset()}
      />
    );
  }
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        review.mutate();
      }}
    >
      <p className="text-sm">
        {characterName} is played by{" "}
        {player.data ? (
          <>
            {player.data.display_name} <AtHandle handle={player.data.handle} />
          </>
        ) : (
          "…"
        )}
        .
      </p>
      <Field label="New player">
        <PersonPicker required value={handle} onChange={setHandle} />
      </Field>
      <Field label="Reason" hint="Kept in the character's log, and told to both players and its home troupe's lead storyteller.">
        <Textarea required rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorText error={review.error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={review.isPending || !handle.trim() || !reason.trim()}>
          Continue
        </Button>
      </div>
    </form>
  );
}

/** What the move will do, for the custodian to confirm, or why it can't be made now. */
function Confirm({
  preview: p,
  reason,
  moving,
  error,
  onMove,
  onBack,
}: {
  preview: MovePreview;
  reason: string;
  moving: boolean;
  error: unknown;
  onMove: () => void;
  onBack: () => void;
}) {
  const from = `@${p.from_player.handle}`;
  const to = `@${p.to_player.handle}`;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>
        Move <strong>{p.character_name}</strong>
        {p.retired && " (retired)"} from {p.from_player.display_name} <AtHandle handle={p.from_player.handle} /> to {p.to_player.display_name}{" "}
        <AtHandle handle={p.to_player.handle} />?
      </p>
      <ul className="list-disc space-y-1 pl-5">
        <li>
          {p.home_troupe ? (
            <>
              Its home troupe is {p.home_troupe.name}
              {p.visiting.length > 0 && <>, and it visits {p.visiting.map((t) => t.name).join(", ")}</>}.
            </>
          ) : p.visiting.length > 0 ? (
            <>It has no home troupe, and visits {p.visiting.map((t) => t.name).join(", ")}.</>
          ) : (
            <>It is in no troupe.</>
          )}{" "}
          It stays in them.
        </li>
        <li>Its sheet, XP, history, titles and status go with it.</li>
        <li>
          {from} can no longer open it; {to} can, at once.
        </li>
        {p.staff_roles.map((s) => (
          <li key={s.troupe.id}>
            {to} is {s.role === "lead_storyteller" ? "the" : "a"} {roleLabel(s.role).toLowerCase()} of {s.troupe.name}.
          </li>
        ))}
        <li>Reason: {reason.trim()}</li>
      </ul>
      {p.open_requests.length > 0 && (
        <section>
          <SectionLabel className="mb-1">Waiting requests, which stay open for {to} to see or withdraw</SectionLabel>
          <ul className="list-disc space-y-1 pl-5">
            {p.open_requests.map((r, i) => (
              <li key={i}>
                {r.summary} ({r.troupe.name})
              </li>
            ))}
          </ul>
        </section>
      )}
      <ErrorText error={p.refusal} />
      <ErrorText error={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button type="button" disabled={!!p.refusal || moving} onClick={onMove}>
          Move {p.character_name} to {to}
        </Button>
      </div>
    </div>
  );
}

/**
 * A player's characters, in the accordion on their row of the People tab (#890):
 * every one, whatever its standing, with its picture, where it stands and its
 * troupe, each with Move to another player (an NPC belongs to its troupe, so it
 * has none), and under them the PCs they deleted, each a search of the audit log
 * for its name (#1063). Loads when the row is first opened.
 */
export function PersonCharacters({ playerId }: { playerId: string }) {
  const [moving, setMoving] = useState<{ id: string; name: string } | null>(null);
  const dates = useDates();
  const player = useQuery({
    queryKey: ["player", playerId],
    queryFn: () => unwrap(api.GET("/api/players/{user_id}", { params: { path: { user_id: playerId } } })),
  });
  const loaded = useLoaded(player);
  if (loaded.instead) return loaded.instead;
  return (
    <>
      {loaded.data.characters.length ? (
        <ul className="divide-y divide-ash/50 text-sm">
          {loaded.data.characters.map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-1.5">
              <Avatar name={c.name} picture={c.picture} clan={c.clan} />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <Link to={characterLink(c)} className="break-words hover:text-gold">
                    {c.name}
                  </Link>
                  <span className="text-xs text-mist">{characterTroupe(c)}</span>
                </span>
                <span className="flex flex-wrap gap-1">
                  {characterNotes(c).map((n) => (
                    <Badge key={n.label} tone={n.tone}>
                      {n.label}
                    </Badge>
                  ))}
                </span>
              </span>
              {c.kind === "pc" && (
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-8 shrink-0 px-2 text-xs"
                  aria-label={`Move ${c.name} to another player`}
                  onClick={() => setMoving(c)}
                >
                  Move…
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Empty>No characters.</Empty>
      )}
      {loaded.data.deleted_characters.length > 0 && (
        <p className="mt-2 text-xs text-mist">
          Deleted:{" "}
          {loaded.data.deleted_characters.map((d, i) => (
            <span key={`${d.name} ${d.deleted_at}`}>
              {i > 0 && ", "}
              <Link to={`/custodian/audit?${new URLSearchParams({ words: d.name })}`} className="underline hover:text-parchment pointer-coarse:inline-flex pointer-coarse:min-h-10 pointer-coarse:items-center">
                {d.name}
              </Link>{" "}
              on {dates.date(d.deleted_at)}
            </span>
          ))}
        </p>
      )}
      <Dialog title={`Move ${moving?.name ?? ""} to another player`} open={!!moving} onClose={() => setMoving(null)}>
        {moving && <MoveCharacter characterId={moving.id} characterName={moving.name} playerId={playerId} onDone={() => setMoving(null)} />}
      </Dialog>
    </>
  );
}
