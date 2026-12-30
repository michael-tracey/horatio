import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { GameNight, VenueGivenOut, VenueOfferOut } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { useToast } from "../../components/Toast";
import { Button, Card, ErrorText, Field, Input, Select } from "../../components/ui";
import { useAction } from "../../hooks";
import { VenueDetails } from "./Venue";

const ELSEWHERE = "elsewhere";

/**
 * Where the game is held (issue #1379), for running staff: one of the troupe's
 * locations (not a Haven), whose Elysium qualities act on those there; or a place
 * named, such as a hired hall, with no effects; or nowhere set. Players read it on
 * the game, at check-in and on the Play View.
 */
export function VenueCard({ night }: { night: GameNight }) {
  const toast = useToast();
  const [place, setPlace] = useState(night.venue_location_id ?? (night.venue_name ? ELSEWHERE : ""));
  const [name, setName] = useState(night.venue_name);
  const save = useAction(
    async () => {
      const elsewhere = place === ELSEWHERE;
      await unwrap(
        api.PUT("/api/troupes/{troupe_id}/games/{game_id}/venue", {
          params: { path: { troupe_id: night.troupe_id, game_id: night.id } },
          body: { location_id: place && !elsewhere ? place : null, venue_name: elsewhere ? name : "" },
        }),
      );
      toast({ message: "Venue saved." });
    },
    [["game-night", night.id], ["troupe-games"]],
  );
  const unchanged = place === (night.venue_location_id ?? (night.venue_name ? ELSEWHERE : "")) && (place !== ELSEWHERE || name.trim() === night.venue_name);

  return (
    <Card title="Venue" className="md:col-span-2">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <Field label="Held at" hint={night.venue_choices.length === 0 ? "The troupe's locations show here once it has some, on its Locations tab." : undefined}>
            <Select value={place} onChange={(e) => setPlace(e.target.value)}>
              <option value="">Nowhere set</option>
              {night.venue_choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.elysium ? " (Elysium)" : ""}
                  {c.there ? "" : " (not there on the day)"}
                </option>
              ))}
              <option value={ELSEWHERE}>Somewhere else…</option>
            </Select>
          </Field>
          {place === ELSEWHERE && (
            <Field label="Name of the place" hint="Such as a hired hall. It has no Elysium effects.">
              <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            </Field>
          )}
          <Button type="submit" className="self-start sm:self-end" disabled={unchanged || save.isPending || (place === ELSEWHERE && !name.trim())}>
            Save
          </Button>
        </div>
        <ErrorText error={save.error} />
      </form>
      {night.venue && (night.venue.elysium || night.venue.qualities.length > 0) && (
        <div className="mt-4 border-t border-ash pt-3">
          <p className="mb-2 text-sm text-mist">What players read:</p>
          <VenueDetails venue={night.venue} />
        </div>
      )}
    </Card>
  );
}

/**
 * What the venue's Elysium qualities give those at the game, once it has started
 * (MET: VTM Vol. II Issue 1, p. 132): Traditional's Courteous, once every three
 * games, and Old Boy's Club's dot of Fame if the evening passed without a Masquerade
 * incident. Never given by itself: staff tick who gets it and confirm.
 */
export function VenueOffersCard({ night }: { night: GameNight }) {
  if (night.venue_offers.length === 0) return null;
  return (
    <Card title="From the Elysium" className="md:col-span-2">
      <div className="flex flex-col gap-5">
        {night.venue_offers.map((o) => (
          <Offer key={o.quality} night={night} offer={o} />
        ))}
      </div>
    </Card>
  );
}

function Offer({ night, offer }: { night: GameNight; offer: VenueOfferOut }) {
  const open = offer.candidates.filter((c) => !c.given && !c.held_back);
  const [picked, setPicked] = useState<string[]>(open.map((c) => c.character_id));
  const [result, setResult] = useState<VenueGivenOut | null>(null);
  const give = useAction(
    async () => {
      const given = await unwrap(
        api.POST("/api/troupes/{troupe_id}/games/{game_id}/venue/give", {
          params: { path: { troupe_id: night.troupe_id, game_id: night.id } },
          body: { quality: offer.quality, character_ids: picked },
        }),
      );
      setResult(given);
      setPicked((now) => now.filter((id) => !picked.includes(id)));
    },
    [["game-night", night.id]],
  );
  const label = `Give ${offer.gives}`;
  return (
    <section aria-label={offer.quality} className="flex flex-col gap-2 text-sm">
      <h3 className="text-gold">
        {offer.quality}: {offer.gives}
      </h3>
      <p className="text-mist">
        {offer.text}
        {offer.page && ` (p. ${offer.page})`}
      </p>
      {offer.candidates.length === 0 ? (
        <p className="text-mist">Nobody has checked in.</p>
      ) : (
        <ul className="flex flex-col gap-1" aria-label={`${offer.quality}: who gets it`}>
          {offer.candidates.map((c) => {
            const can = !c.given && !c.held_back;
            return (
              <li key={c.character_id}>
                <Checkbox
                  label={
                    <>
                      {c.character_name}
                      {c.given && <span className="text-gold"> · given</span>}
                    </>
                  }
                  aria-label={c.character_name}
                  hint={c.held_back || undefined}
                  disabled={!can}
                  checked={can && picked.includes(c.character_id)}
                  onChange={(on) => setPicked((p) => (on ? [...p, c.character_id] : p.filter((id) => id !== c.character_id)))}
                />
              </li>
            );
          })}
        </ul>
      )}
      {open.length > 0 && (
        <Button type="button" className="self-start" disabled={picked.length === 0 || give.isPending} onClick={() => give.mutate(undefined)}>
          {label}
        </Button>
      )}
      {result && (
        <div role="status" className="text-xs">
          {result.given.length > 0 && <p className="text-gold">Given to {result.given.join(", ")}.</p>}
          {result.refused.map((r) => (
            <p key={r.character_name} className="text-blood">
              Not {r.character_name}: {r.why}
            </p>
          ))}
        </div>
      )}
      <ErrorText error={give.error} />
    </section>
  );
}
