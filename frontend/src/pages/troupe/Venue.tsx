import type { GameVenueOut } from "../../api/types";
import { prohibitionLines } from "./venue";

/**
 * Where a game is held (issue #1379), as its troupe's members read it: an Elysium's
 * prohibitions under the domain's courtesies, and what its Elysium qualities do
 * (MET: VTM Vol. II Issue 1, pp. 130-132). Ignorance is never an excuse, so they are
 * on the game, at check-in and on the Play View.
 */
export function VenueDetails({ venue }: { venue: GameVenueOut }) {
  const prohibitions = prohibitionLines(venue.prohibitions);
  return (
    <div className="flex flex-col gap-3 text-sm">
      {venue.elysium && (
        <section aria-label="Prohibitions">
          <h3 className="text-parchment">Prohibitions</h3>
          {prohibitions.length > 0 ? (
            <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-5">
              {prohibitions.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          ) : (
            <p className="text-mist">None written down. Violence on Elysium is never allowed: ask the storytellers what else is.</p>
          )}
        </section>
      )}
      {venue.qualities.length > 0 && (
        <section aria-label="Its Elysium qualities">
          <h3 className="text-parchment">Its Elysium qualities</h3>
          <dl className="mt-1 flex flex-col gap-1">
            {venue.qualities.map((q) => (
              <div key={q.name}>
                <dt className="inline text-gold">{q.name}: </dt>
                <dd className="inline">
                  {q.text}
                  {q.page && <span className="text-mist"> (Vol. II Issue 1, p. {q.page})</span>}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}

/** "At The Museum, an Elysium", with its prohibitions and qualities to open. */
export function VenueLine({ venue }: { venue: GameVenueOut }) {
  const more = venue.elysium || venue.qualities.length > 0;
  const where = (
    <>
      At <span className="text-parchment">{venue.name}</span>
      {venue.elysium && <span className="text-gold">, an Elysium</span>}
    </>
  );
  if (!more) return <p className="text-sm text-mist">{where}</p>;
  return (
    <details className="text-sm text-mist">
      <summary className="cursor-pointer py-1 hover:text-parchment pointer-coarse:py-2.5">
        {where} · its prohibitions
      </summary>
      <div className="mt-1 text-parchment">
        <VenueDetails venue={venue} />
      </div>
    </details>
  );
}
