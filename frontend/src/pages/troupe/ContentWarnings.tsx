import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { GameNight } from "../../api/types";
import { useToast } from "../../components/Toast";
import { Button, Card, ErrorText, Field, Input } from "../../components/ui";
import { useAction } from "../../hooks";
import { MAX_WARNING_LENGTH, MAX_WARNINGS, notYetWarned, stepOutLine, withWarning } from "./contentWarnings";

/**
 * A game's content warnings as its players read them (issue #1380), on the game and
 * at check-in: what may upset them tonight, and that they can step out of any scene,
 * and whom to tell (MET: VTM Vol. II Issue 1, pp. 148, 150). Nothing when there are none.
 */
export function WarningsNote({ warnings, tell }: { warnings: string[]; tell: string }) {
  if (warnings.length === 0) return null;
  return (
    <div role="note" aria-label="Content warnings" className="flex flex-col gap-0.5 text-sm">
      <p>
        <span className="font-medium text-blood-bright">Content warnings: </span>
        {warnings.join(", ")}
      </p>
      <p className="text-xs text-mist">{stepOutLine(tell)}</p>
    </div>
  );
}

/**
 * The game's content warnings, for running staff on its night (issue #1380): in the
 * words the troupe's players' lines and veils use, offered here, or their own. And
 * whose lines or veils they touch among those checked in, to plan scenes round them.
 * A warning new to the game is told: before it, privately, to each player whose line
 * or veil it touches; once it is on, to everyone checked in.
 */
export function ContentWarningsCard({ night }: { night: GameNight }) {
  const toast = useToast();
  const [draft, setDraft] = useState(night.content_warnings);
  const [typed, setTyped] = useState("");
  const save = useAction(
    async () => {
      await unwrap(
        api.PUT("/api/troupes/{troupe_id}/games/{game_id}/content-warnings", {
          params: { path: { troupe_id: night.troupe_id, game_id: night.id } },
          body: { warnings: draft },
        }),
      );
      toast({ message: "Content warnings saved." });
    },
    [["game-night", night.id], ["troupe-games"]],
  );
  const unchanged = JSON.stringify(draft) === JSON.stringify(night.content_warnings);
  const full = draft.length >= MAX_WARNINGS;
  const offered = notYetWarned(night.warning_suggestions, draft);
  const add = () => {
    setDraft((d) => withWarning(d, typed));
    setTyped("");
  };

  return (
    <Card title="Content warnings" className="md:col-span-2">
      <div className="flex flex-col gap-4 text-sm">
        <p className="text-mist">
          What tonight may hold that could upset someone. Players read them on the game and at check-in, with a line saying they can step out of any
          scene. Before the game, a player whose line or veil a new one touches is told privately; once it is on, everyone checked in is told.
        </p>
        {draft.length > 0 ? (
          <ul aria-label="Tonight's content warnings" className="flex flex-wrap gap-2">
            {draft.map((w) => (
              <li key={w} className="flex items-center gap-1 rounded-md border border-ash py-0.5 pl-2">
                {w}
                <Button type="button" variant="ghost" className="px-2 py-0.5" aria-label={`Remove ${w}`} onClick={() => setDraft((d) => d.filter((x) => x !== w))}>
                  ×
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-mist">None yet.</p>
        )}
        {!full && (
          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <Field label="Add a warning" hint="In a few words, as players write their lines and veils.">
              <Input value={typed} maxLength={MAX_WARNING_LENGTH} placeholder="e.g. spiders" onChange={(e) => setTyped(e.target.value)} />
            </Field>
            <Button type="submit" variant="secondary" className="self-start sm:self-end" disabled={!typed.trim()}>
              Add
            </Button>
          </form>
        )}
        {!full && offered.length > 0 && (
          <div className="flex flex-col gap-1">
            <p className="text-xs text-mist">From the troupe's lines and veils:</p>
            <ul aria-label="From the troupe's lines and veils" className="flex flex-wrap gap-1.5">
              {offered.map((s) => (
                <li key={s}>
                  <Button type="button" variant="secondary" className="px-2 py-0.5 text-xs" onClick={() => setDraft((d) => withWarning(d, s))}>
                    + {s}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" disabled={unchanged || save.isPending} onClick={() => save.mutate(undefined)}>
            Save the warnings
          </Button>
          <ErrorText error={save.error} />
        </div>
        {night.content_warnings.length > 0 && <Touched night={night} />}
      </div>
    </Card>
  );
}

/** Whose lines or veils the saved warnings touch among those checked in. */
function Touched({ night }: { night: GameNight }) {
  return (
    <section aria-label="Whose lines or veils they touch" className="flex flex-col gap-1 border-t border-ash pt-3">
      <h3 className="text-parchment">Whose lines or veils they touch tonight</h3>
      {night.warnings_touch.length === 0 ? (
        <p className="text-mist">
          {night.attendees.length === 0 ? "Those checked in show here once they arrive." : "None of those checked in has a line or veil they touch."}
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {night.warnings_touch.map((t) => (
            <li key={t.player.id}>
              <span className="text-parchment">{t.player.display_name}</span>
              <span className="text-mist"> ({t.characters.join(", ")})</span>
              {t.lines.length > 0 && (
                <>
                  {" · "}
                  <span className="text-blood-bright">Lines: </span>
                  {t.lines.join(", ")}
                </>
              )}
              {t.veils.length > 0 && (
                <>
                  {" · "}
                  <span className="text-gold">Veils: </span>
                  {t.veils.join(", ")}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
