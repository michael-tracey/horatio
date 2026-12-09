import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { PlayView } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { Button, ErrorText } from "../../components/ui";
import { useAction } from "../../hooks";
import { VenueDetails } from "../troupe/Venue";
import { reminders, soothingQuality } from "../troupe/venue";

/**
 * Tonight's venue on the Tracker (issue #1379), for a game begun by checking in to a
 * scheduled game held somewhere: "Elysium: The Museum", which opens its prohibitions
 * and qualities, any reminder its qualities give (Intimidating Ground's Willpower),
 * and at a Soothing Elysium, its button to take a Beast trait off once a game
 * (MET: VTM Vol. II Issue 1, p. 132). That is a tap in the log, whose Undo gives it
 * back. It needs a signal, as the server checks the once.
 */
export function TonightsVenue({ view, online, onChange }: { view: PlayView; online: boolean; onChange: (view: PlayView) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const venue = view.venue;
  const soothing = soothingQuality(venue);
  const soothe = useAction(async () => {
    const data = await unwrap(api.POST("/api/characters/{character_id}/play/soothing", { params: { path: { character_id: view.character_id } } }));
    await onChange(data);
  });
  if (!venue) return null;
  const noBeast = view.beast.value < 1;
  return (
    <section aria-label="Tonight's venue" className="flex flex-col gap-2 rounded-lg border border-ash bg-dusk p-3 text-sm">
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span>
          <span className="text-mist">{venue.elysium ? "Elysium: " : "Tonight at "}</span>
          <span className="text-parchment">{venue.name}</span>
        </span>
        {(venue.elysium || venue.qualities.length > 0) && (
          <Button type="button" variant="ghost" className="px-0" onClick={() => setOpen(true)}>
            Prohibitions and qualities
          </Button>
        )}
      </p>
      {reminders(venue).map((q) => (
        <p key={q.name} className="text-xs text-mist">
          <span className="text-gold">{q.name}:</span> {q.text}
        </p>
      ))}
      {soothing && view.panels.beast && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button type="button" variant="secondary" disabled={view.soothed || noBeast || !online || soothe.isPending} onClick={() => soothe.mutate(undefined)}>
            Soothing ground
          </Button>
          <span className="text-xs text-mist">
            {view.soothed
              ? "Used this game: a Beast trait came off."
              : noBeast
                ? "Once this game, with a Beast trait to take off."
                : !online
                  ? "Needs a signal."
                  : "Once this game, after 10 calm minutes here: take a Beast trait off."}
          </span>
        </div>
      )}
      <ErrorText error={soothe.error} />
      <Dialog title={venue.elysium ? `Elysium: ${venue.name}` : venue.name} open={open} onClose={() => setOpen(false)} phoneFull>
        <VenueDetails venue={venue} />
      </Dialog>
    </section>
  );
}
